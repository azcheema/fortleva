import { withPlatform } from "@/db";
import { errorTag } from "@/lib/error-tag";
import { checkBudgetAlerts } from "@/modules/time/budgets";
import { settleTenant } from "@/modules/time/settle";

/**
 * The time module's cron bodies (ARC-21; PLAN.md Phase 2T "Services"):
 *  - `*\/15` timer/shift watch — the 12 h entry auto-stop and the 14 h
 *    shift auto-stop; identical to the lazy per-member settle the reads
 *    already apply, so the cron only catches members who never came back;
 *  - hourly budget alerts — once per (budget, period, threshold).
 * Cross-tenant discovery runs under withPlatform (the one audited
 * cross-tenant entry point); each tenant's work then runs under that
 * tenant's SYSTEM principal with RLS fully active. One workspace's failure
 * is counted and logged, and the others still have their turn. Part of the
 * hourly run (`./hourly-run`).
 */

export async function runTimeSweep(
  now: Date = new Date(),
): Promise<{ tenants: number; autoStoppedEntries: number; autoStoppedShifts: number; failed: number }> {
  const tenantIds = await withPlatform(
    { type: "system", job: "time-sweep" },
    "list tenants with an open time entry or shift",
    async (tx) => {
      const open = { where: { stoppedAt: null, deletedAt: null }, select: { tenantId: true }, distinct: ["tenantId" as const] };
      const entries = await tx.timeEntry.findMany(open);
      const shifts = await tx.shift.findMany(open);
      return [...new Set([...entries, ...shifts].map((r) => r.tenantId))];
    },
  );
  const out = { tenants: tenantIds.length, autoStoppedEntries: 0, autoStoppedShifts: 0, failed: 0 };
  for (const tenantId of tenantIds) {
    try {
      const r = await settleTenant(tenantId, now);
      out.autoStoppedEntries += r.autoStoppedEntries;
      out.autoStoppedShifts += r.autoStoppedShifts;
      out.failed += r.failed;
    } catch (e) {
      out.failed += 1;
      console.error(`time-sweep: tenant ${tenantId} failed: ${errorTag(e)}`);
    }
  }
  return out;
}

export async function runBudgetAlerts(
  now: Date = new Date(),
): Promise<{ tenants: number; checked: number; alerts: number; failed: number }> {
  const tenantIds = await withPlatform(
    { type: "system", job: "budget-alerts" },
    "list tenants with an ACTIVE project budget",
    async (tx) =>
      (await tx.projectBudget.findMany({ where: { status: "ACTIVE" }, select: { tenantId: true }, distinct: ["tenantId"] })).map(
        (r) => r.tenantId,
      ),
  );
  const out = { tenants: tenantIds.length, checked: 0, alerts: 0, failed: 0 };
  for (const tenantId of tenantIds) {
    try {
      const r = await checkBudgetAlerts(tenantId, now);
      out.checked += r.checked;
      out.alerts += r.alerts;
    } catch (e) {
      out.failed += 1;
      console.error(`budget-alerts: tenant ${tenantId} failed: ${errorTag(e)}`);
    }
  }
  return out;
}
