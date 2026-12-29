import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MemberActor } from "@/authz/authorize";
import { withTenant } from "@/db";
import { dateColumn } from "@/lib/duration";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";
import { askForLogin, listLoginAsks } from "@/modules/vault";
import { readUpdateSchedule } from "@/modules/work/update-reminders";
import { setModuleEnabled } from "@/preferences/service";
import { nobodyLeads, planGlance, readProjectGlance, versionGlance } from "@/projects/glance";
import { getProjectByKey } from "@/projects/service";

import { readClientGlance } from "./glance";

/**
 * HOW IT STANDS WITH A CLIENT, against the real schema and the real `app_runtime` role
 * (slice 158): what waits in each of their projects is the number the project's own page
 * gives, an archived project waits for nothing but an answer to what the client asked,
 * each part is closed without its code and with its module, and a member who reaches the
 * client through ONE project reads of that project alone. The invoices' part is held to
 * the invoice list in `modules/invoicing/send.dbtest.ts`, the contracts' in
 * `modules/contracts/contract-portal.dbtest.ts`, what they ask of their sealed logins in
 * `modules/vault/sealed.dbtest.ts`.
 *
 * Tenant slugs come from `setupTenant("cgla")`; the prefix `cgla-` is registered in
 * `DBTEST_PREFIXES` (e2e/fixtures/seed-cli.ts).
 */

const run = randomUUID().slice(0, 8);
/** A Wednesday, in the middle of its month, and an hour of it. */
const TODAY = "2027-03-10";
const NOW = new Date(`${TODAY}T10:00:00Z`);
const DAY = 86_400_000;

let f: Awaited<ReturnType<typeof setupTenant>>;
const acme = randomUUID();
const beta = randomUUID();
/** Acme's five, by name: two that go on (nobody leads the second), one put away, one where nothing waits, one whose portal is off; and Beta's. */
const P = { site: randomUUID(), shop: randomUUID(), old: randomUUID(), quiet: randomUUID(), other: randomUUID(), shut: randomUUID() };
type ProjectName = keyof typeof P;
const clientOf = (p: ProjectName) => (p === "other" ? beta : acme);
const states: Record<string, string> = {};
const extras: { userId: string; memberId: string; roleId: string }[] = [];
let carol: string;
let nextNumber = 1;

const read = (actor: MemberActor, clientId = acme) => readClientGlance({ tenantId: f.tenantId, actor }, clientId, TODAY, NOW);

/** A member with these codes and no others, assigned to the client or to one project. */
async function customMember(label: string, codes: readonly string[], place: { clientId: string } | { projectId: string }): Promise<MemberActor> {
  const userId = randomUUID();
  const email = `cgla-${label}-${run}@test.invalid`;
  await f.platform.user.create({ data: { id: userId, name: email, email } });
  const member = await f.platform.member.create({ data: { tenantId: f.tenantId, userId } });
  const role = await f.platform.role.create({ data: { tenantId: f.tenantId, name: `Client glance ${label} ${run}` } });
  const perms = await f.platform.permission.findMany({ where: { code: { in: [...codes] } } });
  expect(perms).toHaveLength(codes.length);
  await f.platform.rolePermission.createMany({ data: perms.map((p) => ({ tenantId: f.tenantId, roleId: role.id, permissionId: p.id })) });
  await f.platform.memberRole.create({ data: { tenantId: f.tenantId, memberId: member.id, roleId: role.id } });
  if ("clientId" in place) await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId: member.id, ...place } });
  else await f.platform.memberProject.create({ data: { tenantId: f.tenantId, memberId: member.id, ...place } });
  extras.push({ userId, memberId: member.id, roleId: role.id });
  return actorFor(member.id);
}

async function task(project: ProjectName, category: "TODO" | "DONE" | "TRIAGE", over: { due?: string } & Record<string, unknown> = {}) {
  const { due, ...data } = over;
  const id = randomUUID();
  const number = nextNumber++;
  await f.platform.workItem.create({
    data: {
      id,
      tenantId: f.tenantId,
      clientId: clientOf(project),
      projectId: P[project],
      number,
      title: `Task ${number} ${run}`,
      type: "TASK",
      stateId: states[`${project}:${category}`]!,
      stateCategory: category,
      ...(category === "DONE" ? { completedAt: new Date() } : {}),
      ...(due ? { targetDate: dateColumn(due) } : {}),
      rootId: id,
      rank: `Zz${randomUUID().replace(/-/g, "")}1`,
      ...data,
    } as Parameters<typeof f.platform.workItem.create>[0]["data"],
  });
}

const request = (project: ProjectName, data: Record<string, unknown> = {}) =>
  task(project, "TRIAGE", { kind: "REQUEST", triageStatus: "PENDING", reportedByContactId: carol, visibility: "CLIENT_VISIBLE", ...data });

/** A deliverable the client has been asked about, or has sent back; one without a project is the client's own. */
async function file(name: string, place: ProjectName | "acme" | "beta", approvalStatus: "PENDING" | "CHANGES_REQUESTED", day: string, data: Record<string, unknown> = {}) {
  const project = place === "acme" || place === "beta" ? null : place;
  await f.platform.document.create({
    data: {
      tenantId: f.tenantId,
      clientId: project ? clientOf(project) : place === "beta" ? beta : acme,
      projectId: project ? P[project] : null,
      name,
      kind: "DELIVERABLE",
      visibility: "CLIENT_VISIBLE",
      approvalVersionNumber: 1,
      approvalStatus,
      approvalRequestedAt: new Date(`${day}T10:00:00Z`),
      ...(approvalStatus === "CHANGES_REQUESTED" ? { approvalDecidedAt: new Date(`${day}T12:00:00Z`), approvalByContactId: carol } : {}),
      ...data,
    } as Parameters<typeof f.platform.document.create>[0]["data"],
  });
}

/** Two versions of a file, each with bytes of its own. */
async function twoVersions() {
  const create: { versionNumber: number; fileObjectId: string }[] = [];
  for (const versionNumber of [1, 2]) {
    const id = randomUUID();
    await f.platform.fileObject.create({
      data: {
        id,
        tenantId: f.tenantId,
        r2Key: `${f.tenantId}/${id}`,
        sha256: createHash("sha256").update(id).digest("hex"),
        sizeBytes: BigInt(1),
        contentType: "application/pdf",
        status: "COMMITTED",
      },
    });
    create.push({ versionNumber, fileObjectId: id });
  }
  return { versions: { create } };
}

beforeAll(async () => {
  f = await setupTenant("cgla");
  const db = f.platform;
  await db.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: `Acme ${run}` },
      { id: beta, tenantId: f.tenantId, name: `Beta ${run}` },
    ],
  });
  for (const [project, key] of [["site", "CGA"], ["shop", "CGB"], ["old", "CGC"], ["quiet", "CGD"], ["other", "CGE"], ["shut", "CGF"]] as const) {
    await db.project.create({
      data: {
        id: P[project],
        tenantId: f.tenantId,
        clientId: clientOf(project),
        key,
        name: `${key} ${run}`,
        portalEnabled: project !== "shut",
        leadMemberId: project === "shop" || project === "old" ? null : f.seats.owner.memberId,
        launchDate: { site: dateColumn("2027-03-09"), shop: dateColumn(TODAY), old: dateColumn("2027-01-01") }[project as string] ?? null,
        ...(project === "old" ? { status: "ARCHIVED" as const, archivedAt: new Date("2027-01-01T00:00:00Z") } : { status: "ACTIVE" as const }),
      },
    });
    let rank = 0;
    for (const category of ["TRIAGE", "TODO", "DONE"] as const) {
      const id = randomUUID();
      states[`${project}:${category}`] = id;
      await db.workflowState.create({
        data: { id, tenantId: f.tenantId, projectId: P[project], name: `${category}-${run}`, category, rank: `a${rank++}`, isDefault: category === "TODO" },
      });
    }
  }
  const person = async (clientId: string, name: string) =>
    (
      await db.contact.create({
        data: {
          tenantId: f.tenantId, clientId, name, email: `cgla-${name.toLowerCase()}-${run}@test.invalid`,
          portalStatus: "ACTIVE", portalProfile: "CONTACT_PRIMARY", invitedAt: new Date("2026-09-01T09:00:00Z"),
        },
        select: { id: true },
      })
    ).id;
  carol = await person(acme, "Carol");

  // ── Milestones: one past its day, one reached, one on hold, one that is due today ─
  const milestone = (project: ProjectName, name: string, status: "PLANNED" | "IN_PROGRESS" | "DONE" | "PAUSED", due: string) =>
    db.milestone.create({
      data: {
        tenantId: f.tenantId, clientId: clientOf(project), projectId: P[project], name, status, dueAt: dateColumn(due),
        ...(status === "DONE" ? { completedAt: dateColumn(due) } : {}),
        rank: `Zz${randomUUID().replace(/-/g, "")}1`,
      },
    });
  await milestone("site", "Texts", "IN_PROGRESS", "2027-03-01");
  await milestone("site", "Design", "DONE", "2027-02-01");
  await milestone("site", "Shop", "PAUSED", "2027-03-01");
  await milestone("shop", "Menu", "PLANNED", TODAY);
  await milestone("old", "Texts", "PLANNED", "2027-01-01");

  // ── Logins they were asked for: one of theirs, one of a project's, and one of somebody whose access has ended ─
  const owner = { tenantId: f.tenantId, actor: f.seats.owner.actor };
  const askFor = (clientId: string, contactId: string, projectId: string | null = null) =>
    askForLogin(owner, { clientId, projectId, contactId, type: "LOGIN", name: `Login ${randomUUID().slice(0, 6)}`, note: null });
  const dan = await person(acme, "Dan");
  await askFor(acme, carol);
  await askFor(acme, carol, P.site);
  await askFor(acme, dan);
  await askFor(beta, await person(beta, "Bo"));
  await db.contact.update({ where: { id: dan }, data: { portalStatus: "SUSPENDED" } });

  // ── Tasks: past their day, with the client, handed back ───────────
  const theirs = { assigneeContactId: carol, visibility: "CLIENT_VISIBLE" };
  const saidDone = { ...theirs, contactCompletedAt: new Date("2027-03-08T10:00:00Z") };
  await task("site", "TODO", { due: "2027-03-09" });
  await task("site", "TODO", { due: "2027-02-01" });
  await task("site", "TODO", { due: TODAY });
  await task("site", "TODO", theirs);
  await task("site", "TODO", saidDone);
  await task("site", "DONE", { ...saidDone, due: "2027-01-01" });
  await task("shop", "TODO", { due: "2027-03-01" });
  await task("quiet", "TODO", { due: "2027-04-01" });
  await task("quiet", "TODO", { due: "2027-01-01", archivedAt: new Date() });
  await task("old", "TODO", { due: "2027-01-01" });
  await task("old", "TODO", saidDone);
  for (let i = 0; i < 3; i++) await task("other", "TODO", { due: "2027-01-01" });
  // Theirs, and they can open none of it.
  await task("shut", "TODO", theirs);
  await file("shut.pdf", "shut", "PENDING", "2027-03-05");

  // ── Requests ──────────────────────────────────────────────────────
  await request("site");
  await request("site", { triageStatus: "SNOOZED", snoozedUntil: new Date("2099-01-01T00:00:00Z") });
  await request("old");
  await request("other");

  // ── Files: each project's, and the client's own ───────────────────
  await file("logo.pdf", "site", "PENDING", "2027-03-05");
  await file("gone.pdf", "site", "PENDING", "2027-03-01", { deletedAt: new Date() });
  // Asked about and made private since: they see neither it nor the question.
  await file("hidden.pdf", "site", "PENDING", "2027-03-01", { visibility: "INTERNAL" });
  await file("menu.pdf", "shop", "CHANGES_REQUESTED", "2027-03-03");
  // A newer one is there than the one they sent back.
  await file("poster.pdf", "shop", "CHANGES_REQUESTED", "2027-03-03", await twoVersions());
  await file("old.pdf", "old", "PENDING", "2027-01-05");
  await file("terms.pdf", "acme", "CHANGES_REQUESTED", "2027-03-03");
  await file("price.pdf", "acme", "PENDING", "2027-03-04");
  await file("brand.pdf", "acme", "PENDING", "2027-03-02");
  await file("own-hidden.pdf", "acme", "PENDING", "2027-03-01", { visibility: "INTERNAL" });
  await file("beta.pdf", "beta", "PENDING", "2027-03-01");

  // ── Versions ──────────────────────────────────────────────────────
  const version = (project: ProjectName, name: string, data: Record<string, unknown>) =>
    db.projectVersion.create({
      data: {
        tenantId: f.tenantId, clientId: clientOf(project), projectId: P[project], version: name, approvalRequestedAt: new Date("2027-03-01T10:00:00Z"), ...data,
      } as Parameters<typeof db.projectVersion.create>[0]["data"],
    });
  await version("site", "1.0", { approvalStatus: "PENDING" });
  await version("shop", "2.0", { approvalStatus: "CHANGES_REQUESTED", approvalDecidedAt: new Date("2027-03-02T10:00:00Z"), approvalByContactId: carol, createdAt: new Date("2027-02-01T10:00:00Z") });
  await version("old", "0.9", { approvalStatus: "PENDING" });
  await version("shut", "0.1", { approvalStatus: "PENDING" });

  // ── Agreements ────────────────────────────────────────────────────
  const agreement = (clientId: string, name: string, data: Record<string, unknown>) =>
    db.service.create({
      data: { tenantId: f.tenantId, clientId, name, kind: "RECURRING", billingInterval: "MONTHLY", ...data } as Parameters<typeof db.service.create>[0]["data"],
    });
  await agreement(acme, "Hosting", { renewsAt: dateColumn("2027-04-01") });
  await agreement(acme, "Care", { endsAt: dateColumn("2027-03-20"), projectId: P.site });
  await agreement(acme, "Paused", { status: "PAUSED", renewsAt: dateColumn("2027-03-11") });
  await agreement(beta, "Theirs", { renewsAt: dateColumn("2027-03-10") });
}, 240_000);

afterAll(async () => {
  if (!f) return;
  const db = f.platform;
  const where = { where: { tenantId: f.tenantId } };
  await db.fileVersion.deleteMany(where);
  await db.document.deleteMany(where);
  await db.fileObject.deleteMany(where);
  await db.workItemActivity.deleteMany(where);
  await db.workItem.deleteMany(where);
  await db.projectVersion.deleteMany(where);
  await db.milestone.deleteMany(where);
  await db.service.deleteMany(where);
  await db.workflowState.deleteMany(where);
  await db.emailOutbox.deleteMany(where);
  await db.credentialAsk.deleteMany(where);
  await db.contact.deleteMany(where);
  await db.memberProject.deleteMany(where);
  await db.memberClient.deleteMany(where);
  for (const e of extras) {
    await db.memberRole.deleteMany({ where: { tenantId: f.tenantId, memberId: e.memberId } });
    await db.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId: e.roleId } });
    await db.role.deleteMany({ where: { tenantId: f.tenantId, id: e.roleId } });
    await db.member.deleteMany({ where: { tenantId: f.tenantId, id: e.memberId } });
    await db.user.deleteMany({ where: { id: e.userId } });
  }
  await db.project.deleteMany(where);
  await db.client.deleteMany(where);
  await db.tenantPreference.deleteMany(where);
  await f.cleanup();
}, 60_000);

const NOBODY = { late: 0, launch: false, milestones: 0, requests: 0, handedBack: 0, files: 0, versions: 0, update: null, lead: false };
const NOTHING_ASKED = { tasks: 0, files: 0, versions: 0 };
const site = () => ({
  key: "CGA",
  name: `CGA ${run}`,
  archived: false,
  team: { ...NOBODY, late: 2, launch: true, milestones: 1, requests: 1, handedBack: 1 },
  client: { tasks: 1, files: 1, versions: 1 },
});

describe("what the first page says", () => {
  it("counts what waits in each of the client's projects, for whom, and says nothing of one where nothing does", async () => {
    const { projects, activity, portalOpen } = await read(f.seats.owner.actor);
    expect(projects).toEqual([
      site(),
      { key: "CGB", name: `CGB ${run}`, archived: false, team: { ...NOBODY, late: 1, files: 1, versions: 1, lead: true }, client: NOTHING_ASKED },
      // Put away: what the client asked there is still to be answered, and nothing else of it waits.
      { key: "CGC", name: `CGC ${run}`, archived: true, team: { ...NOBODY, requests: 1 }, client: NOTHING_ASKED },
      // CGF's portal is off: nothing there waits for a client who can open none of it.
    ]);
    expect([activity, portalOpen]).toEqual([true, true]);
  });

  it("gives the number the project's own page gives", async () => {
    const ctx = { tenantId: f.tenantId, actor: f.seats.owner.actor };
    const { projects } = await read(ctx.actor);
    const shut = { key: "CGF", archived: false, team: NOBODY, client: NOTHING_ASKED };
    for (const { key, archived, team, client } of [...projects, shut]) {
      const project = await getProjectByKey(ctx, key);
      if (archived) {
        // Its first page lists nothing any more. The requests stand on the page the line leads to.
        expect([key, team.requests]).toEqual([key, project.waitingRequests]);
        continue;
      }
      const page = await readProjectGlance(ctx, project.id, TODAY);
      const plan = planGlance(project, TODAY);
      const versions = versionGlance(project.versions, project.portalEnabled && page.portalOpen);
      expect([key, team, client]).toEqual([
        key,
        {
          late: page.tasks!.late,
          launch: plan.launch !== null,
          milestones: plan.milestones.length,
          requests: project.waitingRequests,
          handedBack: page.tasks!.handedBack.count,
          files: page.files!.sentBack.count,
          versions: versions.sentBack.length,
          update: project.updateSchedule,
          lead: nobodyLeads(project) && project.caps.edit,
        },
        { tasks: page.tasks!.withClient, files: page.files!.asked.count, versions: versions.asked.length },
      ]);
    }
  });

  it("says that an update is due or late by the project's own schedule, and nothing once the next one is written", async () => {
    const db = f.platform;
    const { actor } = f.seats.owner;
    // A schedule begins when it is set, and only the database says when: this goes by the real clock, not by NOW.
    const at = async (now: Date, reader: MemberActor = actor) => {
      const { projects } = await readClientGlance({ tenantId: f.tenantId, actor: reader }, acme, TODAY, now);
      return Object.fromEntries(projects.flatMap((p) => (p.team.update === null ? [] : [[p.key, p.team.update]])));
    };
    const cadence = (updateCadence: "WEEKLY" | "NONE") => db.project.updateMany({ where: { tenantId: f.tenantId }, data: { updateCadence } });
    const written = async (project: ProjectName, scheduledFor: Date, scheduledVisibility: "INTERNAL" | "CLIENT_VISIBLE") =>
      db.projectUpdate.create({
        data: {
          tenantId: f.tenantId, clientId: acme, projectId: P[project], health: "ON_TRACK", body: { sections: [], metrics: {} }, bodyText: "planted",
          authorMemberId: f.seats.owner.memberId, scheduledFor, scheduledByMemberId: f.seats.owner.memberId, scheduledVisibility,
        } as Parameters<typeof db.projectUpdate.create>[0]["data"],
      });
    await cadence("WEEKLY");
    try {
      const later = new Date(Date.now() + 30 * DAY);
      const quiet = await db.project.findUniqueOrThrow({ where: { id: P.quiet } });
      const { dueOn } = (await withTenant(f.tenantId, { type: "member", id: actor.memberId }, (tx) => readUpdateSchedule(tx, f.tenantId, quiet, later)))!;
      const onTheDay = new Date(`${dueOn}T10:00:00Z`);
      const all = (late: boolean) => {
        const shared = { late, toClient: true };
        // Where the client sees nothing of the project, one for the team will do. The one put away owes none.
        return { CGA: shared, CGB: shared, CGD: shared, CGF: { late, toClient: false } };
      };
      expect(await at(new Date(onTheDay.getTime() - DAY))).toEqual({});
      expect(await at(onTheDay)).toEqual(all(false));
      expect(await at(later)).toEqual(all(true));
      // Whoever may not read the updates is not told of them.
      expect(await at(later, await customMember("no-updates", ["client:view", "project:view"], { clientId: acme }))).toEqual({});
      // One that goes out this afternoon is in hand: where the client sees the project, only if they see it as well.
      const afternoon = new Date(onTheDay.getTime() + 4 * 3_600_000);
      await written("quiet", afternoon, "CLIENT_VISIBLE");
      await written("site", afternoon, "INTERNAL");
      await written("shut", afternoon, "INTERNAL");
      expect(await at(onTheDay)).toEqual({ CGA: { late: false, toClient: true }, CGB: { late: false, toClient: true } });
    } finally {
      await db.projectUpdate.deleteMany({ where: { tenantId: f.tenantId } });
      await cadence("NONE");
    }
    expect(await at(new Date(Date.now() + 30 * DAY))).toEqual({});
  });

  it("counts the logins they were asked for and have not sent, their projects' among them, as the list of them does", async () => {
    const ctx = { tenantId: f.tenantId, actor: f.seats.owner.actor };
    const { logins, sealedAsks } = await read(ctx.actor);
    const open = (await listLoginAsks(ctx, { clientId: acme })).filter((a) => a.state.kind === "open");
    expect(logins).toEqual({ waiting: 2, stuck: 1 });
    expect(logins).toEqual({ waiting: open.filter((a) => !a.stuck).length, stuck: open.filter((a) => a.stuck).length });
    // Nothing of theirs is sealed, so they have asked for nothing.
    expect(sealedAsks).toEqual([]);
  });

  it("names the client's own files while they are few, the one that has waited longest first, and never a project's", async () => {
    const { files } = await read(f.seats.owner.actor);
    expect(files!.asked.named.map((d) => d.name)).toEqual(["brand.pdf", "price.pdf"]);
    expect(files!.sentBack.named.map((d) => d.name)).toEqual(["terms.pdf"]);
    // Four of them are a number, and none is named as if it were all there is.
    await file("more-1.pdf", "acme", "PENDING", "2027-03-06");
    await file("more-2.pdf", "acme", "PENDING", "2027-03-07");
    const more = (await read(f.seats.owner.actor)).files!;
    expect(more.asked).toEqual({ count: 4, named: [] });
    await f.platform.document.deleteMany({ where: { tenantId: f.tenantId, name: { startsWith: "more-" } } });
  });

  it("says how many agreements run and what comes next, a project's among them and never another client's", async () => {
    expect((await read(f.seats.owner.actor)).agreements).toEqual({ any: true, active: 2, next: { name: "Care", what: "ends", on: "2027-03-20" } });
  });
});

describe("who is told what", () => {
  const ALL = [
    "client:view", "project:view", "project:edit", "project_update:view", "work_item:view", "work_item:triage",
    "document:view", "credential:view", "service:view", "contract:view", "invoice:view",
  ];

  it("tells whoever is on ONE PROJECT of the client about that project, and nothing about the client's own things", async () => {
    const actor = await customMember("one-project", ALL, { projectId: P.site });
    expect(await read(actor)).toEqual({
      portalOpen: true, projects: [site()], seesAll: false, activity: true, files: null, logins: { waiting: 1, stuck: 0 }, sealedAsks: null,
      agreements: null, contracts: null, invoices: null,
    });
    await expect(read(actor, beta)).rejects.toMatchObject({ reason: "NOT_FOUND" });
  });

  it("leaves every part out for a member without its code, rather than saying none", async () => {
    const actor = await customMember("card-only", ["client:view"], { clientId: acme });
    expect(await read(actor)).toEqual({
      portalOpen: true, projects: [], seesAll: false, activity: false, files: null, logins: null, sealedAsks: null,
      agreements: null, contracts: null, invoices: null,
    });
    const nobody = await customMember("no-card", ["project:view"], { clientId: acme });
    await expect(read(nobody)).rejects.toMatchObject({ reason: "FORBIDDEN" });
  });

  it("says that nothing waits only to somebody who would be told of everything", async () => {
    const db = f.platform;
    const place = { clientId: acme };
    // Their requests about sealed logins are for whoever may answer them.
    const most = await read(await customMember("most", ALL, place));
    expect([most.seesAll, most.sealedAsks]).toEqual([false, null]);
    const every = await read(await customMember("every", [...ALL, "credential:unseal"], place));
    expect([every.seesAll, every.sealedAsks]).toEqual([true, []]);
    // And the logins they were asked for are for whoever may see logins.
    const noLogins = await read(await customMember("no-logins", [...ALL.filter((code) => code !== "credential:view"), "credential:unseal"], place));
    expect([noLogins.seesAll, noLogins.logins, noLogins.sealedAsks]).toEqual([false, null, []]);
    // That nobody leads a project is said to whoever can choose somebody. The others are not told that all is well.
    const chooseNobody = await customMember("no-edit", [...ALL.filter((code) => code !== "project:edit"), "credential:unseal"], place);
    const seen = await read(chooseNobody);
    expect([seen.seesAll, seen.projects.find((p) => p.key === "CGB")!.team.lead]).toEqual([false, false]);
    await db.project.update({ where: { id: P.shop }, data: { leadMemberId: f.seats.owner.memberId } });
    try {
      // CGC has nobody either. It was put away.
      expect((await read(chooseNobody)).seesAll).toBe(true);
    } finally {
      await db.project.update({ where: { id: P.shop }, data: { leadMemberId: null } });
    }
  });

  it("closes a part with its module, whatever the role holds", async () => {
    const { actor } = f.seats.owner;
    const ctx = { tenantId: f.tenantId, actor };
    const whole = await read(actor);
    expect(Object.entries(whole).filter(([, part]) => part === null)).toEqual([]);
    expect(whole.seesAll).toBe(true);
    /** What is left of the page while a module is closed. */
    const without = async (module: Parameters<typeof setModuleEnabled>[1]) => {
      await setModuleEnabled(ctx, module, false);
      try {
        return await read(actor);
      } finally {
        await setModuleEnabled(ctx, module, true);
      }
    };
    expect(await without("contracts")).toEqual({ ...whole, seesAll: false, contracts: null });
    expect(await without("invoicing")).toEqual({ ...whole, seesAll: false, invoices: null });
    expect(await without("vault")).toEqual({ ...whole, seesAll: false, logins: null, sealedAsks: null });
    // Nobody at the client can sign in: nothing waits for them, and what waits for the team stays.
    expect(whole.projects.some((p) => p.client.tasks + p.client.files + p.client.versions > 0)).toBe(true);
    expect(await without("portal")).toEqual({
      ...whole,
      portalOpen: false,
      projects: whole.projects.map((p) => ({ ...p, client: NOTHING_ASKED })),
      files: { ...whole.files!, asked: { count: 0, named: [] } },
      // Whoever was asked cannot send it any more: the team takes the question back.
      logins: { waiting: 0, stuck: 3 },
    });
    const noFiles = await without("documentation");
    expect(noFiles.files).toBeNull();
    expect(noFiles.projects.map((p) => [p.key, p.team.files, p.client.files])).toEqual([["CGA", 0, 0], ["CGB", 0, 0], ["CGC", 0, 0]]);
    // Without the work there are the project's own plan, its files and versions, and no request of the one that was put away.
    const noWork = await without("work");
    expect(noWork.activity).toBe(false);
    expect(noWork.projects.map((p) => [p.key, p.team, p.client])).toEqual([
      ["CGA", { ...NOBODY, launch: true, milestones: 1 }, { tasks: 0, files: 1, versions: 1 }],
      ["CGB", { ...NOBODY, files: 1, versions: 1, lead: true }, NOTHING_ASKED],
    ]);
    expect(await read(actor)).toEqual(whole);
  });

  it("reads, and writes nothing", async () => {
    const trail = () => withTenant(f.tenantId, { type: "system" }, (tx) => tx.auditEvent.count({ where: { tenantId: f.tenantId } }));
    const before = await trail();
    await read(f.seats.owner.actor);
    expect(await trail()).toBe(before);
  });
});
