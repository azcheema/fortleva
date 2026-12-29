import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";
import { dateColumn, localDateString } from "@/lib/duration";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";

import { addMonths, lastDayOf } from "./chart-shapes";
import { readTeamCharts } from "./charts";
import { readPortfolio, type PortfolioCtx, type PortfolioRow } from "./portfolio";

/**
 * THE PROJECT HEALTH TABLE AGAINST THE REAL SCHEMA (Phase 6 slice 116;
 * founder decision C92; docs/research/2026-10-13-slice-116-project-health-design.md §5).
 *
 * What only a database can say: who is refused (no code, no projects, the
 * reports module off); that the rows are the member's SCOPE — a scoped
 * member's client filter can never widen it; which post's health counts
 * (the newest PUBLISHED — never a draft or an archived post); that "late" is
 * the slice-102 rule over the post IT counts (a client-visible one while the
 * portal is on); the order C92 (c) asked for; the five exclusions of % done;
 * and the batched burn's windows (the period, the anchor, non-billable hours).
 * And THE TEAM CHARTS (slice 117, C93) on the same fixture: open and late
 * tasks, done ones and the median days started → done (bucketed in the
 * workspace's zone), hours by project with the no-project bar only
 * unfiltered — NEVER by person (C93 (e)) — the budgets, each view hidden
 * without its code or its module, and scope.
 *
 * Tenant slug prefix `pfo-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

const run = randomUUID().slice(0, 8);
const DAY = 86_400_000;
/** The schedule's clock: far enough past every schedule's start that one with no post is late. */
const T = new Date(Date.now() + 60 * DAY);

let f: Awaited<ReturnType<typeof setupTenant>>;
const acme = randomUUID();
const beta = randomUUID();
const P: Record<string, string> = {};
const states: Record<string, string> = {};
const extras: { userId: string; memberId: string; roleId: string }[] = [];
let scoped: PortfolioCtx;
let onOneProject: PortfolioCtx;
let tableOnly: PortfolioCtx;
let hoursOnBeta: PortfolioCtx;
let nextNumber = 1;
let seq = 0;

const ctxOf = (seat: "owner" | "admin" | "manager" | "employee"): PortfolioCtx => ({
  tenantId: f.tenantId,
  actor: f.seats[seat].actor,
});

const reason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof AuthzError) return e.reason;
    throw e;
  }
};

const names = (rows: readonly PortfolioRow[]) => rows.map((r) => r.name);
const byName = (rows: readonly PortfolioRow[], name: string) => rows.find((r) => r.name === name)!;

/** A member holding exactly `codes` through a custom role, assigned to a client or ONE project (scoped — no `client:view_all`). */
async function customMember(
  label: string,
  codes: readonly string[],
  on: { readonly clientId: string } | { readonly projectId: string },
): Promise<PortfolioCtx> {
  const userId = randomUUID();
  const email = `pfo-${label}-${run}@test.invalid`;
  await f.platform.user.create({ data: { id: userId, name: email, email } });
  const member = await f.platform.member.create({ data: { tenantId: f.tenantId, userId } });
  const role = await f.platform.role.create({ data: { tenantId: f.tenantId, name: `Portfolio ${label} ${run}` } });
  const perms = await f.platform.permission.findMany({ where: { code: { in: [...codes] } } });
  expect(perms).toHaveLength(codes.length);
  await f.platform.rolePermission.createMany({
    data: perms.map((p) => ({ tenantId: f.tenantId, roleId: role.id, permissionId: p.id })),
  });
  await f.platform.memberRole.create({ data: { tenantId: f.tenantId, memberId: member.id, roleId: role.id } });
  if ("clientId" in on) {
    await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId: member.id, clientId: on.clientId } });
  } else {
    await f.platform.memberProject.create({ data: { tenantId: f.tenantId, memberId: member.id, projectId: on.projectId } });
  }
  extras.push({ userId, memberId: member.id, roleId: role.id });
  return { tenantId: f.tenantId, actor: actorFor(member.id) };
}

async function project(name: string, key: string, clientId: string, data: Record<string, unknown> = {}) {
  const id = randomUUID();
  P[name] = id;
  await f.platform.project.create({
    data: { id, tenantId: f.tenantId, clientId, key, name, status: "ACTIVE", ...data } as Parameters<
      typeof f.platform.project.create
    >[0]["data"],
  });
  let rank = 0;
  for (const category of ["BACKLOG", "TODO", "IN_PROGRESS", "DONE", "CANCELLED", "TRIAGE"] as const) {
    const stateId = randomUUID();
    states[`${name}:${category}`] = stateId;
    await f.platform.workflowState.create({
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

/** A PUBLISHED post (or a draft / an archived one) planted directly. */
async function post(
  name: string,
  health: "ON_TRACK" | "AT_RISK" | "OFF_TRACK" | "ON_HOLD" | "COMPLETE",
  publishedAt: Date | null,
  opts: { status?: "DRAFT" | "PUBLISHED" | "ARCHIVED"; visibility?: "INTERNAL" | "CLIENT_VISIBLE" } = {},
) {
  const status = opts.status ?? "PUBLISHED";
  const clientId = (await f.platform.project.findFirstOrThrow({ where: { id: P[name]! }, select: { clientId: true } }))
    .clientId;
  await f.platform.projectUpdate.create({
    data: {
      tenantId: f.tenantId,
      clientId,
      projectId: P[name]!,
      seq: status === "DRAFT" ? null : ++seq,
      health,
      body: { sections: [], metrics: {} },
      bodyText: "planted",
      // Omitted on a draft: a Json `null` would be stored as JSON null, which is NOT NULL.
      ...(status === "DRAFT" ? {} : { portalSnapshot: {} }),
      status,
      visibility: opts.visibility ?? "INTERNAL",
      authorMemberId: f.seats.manager.memberId,
      publishedAt,
      publishedByMemberId: status === "DRAFT" ? null : f.seats.manager.memberId,
    } as Parameters<typeof f.platform.projectUpdate.create>[0]["data"],
  });
}

async function task(
  name: string,
  category: "TODO" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "TRIAGE",
  opts: {
    type?: "EPIC" | "TASK" | "SUBTASK";
    parentId?: string;
    archived?: boolean;
    deleted?: boolean;
    startedAt?: Date;
    completedAt?: Date;
    /** Local `YYYY-MM-DD`. */
    targetDate?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  const clientId = (await f.platform.project.findFirstOrThrow({ where: { id: P[name]! }, select: { clientId: true } }))
    .clientId;
  await f.platform.workItem.create({
    data: {
      id,
      tenantId: f.tenantId,
      clientId,
      projectId: P[name]!,
      number: nextNumber++,
      title: `Task ${nextNumber} ${run}`,
      type: opts.type ?? "TASK",
      stateId: states[`${name}:${category}`]!,
      stateCategory: category,
      ...(category === "TRIAGE" ? { triageStatus: "PENDING" } : {}),
      ...(category === "DONE" ? { completedAt: opts.completedAt ?? new Date() } : {}),
      ...(opts.startedAt ? { startedAt: opts.startedAt } : {}),
      ...(opts.targetDate ? { targetDate: dateColumn(opts.targetDate) } : {}),
      rootId: opts.parentId ?? id,
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
      rank: `Zz${randomUUID().replace(/-/g, "")}1`,
      ...(opts.archived ? { archivedAt: new Date() } : {}),
      ...(opts.deleted ? { deletedAt: new Date() } : {}),
    } as Parameters<typeof f.platform.workItem.create>[0]["data"],
  });
  return id;
}

/** A closed entry of the owner's (or `memberId`'s), `hours` long, on `localDate` — on NO project when `name` is null. */
async function hours(
  name: string | null,
  h: number,
  localDate: string,
  billable: boolean,
  billRate = "1000",
  memberId = f.seats.owner.memberId,
) {
  const clientId = name
    ? (await f.platform.project.findFirstOrThrow({ where: { id: P[name]! }, select: { clientId: true } })).clientId
    : null;
  const startedAt = new Date(`${localDate}T08:00:00Z`);
  await f.platform.timeEntry.create({
    data: {
      tenantId: f.tenantId,
      clientId,
      projectId: name ? P[name]! : null,
      memberId,
      startedAt,
      stoppedAt: new Date(startedAt.getTime() + h * 3_600_000),
      durationSeconds: Math.round(h * 3600),
      description: `Planted ${run}`,
      timezone: "Europe/Stockholm",
      localDate: dateColumn(localDate),
      entryMode: "MANUAL",
      source: "MANUAL",
      billable,
      // A non-billable hour carries no rate (`time_entry_billable_rate`).
      ...(billable ? { billRate } : {}),
      currency: "SEK",
    },
  });
}

beforeAll(async () => {
  f = await setupTenant("pfo");
  await f.platform.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: `Acme ${run}` },
      { id: beta, tenantId: f.tenantId, name: `Beta ${run}` },
    ],
  });

  // Running (C92 (a)) — planned, active, paused.
  await project("Alpha", "PFA", acme);
  await project("Bravo", "PFB", beta, { billingCurrency: "SEK" });
  await project("Delta", "PFD", acme, { updateCadence: "WEEKLY", portalEnabled: false });
  await project("Echo", "PFE", beta, { status: "PLANNED" });
  await project("Foxtrot", "PFF", acme, { status: "PAUSED" });
  // Weekly with the portal ON: its only post is INTERNAL, so the schedule
  // has nothing the client can see and the update is LATE (C70 (g)). Named
  // to sort last, so its rank — not the alphabet — is what lifts it.
  await project("Kilo", "PFK", acme, { updateCadence: "WEEKLY", portalEnabled: true });
  // Finished — behind "Show finished".
  await project("Golf", "PFG", acme, { status: "COMPLETED" });
  await project("Hotel", "PFH", beta, { status: "ARCHIVED", archivedAt: new Date("2026-01-01T00:00:00Z") });

  // Alpha: the newest PUBLISHED post is Off track; a newer draft and a newer
  // ARCHIVED post must not count.
  await post("Alpha", "ON_TRACK", new Date(T.getTime() - 10 * DAY));
  await post("Alpha", "OFF_TRACK", new Date(T.getTime() - 5 * DAY));
  await post("Alpha", "AT_RISK", null, { status: "DRAFT" });
  await post("Alpha", "ON_TRACK", new Date(T.getTime() - 1 * DAY), { status: "ARCHIVED" });
  await post("Bravo", "AT_RISK", new Date(T.getTime() - 3 * DAY), { visibility: "CLIENT_VISIBLE" });
  // The same internal post a day before T: on Delta (portal off) it counts
  // and the next one is not due for days; on Kilo (portal on) it does not.
  await post("Delta", "ON_TRACK", new Date(T.getTime() - 1 * DAY));
  await post("Kilo", "ON_TRACK", new Date(T.getTime() - 1 * DAY));
  await post("Golf", "OFF_TRACK", new Date(T.getTime() - 30 * DAY));

  // Delta's tasks (C92 (b)): counted — a done task, an open one, a subtask in
  // progress, a done task put away; NOT counted — a done epic, a cancelled
  // task, a request nobody has accepted, an open task put away, a deleted one.
  const parent = await task("Delta", "DONE");
  await task("Delta", "TODO");
  await task("Delta", "IN_PROGRESS", { type: "SUBTASK", parentId: parent });
  await task("Delta", "DONE", { archived: true });
  await task("Delta", "DONE", { type: "EPIC" });
  await task("Delta", "CANCELLED");
  await task("Delta", "TRIAGE");
  await task("Delta", "TODO", { archived: true });
  await task("Delta", "DONE", { deleted: true });

  // Budgets: Delta 10 h for the whole project (2 billable hours count, the
  // non-billable hour does not); Bravo 1 000 kr, 1.5 h at 1 000 kr — over;
  // Foxtrot 4 h a MONTH (this month's hour counts, last month's three do not);
  // Echo 10 h from an ANCHOR, non-billable hours included (the day before
  // the anchor does not count; the anchor's billable hour and the next day's
  // non-billable one do).
  const today = localDateString(new Date(), "Europe/Stockholm");
  const lastMonth = localDateString(new Date(Date.now() - 40 * DAY), "Europe/Stockholm");
  await f.platform.projectBudget.createMany({
    data: [
      { tenantId: f.tenantId, clientId: acme, projectId: P["Delta"]!, kind: "HOURS", amount: "10", period: "NONE" },
      { tenantId: f.tenantId, clientId: beta, projectId: P["Bravo"]!, kind: "MONEY", amount: "1000", currency: "SEK", period: "NONE" },
      { tenantId: f.tenantId, clientId: acme, projectId: P["Foxtrot"]!, kind: "HOURS", amount: "4", period: "MONTHLY", periodAnchor: dateColumn("2026-01-01") },
      {
        tenantId: f.tenantId,
        clientId: beta,
        projectId: P["Echo"]!,
        kind: "HOURS",
        amount: "10",
        period: "NONE",
        periodAnchor: dateColumn("2026-06-15"),
        includeNonBillable: true,
      },
    ],
  });
  await hours("Delta", 2, today, true);
  await hours("Delta", 1, today, false);
  await hours("Bravo", 1.5, today, true);
  await hours("Foxtrot", 1, today, true);
  await hours("Foxtrot", 3, lastMonth, true);
  await hours("Echo", 2, "2026-06-14", true);
  await hours("Echo", 1, "2026-06-15", true);
  await hours("Echo", 1, "2026-06-16", false);

  // The team charts' own plantings (slice 117) — on Kilo, which no table
  // assertion counts: a LATE task (due yesterday), one in progress due
  // tomorrow, one to do with no due date, two done today that started 2 and
  // 4 days ago, and one done at 23:30 UTC on the last day of LAST month — the
  // 1st of THIS month in Stockholm, a day after it started (median 2 days);
  // the manager's billable hour on Kilo; the owner's half hour on NO project.
  const now = Date.now();
  await task("Kilo", "TODO", { targetDate: localDateString(new Date(now - DAY), "Europe/Stockholm") });
  await task("Kilo", "IN_PROGRESS", { targetDate: localDateString(new Date(now + DAY), "Europe/Stockholm") });
  await task("Kilo", "TODO");
  await task("Kilo", "DONE", { startedAt: new Date(now - 2 * DAY), completedAt: new Date(now) });
  await task("Kilo", "DONE", { startedAt: new Date(now - 4 * DAY), completedAt: new Date(now) });
  const boundary = new Date(`${lastDayOf(addMonths(today.slice(0, 7), -1))}T23:30:00Z`);
  await task("Kilo", "DONE", { startedAt: new Date(boundary.getTime() - DAY), completedAt: boundary });
  await hours("Kilo", 1, today, true, "1000", f.seats.manager.memberId);
  await hours(null, 0.5, today, false);

  // A member kept to Acme holding the table and projects, nothing else.
  scoped = await customMember("scoped", ["report:view_portfolio", "project:view"], { clientId: acme });
  // The same codes, assigned to ONE project of Acme's (the scope's other branch).
  onOneProject = await customMember("oneproject", ["report:view_portfolio", "project:view"], { projectId: P["Delta"]! });
  // A member holding the table but not projects.
  tableOnly = await customMember("tableonly", ["report:view_portfolio"], { clientId: acme });
  // A member kept to Beta who may see tasks and the team's hours.
  hoursOnBeta = await customMember(
    "hoursonbeta",
    ["report:view_portfolio", "project:view", "work_item:view", "time:view_team"],
    { clientId: beta },
  );
}, 120_000);

afterAll(async () => {
  if (!f) return;
  const where = { where: { tenantId: f.tenantId } };
  await f.platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.work_maintenance', 'on', true)`;
    await tx.projectUpdate.deleteMany(where);
  });
  await f.platform.timeEntry.deleteMany(where);
  await f.platform.projectBudget.deleteMany(where);
  await f.platform.$executeRaw`DELETE FROM search_index WHERE tenant_id = ${f.tenantId}`;
  await f.platform.workItemActivity.deleteMany(where);
  await f.platform.workItem.deleteMany({ where: { tenantId: f.tenantId, parentId: { not: null } } });
  await f.platform.workItem.deleteMany(where);
  await f.platform.workflowState.deleteMany(where);
  await f.platform.projectUpdateReminderSent.deleteMany(where);
  await f.platform.memberClient.deleteMany(where);
  await f.platform.memberProject.deleteMany(where);
  for (const e of extras) {
    await f.platform.memberRole.deleteMany({ where: { tenantId: f.tenantId, memberId: e.memberId } });
    await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId: e.roleId } });
    await f.platform.role.deleteMany({ where: { tenantId: f.tenantId, id: e.roleId } });
    await f.platform.member.deleteMany({ where: { tenantId: f.tenantId, id: e.memberId } });
    await f.platform.user.deleteMany({ where: { id: e.userId } });
  }
  await f.platform.project.deleteMany(where);
  await f.platform.client.deleteMany(where);
  await f.platform.tenantPreference.deleteMany(where);
  await f.cleanup();
}, 60_000);

describe("who may read the table", () => {
  it("refuses a member without the code — the admin and the employee by default", async () => {
    expect(await reason(readPortfolio(ctxOf("employee")))).toBe("FORBIDDEN");
    expect(await reason(readPortfolio(ctxOf("admin")))).toBe("FORBIDDEN");
    expect(await reason(readPortfolio(ctxOf("manager")))).toBe("resolved");
  });

  it("refuses a role holding the table but not projects", async () => {
    expect(await reason(readPortfolio(tableOnly))).toBe("FORBIDDEN");
  });

  it("closes with the reports module", async () => {
    await f.platform.tenantPreference.create({ data: { tenantId: f.tenantId, key: "module.reports.enabled", value: false } });
    try {
      expect(await reason(readPortfolio(ctxOf("owner")))).toBe("DISABLED_BY_TENANT");
    } finally {
      await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key: "module.reports.enabled" } });
    }
  });
});

describe("the rows and their order (C92 (a), (c))", () => {
  it("lists running projects, most worrying first: off track, at risk, a late update, then client and name", async () => {
    const p = await readPortfolio(ctxOf("owner"), {}, T);
    expect(names(p.rows)).toEqual(["Alpha", "Bravo", "Kilo", "Delta", "Foxtrot", "Echo"]);
    expect(p.show).toEqual({ updates: true, tasks: true, budget: true });
    expect(p.clients.map((c) => c.id)).toEqual([acme, beta]);
    expect(p.capped).toBe(false);
    expect(p.rows.every((r) => r.running)).toBe(true);
  });

  it("takes health from the newest PUBLISHED post — never a draft or an archived one", async () => {
    const p = await readPortfolio(ctxOf("owner"), {}, T);
    const alpha = byName(p.rows, "Alpha");
    expect(alpha.health).toBe("OFF_TRACK");
    expect(alpha.lastUpdateAt?.getTime()).toBe(T.getTime() - 5 * DAY);
    expect(byName(p.rows, "Echo").health).toBeNull();
    expect(byName(p.rows, "Echo").lastUpdateAt).toBeNull();
  });

  it("is late by the slice-102 rule over the post IT counts: with the portal on, only one the client can see", async () => {
    const p = await readPortfolio(ctxOf("owner"), {}, T);
    expect(byName(p.rows, "Kilo").schedule?.state).toBe("late");
    expect(byName(p.rows, "Delta").schedule?.state).toBe("scheduled");
    // No cadence, or not active: no schedule at all.
    expect(byName(p.rows, "Alpha").schedule).toBeNull();
    expect(byName(p.rows, "Foxtrot").schedule).toBeNull();
  });

  it("does not call it late while the next one is written and waits for its hour: the project's own page does not either (slices 135, 158)", async () => {
    const author = f.seats.manager.memberId;
    const { id } = await f.platform.projectUpdate.create({
      data: {
        tenantId: f.tenantId,
        clientId: acme,
        projectId: P["Kilo"]!,
        health: "ON_TRACK",
        body: { sections: [], metrics: {} },
        bodyText: "planted",
        authorMemberId: author,
        // Before T, so in T's own round whatever weekday and hour it falls on; and still ahead of the real clock.
        scheduledFor: new Date(T.getTime() - 3_600_000),
        scheduledByMemberId: author,
        scheduledVisibility: "CLIENT_VISIBLE",
      } as Parameters<typeof f.platform.projectUpdate.create>[0]["data"],
      select: { id: true },
    });
    const kilo = async () => byName((await readPortfolio(ctxOf("owner"), {}, T)).rows, "Kilo").schedule;
    try {
      expect(await kilo()).toBeNull();
      // One for the team's own eyes is none of those the client was promised.
      await f.platform.projectUpdate.update({ where: { id }, data: { scheduledVisibility: "INTERNAL" } });
      expect((await kilo())?.state).toBe("late");
    } finally {
      await f.platform.projectUpdate.deleteMany({ where: { tenantId: f.tenantId, id } });
    }
  });

  it("appends the finished ones after every running one when asked", async () => {
    const p = await readPortfolio(ctxOf("owner"), { finished: true }, T);
    expect(names(p.rows)).toEqual(["Alpha", "Bravo", "Kilo", "Delta", "Foxtrot", "Echo", "Golf", "Hotel"]);
    expect(byName(p.rows, "Golf")).toMatchObject({ running: false, health: "OFF_TRACK" });
    expect(byName(p.rows, "Hotel").running).toBe(false);
  });

  it("filters to one client, keeps both in the options, and ignores a client it does not span", async () => {
    const one = await readPortfolio(ctxOf("owner"), { clientId: beta }, T);
    expect(names(one.rows)).toEqual(["Bravo", "Echo"]);
    expect(one.clients.map((c) => c.id)).toEqual([acme, beta]);
    const bogus = await readPortfolio(ctxOf("owner"), { clientId: randomUUID() }, T);
    expect(bogus.rows).toHaveLength(6);
  });
});

describe("scope and the columns' own codes", () => {
  it("shows a scoped member their clients' projects only — and a filter naming another client never widens it", async () => {
    const own = await readPortfolio(scoped, {}, T);
    expect(names(own.rows)).toEqual(["Alpha", "Delta", "Foxtrot", "Kilo"]);
    expect(own.clients.map((c) => c.id)).toEqual([acme]);
    const widened = await readPortfolio(scoped, { clientId: beta, finished: true }, T);
    expect(widened.rows.every((r) => r.clientId === acme)).toBe(true);
    expect(names(widened.rows)).toContain("Golf");
  });

  it("shows a member assigned to ONE project that project alone — its client's other projects never, filtered or not", async () => {
    const own = await readPortfolio(onOneProject, { finished: true }, T);
    expect(names(own.rows)).toEqual(["Delta"]);
    expect(own.clients.map((c) => c.id)).toEqual([acme]);
    const filtered = await readPortfolio(onOneProject, { clientId: acme, finished: true }, T);
    expect(names(filtered.rows)).toEqual(["Delta"]);
  });

  it("says there is nothing to report on yet to a member who reaches no project — never because of a filter, nor while only finished ones are left", async () => {
    // Slice 150: the page then draws one box instead of the table, its filter and the charts.
    const codes = ["report:view_portfolio", "project:view"];
    const lone = await f.platform.client.create({ data: { tenantId: f.tenantId, name: "Gamma" } });
    const nothing = await customMember("noproject", codes, { clientId: lone.id });
    expect(await readPortfolio(nothing, {}, T)).toMatchObject({ rows: [], clients: [], none: true });
    const finishedOnly = await customMember("finishedonly", codes, { projectId: P["Golf"]! });
    expect(await readPortfolio(finishedOnly, {}, T)).toMatchObject({ rows: [], none: false });
    expect((await readPortfolio(finishedOnly, { finished: true }, T)).none).toBe(false);
    expect((await readPortfolio(ctxOf("owner"), { clientId: beta }, T)).none).toBe(false);
  });

  it("draws no last update, schedule, tasks or budget for a member without their codes — and an unseen late update moves no row", async () => {
    const p = await readPortfolio(scoped, {}, T);
    expect(p.show).toEqual({ updates: false, tasks: false, budget: false });
    expect(
      p.rows.every((r) => r.lastUpdateAt === null && r.schedule === null && r.tasks === null && r.budget === null),
    ).toBe(true);
    // Kilo is late, but this member cannot see it, so it sorts by name: last.
    expect(names(p.rows).at(-1)).toBe("Kilo");
    // Health is the project page's: anyone who can open the project sees it.
    expect(byName(p.rows, "Alpha").health).toBe("OFF_TRACK");
  });

  it("never carries a cost", async () => {
    const p = await readPortfolio(ctxOf("owner"), { finished: true }, T);
    expect(JSON.stringify(p).toLowerCase()).not.toContain("cost");
  });
});

describe("% done (C92 (b)) and the budget", () => {
  it("counts tasks and subtasks, done ones put away included — never an epic, a cancelled task, an unaccepted request, an open task put away or a deleted one", async () => {
    const p = await readPortfolio(ctxOf("owner"));
    expect(byName(p.rows, "Delta").tasks).toEqual({ done: 2, total: 4 });
    expect(byName(p.rows, "Echo").tasks).toEqual({ done: 0, total: 0 });
  });

  it("shows each ACTIVE budget's burn in its own window: the whole project, a month, from an anchor, with non-billable hours or without", async () => {
    const p = await readPortfolio(ctxOf("owner"));
    expect(byName(p.rows, "Delta").budget).toEqual({ percent: 20, partial: false });
    expect(byName(p.rows, "Bravo").budget).toEqual({ percent: 150, partial: false });
    expect(byName(p.rows, "Foxtrot").budget).toEqual({ percent: 25, partial: false });
    expect(byName(p.rows, "Echo").budget).toEqual({ percent: 20, partial: false });
    expect(byName(p.rows, "Alpha").budget).toBeNull();
  });
});

describe("the team charts (slice 117, C93)", () => {
  const H = 3600;

  it("asks the page's door", async () => {
    expect(await reason(readTeamCharts(ctxOf("employee"), { period: "this" }))).toBe("FORBIDDEN");
    expect(await reason(readTeamCharts(tableOnly, { period: "this" }))).toBe("FORBIDDEN");
  });

  it("counts open and late tasks on running projects — late = not done and past its due date (C93 (c))", async () => {
    const c = await readTeamCharts(ctxOf("owner"), { period: "this" });
    expect(c.show).toEqual({ tasks: true, hours: true, budget: true });
    expect(c.tasks).toMatchObject({ open: 5, late: 1 });
    expect(c.tasks!.byProject.map((b) => [b.name, b.parts])).toEqual([
      ["Kilo", { todo: 1, doing: 1, late: 1 }],
      ["Delta", { todo: 1, doing: 1, late: 0 }],
    ]);
  });

  it("counts done tasks in the period and the MEDIAN days started → done over those that had a start (C93 (d))", async () => {
    const c = await readTeamCharts(ctxOf("owner"), { period: "this" });
    // Delta's done task and its done task put away (no start) + Kilo's three
    // (2, 4 and 1 days).
    expect(c.tasks).toMatchObject({ done: 5, timed: 3, medianDays: 2 });
    expect(c.tasks!.months).toHaveLength(6);
    expect(c.tasks!.months.at(-1)).toMatchObject({ inPeriod: true, done: 5, timed: 3, medianDays: 2 });
    expect(c.tasks!.months.slice(0, 5).every((m) => !m.inPeriod && m.done === 0 && m.medianDays === null)).toBe(true);
    // In UTC the boundary task is last month's; in the workspace's zone it is
    // this month's — so last month is empty.
    const last = await readTeamCharts(ctxOf("owner"), { period: "last" });
    expect(last.tasks).toMatchObject({ done: 0, timed: 0, medianDays: null });
    expect(last.tasks!.months.at(-1)!.inPeriod).toBe(true);
  });

  it("puts the hours by project, billable apart — the no-project bar only while no client is chosen", async () => {
    const c = await readTeamCharts(ctxOf("owner"), { period: "this" });
    expect(c.hours!.byProject.map((b) => [b.name, b.parts.billable / H, b.parts.nonBillable / H])).toEqual([
      ["Delta", 2, 1],
      ["Bravo", 1.5, 0],
      ["Foxtrot", 1, 0],
      ["Kilo", 1, 0],
      [null, 0, 0.5],
    ]);
    // NEVER per person (C93 (e)): an hour ranking is on the never-list.
    expect(Object.keys(c.hours!).sort()).toEqual(["byProject", "onlyLoose", "total"]);
    expect(c.hours!.total).toEqual({ billable: 5.5 * H, nonBillable: 1.5 * H });

    const acmeOnly = await readTeamCharts(ctxOf("owner"), { period: "this", clientId: acme });
    expect(acmeOnly.hours!.byProject.map((b) => b.name)).toEqual(["Delta", "Foxtrot", "Kilo"]);
    expect(acmeOnly.tasks).toMatchObject({ open: 5, done: 5 });

    // The last 3 months hold Foxtrot's hours of 40 days ago too.
    const three = await readTeamCharts(ctxOf("owner"), { period: "3m" });
    expect(three.hours!.byProject.find((b) => b.name === "Foxtrot")!.parts.billable / H).toBe(4);
  });

  it("tells a member who reaches no project that there are hours on none, whatever the period shows", async () => {
    // Slice 150: with neither, `/reports` is one box and no period to choose.
    const lone = await f.platform.client.create({ data: { tenantId: f.tenantId, name: "Omega" } });
    const nobody = await customMember("looseonly", ["report:view_portfolio", "project:view", "time:view_team"], {
      clientId: lone.id,
    });
    expect((await readTeamCharts(nobody, { period: "last" })).hours).toMatchObject({ byProject: [], onlyLoose: true });
    expect((await readTeamCharts(nobody, { period: "last", clientId: lone.id })).hours!.onlyLoose).toBe(false);
    expect((await readTeamCharts(ctxOf("owner"), { period: "last" })).hours!.onlyLoose).toBe(false);
    // Hours older than the longest period one can choose would be four empty charts again,
    // and so would an entry stopped in the second it was started.
    const later = new Date(Date.now() + 130 * DAY);
    await hours(null, 0, localDateString(later, "Europe/Stockholm"), false);
    expect((await readTeamCharts(nobody, { period: "this" }, later)).hours).toMatchObject({ byProject: [], onlyLoose: false });
  });

  it("meters each running project's active budget, the most used first, as a percent", async () => {
    const c = await readTeamCharts(ctxOf("owner"), { period: "this" });
    expect(c.budgets!.map((b) => [b.name, b.percent])).toEqual([
      ["Bravo", 150],
      ["Foxtrot", 25],
      ["Delta", 20],
      ["Echo", 20],
    ]);
    const acmeOnly = await readTeamCharts(ctxOf("owner"), { period: "this", clientId: acme });
    expect(acmeOnly.budgets!.map((b) => b.name)).toEqual(["Foxtrot", "Delta"]);
  });

  it("draws nothing a member's codes do not reach — and only their scope's hours", async () => {
    const none = await readTeamCharts(scoped, { period: "this" });
    expect(none.show).toEqual({ tasks: false, hours: false, budget: false });
    expect([none.tasks, none.hours, none.budgets]).toEqual([null, null, null]);

    const beta = await readTeamCharts(hoursOnBeta, { period: "this" });
    expect(beta.show).toEqual({ tasks: true, hours: true, budget: false });
    expect(beta.budgets).toBeNull();
    expect(beta.tasks).toMatchObject({ open: 0, late: 0, done: 0 });
    // Bravo's hours and the no-project half hour (`/time/team`'s rule) — never Acme's.
    expect(beta.hours!.byProject.map((b) => [b.name, b.parts.billable / H, b.parts.nonBillable / H])).toEqual([
      ["Bravo", 1.5, 0],
      [null, 0, 0.5],
    ]);
    // A client outside the member's scope narrows to nothing — never widens.
    const widened = await readTeamCharts(hoursOnBeta, { period: "this", clientId: acme });
    expect(widened.hours!.byProject).toEqual([]);
    expect(widened.tasks).toMatchObject({ open: 0, done: 0 });
  });

  it("hides a view whose MODULE is switched off, whatever the role holds", async () => {
    for (const [key, show] of [
      ["module.time.enabled", { tasks: true, hours: false, budget: false }],
      ["module.work.enabled", { tasks: false, hours: true, budget: true }],
    ] as const) {
      await f.platform.tenantPreference.create({ data: { tenantId: f.tenantId, key, value: false } });
      try {
        const c = await readTeamCharts(ctxOf("owner"), { period: "this" });
        expect(c.show, key).toEqual(show);
        expect(c.hours === null, key).toBe(!show.hours);
        expect(c.tasks === null, key).toBe(!show.tasks);
      } finally {
        await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key } });
      }
    }
  });
});
