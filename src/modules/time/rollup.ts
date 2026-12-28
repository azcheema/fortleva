import { assertInScope, isAuthorized, scopeWhere } from "@/authz/authorize";
import { withTenant, type TenantDb } from "@/db";
import { requireAccess } from "@/entitlements/resolver";
import { dateColumn, isoDateOf } from "@/lib/duration";
import { fail } from "@/lib/domain-error";

import { amountsOf, type Amounts, type PricedHour } from "./amounts";
import { principalOf, type TimeCtx } from "./ctx";

/**
 * Rollups (DATA_MODEL.md §6.15; plan §3.3): flat SUMs over time_entry by
 * project / item / epic / client / agreement / work type × member / total
 * × date range. No RollupCache — a few hundred rows per project-month
 * sum instantly. Money: bill amounts are Σ seconds/3600 × bill_rate, one
 * amount PER CURRENCY the hours were priced in (`amounts.ts`: never the
 * project's currency by assumption, never two added together), and
 * appear only with rate:view_bill; COST is never summed here — the cost
 * aggregation is SUM(seconds) GROUP BY cost_rate_card_id → rates.ts
 * revealCostRates (✦ + fresh factor), kept out of every CSV by default.
 */

export type Range = { from: string; to: string };

const rangeWhere = (r: Range) => ({ gte: dateColumn(r.from), lte: dateColumn(r.to) });
const hours2 = (seconds: number) => Math.round((seconds / 3600) * 100) / 100;

export type RollupLine = {
  key: string;
  label: string;
  seconds: number;
  billableSeconds: number;
  /** What the hours are worth, per currency. Only with rate:view_bill; null otherwise. */
  amounts: Amounts | null;
};

export type ProjectRollup = {
  projectId: string;
  range: Range;
  /** What the project is BILLED in — not what these hours are priced in, which each amount says for itself. */
  billingCurrency: string | null;
  totals: {
    seconds: number;
    billableSeconds: number;
    amounts: Amounts | null;
    /** Every task's estimate, an archived one's too, a deleted one's not: the WHOLE project's, as `loggedEver` is; the figures above are the range's. */
    estimateMinutes: number | null;
    /** What an estimate is measured against: every closed second ever logged on those tasks, or on none. */
    loggedEver: number;
  };
  byMember: (RollupLine & { weeks: Record<string, number> })[];
  byItem: (RollupLine & { epicKey: string | null })[];
  byEpic: RollupLine[];
  byAgreement: RollupLine[];
  byWorkType: RollupLine[];
  /** Members' cost-card ids + seconds — the input of the ✦ cost aggregation, never amounts. */
  costBuckets: { costRateCardId: string | null; seconds: number }[];
};

export type EntryRow = {
  memberId: string;
  memberName: string;
  workItemId: string | null;
  itemKey: string | null;
  itemTitle: string | null;
  rootId: string | null;
  rootKey: string | null;
  rootTitle: string | null;
  serviceId: string | null;
  serviceName: string | null;
  workTypeId: string | null;
  workTypeName: string | null;
  costRateCardId: string | null;
  localDate: Date;
  durationSeconds: number;
  billable: boolean;
  billRate: { toString(): string } | null;
  currency: string | null;
};

/** Closed entries of one project in a local-date range, with the labels every money/rollup view groups by. Shared with money.ts. */
export async function loadProjectEntries(tx: TenantDb, tenantId: string, projectId: string, range: Range): Promise<EntryRow[]> {
  const rows = await tx.timeEntry.findMany({
    where: { tenantId, projectId, deletedAt: null, stoppedAt: { not: null }, localDate: rangeWhere(range) },
    select: {
      memberId: true,
      workItemId: true,
      serviceId: true,
      workTypeId: true,
      costRateCardId: true,
      localDate: true,
      durationSeconds: true,
      billable: true,
      billRate: true,
      currency: true,
      member: { select: { user: { select: { name: true } } } },
      workItem: {
        select: {
          number: true,
          title: true,
          rootId: true,
          project: { select: { key: true } },
        },
      },
      service: { select: { name: true } },
      workType: { select: { name: true } },
    },
  });
  // Resolve epic (root) titles in one query.
  const rootIds = [...new Set(rows.map((r) => r.workItem?.rootId).filter((x): x is string => !!x))];
  const roots = rootIds.length
    ? await tx.workItem.findMany({
        where: { tenantId, id: { in: rootIds } },
        select: { id: true, number: true, title: true, project: { select: { key: true } } },
      })
    : [];
  const rootById = new Map(roots.map((r) => [r.id, r]));
  return rows.map((r) => {
    const root = r.workItem?.rootId ? rootById.get(r.workItem.rootId) : undefined;
    return {
      memberId: r.memberId,
      memberName: r.member.user.name,
      workItemId: r.workItemId,
      itemKey: r.workItem ? `${r.workItem.project.key}-${r.workItem.number}` : null,
      itemTitle: r.workItem?.title ?? null,
      rootId: r.workItem?.rootId ?? null,
      rootKey: root ? `${root.project.key}-${root.number}` : null,
      rootTitle: root?.title ?? null,
      serviceId: r.serviceId,
      serviceName: r.service?.name ?? null,
      workTypeId: r.workTypeId,
      workTypeName: r.workType?.name ?? null,
      costRateCardId: r.costRateCardId,
      localDate: r.localDate,
      durationSeconds: r.durationSeconds ?? 0,
      billable: r.billable,
      billRate: r.billRate,
      currency: r.currency,
    };
  });
}

function group<K extends string | null>(
  rows: EntryRow[],
  keyOf: (r: EntryRow) => K,
  labelOf: (r: EntryRow) => string,
  withAmounts: boolean,
  fallbackKey = "__none",
  fallbackLabel = "",
): (RollupLine & { _rows: EntryRow[] })[] {
  const buckets = new Map<string, { label: string; rows: EntryRow[] }>();
  for (const r of rows) {
    const k = keyOf(r) ?? fallbackKey;
    const b = buckets.get(k) ?? { label: keyOf(r) === null ? fallbackLabel : labelOf(r), rows: [] };
    b.rows.push(r);
    buckets.set(k, b);
  }
  return [...buckets.entries()]
    .map(([key, b]) => ({
      key,
      label: b.label,
      seconds: b.rows.reduce((s, r) => s + r.durationSeconds, 0),
      billableSeconds: b.rows.filter((r) => r.billable).reduce((s, r) => s + r.durationSeconds, 0),
      amounts: withAmounts ? amountsOf(b.rows) : null,
      _rows: b.rows,
    }))
    .sort((a, b) => b.seconds - a.seconds);
}

const isoWeekKey = (d: Date): string => {
  const dt = new Date(d.getTime());
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
};

/** time:view_team + scope — the project Time tab (totals, member × week, item/epic, agreement, work type). */
export async function projectRollup(ctx: TimeCtx, projectId: string, range: Range): Promise<ProjectRollup> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "time:view_team");
    await assertInScope(tx, ctx.actor, { projectId });
    // In sequence, as `teamRollup` and `agreementConsumption` below already
    // are: a permission check is never a leg of a `Promise.all` on one
    // transaction's connection (AGENTS.md's trap; `authz-batches.test.ts`).
    const project = await tx.project.findFirst({
      where: { tenantId: ctx.tenantId, id: projectId },
      select: { billingCurrency: true },
    });
    if (!project) fail("INVALID_INPUT", "unknown project");
    const canSeeMoney = await isAuthorized(tx, ctx.actor, "rate:view_bill");
    const rows = await loadProjectEntries(tx, ctx.tenantId, projectId, range);
    const estimate = await tx.workItem.aggregate({
      where: { tenantId: ctx.tenantId, projectId, deletedAt: null },
      _sum: { estimateMinutes: true },
    });
    // Without the hours of deleted tasks, whose estimates are gone too: eight hours on a
    // task that is no more took all five that were left of another's.
    const ever = await tx.timeEntry.aggregate({
      where: {
        tenantId: ctx.tenantId,
        projectId,
        deletedAt: null,
        stoppedAt: { not: null },
        OR: [{ workItemId: null }, { workItem: { deletedAt: null } }],
      },
      _sum: { durationSeconds: true },
    });
    const strip = (l: RollupLine & { _rows: EntryRow[] }): RollupLine => ({
      key: l.key,
      label: l.label,
      seconds: l.seconds,
      billableSeconds: l.billableSeconds,
      amounts: l.amounts,
    });
    const byMember = group(rows, (r) => r.memberId, (r) => r.memberName, canSeeMoney).map((l) => ({
      ...strip(l),
      weeks: l._rows.reduce<Record<string, number>>((acc, r) => {
        const k = isoWeekKey(r.localDate);
        acc[k] = (acc[k] ?? 0) + r.durationSeconds;
        return acc;
      }, {}),
    }));
    const byItem = group(rows, (r) => r.workItemId, (r) => `${r.itemKey} ${r.itemTitle}`, canSeeMoney, "__project", "").map(
      (l) => ({ ...strip(l), epicKey: l._rows[0]?.rootKey ?? null }),
    );
    return {
      projectId,
      range,
      billingCurrency: project!.billingCurrency,
      totals: {
        seconds: rows.reduce((s, r) => s + r.durationSeconds, 0),
        billableSeconds: rows.filter((r) => r.billable).reduce((s, r) => s + r.durationSeconds, 0),
        amounts: canSeeMoney ? amountsOf(rows) : null,
        estimateMinutes: estimate._sum.estimateMinutes ?? null,
        loggedEver: ever._sum.durationSeconds ?? 0,
      },
      byMember,
      byItem,
      byEpic: group(rows, (r) => r.rootId, (r) => `${r.rootKey} ${r.rootTitle}`, canSeeMoney, "__project", "").map(strip),
      byAgreement: group(rows, (r) => r.serviceId, (r) => r.serviceName ?? "", canSeeMoney, "__none", "").map(strip),
      byWorkType: group(rows, (r) => r.workTypeId, (r) => r.workTypeName ?? "", canSeeMoney, "__none", "").map(strip),
      costBuckets: group(rows, (r) => r.costRateCardId, () => "", false, "__none", "").map((l) => ({
        costRateCardId: l.key === "__none" ? null : l.key,
        seconds: l.seconds,
      })),
    };
  });
}

export type TeamRollupLine = {
  memberId: string;
  memberName: string;
  projectId: string | null;
  projectKey: string | null;
  projectName: string | null;
  seconds: number;
  billableSeconds: number;
  /** What the hours are worth, per currency they were priced in. Only with rate:view_bill; null otherwise. */
  amounts: Amounts | null;
  /** What the project is BILLED in, for a line with nothing priced: null on no project, or when it has none set. */
  billingCurrency: string | null;
  /** Σ hours vs the member's hoursPerDay × working days in range — display only. */
  hoursPerDay: number | null;
};

/** time:view_team — per member × project totals inside the actor's scope (ad-hoc rows included). */
export async function teamRollup(ctx: TimeCtx, range: Range): Promise<TeamRollupLine[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "time:view_team");
    const canSeeMoney = await isAuthorized(tx, ctx.actor, "rate:view_bill");
    const scope = await scopeWhere(tx, ctx.actor, { clientField: "clientId", projectField: "projectId" });
    const rows = await tx.timeEntry.findMany({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        stoppedAt: { not: null },
        localDate: rangeWhere(range),
        OR: [{ projectId: null }, { projectId: { not: null }, ...scope }],
      },
      select: {
        memberId: true,
        projectId: true,
        durationSeconds: true,
        billable: true,
        billRate: true,
        currency: true,
        member: { select: { hoursPerDay: true, user: { select: { name: true } } } },
        project: { select: { key: true, name: true, billingCurrency: true } },
      },
    });
    type Bucket = Omit<TeamRollupLine, "amounts"> & { priced: PricedHour[] };
    const buckets = new Map<string, Bucket>();
    for (const r of rows) {
      const k = `${r.memberId}:${r.projectId ?? "adhoc"}`;
      const b: Bucket = buckets.get(k) ?? {
        memberId: r.memberId,
        memberName: r.member.user.name,
        projectId: r.projectId,
        projectKey: r.project?.key ?? null,
        projectName: r.project?.name ?? null,
        seconds: 0,
        billableSeconds: 0,
        billingCurrency: r.project?.billingCurrency ?? null,
        hoursPerDay: r.member.hoursPerDay ? Number(r.member.hoursPerDay.toString()) : null,
        priced: [],
      };
      b.seconds += r.durationSeconds ?? 0;
      if (r.billable) b.billableSeconds += r.durationSeconds ?? 0;
      b.priced.push(r);
      buckets.set(k, b);
    }
    return [...buckets.values()]
      .map(({ priced, ...line }) => ({ ...line, amounts: canSeeMoney ? amountsOf(priced) : null }))
      .sort((a, b) => a.memberName.localeCompare(b.memberName) || (a.projectKey ?? "").localeCompare(b.projectKey ?? ""));
  });
}

/** The agreement consumption strip: "X h this period" against one Service (a SUM, not a ledger). */
export async function agreementConsumption(
  ctx: TimeCtx,
  serviceId: string,
  range: Range,
): Promise<{ serviceId: string; seconds: number; billableSeconds: number; amounts: Amounts | null; hours: number }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:view");
    const service = await tx.service.findFirst({
      where: { tenantId: ctx.tenantId, id: serviceId },
      select: { clientId: true, projectId: true },
    });
    if (!service) fail("INVALID_INPUT", "unknown agreement");
    if (service!.projectId) await assertInScope(tx, ctx.actor, { projectId: service!.projectId });
    else await assertInScope(tx, ctx.actor, { clientId: service!.clientId, lifted: true });
    const canSeeMoney = await isAuthorized(tx, ctx.actor, "rate:view_bill");
    const rows = await tx.timeEntry.findMany({
      where: { tenantId: ctx.tenantId, serviceId, deletedAt: null, stoppedAt: { not: null }, localDate: rangeWhere(range) },
      select: { durationSeconds: true, billable: true, billRate: true, currency: true },
    });
    const seconds = rows.reduce((s, r) => s + (r.durationSeconds ?? 0), 0);
    const billableSeconds = rows.filter((r) => r.billable).reduce((s, r) => s + (r.durationSeconds ?? 0), 0);
    return { serviceId, seconds, billableSeconds, amounts: canSeeMoney ? amountsOf(rows) : null, hours: hours2(seconds) };
  });
}

export { isoDateOf };
