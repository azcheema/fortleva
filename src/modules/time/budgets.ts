import { record } from "@/audit/record";
import { assertInScope, isAuthorized } from "@/authz/authorize";
import { withTenant, type TenantDb } from "@/db";
import { moduleOpenUnderSystem, requireAccess } from "@/entitlements/resolver";
import { amountText } from "@/lib/amount";
import { dateColumn, isoDateOf, localDateString, monthStartOf } from "@/lib/duration";
import { fail } from "@/lib/domain-error";
import { retryOnDeadlock } from "@/lib/retry";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";
import { readPreferences } from "@/preferences/service";

import { guarded, idsOnly, principalOf, type TimeCtx } from "./ctx";
import { BUDGET_ALERT_ENTITY } from "./money-codes";
import { recomputeProjectMonth } from "./summary";

/**
 * ProjectBudget + BudgetAlert (DATA_MODEL.md §6.15): an hours-or-money
 * budget per project, one ACTIVE at a time (partial unique), with
 * once-per-threshold alerts — the (budget, periodKey, threshold) unique
 * IS the dedupe, so the hourly job just INSERTs and a conflict means
 * "already sent". Retainer/hour-bank ledgers are Phase 4; RETAINER here
 * is intent + a cap. Budget figures reach the portal only through
 * ProjectTimeSummary when the project's hoursSharingMode allows.
 */

export type BudgetKind = "HOURS" | "MONEY";
export type BillingModel = "T_AND_M" | "FIXED_FEE" | "RETAINER" | "NON_BILLABLE";
export type BudgetPeriod = "NONE" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY";

export type BudgetView = {
  id: string;
  projectId: string;
  kind: BudgetKind;
  billingModel: BillingModel;
  amount: string;
  currency: string | null;
  period: BudgetPeriod;
  periodAnchor: string | null;
  includeNonBillable: boolean;
  thresholds: number[];
  notifyMemberIds: string[];
  status: "ACTIVE" | "ARCHIVED";
};

export type BudgetBurn = {
  periodKey: string;
  periodStart: string | null;
  periodEnd: string | null;
  /** Seconds counted (billable only unless includeNonBillable). */
  seconds: number;
  /** Money budgets: Σ seconds/3600 × billRate of the counted entries priced in the BUDGET'S currency. */
  amount: string | null;
  /** 0–∞ as a percentage of the budget amount. */
  percent: number;
  /**
   * Money budgets: billable seconds priced in ANOTHER currency than the
   * budget's (slice 141). They are in neither `amount` nor `percent` — two
   * currencies never add up — so a screen that shows either says when this
   * is not 0: the burn is then at least that much. 0 for an hours budget.
   */
  otherCurrencySeconds: number;
};

const select = {
  id: true,
  projectId: true,
  kind: true,
  billingModel: true,
  amount: true,
  currency: true,
  period: true,
  periodAnchor: true,
  includeNonBillable: true,
  thresholds: true,
  notifyMemberIds: true,
  status: true,
} as const;

type Row = {
  id: string;
  projectId: string;
  kind: BudgetKind;
  billingModel: BillingModel;
  amount: { toString(): string };
  currency: string | null;
  period: BudgetPeriod;
  periodAnchor: Date | null;
  includeNonBillable: boolean;
  thresholds: number[];
  notifyMemberIds: string[];
  status: "ACTIVE" | "ARCHIVED";
};

const toView = (r: Row): BudgetView => ({
  id: r.id,
  projectId: r.projectId,
  kind: r.kind,
  billingModel: r.billingModel,
  amount: r.amount.toString(),
  currency: r.currency,
  period: r.period,
  periodAnchor: r.periodAnchor ? isoDateOf(r.periodAnchor) : null,
  includeNonBillable: r.includeNonBillable,
  thresholds: r.thresholds,
  notifyMemberIds: r.notifyMemberIds,
  status: r.status,
});

const normalizeAmount = (raw: string): string => {
  const s = amountText(raw);
  if (s === null || Number(s) <= 0) return fail("INVALID_INPUT", "amount must be a positive number");
  return s;
};
const normalizeThresholds = (t: readonly number[] | undefined): number[] => {
  const out = [...new Set((t ?? [80, 100]).map((n) => Math.round(n)).filter((n) => n >= 1 && n <= 200))].sort((a, b) => a - b);
  if (out.length === 0 || out.length > 10) fail("INVALID_INPUT", "1–10 thresholds between 1 and 200");
  return out;
};

/** ISO week number + year for a calendar date. */
function isoWeek(isoDate: string): { year: number; week: number } {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return { year: d.getUTCFullYear(), week };
}

/** The current period's key and [start, end] local dates (inclusive). */
export function currentPeriod(
  period: BudgetPeriod,
  today: string,
): { key: string; start: string | null; end: string | null } {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const iso = (dt: Date) => dt.toISOString().slice(0, 10);
  switch (period) {
    case "NONE":
      return { key: "ALL", start: null, end: null };
    case "WEEKLY": {
      const { year, week } = isoWeek(today);
      const dt = new Date(Date.UTC(y, m - 1, d));
      const day = dt.getUTCDay() || 7;
      const monday = new Date(dt.getTime() - (day - 1) * 86_400_000);
      const sunday = new Date(monday.getTime() + 6 * 86_400_000);
      return { key: `${year}-W${String(week).padStart(2, "0")}`, start: iso(monday), end: iso(sunday) };
    }
    case "MONTHLY":
      return {
        key: `${y}-${String(m).padStart(2, "0")}`,
        start: iso(new Date(Date.UTC(y, m - 1, 1))),
        end: iso(new Date(Date.UTC(y, m, 0))),
      };
    case "QUARTERLY": {
      const q = Math.floor((m - 1) / 3);
      return {
        key: `${y}-Q${q + 1}`,
        start: iso(new Date(Date.UTC(y, q * 3, 1))),
        end: iso(new Date(Date.UTC(y, q * 3 + 3, 0))),
      };
    }
    case "YEARLY":
      return { key: String(y), start: `${y}-01-01`, end: `${y}-12-31` };
  }
}

/** Burn of one budget in its current period (inside an existing tx). */
export async function budgetBurn(tx: TenantDb, tenantId: string, budget: Row, today: string): Promise<BudgetBurn> {
  return (await budgetBurns(tx, tenantId, [budget], today)).get(budget.id)!;
}

/**
 * Burn of many budgets in their current periods — ONE statement however
 * many (the project health table's column, slice 116), and the one
 * definition of burn: `budgetBurn` is this of one, so the alert job, the
 * Time tab, the update's snapshot and the table can never disagree. Each
 * window is computed here (`currentPeriod`, never before the anchor) and
 * passed as a row of `unnest`; an open end is `-infinity`/`infinity`
 * rather than NULL, so no array parameter carries a NULL.
 */
export async function budgetBurns(
  tx: TenantDb,
  tenantId: string,
  budgets: readonly Row[],
  today: string,
): Promise<ReadonlyMap<string, BudgetBurn>> {
  if (budgets.length === 0) return new Map();
  const windows = budgets.map((budget) => {
    const p = currentPeriod(budget.period, today);
    const anchor = budget.periodAnchor ? isoDateOf(budget.periodAnchor) : null;
    const start = [p.start, anchor].filter((x): x is string => x !== null).sort().at(-1) ?? null;
    return { budget, p, start };
  });
  const rows = await tx.$queryRaw<{ id: string; seconds: number | null; amount: string | null; other: number | null }[]>`
    SELECT b.id,
           coalesce(sum(t.duration_seconds), 0)::int AS seconds,
           round(coalesce(sum(CASE WHEN t.billable AND t.currency = b.currency
                                   THEN t.duration_seconds::numeric / 3600 * t.bill_rate END), 0), 2)::text AS amount,
           coalesce(sum(CASE WHEN b.currency <> '' AND t.billable AND t.bill_rate > 0 AND t.currency <> b.currency
                             THEN t.duration_seconds END), 0)::int AS other
      FROM unnest(${windows.map((w) => w.budget.id)}::text[],
                  ${windows.map((w) => w.budget.projectId)}::text[],
                  ${windows.map((w) => w.budget.includeNonBillable)}::boolean[],
                  ${windows.map((w) => (w.budget.kind === "MONEY" ? (w.budget.currency ?? "") : ""))}::text[],
                  ${windows.map((w) => w.start ?? "-infinity")}::date[],
                  ${windows.map((w) => w.p.end ?? "infinity")}::date[])
           AS b(id, project_id, include_non_billable, currency, start_on, end_on)
      LEFT JOIN time_entry t
        ON t.tenant_id = ${tenantId} AND t.project_id = b.project_id
       AND t.deleted_at IS NULL AND t.stopped_at IS NOT NULL
       AND (b.include_non_billable OR t.billable)
       AND t.local_date >= b.start_on AND t.local_date <= b.end_on
     GROUP BY b.id`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return new Map(
    windows.map(({ budget, p, start }) => {
      const seconds = byId.get(budget.id)?.seconds ?? 0;
      const amount = byId.get(budget.id)?.amount ?? "0";
      const budgetAmount = Number(budget.amount.toString());
      const used = budget.kind === "HOURS" ? seconds / 3600 : Number(amount);
      const percent = budgetAmount > 0 ? Math.round((used / budgetAmount) * 1000) / 10 : 0;
      const burn: BudgetBurn = {
        periodKey: p.key,
        periodStart: start,
        periodEnd: p.end,
        seconds,
        amount: budget.kind === "MONEY" ? amount : null,
        percent,
        otherCurrencySeconds: byId.get(budget.id)?.other ?? 0,
      };
      return [budget.id, burn];
    }),
  );
}

/**
 * The ACTIVE budget of each of `projectIds` with its burn — two statements
 * however many projects. NO GATE: the caller has asked `budget:view` and
 * read the projects in scope. A MONEY burn's amount is NULLED unless the
 * caller passes `money: true`, which it may only do for a holder of
 * `rate:view_bill` (`getProjectBudget`'s rule) — redacted HERE, so a caller
 * cannot forward an amount by accident. The project health table (slice
 * 116) passes `false`: it shows the percent alone.
 */
export async function activeBudgetBurns(
  tx: TenantDb,
  tenantId: string,
  projectIds: readonly string[],
  today: string,
  opts: { readonly money: boolean },
): Promise<ReadonlyMap<string, { budget: BudgetView; burn: BudgetBurn }>> {
  if (projectIds.length === 0) return new Map();
  const rows = await tx.projectBudget.findMany({
    where: { tenantId, projectId: { in: [...projectIds] }, status: "ACTIVE" },
    select,
  });
  const burns = await budgetBurns(tx, tenantId, rows, today);
  return new Map(
    rows.map((r) => {
      const burn = burns.get(r.id)!;
      return [r.projectId, { budget: toView(r), burn: opts.money || r.kind === "HOURS" ? burn : { ...burn, amount: null } }];
    }),
  );
}

/** budget:view — the project's ACTIVE budget and its burn (amounts only with rate:view_bill). */
export async function getProjectBudget(
  ctx: TimeCtx,
  projectId: string,
): Promise<{ budget: BudgetView; burn: BudgetBurn } | null> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "budget:view");
    await assertInScope(tx, ctx.actor, { projectId });
    const row = await tx.projectBudget.findFirst({
      where: { tenantId: ctx.tenantId, projectId, status: "ACTIVE" },
      select,
    });
    if (!row) return null;
    const prefs = await readPreferences(tx, ctx.tenantId);
    const burn = await budgetBurn(tx, ctx.tenantId, row, localDateString(new Date(), prefs.timezone));
    const canSeeMoney = await isAuthorized(tx, ctx.actor, "rate:view_bill");
    return {
      budget: toView(row),
      burn: canSeeMoney || row.kind === "HOURS" ? burn : { ...burn, amount: null },
    };
  });
}

export type BudgetInput = {
  projectId: string;
  kind: BudgetKind;
  billingModel?: BillingModel;
  amount: string;
  currency?: string | null;
  period?: BudgetPeriod;
  periodAnchor?: string | null;
  includeNonBillable?: boolean;
  thresholds?: readonly number[];
  notifyMemberIds?: readonly string[];
};

/**
 * THE LAST WORD OF EVERY WRITE TO A BUDGET: the current month's row, made when it is not
 * there and taken when it is. The client reads the budget off the project's newest month row
 * (`readPortalHours`; `project_budget` is class A), and the fan-out trigger stamps the rows it
 * can see. Two things it cannot see: a project budgeted before its first entry has no row, and
 * the client would read hours without the budget until somebody logs time (review, slice 71);
 * and the first hour of this month, saved in the same moment, is in nobody's sight until it
 * commits, and would leave the budget as it was on the very row the client reads (review,
 * slice 154). With this, each waits for the other. An idempotent upsert, by the same SQL every
 * entry write runs; a zero row is no month on the client's list, and the mode's fan-out flips
 * its visibility whenever sharing is switched on. (The first hour of any OTHER month, saved in
 * that very moment, is still counted by the budget as it was, until that month's next write or
 * the budget's own; and of a month AHEAD — days can be filled in ahead — it is that row the
 * client reads until then.)
 *
 * The three writes run in `retryOnDeadlock`: the fan-out takes the month rows by month, and the
 * portal switch writes them as they lie. (Next month's row there, this month's not yet, and an
 * hour moved back over the turn of the month meets them the other way round. Postgres then
 * undoes one of the two: the budget's side runs again, the entry's says that it was not saved.)
 */
async function takeThisMonth(tx: TenantDb, tenantId: string, projectId: string): Promise<void> {
  const prefs = await readPreferences(tx, tenantId);
  await recomputeProjectMonth(tx, tenantId, projectId, monthStartOf(localDateString(new Date(), prefs.timezone)));
}

/** budget:manage — create (archiving the current ACTIVE one in the same tx). */
export async function createBudget(ctx: TimeCtx, input: BudgetInput): Promise<BudgetView> {
  const amount = normalizeAmount(input.amount);
  const thresholds = normalizeThresholds(input.thresholds);
  const period = input.period ?? "NONE";
  if (period !== "NONE" && !input.periodAnchor) fail("INVALID_INPUT", "periodAnchor required for a periodic budget");
  return retryOnDeadlock(() => withTenant(ctx.tenantId, principalOf(ctx), async (tx) =>
    guarded(async () => {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "budget:manage");
      await assertInScope(tx, ctx.actor, { projectId: input.projectId });
      const project = await tx.project.findFirst({
        where: { tenantId: ctx.tenantId, id: input.projectId },
        select: { clientId: true, billingCurrency: true },
      });
      if (!project) fail("INVALID_INPUT", "unknown project");
      const currency = input.kind === "MONEY" ? (input.currency ?? project!.billingCurrency ?? null) : null;
      if (input.kind === "MONEY" && !currency) fail("INVALID_INPUT", "currency required for a money budget");
      const current = await tx.projectBudget.findFirst({
        where: { tenantId: ctx.tenantId, projectId: input.projectId, status: "ACTIVE" },
        select: { id: true },
      });
      if (current) {
        await tx.projectBudget.update({ where: { id: current.id }, data: { status: "ARCHIVED" } });
        await record(tx, { action: "budget.changed", targetType: "ProjectBudget", targetId: current.id, metadata: { archived: true } });
      }
      const row = await tx.projectBudget.create({
        data: {
          tenantId: ctx.tenantId,
          clientId: project!.clientId,
          projectId: input.projectId,
          kind: input.kind,
          billingModel: input.billingModel ?? "T_AND_M",
          amount,
          currency,
          period,
          periodAnchor: input.periodAnchor ? dateColumn(input.periodAnchor) : null,
          includeNonBillable: input.includeNonBillable ?? false,
          thresholds,
          notifyMemberIds: [...(input.notifyMemberIds ?? [])],
          createdByMemberId: ctx.actor.memberId,
        },
        select,
      });
      await takeThisMonth(tx, ctx.tenantId, input.projectId);
      await record(tx, {
        action: "budget.created",
        targetType: "ProjectBudget",
        targetId: row.id,
        metadata: idsOnly({ projectId: input.projectId, kind: input.kind, period }),
      });
      return toView(row);
    }),
  ));
}

/** budget:manage — edit thresholds / notify list / amount / model of the ACTIVE budget. */
export async function updateBudget(
  ctx: TimeCtx,
  id: string,
  patch: Partial<Omit<BudgetInput, "projectId" | "kind">>,
): Promise<BudgetView> {
  return retryOnDeadlock(() => withTenant(ctx.tenantId, principalOf(ctx), async (tx) =>
    guarded(async () => {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "budget:manage");
      const existing = await tx.projectBudget.findFirst({ where: { tenantId: ctx.tenantId, id }, select });
      if (!existing) fail("INVALID_INPUT", "unknown budget");
      await assertInScope(tx, ctx.actor, { projectId: existing!.projectId });
      const data: Record<string, unknown> = {};
      if (patch.amount !== undefined) data["amount"] = normalizeAmount(patch.amount);
      if (patch.billingModel !== undefined) data["billingModel"] = patch.billingModel;
      if (patch.thresholds !== undefined) data["thresholds"] = normalizeThresholds(patch.thresholds);
      if (patch.notifyMemberIds !== undefined) data["notifyMemberIds"] = [...patch.notifyMemberIds];
      if (patch.includeNonBillable !== undefined) data["includeNonBillable"] = patch.includeNonBillable;
      if (patch.period !== undefined) data["period"] = patch.period;
      if (patch.periodAnchor !== undefined) data["periodAnchor"] = patch.periodAnchor ? dateColumn(patch.periodAnchor) : null;
      if (patch.currency !== undefined) data["currency"] = patch.currency;
      const row = await tx.projectBudget.update({ where: { id }, data, select });
      await takeThisMonth(tx, ctx.tenantId, row.projectId);
      await record(tx, {
        action: "budget.changed",
        targetType: "ProjectBudget",
        targetId: id,
        metadata: { fields: Object.keys(data) },
      });
      return toView(row);
    }),
  ));
}

/** budget:manage — archive the budget (no ACTIVE budget afterwards). */
export async function archiveBudget(ctx: TimeCtx, id: string): Promise<void> {
  await retryOnDeadlock(() => withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "budget:manage");
    const existing = await tx.projectBudget.findFirst({ where: { tenantId: ctx.tenantId, id }, select });
    if (!existing) fail("INVALID_INPUT", "unknown budget");
    await assertInScope(tx, ctx.actor, { projectId: existing!.projectId });
    if (existing!.status === "ARCHIVED") return;
    await tx.projectBudget.update({ where: { id }, data: { status: "ARCHIVED" } });
    await takeThisMonth(tx, ctx.tenantId, existing!.projectId);
    await record(tx, { action: "budget.changed", targetType: "ProjectBudget", targetId: id, metadata: { archived: true } });
  }));
}

/**
 * What it takes to READ the budget an alert is about: the project's Time tab
 * draws one of either kind for whoever holds these — in money, with the amount
 * used left blank for somebody who may not see the rates. (The row's link asks
 * the Money tab's codes: C34.)
 */
const ALERT_CODES = ["project:view", "budget:view", "time:view_team"] as const;

/**
 * The hourly job body (also lazily callable): for every ACTIVE budget of
 * the tenant, insert a BudgetAlert per crossed threshold — the unique
 * dedupes — and notify the budget's list, else the project's lead, else the
 * nearest people who can open it (C117), through notify.emit (COALESCED
 * kind; ids only). Runs under the SYSTEM principal. While the workspace's Time
 * module is closed nothing is checked, so nothing is spent: a threshold the
 * running period is still past when it opens again is said then.
 */
export async function checkBudgetAlerts(
  tenantId: string,
  now: Date = new Date(),
): Promise<{ checked: number; alerts: number }> {
  return withTenant(tenantId, { type: "system" }, async (tx) => {
    if (!(await moduleOpenUnderSystem(tx, tenantId, "time"))) return { checked: 0, alerts: 0 };
    const prefs = await readPreferences(tx, tenantId);
    const today = localDateString(now, prefs.timezone);
    const budgets = await tx.projectBudget.findMany({ where: { tenantId, status: "ACTIVE" }, select });
    let alerts = 0;
    for (const b of budgets) {
      const burn = await budgetBurn(tx, tenantId, b, today);
      for (const threshold of b.thresholds) {
        if (burn.percent < threshold) continue;
        const { count } = await tx.budgetAlert.createMany({
          data: [{ tenantId, budgetId: b.id, periodKey: burn.periodKey, threshold }],
          skipDuplicates: true,
        });
        if (count === 0) continue; // already sent for this period + threshold
        alerts += 1;
        const project = await tx.project.findFirstOrThrow({
          where: { tenantId, id: b.projectId },
          select: { clientId: true, leadMemberId: true },
        });
        // An alert is sent once, so it goes to somebody who can read it: the
        // list is whoever made the budget, and they may have left since.
        const receivers = await whoHears(
          tx,
          tenantId,
          { clientId: project.clientId, projectId: b.projectId },
          ALERT_CODES,
          [
            ["BUDGET_WATCHER", b.notifyMemberIds],
            ["PROJECT_LEAD", [project.leadMemberId]],
          ],
        );
        await emit(tx, tenantId, {
          kind: "budget.threshold_reached",
          entity: { type: BUDGET_ALERT_ENTITY, id: b.id },
          clientId: project.clientId,
          projectId: b.projectId,
          receivers,
          params: { projectId: b.projectId, budgetId: b.id, threshold: String(threshold), periodKey: burn.periodKey },
          dedupeKey: `budget:${b.id}:${burn.periodKey}:${threshold}`,
        });
        await record(tx, {
          action: "budget.alert_sent",
          targetType: "ProjectBudget",
          targetId: b.id,
          metadata: { threshold, periodKey: burn.periodKey, percent: burn.percent, receivers: receivers.size },
        });
      }
    }
    return { checked: budgets.length, alerts };
  });
}
