import { randomUUID } from "node:crypto";

import type { TenantDb } from "@/db";
import { isoDateOf, monthStartOf } from "@/lib/duration";

/**
 * ProjectTimeSummary maintenance (DATA_MODEL.md §6.15): the ONLY live
 * portal time surface is RECOMPUTED — never delta-upserted — for the
 * touched (project, month) in the SAME transaction as every time_entry
 * write. A full month of one project is a few hundred rows; a delta
 * drifts on every edge (cross-month edit, delete of a running entry,
 * reprice). The row has no member column by construction; visibility
 * and billable_amount nulling are stamped by trigger from the project's
 * hoursSharingMode; the seven budget columns are `project_shared_budget()`'s
 * one answer (slice 154): the ACTIVE budget when the mode shares it, what it is
 * for, and which of the month's hours it counts — nothing otherwise
 * (fail-closed).
 *
 * THE AMOUNT AND ITS CURRENCY ARE ONE ANSWER, `project_billed_amount()`'s
 * (slice 141): a month's hours are worth what they were priced at, in the
 * currency they were PRICED in, which need not be the project's. Nothing
 * priced is a zero in the project's currency; several currencies are BOTH
 * COLUMNS NULL — no figure, never a sum of two. The sharing fan-out
 * (`project_hours_sharing_fanout`) and an update's frozen hours
 * (`sumHours`, update-metrics.ts) ask the same function.
 */

export type SummaryTouch = { projectId: string | null; localDate: Date };

/** Recompute one (project, month). `monthStart` = "YYYY-MM-01". */
export async function recomputeProjectMonth(
  tx: TenantDb,
  tenantId: string,
  projectId: string,
  monthStart: string,
): Promise<void> {
  // The month's row first, made when it is not there yet, in a statement of its own: the
  // next one begins when nobody else holds it, and so counts what they wrote. In one
  // statement, two people's hours saved at once, or an hour and a budget, were each
  // written as if the other were not there (slice 154). A budget's own write takes the
  // rows that are there, and makes this month's (`takeThisMonth`, budgets.ts).
  await tx.$executeRaw`
    INSERT INTO project_time_summary (id, tenant_id, client_id, project_id, period_month, computed_at)
    SELECT ${randomUUID()}, p.tenant_id, p.client_id, p.id, ${monthStart}::date, now()
      FROM project p
     WHERE p.tenant_id = ${tenantId} AND p.id = ${projectId}
    ON CONFLICT (tenant_id, project_id, period_month) DO UPDATE SET computed_at = EXCLUDED.computed_at`;
  await tx.$executeRaw`
    UPDATE project_time_summary s
       SET (billable_seconds, non_billable_seconds, billable_amount, currency,
            budget_seconds, budget_counted_seconds, budget_billable_only, budget_from,
            budget_amount, budget_currency, budget_period) = (
             SELECT hours.billable, hours.other,
                    CASE WHEN p.hours_sharing_mode = 'BILLABLE_AMOUNT' THEN billed.amount END,
                    CASE WHEN p.hours_sharing_mode = 'BILLABLE_AMOUNT' THEN billed.currency ELSE p.billing_currency END,
                    budget.seconds, budget.counted_seconds, budget.billable_only, budget.counts_from,
                    budget.amount, budget.currency, budget.period
               FROM project p
              CROSS JOIN LATERAL (
                     SELECT coalesce(sum(e.duration_seconds) FILTER (WHERE e.billable), 0)::int AS billable,
                            coalesce(sum(e.duration_seconds) FILTER (WHERE NOT e.billable), 0)::int AS other
                       FROM time_entry e
                      WHERE e.tenant_id = p.tenant_id AND e.project_id = p.id
                        AND e.deleted_at IS NULL AND e.stopped_at IS NOT NULL
                        AND e.local_date >= s.period_month
                        AND e.local_date <  (s.period_month + interval '1 month')::date) hours
              CROSS JOIN LATERAL project_billed_amount(
                     p.tenant_id, p.id, s.period_month, (s.period_month + interval '1 month')::date, p.billing_currency) billed
              CROSS JOIN LATERAL project_shared_budget(p.tenant_id, p.id, s.period_month) budget
              WHERE p.tenant_id = s.tenant_id AND p.id = s.project_id)
     WHERE s.tenant_id = ${tenantId} AND s.project_id = ${projectId} AND s.period_month = ${monthStart}::date`;
}

/**
 * Recompute every distinct (project, month) a write touched (ad-hoc rows
 * touch nothing) — in ONE order, project then month ascending, whatever
 * order the caller listed them in. Each recompute upserts (and so locks) a
 * summary row; two members' writes to the same project that list the same
 * two months in opposite orders — an end-anchored edit moving a row back
 * across a month boundary lists the later month first, a split the earlier
 * — would otherwise deadlock, and Postgres would fail one of them (review,
 * slice 20).
 */
export async function recomputeTouched(
  tx: TenantDb,
  tenantId: string,
  touches: readonly SummaryTouch[],
): Promise<void> {
  const keyed = new Map<string, { projectId: string; month: string }>();
  for (const t of touches) {
    if (!t.projectId) continue;
    const month = monthStartOf(isoDateOf(t.localDate));
    keyed.set(`${t.projectId}:${month}`, { projectId: t.projectId, month });
  }
  const ordered = [...keyed.values()].sort((a, b) =>
    a.projectId === b.projectId ? (a.month < b.month ? -1 : a.month > b.month ? 1 : 0) : a.projectId < b.projectId ? -1 : 1,
  );
  for (const { projectId, month } of ordered) {
    await recomputeProjectMonth(tx, tenantId, projectId, month);
  }
}
