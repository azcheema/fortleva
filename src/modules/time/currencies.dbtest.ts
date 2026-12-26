import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withTenant } from "@/db";
import { DomainError } from "@/lib/domain-error";
import { setupTenant } from "@/members/dbtest-fixture";
import { createRole, setRolePermissions } from "@/members/roles";
import { readTeamCharts } from "@/modules/reports/charts";
import { readPortfolio } from "@/modules/reports/portfolio";
import { ALL_METRICS_INCLUDED } from "@/modules/work/update-body";
import { computeInternalSnapshot, computePortalSnapshot } from "@/modules/work/update-metrics";
import { resolvePortalModuleGates, type PortalPrincipal } from "@/portal";
import { updatePreferences } from "@/preferences/service";
import { setHoursSharingMode, updateProject } from "@/projects/service";

import {
  acknowledgeNotice,
  agreementConsumption,
  createBudget,
  createEntry,
  createRateCard,
  deleteEntry,
  exportProjectRollup,
  generateReport,
  getNoticeStatus,
  getProjectBudget,
  listReports,
  projectMoney,
  projectRollup,
  publishReport,
  regenerateReport,
  resetTimeDefaultsMemo,
  rollupCsv,
  teamRollup,
} from "./index";
import { readPortalHours } from "./portal";
import { loadProjectEntries } from "./rollup";
import { recomputeProjectMonth } from "./summary";

/**
 * HOURS IN THEIR OWN CURRENCY (slice 141, C116 (b)) against the real database:
 * one project billed in EUR, whose first hours fall under the workspace's rate
 * in SEK. Every total used to print the project's currency beside the sum, so
 * 1 800 kronor read as 1 800 euros, to the client as well.
 *
 * What only a database can say: that the client's monthly row, the sharing
 * switch's fan-out, a recompute and an update's frozen hours give ONE answer
 * (`project_billed_amount`, migration 20261225180000), that hours priced in two
 * currencies leave a client's row with no figure at all, that a budget counts
 * the hours in its own currency alone, that a contact who asks the function
 * itself is told nothing, that the migration's repair mends what the old code
 * wrote, and that a report with amounts from then is not published any more.
 *
 * The tests build on one another: July is SEK alone, August gets both. The
 * reports from before have a project and a month of their own.
 */

let f: Awaited<ReturnType<typeof setupTenant>>;
let gates: Awaited<ReturnType<typeof resolvePortalModuleGates>>;
const acme = randomUUID();
const eur = randomUUID();
const quiet = randomUUID();
const older = randomUUID();
const care = randomUUID();
let june: string;
const carol = randomUUID();

const ownerCtx = () => ({ tenantId: f.tenantId, actor: f.seats.owner.actor });
const managerCtx = () => ({ tenantId: f.tenantId, actor: f.seats.manager.actor });
const client = (): PortalPrincipal => ({ contactId: carol, tenantId: f.tenantId, clientId: acme, gates });

const at = (s: string) => new Date(`${s}:00Z`);
const H = 3600;
const JULY = { from: "2026-07-01", to: "2026-07-31" };
const BOTH = { from: "2026-07-01", to: "2026-08-31" };
const IN_JULY = { now: at("2026-07-20T12:00"), timeZone: "UTC" };
const IN_AUGUST = { now: at("2026-08-20T12:00"), timeZone: "UTC" };
const kr = (amount: string) => ({ currency: "SEK", amount });
const euro = (amount: string) => ({ currency: "EUR", amount });

const domainCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
};

/** The client's monthly rows as they stand, by month. */
const summaryRows = async () =>
  (
    await f.platform.projectTimeSummary.findMany({
      where: { tenantId: f.tenantId, projectId: eur, billableSeconds: { gt: 0 } },
      orderBy: { periodMonth: "asc" },
      select: { periodMonth: true, billableAmount: true, currency: true, budgetCurrency: true },
    })
  ).map((r) => ({
    month: r.periodMonth.toISOString().slice(0, 7),
    amount: r.billableAmount?.toString() ?? null,
    currency: r.currency,
    budgetCurrency: r.budgetCurrency,
  }));

beforeAll(async () => {
  resetTimeDefaultsMemo();
  f = await setupTenant("hourcur");
  gates = await resolvePortalModuleGates(f.tenantId);
  await f.platform.client.create({ data: { id: acme, tenantId: f.tenantId, name: "Acme" } });
  const project = { tenantId: f.tenantId, clientId: acme, billingCurrency: "EUR", portalEnabled: true, hoursSharingMode: "BILLABLE_AMOUNT" as const };
  await f.platform.project.createMany({
    data: [
      { ...project, id: eur, key: "EURO", name: "In euros" },
      { ...project, id: quiet, key: "QUIET", name: "Nothing priced" },
      { ...project, id: older, key: "OLDER", name: "Reported on before" },
    ],
  });
  await f.platform.service.create({
    data: { id: care, tenantId: f.tenantId, clientId: acme, name: "Care", kind: "RECURRING", billingInterval: "MONTHLY", visibility: "CLIENT_VISIBLE" },
  });
  await f.platform.contact.create({
    data: {
      id: carol,
      tenantId: f.tenantId,
      clientId: acme,
      name: "Carol",
      email: `hourcur-carol-${randomUUID().slice(0, 8)}@test.invalid`,
      portalProfile: "CONTACT_PRIMARY",
      portalStatus: "ACTIVE",
      invitedAt: at("2026-06-01T09:00"),
      emailVerified: true,
    },
  });
  for (const ctx of [ownerCtx(), managerCtx()]) {
    const s = await getNoticeStatus(ctx);
    await acknowledgeNotice(ctx, s.notice!.id);
  }
  await updatePreferences(ownerCtx(), { finance: { costRatesEnabled: true } });
  // The workspace's rate, in kronor: what an hour falls back on.
  await createRateCard(ownerCtx(), { kind: "BILL", scope: "TENANT", amount: "900", currency: "SEK", effectiveFrom: "2026-01-01" });
  await createRateCard(ownerCtx(), {
    kind: "COST",
    scope: "MEMBER",
    memberId: f.seats.owner.memberId,
    amount: "500",
    currency: "SEK",
    effectiveFrom: "2026-01-01",
  });
  await createEntry(ownerCtx(), { projectId: eur, description: "July", startedAt: at("2026-07-14T08:00"), stoppedAt: at("2026-07-14T10:00") });
  await createEntry(ownerCtx(), { projectId: quiet, description: "Sync", billable: false, startedAt: at("2026-07-15T08:00"), stoppedAt: at("2026-07-15T09:00") });
  june = (await createEntry(ownerCtx(), { projectId: older, description: "June", startedAt: at("2026-06-09T08:00"), stoppedAt: at("2026-06-09T09:00") })).id;
}, 90_000);

afterAll(async () => {
  if (!f) return;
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
  await db.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await db.service.deleteMany({ where: { tenantId: f.tenantId } });
  await db.project.deleteMany({ where: { tenantId: f.tenantId } });
  await db.client.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantCounter.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  // The COST card's v2 encryption minted a tenant key; RESTRICT blocks the tenant delete until it is gone.
  await db.tenantKey.deleteMany({ where: { tenantId: f.tenantId } });
  resetTimeDefaultsMemo();
  await f.cleanup();
}, 60_000);

describe("hours priced in a currency that is not the project's", () => {
  it("the agency's screens show them in the currency they were priced in, and say what the project is billed in", async () => {
    const r = await projectRollup(ownerCtx(), eur, JULY);
    expect([r.billingCurrency, r.totals.amounts]).toEqual(["EUR", [kr("1800.00")]]);
    expect(r.byMember.map((l) => l.amounts)).toEqual([[kr("1800.00")]]);
    const team = await teamRollup(ownerCtx(), JULY);
    expect(team.map((l) => [l.projectKey, l.amounts])).toEqual([
      ["EURO", [kr("1800.00")]],
      ["QUIET", []],
    ]);
  });

  it("cost and margin are reckoned in it too: a cost in the hours' own currency is no mismatch", async () => {
    const m = await projectMoney(ownerCtx(), eur, JULY, { revealCost: true });
    expect([m.billingCurrency, m.currency, m.currencyMismatch]).toEqual(["EUR", "SEK", false]);
    expect([m.totals.value, m.totals.cost, m.totals.margin, m.totals.effectiveRate]).toEqual([[kr("1800.00")], "1000.00", "800.00", "900.00"]);
  });

  it("the client reads the same amount in the same currency; hours worth nothing are a zero in the project's", async () => {
    expect(await summaryRows()).toEqual([{ month: "2026-07", amount: "1800", currency: "SEK", budgetCurrency: null }]);
    const { live } = await readPortalHours(client(), eur, IN_JULY);
    expect(live!.thisMonth).toEqual({ month: "2026-07", seconds: 2 * H, billableSeconds: 2 * H, amount: "1800.00", currency: "SEK" });
    expect(live!.toDate).toMatchObject({ amount: "1800.00", currency: "SEK" });
    expect(live!.amountsWithheld).toBe(false);
    const nothing = (await readPortalHours(client(), quiet, IN_JULY)).live!;
    expect(nothing.toDate).toEqual({ seconds: H, billableSeconds: 0, amount: "0.00", currency: "EUR" });
    expect(nothing.amountsWithheld).toBe(false);
  });

  it("a report with amounts is in it as well", async () => {
    const r = await generateReport(ownerCtx(), { projectId: eur, title: "July", periodStart: JULY.from, periodEnd: JULY.to, includeAmounts: true });
    expect([r.billableAmount, r.currency, r.snapshot.currency, r.snapshot.totals.amount]).toEqual(["1800.00", "SEK", "SEK", "1800.00"]);
  });
});

describe("hours priced in two currencies", () => {
  beforeAll(async () => {
    // August: the project gets its own rate in euros, an agreement one in kronor.
    await createRateCard(ownerCtx(), { kind: "BILL", scope: "PROJECT", projectId: eur, amount: "80", currency: "EUR", effectiveFrom: "2026-08-01" });
    await createRateCard(ownerCtx(), { kind: "BILL", scope: "SERVICE", serviceId: care, amount: "1000", currency: "SEK", effectiveFrom: "2026-08-01" });
    await createEntry(ownerCtx(), { projectId: eur, description: "August", startedAt: at("2026-08-04T08:00"), stoppedAt: at("2026-08-04T09:00") });
    await createEntry(managerCtx(), { projectId: eur, serviceId: care, description: "Care", startedAt: at("2026-08-05T08:00"), stoppedAt: at("2026-08-05T09:00") });
  }, 30_000);

  it("the agency reads an amount for each, never a sum of the two", async () => {
    const r = await projectRollup(ownerCtx(), eur, BOTH);
    expect(r.totals.amounts).toEqual([euro("80.00"), kr("2800.00")]);
    expect(r.byMember.find((l) => l.key === f.seats.owner.memberId)?.amounts).toEqual([euro("80.00"), kr("1800.00")]);
    expect(r.byMember.find((l) => l.key === f.seats.manager.memberId)?.amounts).toEqual([kr("1000.00")]);
    expect((await agreementConsumption(ownerCtx(), care, BOTH)).amounts).toEqual([kr("1000.00")]);
    const m = await projectMoney(ownerCtx(), eur, BOTH, { revealCost: true });
    expect([m.currency, m.totals.value, m.totals.effectiveRate]).toEqual([null, [euro("80.00"), kr("2800.00")], null]);
    // Cost and margin need one currency: withheld, and the flag says why.
    expect([m.costRevealed, m.currencyMismatch, m.totals.cost, m.totals.margin]).toEqual([true, true, null, null]);
  });

  it("the client reads the hours and NO figure — in the month that has both, and to date", async () => {
    expect(await summaryRows()).toEqual([
      { month: "2026-07", amount: "1800", currency: "SEK", budgetCurrency: null },
      { month: "2026-08", amount: null, currency: null, budgetCurrency: null },
    ]);
    const { live } = await readPortalHours(client(), eur, IN_AUGUST);
    expect(live!.thisMonth).toEqual({ month: "2026-08", seconds: 2 * H, billableSeconds: 2 * H, amount: null, currency: null });
    expect(live!.months.map((m) => [m.month, m.amount, m.currency])).toEqual([
      ["2026-08", null, null],
      ["2026-07", "1800.00", "SEK"],
    ]);
    expect(live!.toDate).toEqual({ seconds: 4 * H, billableSeconds: 4 * H, amount: null, currency: null });
    expect(live!.amountsWithheld).toBe(true);
  });

  it("the sharing switch and a recompute write the same rows", async () => {
    const before = await summaryRows();
    await setHoursSharingMode(ownerCtx(), eur, "HOURS");
    expect((await summaryRows()).map((r) => [r.amount, r.currency])).toEqual([
      [null, "EUR"],
      [null, "EUR"],
    ]);
    // Hours alone are shared: nothing is missing, so nothing says so.
    expect((await readPortalHours(client(), eur, IN_AUGUST)).live!.amountsWithheld).toBe(false);
    // ...and no writer can say on such a row what the hours are priced in.
    await f.platform.projectTimeSummary.updateMany({ where: { tenantId: f.tenantId, projectId: eur }, data: { currency: "SEK" } });
    expect((await summaryRows()).map((r) => r.currency)).toEqual(["EUR", "EUR"]);
    await setHoursSharingMode(ownerCtx(), eur, "BILLABLE_AMOUNT");
    expect(await summaryRows()).toEqual(before);
    await withTenant(f.tenantId, { type: "member", id: f.seats.owner.memberId }, async (tx) => {
      for (const month of ["2026-07-01", "2026-08-01"]) await recomputeProjectMonth(tx, f.tenantId, eur, month);
    });
    expect(await summaryRows()).toEqual(before);
  });

  it("a report with amounts over both is refused, one over July alone or without amounts is made", async () => {
    const over = { projectId: eur, title: "Both", periodStart: BOTH.from, periodEnd: BOTH.to };
    expect(await domainCode(generateReport(ownerCtx(), { ...over, includeAmounts: true }))).toBe("REPORT_MIXED_CURRENCY");
    const hours = await generateReport(ownerCtx(), over);
    expect([hours.totalSeconds, hours.billableAmount]).toEqual([4 * H, null]);
    const july = await generateReport(ownerCtx(), { ...over, periodEnd: JULY.to, includeAmounts: true });
    expect([july.billableAmount, july.currency]).toEqual(["1800.00", "SEK"]);
  });

  it("a published update freezes the same answer: July's amount with its currency, no figure over both", async () => {
    const window = { from: at("2026-07-01T00:00"), to: at("2026-08-01T00:00") };
    const freeze = (hoursSharingMode: "HOURS" | "BILLABLE_AMOUNT") =>
      withTenant(f.tenantId, { type: "member", id: f.seats.owner.memberId }, (tx) =>
        computePortalSnapshot(tx, f.tenantId, { id: eur, hoursSharingMode, billingCurrency: "EUR" }, window, ALL_METRICS_INCLUDED, "UTC"),
      );
    const shared = (await freeze("BILLABLE_AMOUNT")).hours!;
    expect(shared.inPeriod).toEqual({ seconds: 2 * H, billableSeconds: 2 * H, amount: "1800.00", currency: "SEK" });
    expect(shared.toDate).toEqual({ seconds: 4 * H, billableSeconds: 4 * H, amount: null, currency: null });
    expect((await freeze("HOURS")).hours!.inPeriod).toEqual({ seconds: 2 * H, billableSeconds: 2 * H, amount: null, currency: null });
  });

  it("a money budget counts the hours in its own currency, says how many it left out, and keeps its currency on the client's rows", async () => {
    await createBudget(ownerCtx(), { projectId: eur, kind: "MONEY", amount: "1000", currency: "EUR" });
    let burn = (await getProjectBudget(ownerCtx(), eur))!.burn;
    expect([burn.amount, burn.percent, burn.otherCurrencySeconds]).toEqual(["80.00", 8, 3 * H]);
    expect((await summaryRows()).map((r) => r.budgetCurrency)).toEqual(["EUR", "EUR"]);
    // On the health table and its chart the percent says it is only a part.
    expect((await readPortfolio(ownerCtx())).rows.find((r) => r.id === eur)!.budget).toEqual({ percent: 8, partial: true });
    expect((await readTeamCharts(ownerCtx(), { period: "this" })).budgets).toEqual([{ id: eur, key: "EURO", name: "In euros", percent: 8, partial: true }]);
    await createBudget(ownerCtx(), { projectId: eur, kind: "MONEY", amount: "10000", currency: "SEK" });
    burn = (await getProjectBudget(ownerCtx(), eur))!.burn;
    expect([burn.amount, burn.percent, burn.otherCurrencySeconds]).toEqual(["2800.00", 28, H]);
    expect((await summaryRows()).map((r) => r.budgetCurrency)).toEqual(["SEK", "SEK"]);
    const { live } = await readPortalHours(client(), eur, IN_AUGUST);
    expect([live!.budgetAmount, live!.budgetCurrency]).toEqual(["10000.00", "SEK"]);
    // A budget's currency changed and nothing else: the client's rows follow.
    const recolour = (currency: string) =>
      f.platform.projectBudget.updateMany({ where: { tenantId: f.tenantId, projectId: eur, status: "ACTIVE" }, data: { currency } });
    await recolour("NOK");
    expect((await summaryRows()).map((r) => r.budgetCurrency)).toEqual(["NOK", "NOK"]);
    await recolour("SEK");
  });

  it("an update's staff card works out cost in one currency or not at all, and says what its budget left out", async () => {
    const freeze = (range: { from: string; to: string } | null, costIn: string) =>
      withTenant(f.tenantId, { type: "member", id: f.seats.owner.memberId }, async (tx) => {
        const entries = range ? await loadProjectEntries(tx, f.tenantId, eur, range) : [];
        const cards = [...new Set(entries.flatMap((e) => e.costRateCardId ?? []))];
        return computeInternalSnapshot(
          tx,
          f.tenantId,
          {
            entries,
            costOf: Object.fromEntries(cards.map((id) => [id, "500"])),
            costCurrencyOf: new Map(cards.map((id) => [id, costIn])),
            budget: await tx.projectBudget.findFirst({ where: { tenantId: f.tenantId, projectId: eur, status: "ACTIVE" } }),
            withAmounts: true,
            billingCurrency: "EUR",
          },
          "2026-08-20",
        );
      });
    const july = await freeze(JULY, "SEK");
    expect(july.cost).toMatchObject({ value: "1800.00", cost: "1000.00", margin: "800.00", currency: "SEK" });
    // The whole project's budget, whatever the period: 2 800 kronor of 10 000, and an hour in euros beside it.
    expect(july.budget).toMatchObject({ currency: "SEK", usedAmount: "2800.00", usedPercent: 28, otherCurrencySeconds: H });
    // Hours in two currencies, or a cost in another than the hours': no sum to make.
    expect((await freeze(BOTH, "SEK")).cost).toBeNull();
    expect((await freeze(JULY, "EUR")).cost).toBeNull();
    // Nothing worked: a zero in the project's own.
    expect((await freeze(null, "SEK")).cost).toMatchObject({ value: "0.00", cost: "0.00", margin: "0.00", currency: "EUR" });
  });

  it("the migration's repair mends the months the old code wrote", async () => {
    const before = await summaryRows();
    // The sum of everything, in the project's currency, and a budget that did not say what it was in.
    await f.platform.projectTimeSummary.updateMany({
      where: { tenantId: f.tenantId, projectId: eur },
      data: { billableAmount: "2880", currency: "EUR", budgetCurrency: null },
    });
    expect(await summaryRows()).not.toEqual(before);
    const sql = readFileSync("prisma/migrations/20261225180000_hours_in_their_own_currency/migration.sql", "utf8");
    const repair = sql.slice(sql.lastIndexOf("UPDATE project_time_summary s")).trimEnd();
    expect(repair).toMatch(/p\.hours_sharing_mode = 'BILLABLE_AMOUNT';$/);
    // Its own words, for this workspace alone: the database is shared.
    await f.platform.$executeRawUnsafe(repair.replace(/;$/, " AND s.tenant_id = $1"), f.tenantId);
    expect(await summaryRows()).toEqual(before);
  });

  it("the file has a row for each currency, the hours on the first alone", async () => {
    const e = await exportProjectRollup(ownerCtx(), eur, BOTH);
    const total = rollupCsv(e)
      .split("\r\n")
      .filter((l) => l.startsWith("total,"));
    expect(total).toEqual(["total,total,,14400,4,14400,4,80.00,EUR", "total,total,,,,,,2800.00,SEK"]);
  });

  it("changing the project's currency relabels nothing that was priced — a zero follows it", async () => {
    await updateProject(ownerCtx(), eur, { billingCurrency: "USD" });
    await updateProject(ownerCtx(), quiet, { billingCurrency: "USD" });
    expect((await projectRollup(ownerCtx(), eur, BOTH)).totals.amounts).toEqual([euro("80.00"), kr("2800.00")]);
    const { live } = await readPortalHours(client(), eur, IN_AUGUST);
    expect(live!.months.find((m) => m.month === "2026-07")).toMatchObject({ amount: "1800.00", currency: "SEK" });
    expect((await readPortalHours(client(), quiet, IN_JULY)).live!.toDate).toMatchObject({ amount: "0.00", currency: "USD" });
  });

  it("a contact who asks the database's own function is told nothing", async () => {
    const asked = await withTenant(f.tenantId, { type: "contact", id: carol, clientId: acme }, (tx) =>
      tx.$queryRaw<{ amount: string; currency: string | null }[]>`
        SELECT amount::text AS amount, currency::text AS currency FROM project_billed_amount(${f.tenantId}, ${eur}, NULL, NULL, 'XXX')`,
    );
    expect(asked).toEqual([{ amount: "0", currency: "XXX" }]);
  });
});

describe("a time report from before (its hours in kronor, its amount said to be in euros)", () => {
  const JUNE = { projectId: older, title: "June", periodStart: "2026-06-01", periodEnd: "2026-06-30", includeAmounts: true };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  /** A draft as the generator wrote it then: version 1, the project's currency beside the sum. */
  const fromBefore = async (input: typeof JUNE, more: object = {}): Promise<string> => {
    const { id, snapshot } = await generateReport(ownerCtx(), input);
    await f.platform.timeReport.update({ where: { id }, data: { currency: "EUR", snapshot: { ...snapshot, version: 1, currency: "EUR" }, ...more } });
    return id;
  };
  const shown = () => f.platform.timeReport.count({ where: { tenantId: f.tenantId, projectId: older, visibility: "CLIENT_VISIBLE" } });

  it("neither its draft is published nor a published one brought back, whatever its hours are priced in by now", async () => {
    const draft = await fromBefore(JUNE);
    const takenBack = await fromBefore(JUNE, { status: "PUBLISHED", publishedAt: ago(60) });
    const refused = async () => [await domainCode(publishReport(ownerCtx(), draft)), await domainCode(publishReport(ownerCtx(), takenBack))];
    expect(await refused()).toEqual(["REPORT_AMOUNTS_OUTDATED", "REPORT_AMOUNTS_OUTDATED"]);
    // Repriced into euros since: 900 is still the old sum, of kronor.
    await f.platform.timeEntry.update({ where: { id: june }, data: { currency: "EUR", billRate: "80" } });
    expect(await refused()).toEqual(["REPORT_AMOUNTS_OUTDATED", "REPORT_AMOUNTS_OUTDATED"]);
    await f.platform.timeEntry.update({ where: { id: june }, data: { currency: "SEK", billRate: "900" } });
    expect(await shown()).toBe(0);
    // Made again, the draft is right, and is published.
    expect(await regenerateReport(ownerCtx(), draft)).toMatchObject({ billableAmount: "900.00", currency: "SEK" });
    expect(await publishReport(ownerCtx(), draft)).toMatchObject({ status: "PUBLISHED", billableAmount: "900.00", currency: "SEK" });
    expect(await shown()).toBe(1);
  });

  it("one that shows no amounts is published as before", async () => {
    const before = await shown();
    const id = await fromBefore({ ...JUNE, includeAmounts: false });
    expect(await publishReport(ownerCtx(), id)).toMatchObject({ status: "PUBLISHED", billableAmount: null });
    expect(await shown()).toBe(before + 1);
  });

  it("whoever may not see prices is not told what a report is in", async () => {
    const { roleId } = await createRole({ tenantId: f.tenantId, actor: f.seats.owner.actor, name: "Reports only" });
    const userId = randomUUID();
    const memberId = randomUUID();
    try {
      await setRolePermissions({ tenantId: f.tenantId, actor: f.seats.owner.actor, roleId, codes: ["time_report:manage"] });
      await f.platform.user.create({ data: { id: userId, name: "Reports only", email: `${randomUUID().slice(0, 8)}@test.invalid` } });
      await f.platform.member.create({ data: { id: memberId, tenantId: f.tenantId, userId } });
      await f.platform.memberRole.create({ data: { tenantId: f.tenantId, memberId, roleId } });
      await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId, clientId: acme } });
      const seen = await listReports({ tenantId: f.tenantId, actor: { memberId } }, older);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.map((r) => [r.billableAmount, r.currency, r.snapshot.currency])).toEqual(seen.map(() => [null, null, null]));
      expect((await listReports(ownerCtx(), older)).some((r) => r.currency === "SEK" && r.snapshot.currency === "SEK")).toBe(true);
    } finally {
      await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId, memberId } });
      await f.platform.memberRole.deleteMany({ where: { tenantId: f.tenantId, memberId } });
      await f.platform.member.deleteMany({ where: { id: memberId } });
      await f.platform.user.deleteMany({ where: { id: userId } });
      await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId } });
      await f.platform.role.deleteMany({ where: { id: roleId } });
    }
  });

  it("a report made now keeps its sum in that sum's currency whatever happens to its hours after, and a zero is in the project's", async () => {
    const right = (await generateReport(ownerCtx(), JUNE)).id;
    // Since then an hour in euros it did not count, and the one it did count priced in euros too.
    await createRateCard(ownerCtx(), { kind: "BILL", scope: "PROJECT", projectId: older, amount: "80", currency: "EUR", effectiveFrom: "2026-06-15" });
    await createEntry(ownerCtx(), { projectId: older, description: "Later", startedAt: at("2026-06-20T08:00"), stoppedAt: at("2026-06-20T09:00") });
    await f.platform.timeEntry.update({ where: { id: june }, data: { currency: "EUR", billRate: "80" } });
    expect(await publishReport(ownerCtx(), right)).toMatchObject({ billableAmount: "900.00", currency: "SEK" });
    // Nothing priced.
    await deleteEntry(ownerCtx(), june);
    const nothing = await generateReport(ownerCtx(), { ...JUNE, periodEnd: "2026-06-14" });
    expect(await publishReport(ownerCtx(), nothing.id)).toMatchObject({ billableAmount: "0.00", currency: "EUR" });
  });
});
