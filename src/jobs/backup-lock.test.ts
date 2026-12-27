import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  isSealedBy,
  keyOf,
  lockInto,
  lockedSizeOf,
  newBackupKey,
  openExpected,
  openLocked,
  publicHalfOf,
  sealOf,
  wholeOf,
  type BackupKey,
} from "./backup-lock";

/**
 * LOCKED FILES (C118), with the real library: what goes in comes out, and nothing
 * else does. A size is part of the promise too: by it the next backup knows that a
 * file on the disk is whole, without opening it.
 */
let folder: string;
let key: BackupKey;
let n = 0;
const place = () => join(folder, `${(n += 1)}.age`);
async function* pieces(bytes: Uint8Array, size = 7000): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}
const locked = async (bytes: Uint8Array) => {
  const path = place();
  return { path, measured: await lockInto(path, key.lockedFor, pieces(bytes)) };
};
const some = (length: number) => Buffer.from(Array.from({ length }, (_, i) => (i * 31 + (i >> 8)) % 256));

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "fortleva-lock-"));
  key = await newBackupKey();
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe("a locked file", () => {
  it("gives back what went in, and is as large as it was said to be", async () => {
    const sizeOf = await lockedSizeOf(key.lockedFor);
    for (const length of [0, 1, 65_535, 65_536, 65_537, 131_072, 200_000]) {
      const bytes = some(length);
      const { path, measured } = await locked(bytes);
      expect(measured.bytes, `${length}`).toBe(length);
      expect((await stat(path)).size, `${length}`).toBe(sizeOf(length));
      expect((await wholeOf(openExpected(path, key.secret, measured))).equals(bytes), `${length}`).toBe(true);
    }
  });

  it("does not open for another key, cut short, or with one bit changed", async () => {
    const { path } = await locked(some(150_000));
    const whole = await readFile(path);
    await expect(wholeOf(openLocked(path, (await newBackupKey()).secret))).rejects.toThrow();
    for (const [what, bytes] of [
      ["cut at a piece's end", whole.subarray(0, whole.length - (150_000 - 131_072) - 16)],
      ["cut in the middle", whole.subarray(0, 90_000)],
      ["one bit", Buffer.from(whole.map((b, i) => (i === 80_000 ? b ^ 1 : b)))],
    ] as const) {
      const bad = place();
      await writeFile(bad, bytes);
      await expect(wholeOf(openLocked(bad, key.secret)), what).rejects.toThrow();
    }
  });

  it("says so when it holds something else than it should", async () => {
    const { path, measured } = await locked(some(1000));
    await expect(wholeOf(openExpected(path, key.secret, { ...measured, bytes: 999 }))).rejects.toThrow(/not what was locked/);
    await expect(wholeOf(openExpected(path, key.secret, { ...measured, sha256: "0".repeat(64) }))).rejects.toThrow(/not what was locked/);
  });

  it("is never written over, and what broke off while it was read is no whole one", async () => {
    const { path } = await locked(some(10));
    await expect(lockInto(path, key.lockedFor, pieces(some(20)))).rejects.toThrow(/EEXIST/);
    async function* breaks(): AsyncGenerator<Uint8Array> {
      yield some(100_000);
      throw new Error("the database went away");
    }
    const half = place();
    await expect(lockInto(half, key.lockedFor, breaks())).rejects.toThrow("the database went away");
    await expect(wholeOf(openLocked(half, key.secret))).rejects.toThrow();
  });
});

describe("a backup key", () => {
  it("is one line whose other half can be told from it, with the line break a copy brings along", async () => {
    expect(key.secret).toMatch(/^AGE-SECRET-KEY-PQ-1[A-Z0-9]+$/);
    expect(key.lockedFor).toMatch(/^age1pq1[a-z0-9]+$/);
    expect(await publicHalfOf(` ${key.secret}\r\n`)).toBe(key.lockedFor);
    for (const line of ["", "hunter2", key.lockedFor, key.secret.slice(0, -1)]) expect(await publicHalfOf(line), line.slice(0, 20)).toBeNull();
  });

  it("is held against what the folder says it is locked for, which lies open on the disk and could be a stranger's by now", async () => {
    expect(await keyOf(`${key.secret}\n`, key.lockedFor)).toEqual(key);
    expect(await keyOf(key.secret, null)).toEqual(key);
    expect(await keyOf("hunter2", null)).toMatch(/not a backup key/);
    expect(await keyOf(key.secret, (await newBackupKey()).lockedFor)).toMatch(/not the key of this folder.*somebody has changed the folder/);
  });

  it("seals what was made, under its name: nobody can who has only the half that lies on the disk", async () => {
    const [list, other] = [Buffer.from("what is in it"), await newBackupKey()];
    const seal = sealOf(key.secret, "2027-01-31 09.05", list);
    expect(seal).toMatch(/^[0-9a-f]{64}$/);
    expect(isSealedBy(`${key.secret}\r\n`, "2027-01-31 09.05", list, `${seal}\r\n`)).toBe(true);
    const others: Record<string, Parameters<typeof isSealedBy>> = {
      "another key": [other.secret, "2027-01-31 09.05", list, seal],
      "the public half": [key.lockedFor, "2027-01-31 09.05", list, seal],
      "another date": [key.secret, "2027-02-28 09.05", list, seal],
      "another list": [key.secret, "2027-01-31 09.05", Buffer.from("what is in it."), seal],
      "no seal": [key.secret, "2027-01-31 09.05", list, ""],
    };
    for (const [what, claim] of Object.entries(others)) expect(isSealedBy(...claim), what).toBe(false);
  });
});
