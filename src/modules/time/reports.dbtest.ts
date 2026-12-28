import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";
import { withTenant } from "@/db";
import { DomainError } from "@/lib/domain-error";
import { setupTenant } from "@/members/dbtest-fixture";
import { createRole, setRolePermissions } from "@/members/roles";
import { changeItemVisibility, createItem, deleteItem } from "@/modules/work";

import {
  acknowledgeNotice,
  agreementConsumption,
  archiveReport,
  checkBudgetAlerts,
  createBudget,
  createEntry,
  createRateCard,
  deleteEntry,
  deleteReport,
  generateReport,
  getNoticeStatus,
  getProjectBudget,
  listReports,
  projectItemSpent,
  projectRollup,
  publishReport,
  regenerateReport,
  repriceRateCard,
  resetTimeDefaultsMemo,
  startTimer,
  teamRollup,
  unpublishReport,
} from "./index";

/**
 * D3 published reports, budgets + alerts, rollups and the reprice command
 * against the real database and the real app_runtime role: snapshots are
 * member-free and INTERNAL-name-folded by construction, publish is one
 * audited tx and the 4-term gate shows a contact exactly the published
 * reports of its enabled project, published rows are immutable/archive-
 * only, budget thresholds alert once per (period, threshold) through
 * notify.emit, rollups reconcile with the rows, and reprice touches only
 * unlocked entries pointing at the card.
 */

let f: Awaited<ReturnType<typeof setupTenant>>;
let acme: string;
let project: string;
let visibleTask: string;
let internalTask: string;
let maintenance: string; // CLIENT_VISIBLE agreement
let secret: string; // INTERNAL agreement
let projectCard: string;
const contact = { id: randomUUID() };

const ownerCtx = () => ({ tenantId: f.tenantId, actor: f.seats.owner.actor });
const managerCtx = () => ({ tenantId: f.tenantId, actor: f.seats.manager.actor });
const employeeCtx = () => ({ tenantId: f.tenantId, actor: f.seats.employee.actor });

const domainCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
};
const authzReason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof AuthzError) return e.reason;
    throw e;
  }
};
const at = (s: string) => new Date(`${s}:00Z`);

beforeAll(async () => {
  resetTimeDefaultsMemo();
  f = await setupTenant("reports");
  acme = randomUUID();
  project = randomUUID();
  maintenance = randomUUID();
  secret = randomUUID();
  await f.platform.client.create({ data: { id: acme, tenantId: f.tenantId, name: "Acme" } });
  await f.platform.project.create({
    data: { id: project, tenantId: f.tenantId, clientId: acme, key: "ACME", name: "Acme site", billingCurrency: "SEK", portalEnabled: true },
  });
  await f.platform.service.createMany({
    data: [
      { id: maintenance, tenantId: f.tenantId, clientId: acme, name: "Maintenance", kind: "RECURRING", billingInterval: "MONTHLY", visibility: "CLIENT_VISIBLE" },
      { id: secret, tenantId: f.tenantId, clientId: acme, name: "Secret retainer", kind: "RECURRING", billingInterval: "MONTHLY", visibility: "INTERNAL" },
    ],
  });
  await f.platform.contact.create({
    data: { id: contact.id, tenantId: f.tenantId, clientId: acme, name: "Carol", email: `carol-${randomUUID().slice(0, 8)}@test.invalid`, portalStatus: "ACTIVE" },
  });
  visibleTask = (await createItem(ownerCtx(), { projectId: project, title: "Visible task" })).id;
  await changeItemVisibility(ownerCtx(), visibleTask, "CLIENT_VISIBLE");
  internalTask = (await createItem(ownerCtx(), { projectId: project, title: "Internal task" })).id;

  for (const ctx of [ownerCtx(), managerCtx(), employeeCtx()]) {
    const s = await getNoticeStatus(ctx);
    await acknowledgeNotice(ctx, s.notice!.id);
  }
  projectCard = (
    await createRateCard(ownerCtx(), { kind: "BILL", scope: "PROJECT", projectId: project, amount: "1000", currency: "SEK", effectiveFrom: "2026-01-01" })
  ).id;
  // Entries: e1 visible task 2 h · e2 internal task 1 h (both 08-03);
  // e3 Maintenance 1.5 h · e4 Secret retainer 0.5 h by the manager (08-04);
  // e5 non-billable 1 h (08-05).
  await createEntry(ownerCtx(), { workItemId: visibleTask, startedAt: at("2026-08-03T08:00"), stoppedAt: at("2026-08-03T10:00") });
  await createEntry(ownerCtx(), { workItemId: internalTask, startedAt: at("2026-08-03T10:00"), stoppedAt: at("2026-08-03T11:00") });
  await createEntry(ownerCtx(), { projectId: project, serviceId: maintenance, description: "Patching", startedAt: at("2026-08-04T08:00"), stoppedAt: at("2026-08-04T09:30") });
  await createEntry(managerCtx(), { projectId: project, serviceId: secret, description: "Retainer work", startedAt: at("2026-08-04T10:00"), stoppedAt: at("2026-08-04T10:30") });
  await createEntry(ownerCtx(), { projectId: project, description: "Internal sync", billable: false, startedAt: at("2026-08-05T08:00"), stoppedAt: at("2026-08-05T09:00") });
}, 90_000);

afterAll(async () => {
  const db = f.platform;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.time_maintenance', 'on', true)`;
    await tx.$executeRaw`SELECT set_config('app.time_lock_bypass', 'on', true)`;
    await tx.timeReport.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.budgetAlert.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.projectBudget.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.timeEntry.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.rateCard.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.projectTimeSummary.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.staffNoticeAcknowledgment.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.staffNotice.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.workType.deleteMany({ where: { tenantId: f.tenantId } });
  });
  await db.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await db.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItemActivity.deleteMany({ where: { tenantId: f.tenantId } });
  // Children first: `work_item.parent_id` is ON DELETE RESTRICT, and the
  // EPIC case at the end of this file plants an epic with a task under it.
  await db.workItem.deleteMany({ where: { tenantId: f.tenantId, parentId: { not: null } } });
  await db.workItem.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workflowState.deleteMany({ where: { tenantId: f.tenantId } });
  await db.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await db.service.deleteMany({ where: { tenantId: f.tenantId } });
  await db.project.deleteMany({ where: { tenantId: f.tenantId } });
  await db.client.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantCounter.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  resetTimeDefaultsMemo();
  await f.cleanup();
}, 60_000);

describe("TimeReport (D3) — member-free, INTERNAL names folded, publish = one tx, 4-term gate, immutable", () => {
  let byItem: string;
  let byService: string;

  it("folds INTERNAL tasks and agreements into one 'other' line; totals reconcile; no member key anywhere", async () => {
    const r = await generateReport(ownerCtx(), {
      projectId: project,
      title: "August by task",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
      groupBy: "WORK_ITEM",
      includeAmounts: true,
    });
    byItem = r.id;
    const json = JSON.stringify(r.snapshot);
    expect(json).not.toContain("Internal task");
    expect(json).not.toContain("Secret retainer");
    expect(json).not.toContain("member");
    const visible = r.snapshot.lines.find((l) => l.kind === "work_item");
    expect(visible && visible.kind === "work_item" ? visible.ref : null).toBe("ACME-1");
    expect(visible?.seconds).toBe(7200);
    const other = r.snapshot.lines.find((l) => l.kind === "other");
    expect(other?.seconds).toBe(3600 + 5400 + 1800);
    expect(r.totalSeconds).toBe(18000); // billable only (includeNonBillable false)
    expect(r.billableAmount).toBe("5000.00"); // 5 h × 1000
    expect(r.status).toBe("DRAFT");

    const s = await generateReport(ownerCtx(), {
      projectId: project,
      title: "August by agreement",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
      groupBy: "SERVICE",
    });
    byService = s.id;
    const svc = s.snapshot.lines.find((l) => l.kind === "service");
    expect(svc && svc.kind === "service" ? svc.label : null).toBe("Maintenance");
    expect(svc?.seconds).toBe(5400);
    expect(s.snapshot.lines.find((l) => l.kind === "other")?.seconds).toBe(7200 + 3600 + 1800);
    expect(JSON.stringify(s.snapshot)).not.toContain("Secret retainer");
    expect(s.billableAmount).toBeNull(); // includeAmounts false
    expect(s.snapshot.totals).toEqual({ seconds: 18000, billableSeconds: 18000 });

    const d = await generateReport(ownerCtx(), {
      projectId: project,
      title: "August by day",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
      groupBy: "DAY",
      includeNonBillable: true,
    });
    expect(d.snapshot.lines.map((l) => (l.kind === "day" ? l.date : "?"))).toEqual(["2026-08-03", "2026-08-04", "2026-08-05"]);
    expect(d.totalSeconds).toBe(21600);
    await deleteReport(ownerCtx(), d.id);

    expect(await authzReason(generateReport(employeeCtx(), { projectId: project, title: "x", periodStart: "2026-08-01", periodEnd: "2026-08-31" }))).toBe("FORBIDDEN");
  });

  it("publish flips status + visibility in one audited tx; the contact sees exactly the published report; unpublish/republish/archive", async () => {
    const published = await publishReport(ownerCtx(), byItem);
    expect(published.status).toBe("PUBLISHED");
    expect(published.visibility).toBe("CLIENT_VISIBLE");
    expect(published.publishedAt).not.toBeNull();
    expect(await f.audits("time_report.published")).toHaveLength(1);

    const seenBy = () =>
      withTenant(f.tenantId, { type: "contact", id: contact.id, clientId: acme }, async (tx) => {
        const rows = await tx.timeReport.findMany({ select: { id: true, snapshot: true } });
        for (const r of rows) expect(JSON.stringify(r.snapshot)).not.toContain("member");
        return rows.map((r) => r.id);
      });
    expect(await seenBy()).toEqual([byItem]); // the draft byService is not visible

    await unpublishReport(ownerCtx(), byItem);
    expect(await seenBy()).toEqual([]);
    await publishReport(ownerCtx(), byItem); // republish
    expect(await seenBy()).toEqual([byItem]);

    // Immutable once published: app and database agree.
    expect(await domainCode(regenerateReport(ownerCtx(), byItem, { title: "changed" }))).toBe("REPORT_IMMUTABLE");
    expect(await domainCode(deleteReport(ownerCtx(), byItem))).toBe("REPORT_IMMUTABLE");
    await expect(f.platform.timeReport.update({ where: { id: byItem }, data: { title: "tamper" } })).rejects.toThrow(/REPORT_IMMUTABLE/);
    await expect(f.platform.timeReport.delete({ where: { id: byItem } })).rejects.toThrow(/REPORT_IMMUTABLE/);

    await archiveReport(ownerCtx(), byItem);
    const archived = (await listReports(ownerCtx(), project)).find((r) => r.id === byItem);
    expect(archived?.status).toBe("ARCHIVED");
    expect(archived?.visibility).toBe("INTERNAL");
    expect(await seenBy()).toEqual([]);

    // A draft archive is an honest delete; a draft can be regenerated first.
    const regenerated = await regenerateReport(ownerCtx(), byService, { title: "August by agreement (v2)", includeAmounts: true });
    expect(regenerated.title).toBe("August by agreement (v2)");
    expect(regenerated.billableAmount).toBe("5000.00");
    await archiveReport(ownerCtx(), byService);
    expect((await listReports(ownerCtx(), project)).map((r) => r.id)).not.toContain(byService);
  });
});

describe("budgets + alerts", () => {
  it("HOURS budget: burn reconciles; thresholds alert once per period through notify.emit; a new budget archives the old", async () => {
    const hours = await createBudget(ownerCtx(), { projectId: project, kind: "HOURS", amount: "10", thresholds: [50, 100], notifyMemberIds: [f.seats.owner.memberId] });
    expect(hours.status).toBe("ACTIVE");
    const view = await getProjectBudget(ownerCtx(), project);
    expect(view?.burn.seconds).toBe(18000); // billable only
    expect(view?.burn.percent).toBe(50);
    expect(view?.burn.periodKey).toBe("ALL");

    const first = await checkBudgetAlerts(f.tenantId);
    expect(first.alerts).toBe(1); // 50 %
    expect((await checkBudgetAlerts(f.tenantId)).alerts).toBe(0); // dedupe
    const notifications = await f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "budget.threshold_reached" } });
    // From the budget's own list, before anybody who would hear without one.
    expect(notifications.map((n) => [n.receiverId, n.reason])).toEqual([[f.seats.owner.memberId, "BUDGET_WATCHER"]]);
    expect(await f.audits("budget.alert_sent")).toHaveLength(1);

    const money = await createBudget(ownerCtx(), { projectId: project, kind: "MONEY", amount: "4000", thresholds: [50, 100], notifyMemberIds: [f.seats.owner.memberId] });
    expect(money.currency).toBe("SEK");
    const old = await f.platform.projectBudget.findFirst({ where: { id: hours.id } });
    expect(old?.status).toBe("ARCHIVED");
    const burn = (await getProjectBudget(ownerCtx(), project))?.burn;
    expect(burn?.amount).toBe("5000.00");
    expect(burn?.percent).toBe(125);
    expect(burn?.otherCurrencySeconds).toBe(0);
    expect((await checkBudgetAlerts(f.tenantId)).alerts).toBe(2); // 50 and 100 for the new budget
    expect(await authzReason(createBudget(employeeCtx(), { projectId: project, kind: "HOURS", amount: "1" }))).toBe("FORBIDDEN");
  });

  it("an alert goes out once, so to somebody who can read it: the list, else the lead, else the owners (C117)", async () => {
    // The list is whoever made the budget, and nothing takes them off it when
    // they leave the project: here it names the employee, who reaches nothing.
    const alerted = async (kind: "HOURS" | "MONEY" = "HOURS") => {
      const budget = await createBudget(ownerCtx(), {
        projectId: project,
        kind,
        amount: kind === "HOURS" ? "10" : "4000",
        thresholds: [50],
        notifyMemberIds: [f.seats.employee.memberId],
      });
      expect((await checkBudgetAlerts(f.tenantId)).alerts).toBe(1);
      const rows = await f.platform.notification.findMany({ where: { tenantId: f.tenantId, entityId: budget.id } });
      return rows.map((r) => [r.receiverId, r.reason]);
    };
    const leadIs = (memberId: string | null) =>
      f.platform.project.update({ where: { id: project }, data: { leadMemberId: memberId } });
    expect(await alerted()).toEqual([[f.seats.owner.memberId, "OWNER"]]);
    // A lead who lacks any one of what the page that draws a budget asks for is
    // passed over: telling them alone would end the search with somebody it says
    // nothing to. The rates are not among them: without them the tab still says
    // "80 %", of a budget in money too.
    const { memberRoles } = await f.platform.member.findUniqueOrThrow({
      where: { id: f.seats.manager.memberId },
      select: { memberRoles: { select: { roleId: true } } },
    });
    const own = await f.platform.role.create({ data: { tenantId: f.tenantId, name: "Budgets, no rates" }, select: { id: true } });
    const holds = async (...wanted: string[]) => {
      const codes = await f.platform.permission.findMany({ where: { code: { in: wanted } }, select: { id: true } });
      expect(codes).toHaveLength(wanted.length);
      await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId: own.id } });
      await f.platform.rolePermission.createMany({
        data: codes.map((c) => ({ tenantId: f.tenantId, roleId: own.id, permissionId: c.id, source: "TENANT_GRANT" as const })),
      });
    };
    const theirRoles = { where: { tenantId: f.tenantId, memberId: f.seats.manager.memberId } };
    await leadIs(f.seats.manager.memberId);
    try {
      expect(await alerted("MONEY")).toEqual([[f.seats.manager.memberId, "PROJECT_LEAD"]]);
      await f.platform.memberRole.deleteMany(theirRoles);
      await f.platform.memberRole.create({ data: { ...theirRoles.where, roleId: own.id } });
      const asked = ["project:view", "budget:view", "time:view_team"];
      for (const missing of asked) {
        await holds("client:view_all", ...asked.filter((code) => code !== missing));
        expect(await alerted(), missing).toEqual([[f.seats.owner.memberId, "OWNER"]]);
      }
      await holds("client:view_all", ...asked);
      expect(await alerted("HOURS")).toEqual([[f.seats.manager.memberId, "PROJECT_LEAD"]]);
      expect(await alerted("MONEY")).toEqual([[f.seats.manager.memberId, "PROJECT_LEAD"]]);
    } finally {
      await f.platform.memberRole.deleteMany(theirRoles);
      await f.platform.memberRole.createMany({ data: memberRoles.map((r) => ({ ...theirRoles.where, roleId: r.roleId })) });
      await leadIs(null);
    }
  });

  it("while Time is switched off no alert is sent, or spent: it goes out when Time is back", async () => {
    await createBudget(ownerCtx(), { projectId: project, kind: "HOURS", amount: "10", thresholds: [50] });
    const off = { tenantId: f.tenantId, key: "module.time.enabled" };
    await f.platform.tenantPreference.create({ data: { ...off, value: false } });
    try {
      expect(await checkBudgetAlerts(f.tenantId)).toEqual({ checked: 0, alerts: 0 });
    } finally {
      await f.platform.tenantPreference.deleteMany({ where: off });
    }
    expect((await checkBudgetAlerts(f.tenantId)).alerts).toBe(1);
  });
});

describe("rollups", () => {
  it("project rollup reconciles with the rows and masks money for non-holders; team + agreement sums", async () => {
    const r = await projectRollup(ownerCtx(), project, { from: "2026-08-01", to: "2026-08-31" });
    // What an estimate is measured against is every hour on a task that is still there, or on none,
    // whatever month is shown (slice 154). None of August's is on a deleted one.
    const empty = await projectRollup(ownerCtx(), project, { from: "2019-01-01", to: "2019-01-31" });
    expect(empty.totals.seconds).toBe(0);
    expect(empty.totals.loggedEver).toBe(r.totals.loggedEver);
    expect(r.totals.loggedEver).toBeGreaterThanOrEqual(r.totals.seconds);
    expect(r.totals.seconds).toBeGreaterThan(0);
    expect(r.totals.seconds).toBe(21600);
    expect(r.totals.billableSeconds).toBe(18000);
    expect([r.billingCurrency, r.totals.amounts]).toEqual(["SEK", [{ currency: "SEK", amount: "5000.00" }]]);
    expect(r.byMember).toHaveLength(2);
    expect(r.byMember.reduce((s, l) => s + l.seconds, 0)).toBe(21600);
    expect(r.byAgreement.find((l) => l.label === "Maintenance")?.seconds).toBe(5400);
    expect(r.byAgreement.find((l) => l.label === "Secret retainer")?.seconds).toBe(1800);
    expect(r.byItem.find((l) => l.label.startsWith("ACME-1"))?.seconds).toBe(7200);
    expect(r.costBuckets.reduce((s, b) => s + b.seconds, 0)).toBe(21600);
    expect(await authzReason(projectRollup(employeeCtx(), project, { from: "2026-08-01", to: "2026-08-31" }))).toBe("FORBIDDEN");

    const team = await teamRollup(managerCtx(), { from: "2026-08-01", to: "2026-08-31" });
    expect(team.reduce((s, l) => s + l.seconds, 0)).toBe(21600);
    expect(team.some((l) => l.memberId === f.seats.manager.memberId && l.seconds === 1800)).toBe(true);

    const c = await agreementConsumption(ownerCtx(), maintenance, { from: "2026-08-01", to: "2026-08-31" });
    expect(c.seconds).toBe(5400);
    expect(c.hours).toBe(1.5);
    expect(c.amounts).toEqual([{ currency: "SEK", amount: "1500.00" }]);
  });

  it("measures every hour logged against every task's estimate: an archived one's too, a deleted one's no more (slice 154)", async () => {
    const all = async () => {
      const { estimateMinutes, loggedEver } = (await projectRollup(ownerCtx(), project, { from: "2026-08-01", to: "2026-08-31" })).totals;
      return [estimateMinutes ?? 0, loggedEver] as const;
    };
    const [estimated, logged] = await all();
    const { id } = await createItem(ownerCtx(), { projectId: project, title: "Estimated" });
    const is = (data: { estimateMinutes?: number; archivedAt?: Date; deletedAt?: Date }) => f.platform.workItem.update({ where: { id }, data });
    await is({ estimateMinutes: 120 });
    const onIt = await createEntry(ownerCtx(), { workItemId: id, durationText: "30m", localDate: "2026-08-20", billable: false });
    expect(await all()).toEqual([estimated + 120, logged + 1800]);
    // An hour on no task stays, whatever happens to the tasks.
    const onNone = await createEntry(ownerCtx(), { projectId: project, durationText: "15m", localDate: "2026-08-20", billable: false, description: "Meeting" });
    await is({ archivedAt: new Date() });
    expect(await all()).toEqual([estimated + 120, logged + 2700]);
    await is({ deletedAt: new Date() });
    expect(await all()).toEqual([estimated, logged + 900]);
    for (const e of [onIt, onNone]) await deleteEntry(ownerCtx(), e.id);
    expect(await all()).toEqual([estimated, logged]);
  });
});

describe("reprice", () => {
  it("re-resolves only unlocked entries pointing at the card in scope; locked ones are skipped and counted", async () => {
    await createRateCard(ownerCtx(), { kind: "BILL", scope: "PROJECT", projectId: project, amount: "1500", currency: "SEK", effectiveFrom: "2026-08-04", closeOpen: true });
    const before = await f.platform.timeEntry.findMany({ where: { tenantId: f.tenantId, billRateCardId: projectCard }, select: { id: true, localDate: true } });
    expect(before).toHaveLength(4); // e1..e4 (e5 is non-billable, no bill card)

    const fromDate = await repriceRateCard(ownerCtx(), { rateCardId: projectCard, mode: "FROM_DATE", fromDate: "2026-08-04" });
    expect(fromDate).toEqual({ repriced: 2, skippedLocked: 0 }); // e3, e4
    const after = await f.platform.timeEntry.findMany({ where: { tenantId: f.tenantId, projectId: project, billable: true }, select: { localDate: true, billRate: true } });
    for (const e of after) {
      const day = e.localDate.toISOString().slice(0, 10);
      expect(Number(e.billRate), day).toBe(day >= "2026-08-04" ? 1500 : 1000);
    }

    // Lock e1, then reprice ALL_UNBILLED on the old card: e2 repriced (stays 1000 —
    // the 08-03 resolution is still the old card), e1 skipped and counted.
    const e1 = before.find((e) => e.localDate.toISOString().startsWith("2026-08-03"))!;
    await f.platform.timeEntry.update({ where: { id: e1.id }, data: { lockedReason: "INVOICED", lockedAt: new Date() } });
    const all = await repriceRateCard(ownerCtx(), { rateCardId: projectCard, mode: "ALL_UNBILLED" });
    expect(all.skippedLocked).toBe(1);
    expect(all.repriced).toBe(1);
    const audit = await f.audits("time_entry.repriced");
    expect(audit).toHaveLength(2);
    expect(await authzReason(repriceRateCard(managerCtx(), { rateCardId: projectCard, mode: "ALL_UNBILLED" }))).toBe("FORBIDDEN"); // CA only
  });
});

/**
 * The board card's Σ spent (`projectItemSpent`): the team's finished
 * seconds per task with time:view_team, the member's OWN with time:track
 * alone, null with neither — scope asserted first, project-level rows and
 * running timers never counted. LAST in this file on purpose: it adds an
 * employee entry the rollup totals above do not expect.
 */
describe("Σ spent per task (board cards)", () => {
  it("team figure for time:view_team, own figure for time:track alone, null for neither, NOT_FOUND out of scope", async () => {
    // Before the employee's row: the owner's 2 h on the visible task and
    // 1 h on the internal one (the fixture); the project-level rows and
    // the manager's retainer row have no task and never appear.
    const before = await projectItemSpent(ownerCtx(), project);
    expect(before?.scope).toBe("team");
    expect(before?.seconds[visibleTask]).toBe(7200);
    expect(before?.seconds[internalTask]).toBe(3600);
    expect(Object.keys(before?.seconds ?? {})).toHaveLength(2);

    // The employee is unassigned in this fixture: the project is not in
    // scope, and the read says NOT_FOUND before it says anything else.
    expect(await authzReason(projectItemSpent(employeeCtx(), project))).toBe("NOT_FOUND");

    // Assigned, the employee (time:track, no time:view_team) sees their own
    // finished time only; the owner's team figure now includes it, and a
    // RUNNING timer of theirs counts for no one.
    await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId: f.seats.employee.memberId, clientId: acme } });
    try {
      await createEntry(employeeCtx(), { workItemId: visibleTask, startedAt: at("2026-08-06T08:00"), stoppedAt: at("2026-08-06T08:30") });
      await startTimer(employeeCtx(), { workItemId: internalTask });
      const own = await projectItemSpent(employeeCtx(), project);
      expect(own).toEqual({ scope: "own", seconds: { [visibleTask]: 1800 } });
      const team = await projectItemSpent(ownerCtx(), project);
      expect(team?.seconds[visibleTask]).toBe(9000);
      expect(team?.seconds[internalTask]).toBe(3600);
      // A manager (time:view_team, not the owner) gets the TEAM figure —
      // the owner's and the employee's seconds alike, not merely a resolve.
      const manager = await projectItemSpent(managerCtx(), project);
      expect(manager?.scope).toBe("team");
      expect(manager?.seconds[visibleTask]).toBe(9000);

      // Fresh members on custom roles, each assigned to the client so the
      // project is in scope, so that the GATE is what decides (review):
      // the fixture's team seats all hold client:view_all and time:track
      // beside time:view_team, so they cannot tell a read gated on the
      // right code from one gated on the wrong one.
      const asRole = async (
        name: string,
        codes: string[],
        check: (ctx: { tenantId: string; actor: { memberId: string } }) => Promise<void>,
      ): Promise<void> => {
        const { roleId } = await createRole({ tenantId: f.tenantId, actor: f.seats.owner.actor, name });
        const userId = randomUUID();
        let memberId: string | null = null;
        try {
          await setRolePermissions({ tenantId: f.tenantId, actor: f.seats.owner.actor, roleId, codes });
          await f.platform.user.create({ data: { id: userId, name, email: `${randomUUID().slice(0, 8)}@test.invalid` } });
          memberId = (await f.platform.member.create({ data: { tenantId: f.tenantId, userId } })).id;
          await f.platform.memberRole.create({ data: { tenantId: f.tenantId, memberId, roleId } });
          await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId, clientId: acme } });
          await check({ tenantId: f.tenantId, actor: { memberId } });
        } finally {
          if (memberId) await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId, memberId } });
          if (memberId) await f.platform.memberRole.deleteMany({ where: { tenantId: f.tenantId, memberId } });
          if (memberId) await f.platform.member.delete({ where: { id: memberId } });
          await f.platform.user.deleteMany({ where: { id: userId } });
          await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId } });
          await f.platform.role.delete({ where: { id: roleId } });
        }
      };
      // time:view_team ALONE is the team gate: no time:track, no client:view_all.
      await asRole("Team time only", ["time:view_team"], async (ctx) => {
        const r = await projectItemSpent(ctx, project);
        expect(r?.scope).toBe("team");
        expect(r?.seconds[visibleTask]).toBe(9000);
      });
      // The admin shape — client:view_all and time:track, no time:view_team —
      // is OWN (and this member has no rows): the wide client scope is not
      // the time gate.
      await asRole("Admin shape", ["client:view_all", "time:track"], async (ctx) => {
        expect(await projectItemSpent(ctx, project)).toEqual({ scope: "own", seconds: {} });
      });
      // Neither permission: in scope, and no figure at all.
      await asRole("Viewer only", [], async (ctx) => {
        expect(await projectItemSpent(ctx, project)).toBeNull();
      });
    } finally {
      await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId, memberId: f.seats.employee.memberId, clientId: acme } });
    }
  });
});

/**
 * A SNAPSHOT IS FROZEN; THE TASK'S VISIBILITY IS NOT (Phase 3 slice 72).
 * A report folds a private task into "other" when it is GENERATED, which
 * says nothing about the day it is PUBLISHED: a draft generated while a
 * task was shared, published after the task was made private, would put
 * the task's title on the client's portal — and so would republishing
 * an unpublished report. `publishReport` checks every task and epic line
 * against the task's visibility NOW and refuses REPORT_NAMES_PRIVATE_TASK.
 *
 * LAST in this file, after the Σ-spent block: the EPIC case adds a time
 * entry that the rollup and Σ figures above do not expect, and every case
 * restores the fixture's `visibleTask` to shared in a `finally`.
 */
describe("publish refuses a snapshot that names a task made private since (slice 72)", () => {
  const seenBy = () =>
    withTenant(f.tenantId, { type: "contact", id: contact.id, clientId: acme }, (tx) =>
      tx.timeReport.findMany({ select: { id: true } }),
    ).then((rows) => rows.map((r) => r.id));
  const rowOf = (id: string) =>
    f.platform.timeReport.findUniqueOrThrow({ where: { id }, select: { status: true, visibility: true } });
  const publishedEvents = async (id: string) =>
    (await f.audits("time_report.published")).filter((e) => e.targetId === id).length;

  it("a DRAFT that named a shared task is refused once the task is private, and publishes once it is shared again", async () => {
    const draft = await generateReport(ownerCtx(), {
      projectId: project,
      title: "August, named task",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
      groupBy: "WORK_ITEM",
    });
    // The precondition: the snapshot NAMES the task (ACME-1 is `visibleTask`).
    expect(draft.snapshot.lines.some((l) => l.kind === "work_item" && l.ref === "ACME-1")).toBe(true);
    try {
      await changeItemVisibility(ownerCtx(), visibleTask, "INTERNAL");
      expect(await domainCode(publishReport(ownerCtx(), draft.id))).toBe("REPORT_NAMES_PRIVATE_TASK");
      // Nothing moved: still a draft, still internal, nothing audited, nothing on the portal.
      expect(await rowOf(draft.id)).toEqual({ status: "DRAFT", visibility: "INTERNAL" });
      expect(await publishedEvents(draft.id)).toBe(0);
      expect(await seenBy()).not.toContain(draft.id);

      // The positive twin: the same draft, the task shared again.
      await changeItemVisibility(ownerCtx(), visibleTask, "CLIENT_VISIBLE");
      const published = await publishReport(ownerCtx(), draft.id);
      expect(published).toMatchObject({ status: "PUBLISHED", visibility: "CLIENT_VISIBLE" });
      expect(await seenBy()).toContain(draft.id);
    } finally {
      await changeItemVisibility(ownerCtx(), visibleTask, "CLIENT_VISIBLE");
    }
  });

  it("a REPUBLISH after an unpublish is refused once the task is private — the report stays off the portal", async () => {
    const report = await generateReport(ownerCtx(), {
      projectId: project,
      title: "August, republished",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
      groupBy: "WORK_ITEM",
    });
    expect(report.snapshot.lines.some((l) => l.kind === "work_item" && l.ref === "ACME-1")).toBe(true);
    try {
      await publishReport(ownerCtx(), report.id);
      await unpublishReport(ownerCtx(), report.id);
      expect(await rowOf(report.id)).toEqual({ status: "PUBLISHED", visibility: "INTERNAL" });
      await changeItemVisibility(ownerCtx(), visibleTask, "INTERNAL");
      expect(await domainCode(publishReport(ownerCtx(), report.id))).toBe("REPORT_NAMES_PRIVATE_TASK");
      expect(await rowOf(report.id)).toEqual({ status: "PUBLISHED", visibility: "INTERNAL" });
      // One publish event — the first; the refused republish wrote none.
      expect(await publishedEvents(report.id)).toBe(1);
      expect(await seenBy()).not.toContain(report.id);
    } finally {
      await changeItemVisibility(ownerCtx(), visibleTask, "CLIENT_VISIBLE");
    }
  });

  it("an EPIC-grouped draft whose epic went private is refused — the epic line is checked, not only task lines", async () => {
    // An epic with a task under it, both shared, and time on the TASK:
    // grouped by epic, the snapshot's only named line is the EPIC's.
    const epicId = (await createItem(ownerCtx(), { projectId: project, title: "Relaunch epic" })).id;
    await f.platform.workItem.update({ where: { id: epicId }, data: { type: "EPIC" }, select: { id: true } });
    await changeItemVisibility(ownerCtx(), epicId, "CLIENT_VISIBLE");
    const child = (await createItem(ownerCtx(), { projectId: project, title: "Relaunch page", parentId: epicId })).id;
    const epicNumber = (await f.platform.workItem.findUniqueOrThrow({ where: { id: epicId }, select: { number: true } })).number;
    // July: outside every August figure above.
    await createEntry(ownerCtx(), { workItemId: child, startedAt: at("2026-07-10T08:00"), stoppedAt: at("2026-07-10T09:00") });
    const draft = await generateReport(ownerCtx(), {
      projectId: project,
      title: "July by epic",
      periodStart: "2026-07-01",
      periodEnd: "2026-07-31",
      groupBy: "EPIC",
    });
    expect(draft.snapshot.lines.map((l) => (l.kind === "epic" ? l.ref : l.kind))).toEqual([`ACME-${epicNumber}`]);

    // Private, children first (the downgrade trigger insists).
    await changeItemVisibility(ownerCtx(), child, "INTERNAL");
    await changeItemVisibility(ownerCtx(), epicId, "INTERNAL");
    expect(await domainCode(publishReport(ownerCtx(), draft.id))).toBe("REPORT_NAMES_PRIVATE_TASK");
    expect(await rowOf(draft.id)).toEqual({ status: "DRAFT", visibility: "INTERNAL" });
    expect(await publishedEvents(draft.id)).toBe(0);
  });

  it("a SOFT-DELETED shared subtask under a parent made private since is refused — its own flag is not enough (review)", async () => {
    // A shared parent, a shared subtask with time on it (June: outside
    // every figure above), a draft that names the SUBTASK. Then the
    // subtask is deleted — it keeps CLIENT_VISIBLE; a make-private leaves
    // soft-deleted rows alone — and the parent is made private.
    const parentId = (await createItem(ownerCtx(), { projectId: project, title: "Landing page" })).id;
    await changeItemVisibility(ownerCtx(), parentId, "CLIENT_VISIBLE");
    const subId = (await createItem(ownerCtx(), { projectId: project, title: "Landing hero copy", parentId })).id;
    const sub = await f.platform.workItem.findUniqueOrThrow({ where: { id: subId }, select: { number: true, visibility: true } });
    expect(sub.visibility).toBe("CLIENT_VISIBLE");
    await createEntry(ownerCtx(), { workItemId: subId, startedAt: at("2026-06-10T08:00"), stoppedAt: at("2026-06-10T09:00") });
    const draft = await generateReport(ownerCtx(), {
      projectId: project,
      title: "June, a deleted subtask",
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
      groupBy: "WORK_ITEM",
    });
    expect(draft.snapshot.lines.some((l) => l.kind === "work_item" && l.ref === `ACME-${sub.number}`)).toBe(true);
    await deleteItem(ownerCtx(), subId);
    await changeItemVisibility(ownerCtx(), parentId, "INTERNAL");
    // The subtask's own row still says CLIENT_VISIBLE — which is exactly
    // why the check must look above it.
    expect(
      (await f.platform.workItem.findUniqueOrThrow({ where: { id: subId }, select: { visibility: true } })).visibility,
    ).toBe("CLIENT_VISIBLE");
    expect(await domainCode(publishReport(ownerCtx(), draft.id))).toBe("REPORT_NAMES_PRIVATE_TASK");
    expect(await rowOf(draft.id)).toEqual({ status: "DRAFT", visibility: "INTERNAL" });
    expect(await publishedEvents(draft.id)).toBe(0);
  });

  it("the positive twin: a SOFT-DELETED shared subtask under a STILL-shared parent publishes — shared and then deleted was still shared", async () => {
    // May: no other case uses it (June's deleted subtask sits under a
    // parent made private and would be refused for the wrong reason).
    const parentId = (await createItem(ownerCtx(), { projectId: project, title: "Pricing page" })).id;
    await changeItemVisibility(ownerCtx(), parentId, "CLIENT_VISIBLE");
    const subId = (await createItem(ownerCtx(), { projectId: project, title: "Pricing table copy", parentId })).id;
    const sub = await f.platform.workItem.findUniqueOrThrow({ where: { id: subId }, select: { number: true } });
    await createEntry(ownerCtx(), { workItemId: subId, startedAt: at("2026-05-12T08:00"), stoppedAt: at("2026-05-12T09:00") });
    await deleteItem(ownerCtx(), subId);
    const draft = await generateReport(ownerCtx(), {
      projectId: project,
      title: "May, a deleted subtask under a shared parent",
      periodStart: "2026-05-01",
      periodEnd: "2026-05-31",
      groupBy: "WORK_ITEM",
    });
    // Generated AFTER the delete: still named — its parent is shared.
    expect(draft.snapshot.lines.some((l) => l.kind === "work_item" && l.ref === `ACME-${sub.number}`)).toBe(true);
    const published = await publishReport(ownerCtx(), draft.id);
    expect(published).toMatchObject({ status: "PUBLISHED", visibility: "CLIENT_VISIBLE" });
  });

  it("GENERATED after the parent went private, the deleted subtask is folded into Other and the report publishes — the two sides agree", async () => {
    // April: its own month. Delete, make the parent private, THEN generate:
    // the generator applies publish's rule, so the subtask is not named,
    // and the advice "generate a new report" is one that can work.
    const parentId = (await createItem(ownerCtx(), { projectId: project, title: "About page" })).id;
    await changeItemVisibility(ownerCtx(), parentId, "CLIENT_VISIBLE");
    const subId = (await createItem(ownerCtx(), { projectId: project, title: "About team bios", parentId })).id;
    const sub = await f.platform.workItem.findUniqueOrThrow({ where: { id: subId }, select: { number: true } });
    await createEntry(ownerCtx(), { workItemId: subId, startedAt: at("2026-04-14T08:00"), stoppedAt: at("2026-04-14T09:30") });
    await deleteItem(ownerCtx(), subId);
    await changeItemVisibility(ownerCtx(), parentId, "INTERNAL");
    const draft = await generateReport(ownerCtx(), {
      projectId: project,
      title: "April, after the parent went private",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-30",
      groupBy: "WORK_ITEM",
    });
    expect(draft.snapshot.lines.some((l) => l.kind === "work_item" && l.ref === `ACME-${sub.number}`)).toBe(false);
    expect(draft.snapshot.lines.some((l) => l.kind === "other")).toBe(true);
    expect(JSON.stringify(draft.snapshot)).not.toContain("About team bios");
    const published = await publishReport(ownerCtx(), draft.id);
    expect(published).toMatchObject({ status: "PUBLISHED", visibility: "CLIENT_VISIBLE" });
  });
});
