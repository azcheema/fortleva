import { describe, expect, it } from "vitest";

import type { Manifest } from "./backup-format";
import {
  AFTER_BRINGING_BACK,
  NEW_KEY,
  backupInWords,
  filesNotBack,
  forOtherPrograms,
  missingInWords,
  parseMakeBackupArgs,
  parseRestoreBackupArgs,
  refuseStorage,
  someOf,
} from "./backup-policy";
import { ownerTarget } from "./operator-cli";

/** WHAT THE OPERATOR TYPES AND IS TOLD (C118), when a backup is made and when one is brought back. */
describe("make-backup's command line", () => {
  it("wants the folder, takes the programs' place, and refuses everything else", () => {
    expect(parseMakeBackupArgs(["--to", "E:\\Fortleva"])).toEqual({ kind: "run", to: "E:\\Fortleva", postgres: undefined });
    expect(parseMakeBackupArgs(["--to=E:\\Min disk\\Fortleva", "--postgres", "C:\\pg\\bin"])).toEqual({
      kind: "run",
      to: "E:\\Min disk\\Fortleva",
      postgres: "C:\\pg\\bin",
    });
    expect(parseMakeBackupArgs([])).toEqual({ kind: "help" });
    expect(parseMakeBackupArgs(["--postgres", "C:\\pg\\bin"])).toMatchObject({ kind: "error", message: expect.stringMatching(/--to is required/) });
    // A folder with a space and no quotes arrives in two pieces: said, and not half taken.
    expect(parseMakeBackupArgs(["--to", "E:\\Min", "disk"])).toMatchObject({ kind: "error" });
    // The key is asked for, never typed after the command.
    const key = "AGE-SECRET-KEY-PQ-1ABC";
    expect(JSON.stringify(parseMakeBackupArgs(["--to", "E:\\F", "--secret", key]))).not.toContain(key);
    expect(JSON.stringify(parseMakeBackupArgs(["--to", "E:\\F", key]))).not.toContain(key);
  });
});

describe("restore-backup's command line", () => {
  const run = (...argv: string[]) => parseRestoreBackupArgs(["--from", "E:\\Fortleva", ...argv]);
  it("brings back both parts of the newest one, unless told otherwise", () => {
    expect(run()).toEqual({ kind: "run", from: "E:\\Fortleva", backup: undefined, check: false, only: null, postgres: undefined, yes: false });
    expect(run("--backup", " 2027-01-31 09.05 ", "--only", "files", "--yes")).toMatchObject({ backup: "2027-01-31 09.05", only: "files", yes: true });
    expect(run("--check")).toMatchObject({ kind: "run", check: true });
  });
  it("refuses a part there is not, and a try that would also bring back", () => {
    expect(run("--only", "invoices")).toMatchObject({ kind: "error", message: expect.stringMatching(/database or files/) });
    expect(run("--check", "--only", "files")).toMatchObject({ kind: "error" });
    expect(run("--check", "--yes")).toMatchObject({ kind: "error" });
    expect(parseRestoreBackupArgs(["--check"])).toMatchObject({ kind: "error", message: expect.stringMatching(/--from is required/) });
  });
});

describe("what another program sees of the window", () => {
  it("is all of it but Fortleva's own addresses, whatever is called a secret, and PostgreSQL's settings", () => {
    const kept = { Path: "C:\\Windows", USERPROFILE: "C:\\Users\\x", PROGRAMFILES: "C:\\Program Files", GIT_DIR: "g", PG: "p", KEYBOARD: "sv", APP_URL: "u" };
    const addresses = ["DATABASE_URL", "PLATFORM_DATABASE_URL", "DIRECT_URL", "R2_BUCKET", "R2_ACCOUNT_ID"];
    const secrets = ["R2_SECRET_ACCESS_KEY", "FIELD_ENCRYPTION_KEY", "FIELD_ENCRYPTION_KEY_PREVIOUS", "BETTER_AUTH_SECRET", "CRON_SECRET", "JOBS_RUN_TOKEN", "Some_Password"];
    const own = Object.fromEntries([...addresses, ...secrets, "PGPASSWORD", "PGOPTIONS", "pgservice"].map((name) => [name, "s3cret"]));
    expect(forOtherPrograms({ ...kept, ...own } as unknown as NodeJS.ProcessEnv)).toEqual(kept);
  });
});

describe("what the window has to say", () => {
  const all = { R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_BUCKET: "d" };
  it("where the files are: all four settings, and which is missing", () => {
    expect(refuseStorage(all)).toBeNull();
    expect(refuseStorage({ ...all, R2_BUCKET: "" })).toMatch(/R2_BUCKET is not set/);
    expect(refuseStorage({})).toMatch(/R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET are not set/);
  });
  it("which database is filled: its owner's address, never with the password in the answer", () => {
    expect(ownerTarget({ DIRECT_URL: "postgresql://neondb_owner:s3cret@ep-new.eu-central-1.aws.neon.tech/neondb" })).toEqual({
      ok: true,
      name: "ep-new.eu-central-1.aws.neon.tech/neondb",
    });
    expect(ownerTarget({})).toMatchObject({ ok: false, message: expect.stringMatching(/DIRECT_URL is not set/) });
    expect(ownerTarget({ DIRECT_URL: "postgresql://ep-new.eu-central-1.aws.neon.tech/neondb" })).toMatchObject({ ok: false, message: expect.stringContaining("as whom to sign in") });
    const quoted = ownerTarget({ DIRECT_URL: "'postgresql://neondb_owner:s3cret@h/neondb'" });
    expect(quoted).toMatchObject({ ok: false });
    expect(JSON.stringify(quoted)).not.toContain("s3cret");
  });
});

describe("what is said", () => {
  const file = (key: string, bytes: number) => ({ key, bytes, sha256: "0".repeat(64), contentType: "text/plain" });
  const manifest = {
    database: { version: 18, lastMigration: "", rows: { client: 1200, invoice: 34 }, rules: [] },
    files: [file("a/1", 1000), file("a/2", 3_000_000), file("a/3", 24)],
    missing: ["a/3"],
  } as unknown as Manifest;
  it("a backup in one line: what is in it, without what is missing", () => {
    expect(backupInWords(manifest)).toBe("2 tables, 1 234 rows, 2 files (2.9 MB)");
    expect(backupInWords({ ...manifest, files: [], missing: [], database: { ...manifest.database, rows: { client: 1 } } })).toBe("1 table, 1 row, 0 files (0 bytes)");
  });
  it("the files it could not get, and when that is every one of them, that the window may name another storage", () => {
    expect(missingInWords({ ...manifest, missing: [] })).toEqual([]);
    expect(missingInWords(manifest)).toEqual(["  NOT in the storage as it was uploaded: a/3"]);
    const all = missingInWords({ ...manifest, missing: ["a/1", "a/2", "a/3"] });
    expect(all).toHaveLength(5);
    expect(all.join("\n")).toMatch(/EVERY stored file\. Does R2_BUCKET/);
  });
  it("which files did not come back, and whether that is this disk's doing, the storage's, or the window's", () => {
    const all = { brought: 3, there: 2, unread: [], refused: [] };
    expect(filesNotBack(all)).toBeNull();
    const some = filesNotBack({ ...all, refused: ["a: AccessDenied"] });
    expect(some).toMatch(/not back\. Run it again with --only files: it goes on from there\.$/);
    expect(filesNotBack({ ...all, unread: ["a: ENOENT"] })).toMatch(/a second time either is damaged on it/);
    // The storage took not one of those it lacks: that is the window's doing, however many it had already.
    for (const there of [0, 500]) {
      expect(filesNotBack({ ...all, brought: 0, there, refused: ["a: AccessDenied"] })).toMatch(
        /took none of the files it lacks\. If it took others a moment ago, .* NOT TAKEN; if it never took one, look at the four R2_ settings .* Then run it again with --only files\.$/,
      );
    }
    // And what the disk could not give is the disk's, whatever the storage did with the rest.
    expect(filesNotBack({ ...all, brought: 0, unread: ["b: ENOENT"], refused: ["a: AccessDenied"] })).toMatch(/R2_ settings .* a second time either is damaged on it/);
    expect(filesNotBack({ ...all, brought: 0, unread: ["b: ENOENT"] })).not.toMatch(/R2_/);
  });
  it("a trial goes the same way as the real thing, and ends before anything of it reaches Vercel", () => {
    const said = AFTER_BRINGING_BACK.join("\n");
    expect(said).toMatch(/TRIAL\? Then that was all: nothing of it goes into Vercel/);
    // The list after-restore prints is for the person's hands, so nothing is typed after it.
    expect(said.match(/\w[\w-]*(?=\.m?[jt]s\b)/g)).toEqual(["set-role-passwords", "check-keys", "after-restore"]);
    expect(said.indexOf("after-restore.ts")).toBeLessThan(said.indexOf("TRIAL"));
    expect(said.indexOf("TRIAL")).toBeLessThan(said.indexOf("Redeploy"));
  });
  it("a long list is cut, and says by how much", () => {
    expect(someOf(["a", "b"])).toEqual(["a", "b"]);
    expect(someOf(["a", "b", "c", "d"], 2)).toEqual(["a", "b", "… and 2 more"]);
  });
  it("a new key is said to be the only one, and to be shown once", () => {
    expect(NEW_KEY.before.join(" ")).toMatch(/without it nobody can, you included.*only this once/);
  });
});
