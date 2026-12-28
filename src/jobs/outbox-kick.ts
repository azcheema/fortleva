import { withPlatform } from "@/db";
import { errorTag } from "@/lib/error-tag";

import { drainOutbox } from "./outbox";

/**
 * ONE KICK'S DRAIN of the email outbox — shared by the full jobs run
 * (`/api/jobs/run`, hourly) and the light mail-only kick (`/api/jobs/outbox`,
 * every five minutes; slice 122, founder decision C98), so a notification, a
 * contract's mail or a published report's mail leaves within minutes instead
 * of up to an hour. Concurrent kicks are safe: the claim is the lock
 * (`outbox.ts`).
 *
 * DRAINED UNTIL IT RUNS DRY, within bounds (slice 101's design review): one
 * claim takes 50 rows, and an hourly kick that sent only those would drop
 * the rest of a Monday morning — every client person of every workspace in
 * one zone is due in the same hour, on top of that morning's team
 * summaries — as too late four hours on. Another pass only while the last
 * one claimed a full batch, at most ten (500 mails a kick), and none begun
 * after the first minute — a bound on STARTING passes, not on the route:
 * one pass of client summaries counts each one again, about ten short
 * transactions apiece, for half of the time it has left (`outbox.ts`). With the mail service down each pass tries three mails
 * and counts the others with them (`failUntried`): where it says no at once, all
 * the 500 are a try further after one kick; where it does not answer, three tries
 * take the minute, and a kick is one pass of 50. A pass that THROWS ends the
 * drain, never the kick
 * (the code review's low): the jobs after it still run, and the next kick
 * drains again. `broke` names what it threw, for the run's own list of what
 * failed: `failed` counts mails, each of which is tried again by itself.
 */

const DRAIN_BATCH = 50;
const DRAIN_PASSES = 10;
const DRAIN_BUDGET_MS = 60_000;

type Counts = { sent: number; skipped: number; suppressed: number; failed: number; dead: number; held: number; released: number };
export type OutboxKick = Counts & { readonly broke: string | null };

export async function drainOutboxKick(): Promise<OutboxKick> {
  const outbox: Counts = { sent: 0, skipped: 0, suppressed: 0, failed: 0, dead: 0, held: 0, released: 0 };
  let broke: string | null = null;
  const drainStarted = Date.now();
  for (let pass = 0; pass < DRAIN_PASSES; pass += 1) {
    let r: Awaited<ReturnType<typeof drainOutbox>>;
    try {
      r = await drainOutbox(DRAIN_BATCH, { sendUntil: drainStarted + DRAIN_BUDGET_MS });
    } catch (e) {
      broke = errorTag(e);
      console.error(`jobs: outbox drain pass ${pass + 1} failed: ${broke}`);
      break;
    }
    for (const k of Object.keys(outbox) as (keyof Counts)[]) outbox[k] += r[k];
    const claimed = Object.values(r).reduce((sum, n) => sum + n, 0);
    if (claimed < DRAIN_BATCH || Date.now() - drainStarted > DRAIN_BUDGET_MS) break;
  }
  return { ...outbox, broke };
}

/** Tried this often in vain, a mail has waited about two hours (`TRIES`, `outbox.ts`). */
export const STUCK_AFTER_TRIES = 8;
const TWO_HOURS_MS = 2 * 60 * 60_000;

/**
 * MAIL THAT KEEPS FAILING, counted once an hour for whoever runs Fortleva
 * (slice 146). A fault of our own may hold one mail back while every other
 * goes, and it is three days before that one is given up and its workspace told
 * (`TRIES`, `outbox.ts`). When none goes out at all this mail does not either:
 * `/api/health` says that one. Its age is asked too: a send that was never
 * answered counts for ten tries at once.
 */
export async function countStuckMail(
  /** One workspace's mail only: a test's, whose database has everybody's. */
  only: { readonly tenantId?: string } = {},
  now: Date = new Date(),
): Promise<{ readonly stuck: number }> {
  const stuck = await withPlatform({ type: "system", job: "outbox" }, "count the mail that has failed for two hours or more", (tx) =>
    tx.emailOutbox.count({
      where: { ...only, status: "FAILED", attempts: { gte: STUCK_AFTER_TRIES }, createdAt: { lt: new Date(now.getTime() - TWO_HOURS_MS) } },
    }),
  );
  return { stuck };
}
