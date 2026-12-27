import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { StorageTransport } from "@/storage/transport";

import { eachOf, lockedPathOf, readAbout, sizeOf } from "./backup-files";
import {
  ABOUT_FILE,
  DUMP_FILE,
  MANIFEST_FILE,
  SEAL_FILE,
  backupsAmong,
  differences,
  manifestSchema,
  sizeInWords,
  type About,
  type Manifest,
} from "./backup-format";
import type { FilesBrought } from "./backup-policy";
import { isSealedBy, keyOf, lockedSizeOf, openExpected, openLocked, wholeOf } from "./backup-lock";
import {
  AFTER_RESTORE_SQL,
  ROLES_SQL,
  contentsToRestore,
  readDatabase,
  readThrough,
  restoreInto,
  type Ask,
  type PostgresPrograms,
} from "./backup-postgres";
import { clientFor, hangUp, type DatabaseAddress } from "./database-address";

/**
 * TRIES A BACKUP, AND BRINGS ONE BACK (`./backup-format`; RUNBOOK §4). Run by the
 * operator through `scripts/restore-backup.ts`.
 *
 * TRYING reads all of it and changes nothing anywhere: that the key opens it,
 * that every row in the dump unpacks, that every file is what was uploaded.
 *
 * ONLY A BACKUP OF OUR OWN IS OPENED AT ALL: one that carries the key's seal
 * (`sealOf`). Whoever had the disk for an hour could lock a database of their own
 * making for it, and it would be brought back as Fortleva.
 *
 * BRINGING BACK goes into an EMPTY database, and there all at once or not at
 * all. The database is never one that is in use: whoever wants Fortleva as it was
 * yesterday uses the hosting's own way back, which loses nothing by mistake.
 * What came back is then counted and compared, table by table and rule by rule,
 * because the one thing worse than no Fortleva is one that has lost the rules
 * which keep one company's data from another's.
 */
export type OpenBackup = { readonly folder: string; readonly name: string; readonly secret: string; readonly about: About; readonly manifest: Manifest };

const OLDER = "Try an older one with --backup, and make a new one now.";

/** Opens one backup's manifest: the newest finished one, or the one that is named. Answers with a sentence when it cannot. */
export async function openBackup(folder: string, secretLine: string, named?: string): Promise<OpenBackup | string> {
  const about = await readAbout(folder);
  if (about === null) return `${folder} is not a backup of Fortleva's: there is no ${ABOUT_FILE} in it.`;
  const { finished } = backupsAmong(await readdir(folder));
  const name = named ?? finished.at(-1);
  if (name === undefined) return "there is no finished backup in this folder.";
  if (!finished.includes(name)) return `there is no finished backup "${name}" here. There is: ${finished.join(", ") || "none"}.`;
  const key = await keyOf(secretLine, about.lockedFor);
  if (typeof key === "string") return key;
  let written: Buffer;
  try {
    written = await wholeOf(openLocked(join(folder, name, MANIFEST_FILE), key.secret));
  } catch (e) {
    return `the list of what is in this backup cannot be opened (${e instanceof Error ? e.message : String(e)}): the disk is bad, or the copy is. ${OLDER}`;
  }
  const seal = await readFile(join(folder, name, SEAL_FILE), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return "";
    throw e;
  });
  if (!isSealedBy(key.secret, name, written, seal)) {
    return `this backup does not carry the seal of your key: it was renamed, changed, or made by somebody else. Do not bring it back. ${OLDER}`;
  }
  return { folder, name, secret: key.secret, about, manifest: manifestSchema.parse(JSON.parse(written.toString("utf8"))) };
}

const dumpIn = (backup: OpenBackup): AsyncGenerator<Uint8Array> =>
  openExpected(join(backup.folder, backup.name, DUMP_FILE), backup.secret, backup.manifest.dump);

/** What is wrong with a backup; nothing, when it can be brought back. Every stored file is opened too, which takes the disk's own time. */
export async function tryBackup(backup: OpenBackup, programs: PostgresPrograms): Promise<string[]> {
  const wrong: string[] = [];
  try {
    await readThrough(programs, dumpIn(backup));
  } catch (e) {
    wrong.push(`the database's part cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  const lockedSize = await lockedSizeOf(backup.about.lockedFor);
  const absent = new Set(backup.manifest.missing);
  await eachOf(
    backup.manifest.files.filter((file) => !absent.has(file.key)),
    async (file) => {
      const path = lockedPathOf(backup.folder, file.key);
      try {
        const size = await sizeOf(path);
        if (size === null) throw new Error("it is not there");
        if (size !== lockedSize(file.bytes)) throw new Error("it has another size");
        for await (const chunk of openExpected(path, backup.secret, file)) void chunk;
      } catch (e) {
        wrong.push(`the file ${file.key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  );
  return wrong;
}

/** Why this database cannot take a backup, or null. */
export async function refuseDatabase(ask: Ask, manifest: Manifest, programs: PostgresPrograms): Promise<string | null> {
  const [facts] = await ask<{ tables: number; version: number; roles: boolean; own: boolean }>(`
    SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')) AS tables,
           current_setting('server_version_num')::int / 10000 AS version,
           (SELECT rolsuper OR (rolcreaterole AND rolbypassrls) FROM pg_roles WHERE rolname = current_user) AS roles,
           (SELECT pg_has_role(current_user, datdba, 'MEMBER') FROM pg_database WHERE datname = current_database()) AS own`);
  if (!facts) return "it did not answer.";
  if (facts.tables > 0) {
    return (
      `it is not empty (${facts.tables} tables). A backup goes into a new, empty database and never over one in use. ` +
      "Did an earlier run of this break off? Then make another new one: nobody has looked whether everything is in this one."
    );
  }
  if (facts.version < manifest.database.version) return `it is PostgreSQL ${facts.version}; the backup was made of ${manifest.database.version}.`;
  if (programs.version < manifest.database.version) return `pg_restore here is version ${programs.version}; the backup needs ${manifest.database.version} or newer.`;
  if (!facts.own || !facts.roles) return "this is not the database's owner. Use the address of the role that owns it (on Neon: the one it was made with).";
  return null;
}

const askingAt = async <T>(at: DatabaseAddress, work: (query: (sql: string) => Promise<unknown>, ask: Ask) => Promise<T>): Promise<T> => {
  const client = clientFor(at);
  await client.connect();
  try {
    return await work(
      (sql) => client.query(sql),
      async <R>(sql: string) => (await client.query(sql)).rows as R[],
    );
  } finally {
    await hangUp(client);
  }
};

/**
 * Answers with what differs afterwards; nothing, when all of it is there. A new
 * line for what comes after `pg_restore`: the first one would have lain idle for
 * as long as that took, which many a network cuts.
 */
export async function restoreDatabase(
  backup: OpenBackup,
  programs: PostgresPrograms,
  owner: DatabaseAddress,
  say: (line: string) => void,
): Promise<{ readonly refusal: string } | { readonly differences: string[] }> {
  const temporary = await mkdtemp(join(tmpdir(), "fortleva-restore-"));
  try {
    const refusal = await askingAt(owner, (_, ask) => refuseDatabase(ask, backup.manifest, programs));
    if (refusal !== null) return { refusal };
    const contents = join(temporary, "contents.list");
    await writeFile(contents, await contentsToRestore(programs, dumpIn(backup)));
    await askingAt(owner, (query) => query(ROLES_SQL));
    say(`bringing the database back: ${sizeInWords(backup.manifest.dump.bytes)}…`);
    await restoreInto(programs, owner, contents, dumpIn(backup));
    return await askingAt(owner, async (query, ask) => {
      await query(AFTER_RESTORE_SQL);
      return { differences: differences(backup.manifest.database, await readDatabase(ask)) };
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** Puts every file into the storage that does not have it yet. */
export async function restoreFiles(backup: OpenBackup, storage: Pick<StorageTransport, "head" | "putObject">): Promise<FilesBrought> {
  let brought = 0;
  let there = 0;
  const unread: string[] = [];
  const refused: string[] = [];
  const said = (key: string, e: unknown): string => `${key}: ${e instanceof Error ? e.message : String(e)}`;
  const absent = new Set(backup.manifest.missing);
  await eachOf(
    backup.manifest.files.filter((file) => !absent.has(file.key)),
    async (file) => {
      try {
        if ((await storage.head(file.key))?.sizeBytes === file.bytes) {
          there += 1;
          return;
        }
        const body = await wholeOf(openExpected(lockedPathOf(backup.folder, file.key), backup.secret, file)).catch((e: unknown) => {
          unread.push(said(file.key, e));
          return null;
        });
        if (body === null) return;
        await storage.putObject(file.key, body, file.contentType);
        brought += 1;
      } catch (e) {
        refused.push(said(file.key, e));
      }
    },
  );
  return { brought, there, unread, refused };
}
