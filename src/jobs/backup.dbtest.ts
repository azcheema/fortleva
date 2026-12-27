import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isLoopback } from "@/config/loopback";
import { setupTenant } from "@/members/dbtest-fixture";

import { copyCode } from "./backup-code";
import { ABOUT_FILE, CODE_FILE, DUMP_FILE, MANIFEST_FILE, SEAL_FILE, UNFINISHED, backupsAmong, differences } from "./backup-format";
import { lockedPathOf } from "./backup-files";
import { lockInto, newBackupKey, type BackupKey } from "./backup-lock";
import { findPrograms, readDatabase } from "./backup-postgres";
import { addressOf } from "./database-address";
import { beginFolder, makeBackup, type BackupMade } from "./make-backup";
import { openBackup, restoreDatabase, restoreFiles, tryBackup, type OpenBackup } from "./restore-backup";

/**
 * A BACKUP, ALL THE WAY ROUND (C118): made of the database this suite runs on,
 * tried, brought back into a new and empty one beside it, and held against what it
 * was made of. And what an operator can meet: another key, a damaged disk, a file
 * the storage does not have, a run that breaks off.
 *
 * ONLY ON A DATABASE OF THIS COMPUTER'S OWN, since it copies everything there is
 * and makes a second one: CI's container, or a developer's local PostgreSQL. On a
 * shared database it does not run. It needs PostgreSQL's own programs in the
 * server's version (`PG_PROGRAMS` names their folder), and in CI a run without them
 * is a failure and no skip.
 */
const url = process.env["DIRECT_URL"] ?? "";
const owner = addressOf(url);
const ownServer = owner !== null && isLoopback(owner.host);
const programs = findPrograms(process.env["PG_PROGRAMS"]);
const canRun = ownServer && programs !== null && programs.version >= 18;

const run = randomUUID().slice(0, 8);
const second = `backup_${run}`;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A storage of its own: what is in it is what this test put there. */
const stored = new Map<string, Uint8Array>();
const types = new Map<string, string>();
let asked = 0;
const storage = {
  getObject: async (key: string) => {
    asked += 1;
    return stored.get(key) ?? null;
  },
};

let t: Awaited<ReturnType<typeof setupTenant>>;
let folder: string;
let key: BackupKey;
let made: BackupMade;
let backup: OpenBackup;
const files: Record<"plain" | "empty" | "lost" | "changed" | "pending", string> = { plain: "", empty: "", lost: "", changed: "", pending: "" };

const make = (over: Partial<Parameters<typeof makeBackup>[0]> = {}) =>
  makeBackup({
    folder,
    key,
    programs: programs!,
    database: addressOf(process.env["PLATFORM_DATABASE_URL"])!,
    storage,
    code: { commit: null, copy: async (to) => writeFile(to, "the program").then(() => true) },
    say: () => {},
    ...over,
  });

async function inDatabase<T>(name: string, user: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ host: owner!.host, port: owner!.port, user, password: user === owner!.user ? owner!.password : undefined, database: name });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

it("in CI it runs: the programs are there", () => {
  if (process.env["CI"] && ownServer) expect(canRun).toBe(true);
});

describe.runIf(canRun)("a backup", () => {
  beforeAll(async () => {
    t = await setupTenant("backup");
    await t.platform.client.create({ data: { id: randomUUID(), tenantId: t.tenantId, name: "Ångström & Söner" } });
    await t.platform.session.create({ data: { userId: t.seats.owner.userId, token: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) } });
    const bytes: Record<keyof typeof files, Uint8Array> = {
      plain: Buffer.from(`a contract ${run}`.repeat(9000)),
      empty: new Uint8Array(),
      lost: Buffer.from("was uploaded once"),
      changed: Buffer.from("what was uploaded"),
      pending: Buffer.from("never finished"),
    };
    for (const name of Object.keys(files) as (keyof typeof files)[]) {
      files[name] = `${t.tenantId}/${randomUUID()}`;
      await t.platform.fileObject.create({
        data: {
          tenantId: t.tenantId,
          r2Key: files[name],
          sha256: sha(bytes[name]),
          sizeBytes: BigInt(bytes[name].byteLength),
          contentType: name === "plain" ? "application/pdf" : "text/plain",
          status: name === "pending" ? "PENDING" : "COMMITTED",
        },
      });
      if (name !== "lost") stored.set(files[name], name === "changed" ? Buffer.from("something else now") : bytes[name]);
    }
    folder = await mkdtemp(join(tmpdir(), "fortleva-backup-"));
    key = await newBackupKey();
    await beginFolder(folder, key.lockedFor);
    made = await make();
    const opened = await openBackup(folder, `${key.secret}\r\n`);
    if (typeof opened === "string") throw new Error(opened);
    backup = opened;
  }, 240_000);

  afterAll(async () => {
    await inDatabase("postgres", owner!.user, (c) => c.query(`DROP DATABASE IF EXISTS ${second} WITH (FORCE)`));
    await rm(folder, { recursive: true, force: true });
    await t.platform.fileObject.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.session.deleteMany({ where: { userId: t.seats.owner.userId } });
    await t.platform.client.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
      await tx.auditEvent.deleteMany({ where: { tenantId: null, action: "platform.backup_made" } });
      await tx.auditEvent.deleteMany({ where: { action: "platform.system_job", metadata: { path: ["job"], equals: "make-backup" } } });
    });
    await t.cleanup();
  }, 120_000);

  it("holds every row but the sign-ins, every file that is what was uploaded, and says which are not", async () => {
    const { rows, rules } = backup.manifest.database;
    expect(rows["client"]).toBeGreaterThan(0);
    expect(rows["session"]).toBe(0);
    expect(rules.length).toBeGreaterThan(1000);
    const ours = backup.manifest.files.filter((f) => f.key.startsWith(t.tenantId)).map((f) => f.key);
    expect(ours.sort()).toEqual([files.plain, files.empty, files.lost, files.changed].sort());
    expect(backup.manifest.missing.filter((k) => k.startsWith(t.tenantId)).sort()).toEqual([files.lost, files.changed].sort());
    expect(made.fetched.files).toBe(2);
    expect(made.writtenDown).toBe(true);
    expect(made.codeCopied).toBe(true);
    expect(await readFile(join(folder, CODE_FILE), "utf8")).toBe("the program");
    expect(backup.name).toBe(made.name);
  });

  it("shows nothing of what is in it to whoever finds the disk", async () => {
    const walk = async (dir: string): Promise<string[]> =>
      (await Promise.all((await readdir(dir, { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])))).flat();
    const all = await walk(folder);
    expect(all.length).toBeGreaterThan(4);
    for (const path of all) {
      const text = (await readFile(path)).toString("latin1");
      expect(text, path).not.toContain(run);
      expect(text, path).not.toContain("AGE-SECRET-KEY-PQ-1Q");
      if (path.endsWith(".age")) expect(text.startsWith("age-encryption.org/v1"), path).toBe(true);
    }
  });

  it("opens with its own key and says why it does not with another", async () => {
    expect(await openBackup(folder, (await newBackupKey()).secret)).toMatch(/not the key of this folder/);
    expect(await openBackup(folder, "hunter2")).toMatch(/not a backup key/);
    expect(await openBackup(folder, key.secret, "2020-01-01 00.00")).toMatch(/no finished backup "2020-01-01 00\.00"/);
    expect(await openBackup(tmpdir(), key.secret)).toMatch(/not a backup of Fortleva's/);
  });

  it("is named by the database's clock, whatever this computer's says", async () => {
    const [clock] = await t.platform.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const age = clock!.now.getTime() - new Date(backup.manifest.madeAt).getTime();
    expect(age).toBeGreaterThan(0);
    expect(age).toBeLessThan(300_000);
  });

  it("whoever had the disk for an hour can neither have the next one locked for themselves, nor pass one of their own off as ours", async () => {
    const stranger = await newBackupKey();
    const aboutPath = join(folder, ABOUT_FILE);
    const about = await readFile(aboutPath, "utf8");
    try {
      await writeFile(aboutPath, about.replace(key.lockedFor, stranger.lockedFor));
      await expect(make()).rejects.toThrow(/locked for another key/);
      expect(await openBackup(folder, key.secret)).toMatch(/somebody has changed the folder/);
    } finally {
      await writeFile(aboutPath, about);
    }

    // Everything but the seal can be made with what lies on the disk: here our own list, locked anew.
    const [sealPath, listPath] = [join(folder, backup.name, SEAL_FILE), join(folder, backup.name, MANIFEST_FILE)];
    const [seal, list] = [await readFile(sealPath), await readFile(listPath)];
    const with_ = async (change: () => Promise<unknown>) => {
      await change();
      const answer = await openBackup(folder, key.secret);
      await writeFile(sealPath, seal);
      await writeFile(listPath, list);
      return answer;
    };
    const theirs = async function* () {
      yield Buffer.from(JSON.stringify({ ...backup.manifest, files: [] }));
    };
    expect(await with_(() => rm(sealPath))).toMatch(/does not carry the seal/);
    expect(await with_(() => writeFile(sealPath, "0".repeat(64)))).toMatch(/does not carry the seal/);
    expect(await with_(() => rm(listPath).then(() => lockInto(listPath, key.lockedFor, theirs())))).toMatch(/does not carry the seal/);
    expect(await with_(() => writeFile(listPath, list.subarray(0, list.length - 40)))).toMatch(/cannot be opened .*the disk is bad/);
    expect(await openBackup(folder, key.secret)).toMatchObject({ name: backup.name });
  });

  it("can be tried, and a disk that has gone bad is found out", async () => {
    expect(await tryBackup(backup, programs!)).toEqual([]);

    const dump = join(folder, backup.name, DUMP_FILE);
    const whole = await readFile(dump);
    const changed = Buffer.from(whole);
    const at = Math.floor(changed.length / 2);
    changed[at] = changed[at]! ^ 1;
    const plain = lockedPathOf(folder, files.plain);
    const wholePlain = await readFile(plain);
    try {
      await writeFile(dump, changed);
      await writeFile(plain, wholePlain.subarray(0, wholePlain.length - 100));
      const wrong = await tryBackup(backup, programs!);
      expect(wrong).toHaveLength(2);
      expect(wrong[0]).toMatch(/^the database's part cannot be read/);
      expect(wrong[1]).toBe(`the file ${files.plain}: it has another size`);
      await rm(plain);
      expect((await tryBackup(backup, programs!))[1]).toBe(`the file ${files.plain}: it is not there`);
    } finally {
      await writeFile(dump, whole);
      await writeFile(plain, wholePlain);
    }
    expect(await tryBackup(backup, programs!)).toEqual([]);
  });

  it("comes back into an empty database, whole, with the rules that keep one company's data from another's", async () => {
    await inDatabase("postgres", owner!.user, (c) => c.query(`CREATE DATABASE ${second} TEMPLATE template0`));
    const target = { ...owner!, database: second };
    expect(await restoreDatabase(backup, programs!, target, () => {})).toEqual({ differences: [] });

    await inDatabase(second, "app_runtime", async (client) => {
      expect((await client.query("SHOW timezone")).rows[0]).toEqual({ TimeZone: "UTC" });
      // Nobody named: nothing. Its own workspace: its client, the letters whole.
      expect((await client.query("SELECT name FROM client")).rows).toEqual([]);
      await client.query("SELECT set_config('app.tenant_id', $1, false), set_config('app.principal', 'system', false)", [t.tenantId]);
      expect((await client.query("SELECT name FROM client")).rows).toEqual([{ name: "Ångström & Söner" }]);
      await client.query("SELECT set_config('app.tenant_id', $1, false)", [randomUUID()]);
      expect((await client.query("SELECT name FROM client")).rows).toEqual([]);
    });

    // And over one that is in use, never.
    expect(await restoreDatabase(backup, programs!, target, () => {})).toMatchObject({ refusal: expect.stringMatching(/not empty/) });
  }, 180_000);

  it("knows each rule that is not what it was, by its name", async () => {
    const changed = await inDatabase(second, owner!.user, async (client) => {
      await client.query("BEGIN");
      for (const sql of [
        "ALTER TABLE client NO FORCE ROW LEVEL SECURITY",
        "ALTER TABLE invoice DISABLE ROW LEVEL SECURITY",
        "DROP POLICY portal_gate ON project",
        "ALTER TABLE invoice_series DISABLE TRIGGER invoice_series_guard",
        "GRANT DELETE ON audit_event TO app_runtime",
      ]) {
        await client.query(sql);
      }
      const now = await readDatabase(async <R>(sql: string) => (await client.query(sql)).rows as R[]);
      await client.query("ROLLBACK");
      return differences(backup.manifest.database, now);
    });
    // What was is missing, and what is instead is new.
    expect(changed.filter((line) => line.startsWith("missing: ")).map((line) => line.replace(/^missing: ([^:]+):.*$/, "$1")).sort()).toEqual([
      "grant on audit_event to app_runtime",
      "policy project.portal_gate",
      "row security client",
      "row security invoice",
      "trigger invoice_series.invoice_series_guard",
    ]);
    expect(changed).toContain("new: row security client: on");
    expect(changed).toContain("new: row security invoice: off, forced");
    expect(changed).toHaveLength(9);
  }, 60_000);

  it("notices when something did not come back", async () => {
    const lossy = { ...backup, manifest: { ...backup.manifest, database: { ...backup.manifest.database, rows: { ...backup.manifest.database.rows, client: 7_777_777 } } } };
    const third = `${second}_b`;
    await inDatabase("postgres", owner!.user, (c) => c.query(`CREATE DATABASE ${third} TEMPLATE template0`));
    try {
      const outcome = await restoreDatabase(lossy, programs!, { ...owner!, database: third }, () => {});
      expect(outcome).toEqual({ differences: [expect.stringMatching(/^client: \d+ rows instead of 7777777$/)] });
    } finally {
      await inDatabase("postgres", owner!.user, (c) => c.query(`DROP DATABASE ${third} WITH (FORCE)`));
    }
  }, 180_000);

  it("puts the files into a storage that does not have them, once", async () => {
    const other = new Map<string, Uint8Array>();
    const target = {
      head: async (k: string) => (other.has(k) ? { sizeBytes: other.get(k)!.byteLength } : null),
      putObject: async (k: string, body: Uint8Array, type: string) => {
        other.set(k, body);
        types.set(k, type);
      },
    };
    const first = await restoreFiles(backup, target);
    expect(first).toEqual({ brought: 2, there: 0, unread: [], refused: [] });
    expect(sha(other.get(files.plain)!)).toBe(sha(stored.get(files.plain)!));
    expect(types.get(files.plain)).toBe("application/pdf");
    expect(await restoreFiles(backup, target)).toEqual({ brought: 0, there: 2, unread: [], refused: [] });
  });

  it("and says of each that did not come back whether the disk or the storage is to blame", async () => {
    const full = { head: async () => null, putObject: async () => Promise.reject(new Error("AccessDenied")) };
    const path = lockedPathOf(folder, files.plain);
    const whole = await readFile(path);
    await writeFile(path, whole.subarray(0, whole.length - 100));
    try {
      expect(await restoreFiles(backup, full)).toEqual({
        brought: 0,
        there: 0,
        unread: [expect.stringContaining(`${files.plain}: `)],
        refused: [`${files.empty}: AccessDenied`],
      });
    } finally {
      await writeFile(path, whole);
    }
    // Nor did a storage that does not even say what it has.
    const away = { head: async () => Promise.reject(new Error("the storage is away")), putObject: async () => undefined };
    const none = await restoreFiles(backup, away);
    expect(none).toMatchObject({ brought: 0, there: 0, unread: [] });
    expect([...none.refused].sort()).toEqual([files.empty, files.plain].map((k) => `${k}: the storage is away`).sort());
  });

  it("the next one fetches only what is new, and one that breaks off leaves nothing that looks finished", async () => {
    const later = new Date(Date.now() + 60_000);
    asked = 0;
    const next = await make({ now: later });
    // Again only the two it never got as they were uploaded.
    expect(next.fetched.files).toBe(0);
    expect(asked).toBe(2 + backup.manifest.missing.filter((k) => !k.startsWith(t.tenantId)).length);

    // No git, or no program there: the data is a backup all the same.
    const without = await make({ now: new Date(later.getTime() + 120_000), code: { commit: null, copy: () => copyCode(join(folder, "no such folder", CODE_FILE)) } });
    expect(without.codeCopied).toBe(false);

    stored.set(files.lost, Buffer.from("was uploaded once"));
    const breaks = { getObject: async () => Promise.reject(new Error("the storage is away")) };
    await expect(make({ now: new Date(later.getTime() + 60_000), storage: breaks })).rejects.toThrow("the storage is away");
    const { finished, unfinished } = backupsAmong(await readdir(folder));
    expect(finished).toEqual([backup.name, next.name, without.name].sort());
    expect(unfinished).toEqual([]);
    expect((await readdir(folder)).some((n) => n.endsWith(UNFINISHED))).toBe(false);

    await expect(make({ now: later })).rejects.toThrow(/already/);
  });

  it("a second folder begun in the same place is refused", async () => {
    await expect(beginFolder(folder, key.lockedFor)).rejects.toThrow(/EEXIST/);
  });
});
