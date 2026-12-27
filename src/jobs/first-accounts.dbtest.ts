import { randomUUID } from "node:crypto";

import { verifyPassword } from "better-auth/crypto";
import { afterAll, describe, expect, it } from "vitest";

import { PERMISSIONS } from "@/authz/catalog";
import { withTenant } from "@/db";
/* eslint-disable no-restricted-imports -- dbtest reads what the operator's job wrote on the raw layer */
import { getPlatformClient, runtimeClient } from "@/db/client";
import { accessibleCodes } from "@/entitlements/resolver";
import { actorFor } from "@/members/dbtest-fixture";

import { makeFirstAccounts } from "./first-accounts";

/**
 * THE FIRST TWO ACCOUNTS (C118) against the real schema. A database test never has
 * an empty database, so the rule that wants one is seen refusing here, and the
 * rest is made `besideOthers`, a word the operator's script never says.
 * Addresses and the workspace are this run's own; passwords are made per run.
 */
const run = randomUUID().slice(0, 8);
const input = {
  owner: `first-owner-${run}@test.invalid`,
  operator: `first-operator-${run}@test.invalid`,
  name: "Anna Ek",
  workspace: `First accounts ${run}`,
};
const passwords = { owner: `owner-${randomUUID()}`, operator: `operator-${randomUUID()}` };
const others = { ...input, owner: `first-later-${run}@test.invalid`, operator: `first-later-ops-${run}@test.invalid` };
const addresses = [input.owner, input.operator, others.owner, others.operator];
const platform = getPlatformClient();

const userAt = (email: string) =>
  platform.user.findUnique({ where: { email }, include: { accounts: true, memberships: { include: { memberRoles: { include: { role: true } } } } } });

afterAll(async () => {
  const tenants = await platform.tenant.findMany({ where: { slug: { startsWith: `first-accounts-${run}` } }, select: { id: true } });
  const users = await platform.user.findMany({ where: { email: { in: addresses } }, select: { id: true } });
  const inThem = { tenantId: { in: tenants.map((t) => t.id) } };
  await platform.tenantPreference.deleteMany({ where: inThem });
  await platform.memberRole.deleteMany({ where: inThem });
  await platform.rolePermission.deleteMany({ where: inThem });
  await platform.role.deleteMany({ where: inThem });
  await platform.member.deleteMany({ where: inThem });
  await platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.deleteMany({
      where: {
        OR: [
          inThem,
          { targetId: { in: users.map((u) => u.id) } },
          { action: "platform.system_job", metadata: { path: ["reason"], string_contains: `first-accounts-${run}` } },
        ],
      },
    });
  });
  await platform.tenant.deleteMany({ where: { id: { in: tenants.map((t) => t.id) } } });
  await platform.user.deleteMany({ where: { email: { in: addresses } } });
  await platform.$disconnect();
  await runtimeClient.$disconnect();
}, 120_000);

describe("the first two accounts of a deployment", () => {
  it("makes them and the workspace, each as it should be", async () => {
    expect(await makeFirstAccounts(input, passwords, { besideOthers: true })).toEqual({ ok: true });

    const owner = (await userAt(input.owner))!;
    expect(owner).toMatchObject({ name: "Anna Ek", emailVerified: true, platformRole: null, role: null, twoFactorEnabled: false });
    expect(owner.accounts).toMatchObject([{ providerId: "credential", accountId: owner.id }]);
    expect(await verifyPassword({ hash: owner.accounts[0]!.password!, password: passwords.owner })).toBe(true);
    expect(owner.memberships.map((m) => m.memberRoles.map((r) => r.role.templateKey))).toEqual([["owner"]]);

    const operator = (await userAt(input.operator))!;
    expect(operator).toMatchObject({ emailVerified: true, platformRole: "SUPERADMIN", role: null, memberships: [] });
    expect(await verifyPassword({ hash: operator.accounts[0]!.password!, password: passwords.operator })).toBe(true);
    expect(await verifyPassword({ hash: operator.accounts[0]!.password!, password: passwords.owner })).toBe(false);

    const tenant = await platform.tenant.findUniqueOrThrow({ where: { id: owner.memberships[0]!.tenantId } });
    expect(tenant).toMatchObject({ name: input.workspace, slug: `first-accounts-${run}` });
  });

  it("starts with what is for the agency itself, and nothing that reaches a client", async () => {
    const owner = (await userAt(input.owner))!;
    const { tenantId, id: memberId } = owner.memberships[0]!;
    const held = await withTenant(tenantId, { type: "member", id: memberId }, (tx) =>
      accessibleCodes(tx, tenantId, actorFor(memberId), PERMISSIONS.map((p) => p.code)),
    );
    const open = new Set(PERMISSIONS.filter((p) => held.has(p.code)).map((p) => p.module));
    for (const part of ["core", "work", "time", "vault"]) expect(open, part).toContain(part);
    for (const part of ["invoicing", "contracts", "reports", "portal"]) expect(open, part).not.toContain(part);
  });

  it("writes down who was given the console, with no address and no name", async () => {
    const operator = (await userAt(input.operator))!;
    const owner = (await userAt(input.owner))!;
    const rows = await platform.auditEvent.findMany({ where: { action: "platform.first_accounts_made", targetId: operator.id } });
    expect(rows).toMatchObject([
      {
        tenantId: null,
        actorType: "SYSTEM",
        actorId: null,
        visibility: "PLATFORM",
        metadata: {
          via: "operator",
          ownerUserId: owner.id,
          tenantId: owner.memberships[0]!.tenantId,
          switchedOff: ["invoicing", "contracts", "reports", "portal"],
        },
      },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/test\.invalid|Anna/);
  });

  it("REFUSES A DATABASE THAT IS IN USE, asked or told, and makes nothing", async () => {
    for (const given of [null, passwords]) {
      const outcome = await makeFirstAccounts(others, given);
      expect(outcome).toMatchObject({ ok: false });
      expect(JSON.stringify(outcome)).toMatch(/in use/);
    }
    expect(await platform.user.count({ where: { email: { in: [others.owner, others.operator] } } })).toBe(0);
  });

  it("one at a time: a second window waits for the first, and is then told the truth", async () => {
    let waited = false;
    let second: ReturnType<typeof makeFirstAccounts> | undefined;
    await platform.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('first-accounts'))`;
        second = makeFirstAccounts(others, passwords).finally(() => (waited = true));
        // It is seen waiting for the lock, and not only late.
        await expect
          .poll(async () => (await platform.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
              AND objid = (hashtext('first-accounts')::bigint & 4294967295)::bigint`)[0]!.n, { timeout: 20_000 })
          .toBe(BigInt(1));
        expect(waited).toBe(false);
      },
      { timeout: 60_000 },
    );
    expect(await second).toMatchObject({ ok: false });
    expect(await platform.user.count({ where: { email: { in: [others.owner, others.operator] } } })).toBe(0);
  });

  it("is all or nothing: a workspace that cannot be made leaves no account behind", async () => {
    // The same workspace again: its short name is taken, which is found out after both accounts were written.
    await expect(makeFirstAccounts(others, passwords, { besideOthers: true })).rejects.toThrow(/slug/);
    expect(await platform.user.count({ where: { email: { in: [others.owner, others.operator] } } })).toBe(0);
  });

  it("holds the rules itself, whatever the script let through", async () => {
    const same = await makeFirstAccounts({ ...others, operator: others.owner }, passwords, { besideOthers: true });
    expect(same).toMatchObject({ ok: false });
    const weak = await makeFirstAccounts(others, { ...passwords, operator: passwords.owner }, { besideOthers: true });
    expect(weak).toMatchObject({ ok: false });
    expect(await platform.user.count({ where: { email: { in: [others.owner, others.operator] } } })).toBe(0);
  });
});
