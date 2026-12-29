import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MemberActor } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { withTenant } from "@/db";
import { dateColumn } from "@/lib/duration";
import { addDays } from "@/lib/week";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";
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
const states: Record<string, string> = {};
const extras: { userId: string; memberId: string; roleId: string }[] = [];
let carol: string;
/** `project:view` alone, on the site. */
let bare: MemberActor;
/** The same on the OTHER client's project. */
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
      clientId: projectId === SITE ? acme : beta,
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
      clientId: projectId === SITE ? acme : beta,
      projectId,
      name,
      kind: "DELIVERABLE",
      visibility: "CLIENT_VISIBLE",
      approvalVersionNumber: 1,
      ...data,
    } as Parameters<typeof f.platform.document.create>[0]["data"],
  });
}

async function hours(projectId: string, h: number | null, localDate: string, billable = true) {
  const startedAt = new Date(`${localDate}T08:00:00Z`);
  await f.platform.timeEntry.create({
    data: {
      tenantId: f.tenantId,
      clientId: projectId === SITE ? acme : beta,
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
  for (const [id, clientId, key] of [[SITE, acme, "GLA"], [OTHER, beta, "GLB"]] as const) {
    await db.project.create({
      data: { id, tenantId: f.tenantId, clientId, key, name: `${key} ${run}`, status: "ACTIVE", portalEnabled: true },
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
      data: { tenantId: f.tenantId, clientId, name, email: `glan-${name.toLowerCase()}-${run}@test.invalid`, portalStatus, portalProfile: "CONTACT_PRIMARY" } as Parameters<typeof db.contact.create>[0]["data"],
      select: { id: true },
    });
  carol = (await person(acme, "Carol", "ACTIVE")).id;
  await person(acme, "Ivar", "INVITED");
  await person(acme, "Sven", "SUSPENDED");
  await person(beta, "Bo", "ACTIVE");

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
  await file(SITE, "menu.pdf", {
    approvalStatus: "CHANGES_REQUESTED",
    approvalRequestedAt: at("2027-03-03T10:00:00Z"),
    approvalDecidedAt: at("2027-03-04T10:00:00Z"),
    approvalByContactId: carol,
  });
  await file(SITE, "plain.pdf", { approvalStatus: "NOT_REQUESTED", approvalVersionNumber: null });
  await file(OTHER, "beta.pdf", { approvalStatus: "PENDING", approvalRequestedAt: at("2027-03-01T10:00:00Z") });

  // ── Hours: 2 and 1 this month, 5 in the last, and a timer that runs ─
  await hours(SITE, 2, "2027-03-01");
  await hours(SITE, 1, TODAY, false);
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
  await db.document.deleteMany(where);
  await db.workItemActivity.deleteMany(where);
  await db.workItem.deleteMany(where);
  await db.workflowState.deleteMany(where);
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
    expect(tasks).toMatchObject({ open: 6, doing: 2, done: 3, late: 2, withClient: 1 });
    // The number leads to the Tasks page, narrowed to the project and to what is past its day.
    const ctx = { tenantId: f.tenantId, actor: owner };
    const late = await listAllTasks(ctx, { projectKey: "GLA", person: null, due: { before: TODAY } });
    expect(late!.entries).toHaveLength(tasks!.late);
    const open = await listAllTasks(ctx, { projectKey: "GLA", person: null, due: null });
    expect(open!.entries).toHaveLength(tasks!.open);
  });

  it("names what the client has given back, and only while it is still open here", async () => {
    const { tasks } = await read(f.seats.owner.actor);
    expect(tasks!.handedBack.map((t) => [t.title, t.by, t.at?.toISOString()])).toEqual([
      [`Photos ${run}`, "Carol", "2027-03-08T10:00:00.000Z"],
    ]);
  });

  it("names the files that wait, longest first, and never a deleted one or another project's", async () => {
    const { files } = await read(f.seats.owner.actor);
    expect(files!.asked.map((d) => d.name)).toEqual(["map.pdf", "logo.pdf"]);
    expect(files!.sentBack.map((d) => [d.name, d.at.toISOString()])).toEqual([["menu.pdf", "2027-03-04T10:00:00.000Z"]]);
  });

  it("adds the month's finished hours, and says how much of the budget they are", async () => {
    const g = await read(f.seats.owner.actor);
    expect(g.monthSeconds).toBe(3 * H);
    // Two billable hours of four; the budget leaves the hour out that is not billed.
    expect(g.budget).toEqual({ percent: 50, partial: false });
    // The first of a month has only its own day.
    const first = await readProjectGlance({ tenantId: f.tenantId, actor: f.seats.owner.actor }, SITE, "2027-04-01");
    expect(first.monthSeconds).toBe(0);
  });

  it("counts the people at THIS client who can sign in", async () => {
    expect((await read(f.seats.owner.actor)).signIns).toBe(1);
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
      tasks: null, files: null, monthSeconds: null, budget: null, signIns: null, updates: null,
    });
    const project = await getProjectByKey({ tenantId: f.tenantId, actor: bare }, "GLA");
    expect(project.waitingRequests).toBeNull();
  });

  it("is closed to a member who does not reach the project", async () => {
    await expect(read(elsewhere)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(read(elsewhere)).rejects.toBeInstanceOf(AuthzError);
    expect((await read(elsewhere, OTHER)).tasks).toMatchObject({ open: 0 });
  });

  it("closes a part with its module, whatever the role holds", async () => {
    const owner = f.seats.owner.actor;
    const whole = await read(owner);
    expect(Object.entries(whole).filter(([, v]) => v === null)).toEqual([]);
    for (const [module, gone] of [
      ["work", ["tasks", "updates"]],
      ["documentation", ["files"]],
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
