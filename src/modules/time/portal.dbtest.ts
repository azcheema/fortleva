import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";
import { withTenant, type TenantDb } from "@/db";
import { dateColumn, isoDateOf, localDateString, monthStartOf } from "@/lib/duration";
import { setupTenant, whileHeld } from "@/members/dbtest-fixture";
import { changeItemVisibility, createItem } from "@/modules/work";
import { resolvePortalModuleGates, type PortalPrincipal } from "@/portal";
import { setHoursSharingMode } from "@/projects/service";

import {
  acknowledgeNotice,
  archiveBudget,
  createBudget,
  createEntry,
  createRateCard,
  deleteEntry,
  generateReport,
  getNoticeStatus,
  publishReport,
  resetTimeDefaultsMemo,
  unpublishReport,
  updateBudget,
} from "./index";
import { budgetBurn } from "./budgets";
import { readPortalHours } from "./portal";
import { recomputeProjectMonth } from "./summary";

/**
 * THE HOURS & RETAINER WIDGET AGAINST THE REAL SCHEMA (Phase 3; UI.md
 * §4 item 7; DATA_MODEL §6.15): `project_time_summary` and `time_report`
 * read under a real contact principal, so `portal_gate` decides every
 * row before this code has an opinion.
 *
 * WHAT ONLY A DATABASE CAN SAY: that the three-term gate on the summary
 * hands a contact a month row only while the project shares hours
 * (the visibility is trigger-derived from the mode), that the amount
 * columns are NULL at the database outside BILLABLE_AMOUNT (so a
 * projection bug could not print them), that the four-term gate on
 * `time_report` keeps a draft and an unpublished report out, that a
 * switched-off or another client's project is unreachable rather than
 * filtered, and that the archive term — which the policies do not carry
 * — empties an archived project's widget.
 *
 * THE CENTRAL ASSERTION IS THE SENTINEL WALK, as in every portal
 * dbtest: every fact a client must never read is planted as a string
 * or a number that appears nowhere else — the INTERNAL task's title
 * (folded into "Other work" at generation), the draft report, the
 * unpublished report, the reports and rows of a switched-off project,
 * an archived project and another client's project — and the
 * serialised projection is searched for each.
 *
 * Tenant slug prefix `phrs-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

const run = randomUUID().slice(0, 8);

let f: Awaited<ReturnType<typeof setupTenant>>;
let gates: Awaited<ReturnType<typeof resolvePortalModuleGates>>;
let acme: string;
let beta: string;
let pOn: string;
let pOff: string;
let pArchived: string;
let pBeta: string;
let carol: string;
let dan: string;
let bo: string;
let sue: string;
let sharedTaskId: string;

/** Strings a contact IS meant to read. */
const SHOWN = {
  sharedTask: `Build the header ${run}`,
  report: `July and August ${run}`,
} as const;

/** Strings and figures that exist nowhere but on rows a contact must never reach. */
const S = {
  internalTask: `SENTINELINTERNALTASK-${run}`,
  draftReport: `SENTINELDRAFTREPORT-${run}`,
  unpublishedReport: `SENTINELUNPUBLISHED-${run}`,
  offReport: `SENTINELOFFREPORT-${run}`,
  archivedReport: `SENTINELARCHIVEDREPORT-${run}`,
  betaReport: `SENTINELBETAREPORT-${run}`,
  /** Planted summary rows on the unreachable projects carry this many seconds — a figure no real entry writes. */
  plantedSeconds: "777777",
} as const;

/** The reader's clock: August 2026, so "this month" is a fact and not a race. */
const CLOCK = { now: new Date("2026-08-20T12:00:00Z"), timeZone: "UTC" } as const;

const ctxOf = (seat: "owner" | "employee") => ({ tenantId: f.tenantId, actor: f.seats[seat].actor });

const principal = (contactId: string, clientId = acme): PortalPrincipal => ({
  contactId,
  tenantId: f.tenantId,
  clientId,
  gates,
});

const authzReason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof AuthzError) return e.reason;
    throw e;
  }
};

/** Every sentinel, checked against a serialised projection. */
const expectNoSentinel = (value: unknown) => {
  const json = JSON.stringify(value);
  for (const [name, sentinel] of Object.entries(S)) {
    expect(json, `sentinel ${name} leaked`).not.toContain(sentinel);
  }
  // The names a portal projection may never carry (the tripwire in
  // `portal-projections.test.ts` holds the full list; these are the
  // ones a TIME projection could plausibly reach for).
  for (const key of ["memberId", "billRate", "cost", "costRateCardId", "createdByMemberId", "publishedByMemberId", "internalNotes"]) {
    expect(json, `forbidden key ${key} leaked`).not.toContain(`"${key}"`);
  }
};

beforeAll(async () => {
  resetTimeDefaultsMemo();
  f = await setupTenant("phrs");
  gates = await resolvePortalModuleGates(f.tenantId);
  acme = randomUUID();
  beta = randomUUID();
  pOn = randomUUID();
  pOff = randomUUID();
  pArchived = randomUUID();
  pBeta = randomUUID();
  carol = randomUUID();
  dan = randomUUID();
  bo = randomUUID();
  sue = randomUUID();
  const up = run.slice(0, 3).toUpperCase();

  await f.platform.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: `Acme ${run}` },
      { id: beta, tenantId: f.tenantId, name: `Beta ${run}` },
    ],
  });
  // Every project shares hours from the start, so the planted rows on
  // the unreachable three are CLIENT_VISIBLE by trigger: what keeps them
  // out is the gate's client term, the portal switch and the archive
  // term — never the mode.
  await f.platform.project.createMany({
    data: [
      { id: pOn, tenantId: f.tenantId, clientId: acme, key: `PHR${up}`, name: `Site ${run}`, portalEnabled: true, billingCurrency: "SEK", hoursSharingMode: "HOURS" },
      { id: pOff, tenantId: f.tenantId, clientId: acme, key: `PHO${up}`, name: `Off ${run}`, portalEnabled: false, billingCurrency: "SEK", hoursSharingMode: "HOURS" },
      {
        id: pArchived,
        tenantId: f.tenantId,
        clientId: acme,
        key: `PHA${up}`,
        name: `Archived ${run}`,
        portalEnabled: true,
        billingCurrency: "SEK",
        hoursSharingMode: "HOURS",
        status: "ARCHIVED",
        archivedAt: new Date("2026-01-01T00:00:00Z"),
      },
      { id: pBeta, tenantId: f.tenantId, clientId: beta, key: `PHB${up}`, name: `Beta site ${run}`, portalEnabled: true, billingCurrency: "SEK", hoursSharingMode: "HOURS" },
    ],
  });
  const invitedAt = new Date("2026-09-01T09:00:00Z");
  await f.platform.contact.createMany({
    data: [
      { id: carol, tenantId: f.tenantId, clientId: acme, name: "Carol", email: `phrs-carol-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "ACTIVE", invitedAt, emailVerified: true },
      { id: dan, tenantId: f.tenantId, clientId: acme, name: "Dan", email: `phrs-dan-${run}@test.invalid`, portalProfile: "CONTACT_COLLABORATOR", portalStatus: "ACTIVE", invitedAt, emailVerified: true },
      { id: bo, tenantId: f.tenantId, clientId: beta, name: "Bo", email: `phrs-bo-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "ACTIVE", invitedAt, emailVerified: true },
      { id: sue, tenantId: f.tenantId, clientId: acme, name: "Sue", email: `phrs-sue-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "SUSPENDED", invitedAt, emailVerified: true },
    ],
  });

  // ── The time, through the real services ────────────────────────────
  const owner = ctxOf("owner");
  const status = await getNoticeStatus(owner);
  await acknowledgeNotice(owner, status.notice!.id);
  await createRateCard(owner, { kind: "BILL", scope: "TENANT", amount: "1000", currency: "SEK", effectiveFrom: "2026-01-01" });
  sharedTaskId = (await createItem(owner, { projectId: pOn, title: SHOWN.sharedTask })).id;
  await changeItemVisibility(owner, sharedTaskId, "CLIENT_VISIBLE");
  const internalTaskId = (await createItem(owner, { projectId: pOn, title: S.internalTask })).id;
  // July: 2 h on the shared task. August: 3 h on the shared task, 1 h on
  // the INTERNAL task, 30 min non-billable on the project.
  await createEntry(owner, { workItemId: sharedTaskId, durationText: "2h", localDate: "2026-07-15", billable: true });
  await createEntry(owner, { workItemId: sharedTaskId, durationText: "3h", localDate: "2026-08-10", billable: true });
  await createEntry(owner, { workItemId: internalTaskId, durationText: "1h", localDate: "2026-08-12", billable: true });
  await createEntry(owner, { projectId: pOn, durationText: "30m", localDate: "2026-08-14", billable: false, description: "Planning" });

  // ── The reports ────────────────────────────────────────────────────
  const published = await generateReport(owner, {
    projectId: pOn,
    title: SHOWN.report,
    periodStart: "2026-07-01",
    periodEnd: "2026-08-31",
    groupBy: "WORK_ITEM",
    includeAmounts: true,
  });
  await publishReport(owner, published.id);
  await generateReport(owner, { projectId: pOn, title: S.draftReport, periodStart: "2026-07-01", periodEnd: "2026-07-31" });
  const unpublished = await generateReport(owner, { projectId: pOn, title: S.unpublishedReport, periodStart: "2026-08-01", periodEnd: "2026-08-31" });
  await publishReport(owner, unpublished.id);
  await unpublishReport(owner, unpublished.id);

  // ── Rows the gate must keep out of reach ───────────────────────────
  // Planted directly: `createEntry` refuses an archived project, and
  // these exist only to be NOT read. Each summary row carries a figure
  // no real entry writes; each report a sentinel title.
  const month = new Date("2026-08-01T00:00:00Z");
  const planted = Number(S.plantedSeconds);
  await f.platform.projectTimeSummary.createMany({
    data: [
      { tenantId: f.tenantId, clientId: acme, projectId: pOff, periodMonth: month, billableSeconds: planted },
      { tenantId: f.tenantId, clientId: acme, projectId: pArchived, periodMonth: month, billableSeconds: planted },
      { tenantId: f.tenantId, clientId: beta, projectId: pBeta, periodMonth: month, billableSeconds: planted },
    ],
  });
  const snapshot = { version: 1, groupBy: "DAY", period: { start: "2026-08-01", end: "2026-08-31" }, currency: "SEK", includeAmounts: false, includeNonBillable: false, lines: [], totals: { seconds: 0, billableSeconds: 0 } };
  const report = (projectId: string, clientId: string, title: string) => ({
    tenantId: f.tenantId,
    clientId,
    projectId,
    title,
    periodStart: month,
    periodEnd: new Date("2026-08-31T00:00:00Z"),
    snapshot,
    status: "PUBLISHED" as const,
    visibility: "CLIENT_VISIBLE" as const,
    publishedAt: new Date(),
  });
  await f.platform.timeReport.createMany({
    data: [report(pOff, acme, S.offReport), report(pArchived, acme, S.archivedReport), report(pBeta, beta, S.betaReport)],
  });
}, 120_000);

afterAll(async () => {
  if (!f) return;
  const db = f.platform;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.time_maintenance', 'on', true)`;
    await tx.$executeRaw`SELECT set_config('app.time_lock_bypass', 'on', true)`;
    await tx.timeReport.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.timeEntry.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.budgetAlert.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.projectBudget.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.rateCard.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.projectTimeSummary.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.staffNoticeAcknowledgment.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.staffNotice.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.workType.deleteMany({ where: { tenantId: f.tenantId } });
  });
  await db.$executeRaw`DELETE FROM search_index WHERE tenant_id = ${f.tenantId}`;
  await db.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await db.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItemActivity.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItem.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workflowState.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantCounter.deleteMany({ where: { tenantId: f.tenantId } });
  await db.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await db.project.deleteMany({ where: { tenantId: f.tenantId } });
  await db.client.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  resetTimeDefaultsMemo();
  await f.cleanup();
}, 60_000);

describe("the live widget", () => {
  it("is the project's months, summed, with no amount while the project shares hours only", async () => {
    const { live, reports } = await readPortalHours(principal(carol), pOn, CLOCK);
    expect(live).not.toBeNull();
    expect(live!.mode).toBe("HOURS");
    // August: 3 h + 1 h billable, 30 min not; July: 2 h.
    expect(live!.thisMonth).toEqual({ month: "2026-08", seconds: 4.5 * 3600, billableSeconds: 4 * 3600, amount: null, currency: null });
    expect(live!.toDate).toEqual({ seconds: 6.5 * 3600, billableSeconds: 6 * 3600, amount: null, currency: null });
    // Hours alone are shared: no figure is missing, so nothing says one is.
    expect(live!.amountsWithheld).toBe(false);
    expect(live!.months.map((m) => m.month)).toEqual(["2026-08", "2026-07"]);
    expect(live!.months[1]).toEqual({ month: "2026-07", seconds: 2 * 3600, billableSeconds: 2 * 3600, amount: null, currency: null });
    expect(live!.budgetSeconds).toBeNull();
    expect(live!.budgetAmount).toBeNull();
    expect(live!.truncated).toBe(false);
    // The report is asserted below; here only that it is the one.
    expect(reports.map((r) => r.title)).toEqual([SHOWN.report]);
    expectNoSentinel({ live, reports });
    // The contract, pinned: a key added to any of these shapes is a
    // decision a reviewer meets here.
    expect(Object.keys(live!).sort()).toEqual(
      [
        "amountsWithheld", "budgetAmount", "budgetBillableOnly", "budgetCurrency", "budgetFrom", "budgetPeriod", "budgetSeconds",
        "budgetUsedSeconds", "mode", "months", "thisMonth", "toDate", "truncated",
      ],
    );
    expect(Object.keys(live!.thisMonth).sort()).toEqual(["amount", "billableSeconds", "currency", "month", "seconds"]);
  });

  it("reads 'this month' off the reader's clock, and answers zeros for a month nobody logged", async () => {
    const { live } = await readPortalHours(principal(carol), pOn, { now: new Date("2026-09-03T12:00:00Z"), timeZone: "UTC" });
    expect(live!.thisMonth).toEqual({ month: "2026-09", seconds: 0, billableSeconds: 0, amount: null, currency: null });
    // The zone moves the month at the boundary: 23:30 UTC on 31 July is
    // already August in Stockholm.
    const stockholm = await readPortalHours(principal(carol), pOn, { now: new Date("2026-07-31T23:30:00Z"), timeZone: "Europe/Stockholm" });
    expect(stockholm.live!.thisMonth.month).toBe("2026-08");
    const utc = await readPortalHours(principal(carol), pOn, { now: new Date("2026-07-31T23:30:00Z"), timeZone: "UTC" });
    expect(utc.live!.thisMonth.month).toBe("2026-07");
  });

  it("shares the hours budget in any mode but NONE, and the money budget and the amounts only in BILLABLE_AMOUNT", async () => {
    const owner = ctxOf("owner");
    const hoursBudget = await createBudget(owner, { projectId: pOn, kind: "HOURS", amount: "40" });
    let { live } = await readPortalHours(principal(carol), pOn, CLOCK);
    expect(live!.budgetSeconds).toBe(40 * 3600);
    expect(live!.budgetAmount).toBeNull();
    expect(live!.thisMonth.amount).toBeNull();

    // The switch to amounts: money appears on every figure, without an
    // entry write (the fan-out trigger re-derives the columns).
    await setHoursSharingMode(owner, pOn, "BILLABLE_AMOUNT");
    ({ live } = await readPortalHours(principal(carol), pOn, CLOCK));
    expect(live!.mode).toBe("BILLABLE_AMOUNT");
    // 4 billable hours × 1000 SEK this month; 6 to date; 2 in July.
    expect(live!.thisMonth).toMatchObject({ amount: "4000.00", currency: "SEK" });
    expect(live!.toDate).toMatchObject({ amount: "6000.00", currency: "SEK" });
    expect(live!.months.find((m) => m.month === "2026-07")).toMatchObject({ amount: "2000.00", currency: "SEK" });
    expect(live!.amountsWithheld).toBe(false);
    expect(live!.budgetSeconds).toBe(40 * 3600);
    expect([live!.budgetAmount, live!.budgetCurrency]).toEqual([null, null]); // an HOURS budget has no money figure

    // A MONEY budget replaces it (one ACTIVE per project): the money
    // figure is shared, the hours figure is gone with the budget.
    const moneyBudget = await createBudget(owner, { projectId: pOn, kind: "MONEY", amount: "50000", currency: "SEK" });
    ({ live } = await readPortalHours(principal(carol), pOn, CLOCK));
    expect(live!.budgetSeconds).toBeNull();
    expect([live!.budgetAmount, live!.budgetCurrency]).toEqual(["50000.00", "SEK"]);

    // Back to HOURS: the money budget is nulled AT THE DATABASE, the
    // amounts with it — and the projection says so without an if of
    // its own being the only thing in the way.
    await setHoursSharingMode(owner, pOn, "HOURS");
    ({ live } = await readPortalHours(principal(carol), pOn, CLOCK));
    expect([live!.budgetAmount, live!.budgetCurrency]).toEqual([null, null]);
    expect([live!.thisMonth.amount, live!.thisMonth.currency]).toEqual([null, null]);
    expect([live!.toDate.amount, live!.toDate.currency]).toEqual([null, null]);
    await archiveBudget(owner, moneyBudget.id);
    void hoursBudget;
  });

  it("a budget set before the first entry reaches the client: createBudget upserts the month row the figure rides on", async () => {
    const owner = ctxOf("owner");
    const fresh = randomUUID();
    await f.platform.project.create({
      data: {
        id: fresh,
        tenantId: f.tenantId,
        clientId: acme,
        key: `PHN${run.slice(0, 3).toUpperCase()}`,
        name: `Fresh ${run}`,
        portalEnabled: true,
        billingCurrency: "SEK",
        hoursSharingMode: "HOURS",
      },
    });
    const budget = await createBudget(owner, { projectId: fresh, kind: "HOURS", amount: "20" });
    const { live } = await readPortalHours(principal(carol), fresh, CLOCK);
    expect(live).not.toBeNull();
    expect(live!.budgetSeconds).toBe(20 * 3600);
    // The zero row is the budget's vehicle, not a month worth listing.
    expect(live!.months).toEqual([]);
    expect(live!.toDate.seconds).toBe(0);
    await archiveBudget(owner, budget.id);
  });

  it("says what a budget is for, and of an hours budget what is used in that time — the agency's own burn (slice 154)", async () => {
    const owner = ctxOf("owner");
    const H = 3600;
    const seen = async (clock: { now: Date; timeZone: string } = CLOCK) => {
      const { live } = await readPortalHours(principal(carol), pOn, clock);
      return [live!.budgetSeconds, live!.budgetPeriod, live!.budgetUsedSeconds, live!.budgetBillableOnly, live!.budgetFrom && isoDateOf(live!.budgetFrom)];
    };
    /** What the agency's burn counts for the same day. */
    const burned = async (today: string) => {
      const row = (await f.platform.projectBudget.findFirst({ where: { tenantId: f.tenantId, projectId: pOn, status: "ACTIVE" } }))!;
      return withTenant(f.tenantId, { type: "system" }, async (tx) => (await budgetBurn(tx, f.tenantId, row, today)).seconds);
    };

    // 20 h a MONTH: August's four billable hours, not the six ever logged; the half hour nobody pays for is left out, and the page says so.
    const budget = await createBudget(owner, { projectId: pOn, kind: "HOURS", amount: "20", period: "MONTHLY", periodAnchor: "2026-07-01" });
    expect(await seen()).toEqual([20 * H, "MONTHLY", 4 * H, true, null]);
    expect(await burned("2026-08-20")).toBe(4 * H);
    // Counted too, once the budget says so.
    await updateBudget(owner, budget.id, { includeNonBillable: true });
    expect(await seen()).toEqual([20 * H, "MONTHLY", 4.5 * H, false, null]);
    expect(await burned("2026-08-20")).toBe(4.5 * H);
    await updateBudget(owner, budget.id, { includeNonBillable: false });
    // Nothing before its first day: the three hours of the 10th are not on a budget that begins on the 11th, and the page says from when.
    await updateBudget(owner, budget.id, { periodAnchor: "2026-08-11" });
    expect(await seen()).toEqual([20 * H, "MONTHLY", H, true, "2026-08-11"]);
    expect(await burned("2026-08-20")).toBe(H);
    // Two and a half more hours nobody pays for, on a budget that counts them: it now counts as many
    // hours as the month has billable ones, and it is still not the billable ones that it counts.
    const meetings = await createEntry(owner, { projectId: pOn, durationText: "150m", localDate: "2026-08-14", billable: false, description: "Meetings" });
    await updateBudget(owner, budget.id, { includeNonBillable: true });
    expect(await seen()).toEqual([20 * H, "MONTHLY", 4 * H, false, "2026-08-11"]);
    expect(await burned("2026-08-20")).toBe(4 * H);
    await deleteEntry(owner, meetings.id);
    await updateBudget(owner, budget.id, { includeNonBillable: false });
    await updateBudget(owner, budget.id, { periodAnchor: "2026-07-01" });

    // The other periods, each against the burn: July stands with August in a quarter and a year, and with nothing in October.
    for (const [period, today, used] of [
      ["QUARTERLY", "2026-08-20", 6 * H],
      ["QUARTERLY", "2026-10-05", 0],
      ["YEARLY", "2026-10-05", 6 * H],
      ["NONE", "2026-10-05", 6 * H],
    ] as const) {
      await updateBudget(owner, budget.id, { period });
      const [, said, counted] = await seen({ now: new Date(`${today}T12:00:00Z`), timeZone: "UTC" });
      expect([period, said, counted]).toEqual([period, period, used]);
      expect(await burned(today), period).toBe(used);
    }
    // A week is no month's: the figure and what it is for, and no sum.
    await updateBudget(owner, budget.id, { period: "WEEKLY" });
    expect(await seen()).toEqual([20 * H, "WEEKLY", null, false, null]);
    // An hour written on the month moves the count with it, in the same write.
    await updateBudget(owner, budget.id, { period: "MONTHLY" });
    const extra = await createEntry(owner, { workItemId: sharedTaskId, durationText: "1h", localDate: "2026-08-15", billable: true });
    expect((await seen())[2]).toBe(5 * H);
    await deleteEntry(owner, extra.id);
    expect((await seen())[2]).toBe(4 * H);

    // THE MIGRATION'S REPAIR, on the rows the old code wrote: the figure alone.
    const stood = await seen();
    await f.platform.projectTimeSummary.updateMany({
      where: { tenantId: f.tenantId, projectId: pOn },
      data: { budgetPeriod: null, budgetCountedSeconds: null, budgetBillableOnly: null, budgetFrom: null },
    });
    expect(await seen()).toEqual([20 * H, null, null, false, null]);
    const sql = readFileSync("prisma/migrations/20261229090000_client_budget_period/migration.sql", "utf8");
    const repair = sql.slice(sql.lastIndexOf("UPDATE project_time_summary s")).trimEnd();
    expect(repair).toMatch(/p\.hours_sharing_mode <> 'NONE';$/);
    await f.platform.$executeRawUnsafe(repair.replace(/;$/, " AND s.tenant_id = $1"), f.tenantId);
    expect(await seen()).toEqual(stood);
    await archiveBudget(owner, budget.id);
    expect(await seen()).toEqual([null, null, null, false, null]);

    // A MONEY budget is not shared with hours alone — nor is what it is for.
    const money = await createBudget(owner, { projectId: pOn, kind: "MONEY", amount: "9000", currency: "SEK", period: "MONTHLY", periodAnchor: "2026-07-01" });
    expect(await seen()).toEqual([null, null, null, false, null]);
    const NONE = { budgetPeriod: null, budgetCountedSeconds: null, budgetBillableOnly: null, budgetFrom: null };
    const rows = () =>
      f.platform.projectTimeSummary.findMany({
        where: { tenantId: f.tenantId, projectId: pOn },
        select: { budgetPeriod: true, budgetCountedSeconds: true, budgetBillableOnly: true, budgetFrom: true },
      });
    for (const row of await rows()) expect(row).toEqual(NONE);
    await setHoursSharingMode(owner, pOn, "BILLABLE_AMOUNT");
    expect(await seen()).toEqual([null, "MONTHLY", null, false, null]);
    for (const row of await rows()) expect(row).toEqual({ ...NONE, budgetPeriod: "MONTHLY" });
    // Whoever writes the row: what a budget is for and how it counts, beside no figure, is taken off it by the database.
    await setHoursSharingMode(owner, pOn, "NONE");
    for (const data of [{ budgetPeriod: "MONTHLY" as const }, { budgetCountedSeconds: 7 }, { budgetBillableOnly: true }, { budgetFrom: dateColumn("2026-07-01") }]) {
      const written = await f.platform.projectTimeSummary.updateMany({ where: { tenantId: f.tenantId, projectId: pOn }, data });
      expect(written.count).toBeGreaterThan(0);
      for (const row of await rows()) expect(row).toEqual(NONE);
    }
    await setHoursSharingMode(owner, pOn, "HOURS");
    await archiveBudget(owner, money.id);
  });

  it("counts what was saved in the same moment: an hour and the budget, and two people's first hours of a month (slice 154)", async () => {
    const owner = ctxOf("owner");
    const H = 3600;
    const budget = await createBudget(owner, { projectId: pOn, kind: "HOURS", amount: "20", period: "MONTHLY", periodAnchor: "2026-07-01" });
    const month = async (first: string) => {
      const row = await f.platform.projectTimeSummary.findFirstOrThrow({ where: { tenantId: f.tenantId, projectId: pOn, periodMonth: dateColumn(first) } });
      return [row.billableSeconds, row.budgetSeconds, row.budgetCountedSeconds];
    };
    const saved: string[] = [];
    const save = async (localDate: string) => {
      saved.push((await createEntry(owner, { workItemId: sharedTaskId, durationText: "1h", localDate, billable: true })).id);
    };
    /** An hour the way its own service leaves it in the transaction: written, and its month counted. */
    const saving = async (tx: Parameters<Parameters<typeof whileHeld>[0]>[0], day: string) => {
      const startedAt = new Date(`${day}T08:00:00Z`);
      const { id } = await tx.timeEntry.create({
        data: {
          tenantId: f.tenantId, clientId: acme, projectId: pOn, workItemId: sharedTaskId, memberId: f.seats.owner.memberId,
          startedAt, stoppedAt: new Date(startedAt.getTime() + H * 1000), durationSeconds: H, timezone: "UTC", localDate: dateColumn(day),
          entryMode: "MANUAL", source: "MANUAL", billable: true, billRate: "1000", currency: "SEK", rateSource: "TENANT",
        },
      });
      saved.push(id);
      await recomputeProjectMonth(tx as unknown as TenantDb, f.tenantId, pOn, monthStartOf(day));
    };
    expect(await month("2026-08-01")).toEqual([4 * H, 20 * H, 4 * H]);

    // The budget waits for the hour, and counts it.
    await whileHeld((tx) => saving(tx, "2026-08-16"), () => updateBudget(owner, budget.id, { amount: "30" }));
    expect(await month("2026-08-01")).toEqual([5 * H, 30 * H, 5 * H]);
    // The hour waits for the budget, and is written beside the new one.
    await whileHeld((tx) => tx.projectBudget.update({ where: { id: budget.id }, data: { amount: "25" } }), () => save("2026-08-17"));
    expect(await month("2026-08-01")).toEqual([6 * H, 25 * H, 6 * H]);
    // So does the switch that shares the hours, for an hour that was being saved.
    await whileHeld((tx) => saving(tx, "2026-08-18"), () => setHoursSharingMode(owner, pOn, "BILLABLE_AMOUNT"));
    expect(await month("2026-08-01")).toEqual([7 * H, 25 * H, 7 * H]);
    await setHoursSharingMode(owner, pOn, "HOURS");
    // A month nobody had logged anything in has no row to wait for: the first one makes it.
    await whileHeld((tx) => saving(tx, "2026-05-04"), () => save("2026-05-05"));
    expect((await month("2026-05-01"))[0]).toBe(2 * H);
    // Nor has THIS month, the newest and so the one the client reads the budget off, until its first hour:
    // a budget changed or taken away in that moment makes the row itself, and so waits for the hour.
    const now = monthStartOf(localDateString(new Date(), "Europe/Stockholm"));
    const without = () => f.platform.projectTimeSummary.deleteMany({ where: { tenantId: f.tenantId, projectId: pOn, periodMonth: dateColumn(now) } });
    expect((await without()).count).toBe(1);
    await whileHeld((tx) => saving(tx, now), () => updateBudget(owner, budget.id, { amount: "35" }));
    expect(await month(now)).toEqual([H, 35 * H, H]);
    expect((await without()).count).toBe(1);
    await whileHeld((tx) => saving(tx, now), () => archiveBudget(owner, budget.id));
    expect(await month(now)).toEqual([2 * H, null, null]);

    for (const id of saved) await deleteEntry(owner, id);
    expect(await month("2026-08-01")).toEqual([4 * H, null, null]);
  });

  it("is null while the project shares nothing — and the rows are unreadable, not merely unread", async () => {
    const owner = ctxOf("owner");
    await setHoursSharingMode(owner, pOn, "NONE");
    const { live, reports } = await readPortalHours(principal(carol), pOn, CLOCK);
    expect(live).toBeNull();
    // The published report stands: its gate has no hours-mode term, and
    // a report is a member's explicit act (DATA_MODEL §6.15 D3).
    expect(reports.map((r) => r.title)).toEqual([SHOWN.report]);
    await setHoursSharingMode(owner, pOn, "HOURS");
  });
});

describe("the published reports", () => {
  it("is the PUBLISHED, CLIENT_VISIBLE report with its lines — the INTERNAL task folded, the draft and the unpublished absent", async () => {
    const { reports } = await readPortalHours(principal(carol), pOn, CLOCK);
    expect(reports).toHaveLength(1);
    const r = reports[0]!;
    expect(r.title).toBe(SHOWN.report);
    expect(r.groupBy).toBe("WORK_ITEM");
    expect(r.periodStart.toISOString()).toBe("2026-07-01T00:00:00.000Z");
    expect(r.periodEnd.toISOString()).toBe("2026-08-31T00:00:00.000Z");
    // Billable only (the generator's default): 2 + 3 + 1 hours.
    expect(r.totalSeconds).toBe(6 * 3600);
    expect(r.billableSeconds).toBe(6 * 3600);
    expect(r.billableAmount).toBe("6000.00");
    expect(r.currency).toBe("SEK");
    // The shared task by name, the INTERNAL one as "other" with no label.
    const kinds = r.snapshot.lines.map((l) => l.kind).sort();
    expect(kinds).toEqual(["other", "work_item"]);
    const shared = r.snapshot.lines.find((l) => l.kind === "work_item");
    expect(shared && "label" in shared ? shared.label : null).toBe(SHOWN.sharedTask);
    const other = r.snapshot.lines.find((l) => l.kind === "other");
    expect(other?.seconds).toBe(3600);
    expect(Object.keys(r).sort()).toEqual(
      ["billableAmount", "billableSeconds", "currency", "groupBy", "id", "periodEnd", "periodStart", "publishedAt", "snapshot", "title", "totalSeconds"],
    );
    expectNoSentinel(reports);
  });

  it("a report generated without amounts carries none, whatever the project shares", async () => {
    const owner = ctxOf("owner");
    await setHoursSharingMode(owner, pOn, "BILLABLE_AMOUNT");
    const plain = await generateReport(owner, { projectId: pOn, title: `Plain ${run}`, periodStart: "2026-07-01", periodEnd: "2026-07-31" });
    await publishReport(owner, plain.id);
    const { reports } = await readPortalHours(principal(carol), pOn, CLOCK);
    const found = reports.find((r) => r.id === plain.id);
    expect(found?.billableAmount).toBeNull();
    expect(found?.snapshot.includeAmounts).toBe(false);
    expect(JSON.stringify(found?.snapshot.lines)).not.toContain('"amount"');
    await setHoursSharingMode(owner, pOn, "HOURS");
  });
});

describe("who may read it, and what they cannot", () => {
  it("a COLLABORATOR gets an EMPTY answer — the capability is PRIMARY only, because the figures are money, and the projection decides it rather than the page logging a denial per visit", async () => {
    expect(await readPortalHours(principal(dan), pOn, CLOCK)).toEqual({ live: null, reports: [], reportsTruncated: false });
    // …while the same collaborator on a project that is not theirs is
    // still REFUSED: the project ref is asked of the capability every
    // profile holds, before the hours capability is asked at all.
    expect(await authzReason(readPortalHours(principal(dan), pOff, CLOCK))).toBe("NOT_FOUND");
  });

  it("another client's contact, a switched-off project and a suspended contact are refused; an archived project is empty", async () => {
    expect(await authzReason(readPortalHours(principal(bo, beta), pOn, CLOCK))).toBe("NOT_FOUND");
    expect(await authzReason(readPortalHours(principal(carol), pOff, CLOCK))).toBe("NOT_FOUND");
    expect(await authzReason(readPortalHours(principal(sue), pOn, CLOCK))).toBe("FORBIDDEN");
    // Portal ON and ARCHIVED: reachable through the gate, empty by the
    // projection's own term — the widget and the reports both.
    const archived = await readPortalHours(principal(carol), pArchived, CLOCK);
    expect(archived).toEqual({ live: null, reports: [], reportsTruncated: false });
  });

  it("a contact of the other client reads their own project and nothing of Acme's", async () => {
    const theirs = await readPortalHours(principal(bo, beta), pBeta, CLOCK);
    expect(theirs.live?.toDate.seconds).toBe(Number(S.plantedSeconds));
    expect(theirs.reports.map((r) => r.title)).toEqual([S.betaReport]);
    // …and Acme's reader never sees the planted figures or titles, on
    // any project they can name.
    const mine = await readPortalHours(principal(carol), pOn, CLOCK);
    expectNoSentinel(mine);
  });

  it("a principal claiming another client's scope reads nothing of it", async () => {
    // Carol's contact row belongs to Acme; a principal that names Beta's
    // client id with Carol's contact id is refused before any row.
    expect(await authzReason(readPortalHours(principal(carol, beta), pBeta, CLOCK))).not.toBe("resolved");
  });
});
