import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { LEFT_OUT, README, aboutSchema, backupName, backupsAmong, differences, manifestSchema, sizeInWords } from "./backup-format";
import { ROLES_SQL } from "./backup-postgres";

/** WHAT A BACKUP IS (C118): its folder's names, what is held against what, and the paper that lies in it. */
describe("a backup's folder", () => {
  it("is named by the operator's own clock, in an order that sorts, with no character Windows refuses", () => {
    const name = backupName(new Date(2027, 0, 31, 9, 5));
    expect(name).toBe("2027-01-31 09.05");
    expect([backupName(new Date(2027, 9, 1, 0, 0)), backupName(new Date(2027, 1, 28, 23, 59))].sort()[0]).toBe("2027-02-28 23.59");
    expect(name).not.toMatch(/[<>:"/\\|?*]/);
  });

  it("the finished ones, oldest first, and the ones that broke off, among everything else that lies there", () => {
    expect(
      backupsAmong(["files", "READ ME FIRST.txt", "2027-02-28 10.00", "2027-01-31 09.05", "2027-03-01 08.00 (unfinished)", "old 2026-01-01 10.00", "notes (unfinished)"]),
    ).toEqual({ finished: ["2027-01-31 09.05", "2027-02-28 10.00"], unfinished: ["2027-03-01 08.00 (unfinished)"] });
  });
});

describe("what came back, held against what went in", () => {
  const made = { rows: { client: 3, invoice: 7 }, rules: ["policy client.tenant_isolation", "row security client: on, forced"] };
  it("is nothing when it is the same", () => {
    expect(differences(made, { rows: { invoice: 7, client: 3 }, rules: [...made.rules].reverse() })).toEqual([]);
  });
  it("names every table that is short, gone or new, and then every rule", () => {
    expect(differences(made, { rows: { client: 2, extra: 0 }, rules: ["row security client: off", made.rules[0]!] })).toEqual([
      "client: 2 rows instead of 3",
      "the table extra is new",
      "the table invoice is missing",
      "missing: row security client: on, forced",
      "new: row security client: off",
    ]);
  });
  it("an extension of the new server's own takes nothing away, and one that is gone does", () => {
    const [before, after] = [["extension pg_trgm"], ["extension neon", "extension pg_trgm"]].map((rules) => ({ ...made, rules }));
    expect(differences(before!, after!)).toEqual([]);
    expect(differences(after!, before!)).toEqual(["missing: extension neon"]);
  });
});

describe("its papers", () => {
  it("a manifest and an about are read back only when they are what this version writes", () => {
    const about = { format: 1, lockedFor: "age1pq1abc", begunAt: "2027-01-31T08:05:00.000Z" };
    expect(aboutSchema.parse(about)).toEqual(about);
    for (const bad of [{ ...about, format: 2 }, { ...about, lockedFor: "AGE-SECRET-KEY-PQ-1X" }, { ...about, begunAt: "yesterday" }, {}]) {
      expect(aboutSchema.safeParse(bad).success).toBe(false);
    }
    expect(manifestSchema.safeParse({ format: 1 }).success).toBe(false);
  });

  it("the page that lies in the folder names the two roles as the database's own rules want them, and what is left out is who is signed in", () => {
    for (const role of ["app_runtime", "app_platform"]) {
      expect(README).toContain(`CREATE ROLE ${role} LOGIN`);
      expect(ROLES_SQL).toContain(`CREATE ROLE ${role} LOGIN`);
    }
    expect(README).toContain("CREATE ROLE app_platform LOGIN BYPASSRLS");
    const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
    const mapped = [...schema.matchAll(/@@map\("([a-z_]+)"\)/g)].map((m) => m[1]!);
    for (const table of LEFT_OUT) expect(mapped).toContain(table);
    expect(mapped.filter((t) => /(?:^|_)(?:session|verification)$/.test(t)).sort()).toEqual([...LEFT_OUT].sort());
  });

  it("the page sends a helper to GitHub for the program first: the copy beside it could be a stranger's by then, and it asks for the key", () => {
    expect(README.indexOf("https://github.com/azcheema/fortleva")).toBeLessThan(README.indexOf("git clone fortleva-code.bundle"));
    expect(README).toMatch(/only if the disk was never in the hands of\na stranger/);
  });

  it("the page says nothing that helps a thief: no address, no name of a server", () => {
    expect(README).not.toMatch(/neon\.tech|r2\.cloudflarestorage|vercel|@/i);
  });
});

describe("a size", () => {
  it("is said as somebody reads it", () => {
    expect([0, 1023, 1024, 10_240, 5_242_880, 3 * 1024 ** 3, 5 * 1024 ** 5].map(sizeInWords)).toEqual([
      "0 bytes",
      "1023 bytes",
      "1.0 KB",
      "10 KB",
      "5.0 MB",
      "3.0 GB",
      "5120 TB",
    ]);
  });
});
