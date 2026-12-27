import { randomBytes, randomUUID } from "node:crypto";

import { hashPassword, verifyPassword } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@/auth";
import { memberResetHolder } from "@/auth/member-recovery";
import { storedResetIdentifierOf } from "@/auth/reset-identifier";
import { appUrl } from "@/config";
import { setupTenant } from "@/members/dbtest-fixture";

import { makePasswordLink, resetTwoFactor } from "./account-recovery";

/**
 * THE OPERATOR LETS SOMEBODY BACK IN (C118) against the real schema: what each of
 * the two changes, what it leaves alone, that a look and a refusal change
 * nothing, and that the link opens the app's own page and works there, once.
 *
 * Two workspaces, because the person the app itself cannot help is the one who is
 * in both, suspended in the second. Everybody else is a bare user, registered for removal before their row
 * exists; passwords are made per run.
 */
const run = randomUUID().slice(0, 8);
const reasonFor = (label: string) => `dbtest ${run} [${label}]`;
const ask = (email: string, label: string, dryRun = false) => ({ email, reason: reasonFor(label), dryRun });
const oldPassword = `old-${randomUUID()}`;
const newPassword = `new-${randomUUID()}`;
const emails: string[] = [];

let a: Awaited<ReturnType<typeof setupTenant>>;
let b: Awaited<ReturnType<typeof setupTenant>>;
let both: { id: string; email: string };
let operator: { id: string; email: string };
let bystander: { id: string; email: string };

async function makeUser(label: string, over: { platformRole?: string; emailVerified?: boolean; twoFactor?: "on" | "flag" | "row" } = {}) {
  const email = `acrec-${label}-${run}@test.invalid`;
  emails.push(email);
  const { id } = await a.platform.user.create({
    data: {
      email,
      name: `Person ${label}`,
      emailVerified: over.emailVerified ?? true,
      platformRole: over.platformRole ?? null,
      twoFactorEnabled: over.twoFactor === "on" || over.twoFactor === "flag",
    },
  });
  await a.platform.account.create({
    data: { userId: id, accountId: id, providerId: "credential", password: await hashPassword(oldPassword) },
  });
  if (over.twoFactor === "on" || over.twoFactor === "row") {
    await a.platform.twoFactor.create({ data: { userId: id, secret: `dbtest-${run}`, backupCodes: `dbtest-${run}` } });
  }
  return { id, email };
}

/** Everything an account can have open: a session on each plane, a trusted device, a sign-in half-way, a reset link. */
async function open(userId: string) {
  const later = new Date(Date.now() + 86_400_000);
  const random = () => randomBytes(16).toString("hex");
  for (const plane of ["MEMBER", "PLATFORM"] as const) {
    await a.platform.session.create({ data: { userId, token: random(), plane, expiresAt: later } });
  }
  await a.platform.verification.createMany({
    data: [`trust-device-${random()}`, `2fa-${random()}`, storedResetIdentifierOf(random())].map((identifier) => ({
      identifier,
      value: userId,
      expiresAt: later,
    })),
  });
}

const stateOf = async (userId: string) => ({
  flag: (await a.platform.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled,
  factors: await a.platform.twoFactor.count({ where: { userId } }),
  sessions: await a.platform.session.count({ where: { userId } }),
  marks: (await a.platform.verification.findMany({ where: { value: userId } })).map((v) => v.identifier.split(/-(?=[0-9a-f]{8})|#/)[0]!).sort(),
  password: (await a.platform.account.findFirstOrThrow({ where: { userId, providerId: "credential" } })).password,
});
const auditOf = (action: string, where: object) => a.platform.auditEvent.findMany({ where: { action, ...where }, orderBy: { createdAt: "asc" } });
const seamRowsOf = (label: string) => auditOf("platform.system_job", { metadata: { path: ["reason"], string_contains: reasonFor(label) } });

beforeAll(async () => {
  a = await setupTenant("acrec");
  b = await setupTenant("acrec");
  both = await makeUser("both", { twoFactor: "on" });
  await a.platform.member.create({ data: { tenantId: a.tenantId, userId: both.id } });
  await b.platform.member.create({ data: { tenantId: b.tenantId, userId: both.id, status: "SUSPENDED", suspendedAt: new Date() } });
  operator = await makeUser("operator", { platformRole: "SUPERADMIN", twoFactor: "on" });
  bystander = await makeUser("bystander", { twoFactor: "on" });
  for (const person of [both, operator, bystander]) await open(person.id);
}, 120_000);

afterAll(async () => {
  const ids = (await a.platform.user.findMany({ where: { email: { in: emails } }, select: { id: true } })).map((u) => u.id);
  await a.platform.verification.deleteMany({ where: { value: { in: ids } } });
  await a.platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.deleteMany({
      where: {
        OR: [
          { targetId: { in: ids } },
          { action: "platform.system_job", metadata: { path: ["reason"], string_contains: `dbtest ${run} [` } },
        ],
      },
    });
  });
  await a.platform.member.deleteMany({ where: { userId: { in: ids } } });
  await a.platform.user.deleteMany({ where: { id: { in: ids } } });
  await b?.cleanup();
  await a?.cleanup();
}, 120_000);

describe("two-factor, lost with its backup codes", () => {
  it("a look says whose account it is and what would end, and changes nothing", async () => {
    const before = await stateOf(both.id);
    const looked = await resetTwoFactor(ask(` ${both.email.toUpperCase()} `, "look", true));
    expect(looked).toMatchObject({ ok: true, signIns: 2, links: 1, person: { name: "Person both", email: both.email, console: false, twoFactor: true } });
    expect(looked.ok && looked.person.workspaces.map((w) => w.suspended)).toEqual([false, true]);
    expect(await stateOf(both.id)).toEqual(before);
    expect(await seamRowsOf("look")).toMatchObject([{ metadata: { readOnly: true, job: "reset-two-factor" } }]);
  });

  it("is removed with its flag; whoever is signed in as them is out, and a link to a new password is dead; the password stays", async () => {
    const before = await stateOf(both.id);
    expect(before).toMatchObject({ flag: true, factors: 1, sessions: 2, marks: ["2fa", "pwreset", "trust-device"] });
    expect(await resetTwoFactor(ask(both.email, "both"))).toMatchObject({ ok: true, signIns: 2, links: 1 });
    expect(await stateOf(both.id)).toEqual({ flag: false, factors: 0, sessions: 0, marks: [], password: before.password });
  });

  it("is written down on the platform and in the log of EACH of their workspaces, without an address", async () => {
    expect(await auditOf("platform.two_factor_reset", { targetId: both.id })).toMatchObject([
      {
        tenantId: null,
        actorType: "SYSTEM",
        actorId: null,
        visibility: "PLATFORM",
        metadata: { via: "operator", sessionsEnded: 2, resetLinksRevoked: 1 },
      },
    ]);
    for (const t of [a, b]) {
      const member = await t.platform.member.findFirstOrThrow({ where: { tenantId: t.tenantId, userId: both.id } });
      const rows = await t.audits("member.two_factor_reset");
      expect(rows).toMatchObject([
        { targetType: "Member", targetId: member.id, actorType: "SYSTEM", visibility: "TENANT", metadata: { via: "operator" } },
      ]);
      expect(JSON.stringify(rows)).not.toContain("test.invalid");
    }
    expect(await seamRowsOf("both")).toMatchObject([{ metadata: { readOnly: false } }]);
  });

  it("the console's own account can be let in again too: no owner in the app may do that", async () => {
    expect(await resetTwoFactor(ask(operator.email, "operator"))).toMatchObject({
      ok: true,
      signIns: 2,
      person: { console: true, workspaces: [] },
    });
    expect(await stateOf(operator.id)).toMatchObject({ flag: false, factors: 0, sessions: 0 });
  });

  it.each([
    ["asks for a code that no longer exists", "flag"],
    ["no longer asks for the code that is still there", "row"],
  ] as const)("puts right an account whose sign-in %s", async (_, twoFactor) => {
    const half = await makeUser(`half-${twoFactor}`, { twoFactor });
    expect(await resetTwoFactor(ask(half.email, `half-${twoFactor}`))).toMatchObject({ ok: true, signIns: 0 });
    expect(await stateOf(half.id)).toMatchObject({ flag: false, factors: 0 });
  });

  it("refuses an address nobody has and an account without two-factor, and leaves everybody else alone", async () => {
    const plain = await makeUser("plain");
    await open(plain.id);
    const before = await stateOf(plain.id);
    for (const dryRun of [true, false]) {
      expect(await resetTwoFactor(ask(`acrec-nobody-${run}@test.invalid`, "nobody", dryRun))).toEqual({ ok: false, refusal: "no_such_user" });
      expect(await resetTwoFactor(ask(plain.email, "plain", dryRun))).toEqual({ ok: false, refusal: "no_two_factor" });
    }
    expect(await stateOf(plain.id)).toEqual(before);
    expect(await auditOf("platform.two_factor_reset", { targetId: plain.id })).toEqual([]);
    // A look that finds nothing is still written down by the seam; a refused change is rolled back with its row.
    expect(await seamRowsOf("plain")).toMatchObject([{ metadata: { readOnly: true } }]);
    expect(await stateOf(bystander.id)).toMatchObject({ flag: true, factors: 1, sessions: 2, marks: ["2fa", "pwreset", "trust-device"] });
  });
});

describe("a link to a new password, while no mail goes out", () => {
  const linkRows = (userId: string) => a.platform.verification.findMany({ where: { value: userId } });
  const useLink = (token: string, password: string) =>
    auth.handler(
      new Request(`${appUrl.origin}/api/auth/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${1 + Math.floor(Math.random() * 250)}` },
        body: JSON.stringify({ token, newPassword: password }),
      }),
    );

  it("a look makes no link", async () => {
    const person = await makeUser("looked");
    expect(await makePasswordLink(ask(person.email, "link-look", true))).toMatchObject({ ok: true, path: null });
    expect(await linkRows(person.id)).toEqual([]);
  });

  const tokenOf = async (email: string, label: string) => {
    const made = await makePasswordLink(ask(email, label));
    if (!made.ok || made.path === null) throw new Error("no link was made");
    return made.path.replace(/^\/reset-password\//, "");
  };

  it("is the app's own: kept only as a hash, for an hour, and it opens the page that asks for a new password", async () => {
    const person = await makeUser("linked", { twoFactor: "on" });
    await b.platform.member.create({ data: { tenantId: b.tenantId, userId: person.id } });
    // One that was made or mailed before it is dead: of two, one is in the wrong hands or in nobody's.
    const earlier = await tokenOf(person.email, "earlier");
    const token = await tokenOf(person.email, "link");
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await useLink(earlier, newPassword)).status).toBe(400);

    const rows = await linkRows(person.id);
    expect(rows.map((r) => r.identifier)).toEqual([storedResetIdentifierOf(token)]);
    const minutes = (rows[0]!.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(55);
    expect(minutes).toBeLessThan(65);
    expect(await memberResetHolder(token)).toEqual({ email: person.email, twoFactor: true });

    const once = { metadata: { via: "operator", minutes: 60 } };
    const onThePlatform = await auditOf("platform.password_link_made", { targetId: person.id });
    expect(onThePlatform).toMatchObject([once, once]);
    // And in their workspace's own log, by nobody it knows.
    const inTheirs = await b.audits("member.password_link_made");
    expect(inTheirs).toMatchObject([once, once].map((row) => ({ ...row, targetType: "Member", actorType: "SYSTEM", visibility: "TENANT" })));
    const written = [...onThePlatform, ...inTheirs, ...(await seamRowsOf("link"))];
    expect(written.at(-1)).toMatchObject({ metadata: { readOnly: false, job: "new-password-link" } });
    expect(JSON.stringify(written)).not.toContain(token);
    expect(JSON.stringify(inTheirs)).not.toContain("test.invalid");

    // And it works there, once, leaving two-factor as it was.
    expect((await useLink(token, newPassword)).status).toBe(200);
    const after = await stateOf(person.id);
    expect(await verifyPassword({ hash: after.password!, password: newPassword })).toBe(true);
    expect(after).toMatchObject({ flag: true, factors: 1, sessions: 0, marks: [] });
    expect((await useLink(token, `${newPassword}-again`)).status).toBe(400);
  });

  it("is never made for the console's account, for an address nobody confirmed, or for nobody", async () => {
    const unconfirmed = await makeUser("unconfirmed", { emailVerified: false });
    const before = (await linkRows(operator.id)).length;
    for (const dryRun of [true, false]) {
      expect(await makePasswordLink(ask(operator.email, "no-1", dryRun))).toEqual({ ok: false, refusal: "console_account" });
      expect(await makePasswordLink(ask(unconfirmed.email, "no-2", dryRun))).toEqual({ ok: false, refusal: "unconfirmed" });
      expect(await makePasswordLink(ask(`acrec-nobody-${run}@test.invalid`, "no-3", dryRun))).toEqual({ ok: false, refusal: "no_such_user" });
    }
    expect((await linkRows(operator.id)).length).toBe(before);
    expect(await linkRows(unconfirmed.id)).toEqual([]);
  });
});
