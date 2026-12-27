import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { recordPlatformEvent, withPlatform } from "@/db";
import type { StorageTransport } from "@/storage/transport";

import { eachOf, lockedPathOf, readAbout, renamed, sizeOf } from "./backup-files";
import {
  ABOUT_FILE,
  BACKUP_FORMAT,
  CODE_FILE,
  DIFFERS,
  DUMP_FILE,
  LEFT_OUT,
  MANIFEST_FILE,
  README,
  README_FILE,
  SEAL_FILE,
  UNFINISHED,
  backupName,
  manifestSchema,
  type About,
  type Manifest,
  type StoredFile,
} from "./backup-format";
import { lockInto, lockedSizeOf, sealOf, type BackupKey } from "./backup-lock";
import { dumpOf, readDatabase, type PostgresPrograms } from "./backup-postgres";
import type { DatabaseAddress } from "./database-address";

/**
 * MAKES A BACKUP (`./backup-format` says what one is; RUNBOOK §4): the whole
 * database as it was at one moment, and every stored file the folder does not
 * have yet. Run by the operator through `scripts/make-backup.ts`, on a computer
 * of theirs, by nothing in the product (`src/db/import-boundary.test.ts`): it
 * takes out what every workspace has.
 *
 * IT ONLY READS, in Fortleva and in its storage, and in the folder it only adds.
 * Everything gets its name once it is whole; a file that is whole already is left
 * alone, and nothing is deleted there but what this run itself left half done. The
 * one thing written anew each time is the program (`./backup-code`).
 *
 * THE DATABASE FIRST, THE FILES AFTER. What was uploaded in between is a file
 * too many, which harms nobody; the other way round it would be one too few.
 *
 * THE COUNTS ARE OF THE DUMP'S OWN MOMENT. One transaction counts, lists the
 * files and stays open while `pg_dump` reads what that transaction sees (an
 * exported snapshot), so that a backup brought back can be held against them to
 * the row.
 *
 * WITH THE KEY IN HAND, both halves. What the folder says it is locked for lies
 * open on a disk: whoever had it for an hour could have put their own there, and
 * read every backup after that. So the key is held against it first, and the
 * finished backup is sealed with it.
 */
const HOUR_MS = 60 * 60_000;
/** How often somebody who waits hears how far it is. */
const SAY_EVERY_MS = 10_000;

export type BackupRequest = {
  /** An existing folder that is ours (`beginFolder`); the backup becomes one inside it. */
  readonly folder: string;
  readonly key: BackupKey;
  readonly programs: PostgresPrograms;
  /** Where `pg_dump` goes: the platform role's address, which may read every table. */
  readonly database: DatabaseAddress;
  readonly storage: Pick<StorageTransport, "getObject">;
  /** The program that is running: which version, and how to put it beside the data. */
  readonly code: { readonly commit: string | null; readonly copy: (to: string) => Promise<boolean> };
  /** A test's own time; the database's otherwise. */
  readonly now?: Date;
  readonly say: (line: string) => void;
};

export type BackupMade = {
  readonly name: string;
  readonly manifest: Manifest;
  /** What this run brought; the rest of the files was there. */
  readonly fetched: { readonly files: number; readonly bytes: number };
  readonly codeCopied: boolean;
  /** Whether Fortleva knows of it: the hourly run reminds of a backup that is overdue. */
  readonly writtenDown: boolean;
};

export class BackupExists extends Error {
  override name = "BackupExists";
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

/** Makes an empty folder one for backups, locked for one key from its first day to its last. */
export async function beginFolder(folder: string, lockedFor: string, now = new Date()): Promise<void> {
  const about: About = { format: BACKUP_FORMAT, lockedFor, begunAt: now.toISOString() };
  await writeFile(join(folder, README_FILE), README.replaceAll("\n", "\r\n"), { flag: "wx" }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EEXIST") throw e;
  });
  await writeFile(join(folder, ABOUT_FILE), `${JSON.stringify(about, null, 2)}\n`, { flag: "wx" });
}

/** A computer's own clock can be wrong, and the newest backup is the one that is brought back. */
const databaseTime = (): Promise<Date> =>
  withPlatform({ type: "system", job: "make-backup" }, "what time it is, for a backup's name", async (tx) => {
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    if (!clock) throw new Error("the database did not say what time it is");
    return clock.now;
  });

export async function makeBackup(request: BackupRequest): Promise<BackupMade> {
  const { folder, key } = request;
  if ((await readAbout(folder))?.lockedFor !== key.lockedFor) throw new Error("this folder is locked for another key");
  const now = request.now ?? (await databaseTime());
  const name = backupName(now);
  const making = join(folder, `${name}${UNFINISHED}`);
  if (existsSync(join(folder, name)) || existsSync(making)) {
    throw new BackupExists(`there is a backup of ${name} already, or the rest of one. Wait a minute and run it again.`);
  }
  await mkdir(making);
  try {
    return await makeIn(making, name, now, request);
  } catch (e) {
    // The files that did arrive are whole, and the next run finds them there.
    await rm(making, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

async function makeIn(making: string, name: string, now: Date, request: BackupRequest): Promise<BackupMade> {
  const { folder, programs, database, storage, say } = request;
  const { lockedFor, secret } = request.key;
  const read = await withPlatform(
    { type: "system", job: "make-backup" },
    "a backup of everything, made by the operator to a disk of their own",
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
      // It waits here for as long as the dump takes, which a server may take for forgotten.
      await tx.$executeRaw`SET LOCAL idle_in_transaction_session_timeout = 0`;
      const [snapshot] = await tx.$queryRaw<{ id: string }[]>`SELECT pg_export_snapshot() AS id`;
      const facts = await readDatabase((sql) => tx.$queryRawUnsafe(sql));
      const files = await tx.fileObject.findMany({
        where: { status: "COMMITTED" },
        select: { r2Key: true, sizeBytes: true, sha256: true, contentType: true },
        orderBy: { r2Key: "asc" },
      });
      const dump = await lockInto(join(making, DUMP_FILE), lockedFor, dumpOf(programs, database, snapshot!.id));
      return {
        dump,
        database: { ...facts, rows: { ...facts.rows, ...Object.fromEntries(LEFT_OUT.map((table) => [table, 0])) } },
        files: files.map((f): StoredFile => ({ key: f.r2Key, bytes: Number(f.sizeBytes), sha256: f.sha256.toLowerCase(), contentType: f.contentType })),
      };
    },
    { readOnly: true, timeoutMs: HOUR_MS },
  );
  const rows = Object.values(read.database.rows).reduce((sum, n) => sum + n, 0);
  say("the database is copied; now the files");

  const lockedSize = await lockedSizeOf(lockedFor);
  const missing: string[] = [];
  const fetched = { files: 0, bytes: 0 };
  let seen = 0;
  let said = Date.now();
  await eachOf(read.files, async (file) => {
    seen += 1;
    if (Date.now() - said > SAY_EVERY_MS) {
      said = Date.now();
      say(`files: ${seen} of ${read.files.length}`);
    }
    const path = lockedPathOf(folder, file.key);
    if ((await sizeOf(path)) === lockedSize(file.bytes)) return;
    const body = await storage.getObject(file.key);
    if (body === null) {
      missing.push(file.key);
      return;
    }
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part`;
    await rm(part, { force: true });
    const measured = await lockInto(part, lockedFor, once(body));
    if (measured.bytes !== file.bytes || measured.sha256 !== file.sha256) {
      // Not what was uploaded: kept, since it is all there is, and never under the name of the real one.
      await renamed(part, `${path}${DIFFERS}`);
      missing.push(file.key);
      return;
    }
    await renamed(part, path);
    fetched.files += 1;
    fetched.bytes += file.bytes;
  });

  // Held against what will be asked of it on the day it is needed: refused now, and not then.
  const manifest: Manifest = manifestSchema.parse({
    format: BACKUP_FORMAT,
    madeAt: now.toISOString(),
    commit: request.code.commit,
    database: read.database,
    dump: read.dump,
    files: read.files,
    missing: missing.sort(),
  });
  const written = Buffer.from(JSON.stringify(manifest));
  await lockInto(join(making, MANIFEST_FILE), lockedFor, once(written));
  await writeFile(join(making, SEAL_FILE), `${sealOf(secret, name, written)}\n`, { flag: "wx", flush: true });
  await renamed(making, join(folder, name));
  // The data is whole by now, whatever becomes of these two.
  const codeCopied = await request.code.copy(join(folder, CODE_FILE)).catch(() => false);
  const writtenDown = await recordPlatformEvent({
    action: "platform.backup_made",
    metadata: { rows, files: read.files.length, missing: missing.length, bytes: read.dump.bytes },
  }).then(
    () => true,
    () => false,
  );
  return { name, manifest, fetched, codeCopied, writtenDown };
}
