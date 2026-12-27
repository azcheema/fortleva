import { createHash, createHmac, pbkdf2Sync, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addressOf, clientFor } from "./database-address";
import { readRoles, setRolePasswords, tryAddresses } from "./role-passwords";

/**
 * The two roles' passwords, given anew — to two roles of this test's own, for the
 * application's are what every other test signs in with. ONLY ON A DATABASE OF THIS
 * COMPUTER'S OWN (CI's container, a developer's local PostgreSQL): a role belongs to
 * the whole server.
 */
/**
 * Whether this password is the one behind what the server keeps of it (RFC 5802).
 * Trying to sign in with it would not say so: a server of one's own computer, CI's
 * among them, may let everybody in without asking.
 */
const opens = (password: string, lock: string): boolean => {
  const [, rounds, salt, stored] = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):/.exec(lock)!;
  const salted = pbkdf2Sync(password, Buffer.from(salt!, "base64"), Number(rounds), 32, "sha256");
  return createHash("sha256").update(createHmac("sha256", salted).update("Client Key").digest()).digest("base64") === stored;
};

const owner = process.env["DIRECT_URL"] ?? "";
const at = addressOf(owner);
const run = randomUUID().slice(0, 8);
const roles = [`rolepw_${run}_a`, `rolepw_${run}_b`];

describe.runIf(at?.local === true)("new passwords for two roles", () => {
  let client: pg.Client;
  const locked = async () =>
    (await client.query("SELECT rolname::text AS role, rolpassword AS lock FROM pg_authid WHERE rolname = ANY ($1) ORDER BY 1", [roles])).rows as {
      role: string;
      lock: string | null;
    }[];

  beforeAll(async () => {
    client = clientFor(at!);
    await client.connect();
  });
  afterAll(async () => {
    for (const role of roles) await client.query(`DROP ROLE IF EXISTS "${role}"`);
    await client.end();
  });

  it("says which are not there, and changes nothing for the asking", async () => {
    expect((await readRoles(owner, roles)).missing).toEqual(roles);
    await client.query(`CREATE ROLE "${roles[0]}" LOGIN`);
    expect((await readRoles(owner, roles)).missing).toEqual([roles[1]]);
    expect(await locked()).toEqual([{ role: roles[0], lock: null }]);
  });

  it("gives both a new one or neither", async () => {
    await expect(setRolePasswords(owner, roles)).rejects.toThrow(/does not exist/);
    expect(await locked()).toEqual([{ role: roles[0], lock: null }]);

    await client.query(`CREATE ROLE "${roles[1]}" LOGIN`);
    const first = await setRolePasswords(owner, roles);
    const before = await locked();
    expect(before.map((row) => row.role)).toEqual(roles);
    expect(before.map((row, i) => opens(new URL(first[i]!).password, row.lock!))).toEqual([true, true]);

    const second = await setRolePasswords(owner, roles);
    const passwords = [...first, ...second].map((address) => new URL(address).password);
    expect(new Set(passwords).size).toBe(4);
    for (const password of passwords) expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(second.map((address) => new URL(address).username)).toEqual(roles);
    const after = await locked();
    expect(after.map((row, i) => opens(new URL(second[i]!).password, row.lock!))).toEqual([true, true]);
    expect(after.map((row, i) => opens(new URL(first[i]!).password, row.lock!))).toEqual([false, false]);
  });

  it("tries them where the application will use them, and gives up on one that is not let in", async () => {
    const addresses = await setRolePasswords(owner, roles);
    expect(await tryAddresses(addresses, [0])).toBeNull();
    await client.query(`ALTER ROLE "${roles[1]}" NOLOGIN`);
    // PostgreSQL's own word for "this role may not sign in".
    expect(await tryAddresses(addresses, [0, 0])).toBe("28000");
  });

  it("sees whether the application is using the database, or another one of the same server", async () => {
    const found = await readRoles(owner);
    expect(found.missing).toEqual([]);
    expect(found.workspaces).toBeGreaterThanOrEqual(0);
    // Two of this test's own that sign in: nobody else's come and go under the count.
    await client.query(`ALTER ROLE "${roles[0]}" LOGIN`);
    const [address] = await setRolePasswords(owner, roles);
    const mine = addressOf(address)!;
    const here = clientFor(mine);
    const beside = clientFor({ ...mine, database: "postgres" });
    await Promise.all([here.connect(), beside.connect()]);
    try {
      expect(await readRoles(owner, [roles[0]!])).toMatchObject({ connections: 2, elsewhere: 1 });
    } finally {
      await Promise.all([here.end(), beside.end()]);
    }
  });
});
