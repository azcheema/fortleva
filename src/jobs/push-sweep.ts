import { withPlatform } from "@/db";
import { errorTag } from "@/lib/error-tag";
import { serverVapid } from "@/push/keys";

import { CLAIM_MARGIN_MS, deliverPushes, forgetStaleDevices, type PushRunResult } from "./push";

/**
 * The jobs route's half of phone and browser notifications (Phase 5 slice 106):
 * every workspace with a device, each delivering what a lost kick left (inside
 * the fifteen-minute window) and then forgetting stale devices
 * (`forgetStaleDevices`). Two reads go through the platform's door here, each
 * audited by `withPlatform` once a run, like every job's: the discovery, and at the
 * end which push services refuse us (`servicesRefusingUs`); the rest runs as
 * each tenant's SYSTEM principal (`./push.ts`). One tenant's failure does not
 * stop the others; each is logged by id and name, and counted apart from the
 * pushes that failed (`workspacesFailed`), which are the phones' services' own.
 *
 * Its own module so that the kick's import graph (`notify.emit` → `kickPushes`
 * → `deliverPushes`) never reaches `withPlatform`: the portal's routes reach
 * `emit`.
 */
export type PushSweep = PushRunResult & { tenants: number; workspacesFailed: number; refusedBy: readonly string[] };

/** What of a sweep whoever runs Fortleva is to hear of. */
export const pushTrouble = (r: Pick<PushSweep, "workspacesFailed" | "refusedBy">): string | null => {
  const what = [
    ...(r.workspacesFailed > 0 ? [`${r.workspacesFailed} failed`] : []),
    ...(r.refusedBy.length > 0 ? [`our signature is refused by ${r.refusedBy.join(", ")}`] : []),
  ];
  return what.length > 0 ? what.join("; ") : null;
};

/**
 * THE PUSH SERVICES THAT REFUSE OUR SIGNATURE (slice 146), by their hosts: one
 * said no to it for some device lately (`refused_at`), and has taken none of our
 * pushes since. Nearly every push leaves with the request that made its
 * notification, and what a kick met there nobody heard of: so it is read from the
 * devices, whoever met it. A service that has taken one since, for whichever
 * device, accepts us, and what it refused was that one subscription.
 *
 * LATELY is three hours: two hourly runs meet it, which is what a mail to the
 * operator takes (`./job-alarm`), and what has been put right is soon quiet.
 */
export async function servicesRefusingUs(
  /** One workspace's devices only: a test's, whose database has everybody's. */
  only: { readonly tenantId?: string } = {},
): Promise<readonly string[]> {
  const server = serverVapid();
  if (server === null) return [];
  const one = only.tenantId ?? null;
  const rows = await withPlatform(
    { type: "system", job: "push" },
    "list the push services that refuse our signature",
    (tx) => tx.$queryRaw<{ service: string }[]>`
      SELECT DISTINCT split_part(d.endpoint, '/', 3) AS service
        FROM push_subscription d
       WHERE d.vapid_key = ${server.fingerprint}
         AND d.refused_at > now() - interval '3 hours'
         AND (${one}::text IS NULL OR d.tenant_id = ${one})
         AND NOT EXISTS (
           SELECT 1 FROM push_subscription taken
            WHERE taken.vapid_key = d.vapid_key
              AND split_part(taken.endpoint, '/', 3) = split_part(d.endpoint, '/', 3)
              AND taken.last_sent_at >= d.refused_at)
       ORDER BY 1`,
  );
  return rows.map((r) => r.service);
}

export async function runPushes(opts: { readonly budgetMs?: number } = {}): Promise<PushSweep> {
  const total = { sent: 0, dropped: 0, failed: 0, released: 0, forgotten: 0, tenants: 0, workspacesFailed: 0 };
  const deadline = Date.now() + (opts.budgetMs ?? 60_000);
  const tenants = await withPlatform(
    { type: "system", job: "push" },
    "list tenants with phone-notification devices",
    async (tx) => (await tx.$queryRaw<{ tenant_id: string }[]>`SELECT DISTINCT tenant_id FROM push_subscription`).map((r) => r.tenant_id),
  );
  for (const tenantId of tenants) {
    total.tenants += 1;
    try {
      const left = deadline - Date.now();
      if (left > CLAIM_MARGIN_MS) {
        const r = await deliverPushes(tenantId, { budgetMs: Math.min(left, 20_000) });
        total.sent += r.sent;
        total.dropped += r.dropped;
        total.failed += r.failed;
        total.released += r.released;
        total.forgotten += r.forgotten;
      }
      total.forgotten += await forgetStaleDevices(tenantId);
    } catch (e) {
      total.workspacesFailed += 1;
      console.error(`push: tenant ${tenantId} failed: ${errorTag(e)}`);
    }
  }
  return { ...total, refusedBy: await servicesRefusingUs() };
}
