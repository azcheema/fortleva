import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { platformAuditRow } from "@/audit/platform-record";
import { assignMemberToClient, unassignMemberFromClient } from "@/clients/assignments";
import { setContactPortalAccess } from "@/clients/contact-access";
import { withTenant } from "@/db";
import { fakeCompanyTenantIdFor, fakeConsent, removeFakeCompany } from "@/integrations/fortnox/fake";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";
import { beginFortnoxConnect, completeFortnoxConnect } from "@/modules/invoicing/fortnox-connection";
import { updateCompanyDetails } from "@/modules/invoicing/seller";
import { unpublishReport } from "@/modules/time";
import { approveSealedAsk, createCredential, createShareLink, listShareLinks } from "@/modules/vault";
import { setCommentVisibility } from "@/modules/work";
import { readGivenUpMail } from "@/notify/given-up";
import { REPLY_TO_PENDING_KEY } from "@/notify/reply-address-resolve";
import { resolvePortalModuleGates } from "@/portal";
import { resetLocalLimiter } from "@/ratelimit";

import { afterRestore, compareChanges } from "./after-restore";

/**
 * AFTER A DATABASE WAS BROUGHT BACK (C118) against the real schema: what was true
 * then and must not be true again is ended, by the means the product has for it,
 * and a look changes nothing. Two workspaces that hold the same, one of them never
 * named: it must keep everything, as every other workspace of a shared database
 * must while this test runs.
 */
type Fixture = Awaited<ReturnType<typeof setupTenant>> & {
  clientId: string;
  /** Kim, who can sign in and has asked to open what is sealed. */
  contactId: string;
  /** Lee, of a client whose sealed logins stand open. */
  leeId: string;
  openUntil: Date;
  loginId: string;
  projectId: string;
};

const run = randomUUID().slice(0, 8);
let a: Fixture;
let b: Fixture;
/** Rows of the platform's own log, which go with no workspace. */
const planted: string[] = [];
const ownerOf = (t: Fixture) => ({ tenantId: t.tenantId, actor: actorFor(t.seats.owner.memberId) });
const look = () => afterRestore({ scope: { tenantIds: [a.tenantId] }, dryRun: true });
/** What each run on this test's workspace has written down for whoever runs Fortleva. */
const ranOnA = () =>
  a.platform.auditEvent.findMany({
    where: { action: "platform.brought_back", metadata: { path: ["workspaces"], array_contains: [a.tenantId] } },
    orderBy: { createdAt: "asc" },
  });

async function workspace(): Promise<Fixture> {
  const t = await setupTenant("aftres");
  const [clientId, otherId] = [randomUUID(), randomUUID()];
  await t.platform.client.create({ data: { id: clientId, tenantId: t.tenantId, name: "Kund AB" } });
  await t.platform.client.create({ data: { id: otherId, tenantId: t.tenantId, name: "Other AB" } });
  const person = async (of: string, name: string, portalStatus: "ACTIVE" | "SUSPENDED" | "INVITED" | "NO_ACCESS" | "REVOKED") => {
    const canSignIn = portalStatus === "ACTIVE" || portalStatus === "SUSPENDED";
    const made = await t.platform.contact.create({
      data: {
        tenantId: t.tenantId,
        clientId: of,
        name,
        email: `${name.toLowerCase()}-aftres-${randomUUID()}@test.invalid`,
        portalProfile: "CONTACT_PRIMARY",
        portalStatus: canSignIn ? "ACTIVE" : portalStatus,
        invitedAt: new Date(Date.now() - 86_400_000),
      },
    });
    if (canSignIn) await t.platform.contactAccount.create({ data: { contactId: made.id, accountId: made.id, providerId: "credential", password: "none" } });
    return portalStatus === made.portalStatus ? made : t.platform.contact.update({ where: { id: made.id }, data: { portalStatus } });
  };
  const contact = await person(clientId, "Kim", "ACTIVE");
  await person(clientId, "Sam", "SUSPENDED");
  const lee = await person(otherId, "Lee", "ACTIVE");
  // None of these can sign in, and none of them may become somebody whom "Resume access" lets in.
  await person(clientId, "Ina", "INVITED");
  await person(clientId, "Noa", "NO_ACCESS");
  await person(clientId, "Rex", "REVOKED");
  const f: Fixture = { ...t, clientId, contactId: contact.id, leeId: lee.id, openUntil: new Date(0), loginId: "", projectId: randomUUID() };
  const login = (name: string, of: string = clientId) =>
    createCredential(ownerOf(f), { clientId: of, type: "LOGIN", name, secret: { password: `pw-${randomUUID()}` } });
  f.loginId = (await login("Registrar")).id;

  const later = new Date(Date.now() + 86_400_000);
  const userId = t.seats.owner.userId;
  await t.platform.session.create({ data: { userId, token: randomUUID(), expiresAt: later } });
  await t.platform.contactSession.create({ data: { contactId: contact.id, token: randomUUID(), expiresAt: later } });
  await t.platform.verification.create({ data: { identifier: `trust-device-${randomUUID()}`, value: userId, expiresAt: later } });
  await t.platform.contactVerification.create({ data: { identifier: `reset-password:${randomUUID()}`, value: contact.id, expiresAt: later } });
  await t.platform.tenantPreference.create({ data: { tenantId: t.tenantId, key: REPLY_TO_PENDING_KEY, value: { email: "new@example.test", expiresAt: later.toISOString() } } });
  await createShareLink(ownerOf(f), f.loginId, {
    field: "password",
    recipientEmail: `to-${run}@example.test`,
    expiresInHours: 24,
    includeUsername: false,
  });

  // Invitations: one of each that is open, and one whose time ran out by itself.
  const invited = { tenantId: t.tenantId, invitedByMemberId: t.seats.owner.memberId };
  for (const expiresAt of [later, new Date(Date.now() - 1000)]) {
    await t.platform.memberInvite.create({
      data: { ...invited, email: `new-aftres-${randomUUID()}@test.invalid`, proposedRoleIds: [], tokenHash: randomUUID(), expiresAt },
    });
  }
  await t.platform.contactInvite.create({ data: { ...invited, contactId: contact.id, email: contact.email, tokenHash: randomUUID(), expiresAt: later } });

  // A progress post that waits for its hour, and one that waits for nobody.
  const { projectId } = f;
  await t.platform.project.create({
    data: { id: projectId, tenantId: t.tenantId, clientId, key: `AR${randomUUID().slice(0, 4).toUpperCase()}`, name: "Site" },
  });
  const post = { tenantId: t.tenantId, clientId, projectId, health: "ON_TRACK", body: { sections: [] }, authorMemberId: t.seats.owner.memberId } as const;
  await t.platform.projectUpdate.create({
    data: { ...post, title: "waits", scheduledFor: later, scheduledByMemberId: t.seats.owner.memberId, scheduledVisibility: "CLIENT_VISIBLE" },
  });
  await t.platform.projectUpdate.create({ data: { ...post, title: "a draft" } });

  // Logins that were sealed. One client has asked to open theirs, and the other's stand open.
  const ask = async (of: string, askedByContactId: string) => {
    await t.platform.credentialItem.update({ where: { id: (await login("Webbhotell", of)).id }, data: { sealedAt: new Date() } });
    return withTenant(t.tenantId, { type: "system" }, (tx) =>
      tx.sealedOpenRequest.create({ data: { tenantId: t.tenantId, clientId: of, askedByContactId, reason: "We need them", waitDays: 7 } }),
    );
  };
  await ask(clientId, contact.id);
  const opened = await ask(otherId, lee.id);
  await approveSealedAsk(ownerOf(f), opened.id);
  f.openUntil = (await t.platform.sealedOpenRequest.findUniqueOrThrow({ where: { id: opened.id } })).openUntil!;
  return f;
}

/** One mail of each kind of state, and none that the making of the rest has told somebody of. */
async function plantMail(t: Fixture): Promise<void> {
  await t.platform.emailOutbox.deleteMany({ where: { tenantId: t.tenantId } });
  for (const [status, attempts] of [["QUEUED", 0], ["SENDING", 1], ["FAILED", 3], ["SENT", 1], ["DEAD", 9], ["SKIPPED", 0]] as const) {
    await t.platform.emailOutbox.create({
      data: {
        tenantId: t.tenantId,
        idempotencyKey: `aftres-${status}-${randomUUID()}`,
        receiverType: "CONTACT",
        receiverId: t.contactId,
        toEmail: "kim@test.invalid",
        kind: "contract.signed",
        locale: "sv",
        status,
        attempts,
        ...(status === "SENDING" ? { lockedAt: new Date() } : {}),
      },
    });
  }
}

/** All of it that this can end, as the database holds it. */
const holds = async (t: Fixture) => ({
  sessions: await t.platform.session.count({ where: { userId: t.seats.owner.userId } }),
  contactSessions: await t.platform.contactSession.count({ where: { contactId: t.contactId } }),
  waiting:
    (await t.platform.verification.count({ where: { value: t.seats.owner.userId } })) +
    (await t.platform.contactVerification.count({ where: { value: t.contactId } })) +
    (await t.platform.tenantPreference.count({ where: { tenantId: t.tenantId, key: REPLY_TO_PENDING_KEY } })),
  links: (await listShareLinks(ownerOf(t), t.loginId)).map((l) => l.status),
  invitations: [
    ...(await t.platform.memberInvite.findMany({ where: { tenantId: t.tenantId }, orderBy: { expiresAt: "asc" }, select: { status: true } })),
    ...(await t.platform.contactInvite.findMany({ where: { tenantId: t.tenantId }, select: { status: true } })),
  ].map((i) => i.status),
  posts: await t.platform.projectUpdate.findMany({
    where: { tenantId: t.tenantId, status: "DRAFT" },
    orderBy: { title: "desc" },
    select: { title: true, scheduledVisibility: true },
  }),
  people: (await t.platform.contact.findMany({ where: { tenantId: t.tenantId }, orderBy: { name: "asc" }, select: { name: true, portalStatus: true } })).map(
    (p) => `${p.name} ${p.portalStatus}`,
  ),
  portal: (await resolvePortalModuleGates(t.tenantId)).portal,
  mail: Object.fromEntries(
    (await t.platform.emailOutbox.groupBy({ by: ["status"], where: { tenantId: t.tenantId }, _count: true })).map((g) => [g.status, g._count]),
  ),
});
const WITHOUT_ACCESS = { ina: "Ina INVITED", noa: "Noa NO_ACCESS", rex: "Rex REVOKED" };
const peopleNow = (kim: string, lee: string) => [WITHOUT_ACCESS.ina, `Kim ${kim}`, `Lee ${lee}`, WITHOUT_ACCESS.noa, WITHOUT_ACCESS.rex, "Sam SUSPENDED"];
const BEFORE = {
  sessions: 1,
  contactSessions: 1,
  waiting: 3,
  links: ["waiting"],
  invitations: ["PENDING", "PENDING", "PENDING"],
  posts: [
    { title: "waits", scheduledVisibility: "CLIENT_VISIBLE" },
    { title: "a draft", scheduledVisibility: null },
  ],
  people: peopleNow("ACTIVE", "ACTIVE"),
  portal: "ok",
  mail: { QUEUED: 1, SENDING: 1, FAILED: 1, SENT: 1, DEAD: 1, SKIPPED: 1 },
};
const began = new Date(Date.now() - 1000);

beforeAll(async () => {
  a = await workspace();
  b = await workspace();
  await updateCompanyDetails(ownerOf(a), {
    legalName: "Aftres AB",
    orgNr: "556016-0680",
    vatNumber: "SE556016068001",
    seat: "Stockholm",
    fSkattApproved: true,
    addressLine1: "Storgatan 1",
    postalCode: "111 22",
    city: "Stockholm",
    countryCode: "SE",
  });
  resetLocalLimiter();
  const { url } = await beginFortnoxConnect(ownerOf(a));
  const q = new URL(url).searchParams;
  const answer = fakeConsent({ companyTenantId: q.get("company")!, name: q.get("name")!, orgNr: q.get("org")!, codeChallenge: q.get("code_challenge")! });
  if (!("code" in answer)) throw new Error("the fake consent refused");
  await completeFortnoxConnect(ownerOf(a), { state: q.get("state")!, code: answer.code, error: null });
  await plantMail(a);
  await plantMail(b);
}, 240_000);

afterAll(async () => {
  if (a) {
    removeFakeCompany(fakeCompanyTenantIdFor(a.tenantId));
    const ran = { action: "platform.brought_back", metadata: { path: ["workspaces"], array_contains: [a.tenantId] } };
    await a.platform.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
      await tx.auditEvent.deleteMany({ where: { OR: [{ id: { in: planted } }, ran] } });
    });
  }
  for (const t of [b, a]) {
    if (!t) continue;
    await t.platform.emailOutbox.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.sealedOpenRequest.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.credentialItem.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.comment.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.workItemActivity.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.workItem.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.workflowState.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.time_maintenance', 'on', true)`;
      await tx.timeReport.deleteMany({ where: { tenantId: t.tenantId } });
    });
    await t.platform.project.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.notification.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.contactVerification.deleteMany({ where: { value: t.contactId } });
    await t.platform.verification.deleteMany({ where: { value: t.seats.owner.userId } });
    await t.platform.tenantPreference.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.tenantKey.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.contact.deleteMany({ where: { tenantId: t.tenantId } });
    await t.platform.client.deleteMany({ where: { tenantId: t.tenantId } });
    await t.cleanup();
  }
}, 120_000);

describe("a database that was brought back", () => {
  it("is looked at first, and a look changes nothing", async () => {
    // What the server did by itself since is nobody's work, and must not make the database look as if somebody were in it.
    await a.platform.auditEvent.create({
      data: { tenantId: a.tenantId, actorType: "SYSTEM", action: "test.event", visibility: "TENANT", createdAt: new Date(Date.now() + 3_600_000) },
    });
    // A run that was on the workspace beside this one is none of this one's, and a row nobody can read stops nothing.
    for (const metadata of [{ until: null, workspaces: [b.tenantId] }, "written by hand"]) {
      const data = platformAuditRow({ action: "platform.brought_back", actorUserId: null, metadata });
      planted.push((await a.platform.auditEvent.create({ data, select: { id: true } })).id);
    }
    const found = await look();
    const fortnox = await a.platform.integrationConnection.findFirstOrThrow({ where: { tenantId: a.tenantId, provider: "FORTNOX" }, select: { createdAt: true } });
    expect(found).toMatchObject({ signIns: 2, waiting: 3, invitations: 2, shareLinks: 1, mails: 3, posts: 1, runs: [] });
    expect(found.workspaces).toEqual([
      {
        name: expect.stringContaining("aftres"),
        people: 2,
        stillPaused: [],
        pausedBefore: ["Sam (Kund AB)"],
        clients: true,
        portal: true,
        invoicing: true,
        sealedAsks: 1,
        sealedOpening: [],
        sealedOpen: [{ client: "Other AB", until: a.openUntil }],
        fortnox: fortnox.createdAt,
        nextInvoice: null,
      },
    ]);
    const [newest] = await a.platform.auditEvent.findMany({
      where: { tenantId: a.tenantId, actorType: "MEMBER" },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    expect(found.until).toEqual(newest!.createdAt);
    expect(await holds(a)).toEqual(BEFORE);
  });

  it("then ends what must not be true again, and leaves the workspace beside it alone", async () => {
    const before = await look();
    expect(await afterRestore({ scope: { tenantIds: [a.tenantId] }, dryRun: false })).toEqual(before);

    expect(await holds(a)).toEqual({
      sessions: 0,
      contactSessions: 0,
      waiting: 0,
      links: ["stopped"],
      invitations: ["PENDING", "REVOKED", "REVOKED"],
      posts: [
        { title: "waits", scheduledVisibility: null },
        { title: "a draft", scheduledVisibility: null },
      ],
      // Paused, and the portal as it was: closing it would take away the screens that put things right.
      people: peopleNow("SUSPENDED", "SUSPENDED"),
      portal: "ok",
      mail: { DEAD: 4, SENT: 1, SKIPPED: 1 },
    });
    expect(await holds(b)).toEqual(BEFORE);

    // Held back is given up without having been tried, which is what the health check goes by.
    const held = await a.platform.emailOutbox.findMany({ where: { tenantId: a.tenantId, lastError: { contains: "brought back" } } });
    expect(held.map((m) => [m.status, m.attempts, m.lockedAt])).toEqual([["DEAD", 0, null], ["DEAD", 0, null], ["DEAD", 0, null]]);
    // And stands where an owner can send it again.
    expect((await readGivenUpMail(ownerOf(a), "en"))?.mails).toHaveLength(4);
  });

  it("lets the owner let people in one by one and begin again, and says that it was run before it would end that too", async () => {
    await createShareLink(ownerOf(a), a.loginId, { field: "password", recipientEmail: `to-${run}@example.test`, expiresInHours: 1, includeUsername: false });
    // With the password they had: nobody has to be invited anew.
    expect(await setContactPortalAccess(ownerOf(a), a.contactId, "RESUME")).toMatchObject({ status: "ACTIVE" });
    expect(await holds(a)).toMatchObject({ people: peopleNow("ACTIVE", "SUSPENDED"), links: expect.arrayContaining(["stopped", "waiting"]) });
    const again = await look();
    expect(again).toMatchObject({ signIns: 0, waiting: 0, invitations: 0, shareLinks: 1, mails: 0, posts: 0 });
    // What the owner has done since is something somebody did, so it is the first run that knows the moment that counts, and what was ended.
    const [ran] = await ranOnA();
    const first = new Date((ran!.metadata as { until: string }).until);
    expect(again.runs).toMatchObject([{ at: ran!.createdAt, until: first, invitations: 2, shareLinks: 1, mails: 3, posts: 1 }]);
    expect(again.until!.getTime()).toBeGreaterThan(first.getTime());
    // Lee waits for the owner because THIS has paused them. Taken for somebody the owner had paused, they would never get in again.
    expect(again.workspaces).toMatchObject([{ people: 1, stillPaused: ["Lee (Other AB)"], pausedBefore: ["Sam (Kund AB)"] }]);
    // Whom the owner pauses after that is the owner's.
    await setContactPortalAccess(ownerOf(a), a.contactId, "PAUSE");
    expect((await look()).workspaces).toMatchObject([{ people: 0, stillPaused: ["Lee (Other AB)"], pausedBefore: ["Kim (Kund AB)", "Sam (Kund AB)"] }]);
  });

  it("is written down for whoever runs Fortleva and in the workspace's own log", async () => {
    const own = await a.audits("tenant.brought_back");
    expect(own.map((r) => [r.actorType, r.visibility, r.targetId])).toEqual([["SYSTEM", "TENANT", a.tenantId]]);
    // Whom this paused, and not who was paused already.
    expect(own[0]!.metadata).toEqual({ until: expect.any(String), paused: [a.contactId, a.leeId] });
    expect(await b.audits("tenant.brought_back")).toEqual([]);
    const platform = await ranOnA();
    expect(platform).toHaveLength(1);
    expect(platform[0]!.metadata).toMatchObject({ signIns: 2, waiting: 3, invitations: 2, shareLinks: 1, mails: 3, posts: 1, people: 2 });
  });

  it("run a second time all the same, it still knows whom the first one paused, and what each of them named", async () => {
    await setContactPortalAccess(ownerOf(a), a.contactId, "RESUME");
    const second = await afterRestore({ scope: { tenantIds: [a.tenantId] }, dryRun: false });
    expect(second.workspaces).toMatchObject([{ people: 1, stillPaused: ["Lee (Other AB)"], pausedBefore: ["Sam (Kund AB)"] }]);
    expect((await a.audits("tenant.brought_back")).map((r) => (r.metadata as { paused: string[] }).paused)).toEqual([[a.contactId, a.leeId], [a.contactId]]);

    const { runs, workspaces } = await look();
    expect(workspaces).toMatchObject([{ people: 0, stillPaused: ["Kim (Kund AB)", "Lee (Other AB)"], pausedBefore: ["Sam (Kund AB)"] }]);
    expect(runs).toMatchObject([{ mails: 3 }, { at: (await ranOnA())[1]!.createdAt, until: second.until, mails: 0, shareLinks: 1 }]);
    expect(runs[0]!.until!.getTime()).toBeLessThan(runs[1]!.until!.getTime());
  });

  it("the runbook's list of what was done since a moment names who did what, to what, and where", async () => {
    // What an owner has to do again first: what was hidden from the client, and whom they took off one.
    const at = { tenantId: a.tenantId, clientId: a.clientId, projectId: a.projectId } as const;
    const [stateId, taskId, commentId, reportId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await a.platform.workflowState.create({ data: { id: stateId, tenantId: a.tenantId, projectId: a.projectId, name: "To do", category: "TODO", rank: "a0", isDefault: true } });
    await a.platform.workItem.create({
      data: { ...at, id: taskId, rootId: taskId, number: 1, title: "New logo", stateId, stateCategory: "TODO", rank: "a0", visibility: "CLIENT_VISIBLE" },
    });
    const words = { body: { type: "doc", content: [] }, bodyText: "They pay late", authorMemberId: a.seats.owner.memberId };
    await a.platform.comment.create({ data: { ...at, ...words, id: commentId, subjectType: "WORK_ITEM", subjectId: taskId, visibility: "CLIENT_VISIBLE" } });
    const august = { periodStart: new Date("2026-08-01T00:00:00Z"), periodEnd: new Date("2026-08-31T00:00:00Z"), snapshot: { lines: [] } };
    await a.platform.timeReport.create({
      data: { ...at, ...august, id: reportId, title: "August", status: "PUBLISHED", visibility: "CLIENT_VISIBLE", publishedAt: new Date() },
    });
    await setCommentVisibility(ownerOf(a), commentId, "INTERNAL", { editedAt: null });
    await unpublishReport(ownerOf(a), reportId);
    const { userId: colleague, memberId } = a.seats.employee;
    await assignMemberToClient({ ...ownerOf(a), memberId, clientId: a.clientId });
    await unassignMemberFromClient({ ...ownerOf(a), memberId, clientId: a.clientId });

    const runbook = await readFile(join(process.cwd(), "docs", "RUNBOOK.md"), "utf8");
    const written = runbook.match(/```sql\r?\n(WITH named AS[\s\S]*?)```/)?.[1] ?? "";
    const moment = "'2027-01-31 09:05 Europe/Stockholm'";
    expect(written.split(moment)).toHaveLength(2);
    const rows = await a.platform.$queryRawUnsafe<{ at: string; who: string; action: string; what: string | null; place: string | null }[]>(
      written.replace(moment, () => `'${began.toISOString()}'`),
    );
    const nameOf = async (id: string) => (await a.platform.user.findUniqueOrThrow({ where: { id }, select: { name: true } })).name;
    const owner = await nameOf(a.seats.owner.userId);
    const done = rows.filter((row) => row.who === owner);
    expect(done).toContainEqual(expect.objectContaining({ action: "credential.created", what: "Registrar" }));
    expect(done).toContainEqual(expect.objectContaining({ action: "contact.access_restored", what: "Kim", place: "Kund AB" }));
    expect(done).toContainEqual(
      expect.objectContaining({ action: "comment.visibility_changed", what: "New logo", place: "Site", metadata: expect.objectContaining({ to: "INTERNAL" }) }),
    );
    expect(done).toContainEqual(expect.objectContaining({ action: "time_report.unpublished", what: "August" }));
    expect(done).toContainEqual(expect.objectContaining({ action: "assignment.client_removed", what: "Kund AB", place: await nameOf(colleague) }));
    expect(rows.filter((row) => row.who === "system").map((row) => row.action)).toContain("tenant.brought_back");
  });

  it("is only looked at by a program of its own version", async () => {
    expect(await compareChanges()).toEqual({ missing: [], unknown: [] });
    const folder = await mkdtemp(join(tmpdir(), "fortleva-changes-"));
    try {
      await mkdir(join(folder, "20990101000000_not_yet"));
      const other = await compareChanges(folder);
      expect(other.missing).toEqual(["20990101000000_not_yet"]);
      expect(other.unknown.length).toBeGreaterThan(100);
      expect(other.unknown[0]).toBe("20260808191129_init");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
