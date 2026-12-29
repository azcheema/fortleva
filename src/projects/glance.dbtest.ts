import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MemberActor } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { withTenant } from "@/db";
import { dateColumn } from "@/lib/duration";
import { addDays, monthContaining } from "@/lib/week";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";
import { projectRollup } from "@/modules/time";
import { askForLogin, listLoginAsks } from "@/modules/vault";
import { listAllTasks } from "@/modules/work";

import { readProjectGlance } from "./glance";
import { getProjectByKey } from "./service";

/**
 * HOW A PROJECT IS GOING, against the real schema and the real `app_runtime` role
 * (slice 156, C120 (b)): the first page's numbers are of THIS project alone, the one
 * about tasks past their day is the Tasks page's own, each part is closed to a member
 * without its code and with its module, and the project itself to one outside its scope.
 * With them the count of requests waiting, which the project's shared read carries.
 *
 * Tenant slugs come from `setupTenant("glan")`; the prefix `glan-` is registered in
 * `DBTEST_PREFIXES` (e2e/fixtures/seed-cli.ts).
 */

const run = randomUUID().slice(0, 8);
/** A Wednesday, in the middle of its month. */
const TODAY = "2027-03-10";
const H = 3600;

let f: Awaited<ReturnType<typeof setupTenant>>;
const acme = randomUUID();
const beta = randomUUID();
const SITE = randomUUID();
const OTHER = randomUUID();
/** Its client portal is off. */
const SHUT = randomUUID();
/** It has more of each kind than is named. */
const FULL = randomUUID();
const clientOf = (projectId: string) => (projectId === OTHER ? beta : acme);
const states: Record<string, string> = {};
const extras: { userId: string; memberId: string; roleId: string }[] = [];
let carol: string;
/** `project:view` alone, on the site. */
let bare: MemberActor;
/** On the OTHER client's project, where they may look at the tasks and add none. */
let elsewhere: MemberActor;
let nextNumber = 1;

const read = (actor: MemberActor, projectId = SITE) => readProjectGlance({ tenantId: f.tenantId, actor }, projectId, TODAY);

async function customMember(label: string, codes: readonly string[], projectId: string): Promise<MemberActor> {
  const userId = randomUUID();
  const email = `glan-${label}-${run}@test.invalid`;
  await f.platform.user.create({ data: { id: userId, name: email, email } });
  const member = await f.platform.member.create({ data: { tenantId: f.tenantId, userId } });
  const role = await f.platform.role.create({ data: { tenantId: f.tenantId, name: `Glance ${label} ${run}` } });
  const perms = await f.platform.permission.findMany({ where: { code: { in: [...codes] } } });
  expect(perms).toHaveLength(codes.length);
  await f.platform.rolePermission.createMany({
    data: perms.map((p) => ({ tenantId: f.tenantId, roleId: role.id, permissionId: p.id })),
  });
  await f.platform.memberRole.create({ data: { tenantId: f.tenantId, memberId: member.id, roleId: role.id } });
  await f.platform.memberProject.create({ data: { tenantId: f.tenantId, memberId: member.id, projectId } });
  extras.push({ userId, memberId: member.id, roleId: role.id });
  return actorFor(member.id);
}

type Planted = Parameters<typeof f.platform.workItem.create>[0]["data"];
async function task(
  projectId: string,
  category: "BACKLOG" | "TODO" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "TRIAGE",
  over: Partial<Record<"due" | "title", string>> & { data?: Record<string, unknown> } = {},
): Promise<number> {
  const id = randomUUID();
  const number = nextNumber++;
  await f.platform.workItem.create({
    data: {
      id,
      tenantId: f.tenantId,
      clientId: clientOf(projectId),
      projectId,
      number,
      title: over.title ?? `Task ${number} ${run}`,
      type: "TASK",
      stateId: states[`${projectId}:${category}`]!,
      stateCategory: category,
      ...(category === "DONE" ? { completedAt: new Date() } : {}),
      ...(over.due ? { targetDate: dateColumn(over.due) } : {}),
      rootId: id,
      rank: `Zz${randomUUID().replace(/-/g, "")}1`,
      ...over.data,
    } as Planted,
  });
  return number;
}

const request = (projectId: string, data: Record<string, unknown> = {}) =>
  task(projectId, "TRIAGE", {
    data: { kind: "REQUEST", triageStatus: "PENDING", reportedByContactId: carol, visibility: "CLIENT_VISIBLE", ...data },
  });

async function file(projectId: string, name: string, data: Record<string, unknown>) {
  await f.platform.document.create({
    data: {
      tenantId: f.tenantId,
      clientId: clientOf(projectId),
      projectId,
      name,
      kind: "DELIVERABLE",
      visibility: "CLIENT_VISIBLE",
      approvalVersionNumber: 1,
      ...data,
    } as Parameters<typeof f.platform.document.create>[0]["data"],
  });
}

/** This many versions of a file, each with bytes of its own. */
async function versions(count: number) {
  const create: { versionNumber: number; fileObjectId: string }[] = [];
  for (let versionNumber = 1; versionNumber <= count; versionNumber++) {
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

async function hours(projectId: string, h: number | null, localDate: string, billable = true) {
  const startedAt = new Date(`${localDate}T08:00:00Z`);
  await f.platform.timeEntry.create({
    data: {
      tenantId: f.tenantId,
      clientId: clientOf(projectId),
      projectId,
      memberId: f.seats.owner.memberId,
      startedAt,
      // Null is a timer that runs.
      stoppedAt: h === null ? null : new Date(startedAt.getTime() + h * H * 1000),
      durationSeconds: h === null ? null : h * H,
      description: `Planted ${run}`,
      timezone: "Europe/Stockholm",
      localDate: dateColumn(localDate),
      entryMode: h === null ? "TIMER" : "MANUAL",
      source: h === null ? "TIMER" : "MANUAL",
      billable,
      ...(billable ? { billRate: "1000" } : {}),
      currency: "SEK",
    } as Parameters<typeof f.platform.timeEntry.create>[0]["data"],
  });
}

beforeAll(async () => {
  f = await setupTenant("glan");
  const db = f.platform;
  await db.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: `Acme ${run}` },
      { id: beta, tenantId: f.tenantId, name: `Beta ${run}` },
    ],
  });
  for (const [id, key] of [[SITE, "GLA"], [OTHER, "GLB"], [SHUT, "GLC"], [FULL, "GLD"]] as const) {
    await db.project.create({
      data: { id, tenantId: f.tenantId, clientId: clientOf(id), key, name: `${key} ${run}`, status: "ACTIVE", portalEnabled: id !== SHUT },
    });
    let rank = 0;
    for (const category of ["TRIAGE", "BACKLOG", "TODO", "IN_PROGRESS", "DONE", "CANCELLED"] as const) {
      const stateId = randomUUID();
      states[`${id}:${category}`] = stateId;
      await db.workflowState.create({
        data: {
          id: stateId,
          tenantId: f.tenantId,
          projectId: id,
          name: `${category}-${run}`,
          category,
          rank: `a${(rank++).toString().padStart(4, "0")}`,
          isDefault: category === "BACKLOG",
        },
      });
    }
  }
  const person = (clientId: string, name: string, portalStatus: "ACTIVE" | "INVITED" | "SUSPENDED") =>
    db.contact.create({
      data: { tenantId: f.tenantId, clientId, name, email: `glan-${name.toLowerCase()}-${run}@test.invalid`, portalStatus, portalProfile: "CONTACT_PRIMARY", invitedAt: new Date("2026-09-01T09:00:00Z") } as Parameters<typeof db.contact.create>[0]["data"],
      select: { id: true },
    });
  carol = (await person(acme, "Carol", "ACTIVE")).id;
  await person(acme, "Ivar", "INVITED");
  const sven = (await person(acme, "Sven", "ACTIVE")).id;
  await person(beta, "Bo", "ACTIVE");

  // ── Logins they were asked for: two for the site, one of them of somebody whose access is paused since ─
  const askFor = (contactId: string, projectId: string | null) =>
    askForLogin(
      { tenantId: f.tenantId, actor: f.seats.owner.actor },
      { clientId: acme, projectId, contactId, type: "LOGIN", name: `Login ${randomUUID().slice(0, 6)}`, note: null },
    );
  await askFor(carol, SITE);
  await askFor(sven, SITE);
  // The client's own, and another project's.
  await askFor(carol, null);
  await askFor(carol, FULL);
  await db.contact.update({ where: { id: sven }, data: { portalStatus: "SUSPENDED" } });

  // ── The site's tasks ─────────────────────────────────────────────
  await task(SITE, "BACKLOG");
  await task(SITE, "TODO", { due: "2027-03-09" }); // past its day
  await task(SITE, "IN_PROGRESS", { due: TODAY }); // due today: not late
  await task(SITE, "IN_PROGRESS", { due: "2027-02-01", data: { type: "EPIC" } }); // late, and in the Tasks list
  await task(SITE, "DONE", { due: "2027-01-01" });
  await task(SITE, "DONE", { data: { archivedAt: new Date() } });
  // None of these is open or done here.
  await task(SITE, "CANCELLED", { due: "2027-01-01" });
  await task(SITE, "TODO", { due: "2027-01-01", data: { deletedAt: new Date() } });
  await task(SITE, "TODO", { due: "2027-01-01", data: { archivedAt: new Date() } });
  await task(SITE, "DONE", { data: { deletedAt: new Date() } });
  // With the client: one still to do, one they say is done.
  const theirs = { assigneeContactId: carol, visibility: "CLIENT_VISIBLE" };
  await task(SITE, "TODO", { title: `Texts ${run}`, data: theirs });
  await task(SITE, "TODO", { title: `Photos ${run}`, data: { ...theirs, contactCompletedAt: new Date("2027-03-08T10:00:00Z") } });
  // Finished here since: no longer waiting for anybody.
  await task(SITE, "DONE", { data: { ...theirs, contactCompletedAt: new Date("2027-03-01T10:00:00Z") } });

  // ── The client's requests ────────────────────────────────────────
  await request(SITE);
  await request(SITE, { triageStatus: "SNOOZED", snoozedUntil: new Date(Date.now() - 60_000) }); // its day has come
  await request(SITE, { triageStatus: "SNOOZED", snoozedUntil: new Date(Date.now() + 86_400_000) });
  await request(OTHER);

  // ── Files ────────────────────────────────────────────────────────
  const at = (iso: string) => new Date(iso);
  await file(SITE, "logo.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-05T10:00:00Z") });
  await file(SITE, "map.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-02T10:00:00Z") });
  await file(SITE, "gone.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-01T10:00:00Z"), deletedAt: new Date() });
  // Made private while they were asked about it: the question stands on the file, and they see neither.
  await file(SITE, "hidden.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-01T10:00:00Z"), visibility: "INTERNAL" });
  const sentBack = {
    approvalStatus: "CHANGES_REQUESTED",
    approvalRequestedAt: at("2027-03-03T10:00:00Z"),
    approvalDecidedAt: at("2027-03-04T10:00:00Z"),
    approvalByContactId: carol,
  };
  await file(SITE, "menu.pdf", { ...sentBack, ...(await versions(1)) });
  // Their answer about the first version stands on the file, and the second is there since.
  await file(SITE, "done.pdf", { ...sentBack, ...(await versions(2)) });
  await file(SITE, "plain.pdf", { approvalStatus: "NOT_REQUESTED", approvalVersionNumber: null });
  await file(OTHER, "beta.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-01T10:00:00Z") });

  // ── Where the portal is off, the client can open none of it ──────
  await task(SHUT, "TODO", { data: theirs });
  await task(SHUT, "TODO", { data: { ...theirs, contactCompletedAt: at("2027-03-08T10:00:00Z") } });
  await file(SHUT, "asked.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-05T10:00:00Z") });
  await file(SHUT, "back.pdf", sentBack);
  // ── Four of each ─────────────────────────────────────────────────
  for (let n = 1; n <= 4; n++) {
    await task(FULL, "TODO", { data: { ...theirs, contactCompletedAt: at(`2027-03-0${n}T10:00:00Z`) } });
    await file(FULL, `asked-${n}.pdf`, { approvalStatus: "PENDING", approvalRequestedAt: at(`2027-03-0${n}T10:00:00Z`) });
    await file(FULL, `back-${n}.pdf`, sentBack);
  }

  // ── Hours: 2, 1 and 1 this month, 5 in the last, and a timer that runs ─
  await hours(SITE, 2, "2027-03-01");
  await hours(SITE, 1, TODAY, false);
  // A day ahead in the month can be filled in already.
  await hours(SITE, 1, "2027-03-20", false);
  await hours(SITE, 5, "2027-02-28");
  await hours(SITE, null, TODAY);
  await hours(OTHER, 7, TODAY);
  await db.projectBudget.create({
    data: { tenantId: f.tenantId, clientId: acme, projectId: SITE, kind: "HOURS", amount: "4", period: "MONTHLY", periodAnchor: dateColumn("2027-01-01") },
  });

  bare = await customMember("bare", ["project:view"], SITE);
  elsewhere = await customMember("elsewhere", ["project:view", "work_item:view"], OTHER);
}, 240_000);

afterAll(async () => {
  if (!f) return;
  const db = f.platform;
  const where = { where: { tenantId: f.tenantId } };
  await db.timeEntry.deleteMany(where);
  await db.projectBudget.deleteMany(where);
  await db.fileVersion.deleteMany(where);
  await db.document.deleteMany(where);
  await db.fileObject.deleteMany(where);
  await db.$transaction(async (tx) => {
    // A published update is deleted by nobody else.
    await tx.$executeRaw`SELECT set_config('app.work_maintenance', 'on', true)`;
    await tx.projectUpdate.deleteMany(where);
  });
  await db.workItemActivity.deleteMany(where);
  await db.workItem.deleteMany(where);
  await db.workflowState.deleteMany(where);
  await db.emailOutbox.deleteMany(where);
  await db.credentialAsk.deleteMany(where);
  await db.contact.deleteMany(where);
  await db.memberProject.deleteMany(where);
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

describe("what the first page says", () => {
  it("counts the project's own tasks, as the pages behind the numbers do", async () => {
    const owner = f.seats.owner.actor;
    const { tasks } = await read(owner);
    expect(tasks).toMatchObject({ open: 6, doing: 2, done: 3, late: 2, withClient: 1, mayAdd: true });
    // The number leads to the Tasks page, narrowed to the project and to what is past its day.
    const ctx = { tenantId: f.tenantId, actor: owner };
    const late = await listAllTasks(ctx, { projectKey: "GLA", person: null, due: { before: TODAY } });
    expect(late!.entries).toHaveLength(tasks!.late);
    const open = await listAllTasks(ctx, { projectKey: "GLA", person: null, due: null });
    expect(open!.entries).toHaveLength(tasks!.open);
  });

  it("names what the client has given back, and only while it is still open here", async () => {
    const { tasks } = await read(f.seats.owner.actor);
    expect(tasks!.handedBack.count).toBe(1);
    expect(tasks!.handedBack.named.map((t) => [t.title, t.by, t.at?.toISOString()])).toEqual([
      [`Photos ${run}`, "Carol", "2027-03-08T10:00:00.000Z"],
    ]);
  });

  it("names the files that wait, longest first: none deleted or made private, no other project's, and none with a newer version than was sent back", async () => {
    const { files } = await read(f.seats.owner.actor);
    expect(files!.asked.named.map((d) => d.name)).toEqual(["map.pdf", "logo.pdf"]);
    expect(files!.sentBack.named.map((d) => [d.name, d.at.toISOString()])).toEqual([["menu.pdf", "2027-03-04T10:00:00.000Z"]]);
  });

  it("says that nothing waits on a client who can open none of it, and keeps what they said before", async () => {
    const { tasks, files } = await read(f.seats.owner.actor, SHUT);
    expect(tasks).toMatchObject({ open: 2, withClient: 0 });
    expect(files!.asked).toEqual({ count: 0, named: [] });
    expect(tasks!.handedBack.count).toBe(1);
    expect(files!.sentBack.named.map((d) => d.name)).toEqual(["back.pdf"]);
  });

  it("gives the number alone where there are more of a kind than are named", async () => {
    const { tasks, files } = await read(f.seats.owner.actor, FULL);
    for (const kind of [files!.asked, files!.sentBack]) expect(kind).toEqual({ count: 4, named: [] });
    // No list marks the tasks they say are done, so those are named further.
    expect(tasks!.handedBack.named.map((t) => t.at?.toISOString().slice(0, 10))).toEqual([1, 2, 3, 4].map((n) => `2027-03-0${n}`));
  });

  it("says that nothing waits on anybody at a client while the workspace has the portal closed", async () => {
    const owner = f.seats.owner.actor;
    const open = await read(owner);
    expect(open).toMatchObject({ portalOpen: true, tasks: { withClient: 1 }, files: { asked: { count: 2 } } });
    const key = "module.portal.enabled";
    await f.platform.tenantPreference.create({ data: { tenantId: f.tenantId, key, value: false } });
    try {
      const { portalOpen, tasks, files } = await read(owner);
      expect(portalOpen).toBe(false);
      expect(tasks).toEqual({ ...open.tasks, withClient: 0 });
      expect(files).toEqual({ ...open.files, asked: { count: 0, named: [] } });
    } finally {
      await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key } });
    }
  });

  it("adds the month's finished hours, and says how much of the budget they are", async () => {
    const owner = f.seats.owner.actor;
    const g = await read(owner);
    expect(g.monthSeconds).toBe(4 * H);
    // The Time tab, which the fact leads to, says the same of the month.
    const tab = await projectRollup({ tenantId: f.tenantId, actor: owner }, SITE, monthContaining(TODAY));
    expect(g.monthSeconds).toBe(tab.totals.seconds);
    // Two billable hours of four; the budget leaves the hour out that is not billed.
    expect(g.budget).toEqual({ percent: 50, partial: false });
    // The first of a month has only its own day.
    const first = await readProjectGlance({ tenantId: f.tenantId, actor: f.seats.owner.actor }, SITE, "2027-04-01");
    expect(first.monthSeconds).toBe(0);
  });

  it("counts the people at THIS client who can sign in", async () => {
    expect((await read(f.seats.owner.actor)).signIns).toBe(1);
  });

  it("counts the logins the client was asked for here and has not sent, as the Logins tab lists them", async () => {
    const ctx = { tenantId: f.tenantId, actor: f.seats.owner.actor };
    const { logins } = await read(ctx.actor);
    expect(logins).toEqual({ waiting: 1, stuck: 1 });
    const open = (await listLoginAsks(ctx, { projectId: SITE })).filter((a) => a.state.kind === "open");
    expect(open.map((a) => a.stuck).sort()).toEqual([false, true]);
    expect((await read(ctx.actor, SHUT)).logins).toEqual({ waiting: 0, stuck: 0 });
  });

  it("carries the requests nobody has answered on the project's shared read, by the lane's rule", async () => {
    const site = await getProjectByKey({ tenantId: f.tenantId, actor: f.seats.owner.actor }, "GLA");
    expect(site.waitingRequests).toBe(2);
    const other = await getProjectByKey({ tenantId: f.tenantId, actor: f.seats.owner.actor }, "GLB");
    expect(other.waitingRequests).toBe(1);
  });
});

describe("who is told what", () => {
  it("leaves every part out for a member without its code, rather than saying none", async () => {
    expect(await read(bare)).toEqual({
      portalOpen: true, tasks: null, files: null, logins: null, monthSeconds: null, budget: null, signIns: null, updates: null,
    });
    const project = await getProjectByKey({ tenantId: f.tenantId, actor: bare }, "GLA");
    expect(project.waitingRequests).toBeNull();
  });

  it("keeps the day of the last update to who may open the updates, a private one's as well", async () => {
    const publishedAt = new Date("2027-03-09T10:00:00Z");
    await f.platform.projectUpdate.create({
      data: {
        tenantId: f.tenantId,
        clientId: acme,
        projectId: SITE,
        seq: 1,
        health: "AT_RISK",
        body: { sections: [], metrics: {} },
        bodyText: "planted",
        portalSnapshot: {},
        status: "PUBLISHED",
        visibility: "INTERNAL",
        authorMemberId: f.seats.owner.memberId,
        publishedAt,
        publishedByMemberId: f.seats.owner.memberId,
      } as Parameters<typeof f.platform.projectUpdate.create>[0]["data"],
    });
    const seen = async (actor: MemberActor) => {
      const { health, latestUpdateAt } = await getProjectByKey({ tenantId: f.tenantId, actor }, "GLA");
      return { health, latestUpdateAt };
    };
    expect(await seen(f.seats.owner.actor)).toEqual({ health: "AT_RISK", latestUpdateAt: publishedAt });
    // The health stands in the project's header, for whoever opens the project.
    expect(await seen(bare)).toEqual({ health: "AT_RISK", latestUpdateAt: null });
  });

  it("is closed to a member who does not reach the project", async () => {
    await expect(read(elsewhere)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(read(elsewhere)).rejects.toBeInstanceOf(AuthzError);
    // Where they do, they may look and not add.
    expect((await read(elsewhere, OTHER)).tasks).toMatchObject({ open: 0, mayAdd: false });
  });

  it("closes a part with its module, whatever the role holds", async () => {
    const owner = f.seats.owner.actor;
    const whole = await read(owner);
    expect(Object.entries(whole).filter(([, v]) => v === null)).toEqual([]);
    for (const [module, gone] of [
      ["work", ["tasks", "updates"]],
      ["documentation", ["files"]],
      ["vault", ["logins"]],
      ["time", ["monthSeconds", "budget"]],
      ["portal", ["signIns"]],
    ] as const) {
      const key = `module.${module}.enabled`;
      await f.platform.tenantPreference.create({ data: { tenantId: f.tenantId, key, value: false } });
      try {
        const g = await read(owner);
        expect([module, Object.entries(g).filter(([, v]) => v === null).map(([k]) => k)]).toEqual([module, gone]);
        const { waitingRequests } = await getProjectByKey({ tenantId: f.tenantId, actor: owner }, "GLA");
        expect([module, waitingRequests]).toEqual([module, module === "work" ? null : 2]);
      } finally {
        await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key } });
      }
    }
  });

  it("reads and writes nothing else: the project stands as it stood", async () => {
    const before = await withTenant(f.tenantId, { type: "system" }, (tx) => tx.auditEvent.count({ where: { tenantId: f.tenantId } }));
    await read(f.seats.owner.actor);
    const after = await withTenant(f.tenantId, { type: "system" }, (tx) => tx.auditEvent.count({ where: { tenantId: f.tenantId } }));
    expect(after).toBe(before);
  });
});

// The day after TODAY is not late today, and is tomorrow.
it("moves with the reader's day", async () => {
  const tomorrow = await readProjectGlance({ tenantId: f.tenantId, actor: f.seats.owner.actor }, SITE, addDays(TODAY, 1));
  expect(tomorrow.tasks!.late).toBe(3);
});
