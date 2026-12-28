import { NextResponse } from "next/server";

import { runClientNews } from "@/jobs/client-news";
import { isCronRequest } from "@/jobs/cron-auth";
import { drainOutboxKick } from "@/jobs/outbox-kick";
import { pushTrouble, runPushes } from "@/jobs/push-sweep";
import { job, runJobs, type RunLimits } from "@/jobs/run-jobs";

/**
 * THE LIGHT KICK (slice 122, founder decision C98 — going live): mail and
 * phone notifications only. Vercel Cron calls it every five minutes
 * (`vercel.json`), so a notification's email, a contract's mail or a
 * published report's mail leaves within minutes; everything else waits for
 * the hourly full run at `/api/jobs/run`, which drains too. Invitations,
 * password resets and an issued invoice's mail never wait for either — they
 * are sent directly.
 *
 * BEFORE THE MAIL GOES, the clients' mail of the same day is made (slice 152,
 * founder decision C119 (c); `src/jobs/client-news.ts`): who is owed one now is asked
 * every five minutes, and what is made leaves with this very drain.
 *
 * The pushes' backstop runs here as well, on a short budget: a push whose own
 * kick was lost is due for fifteen minutes (`push-sweep.ts`), so an hourly
 * backstop alone would miss most of them (the slice's review). Each of the three
 * is caught alone, and a failure of any makes the answer a 500; the hourly
 * run, which has all three too, is the one that tells anybody. Should only THIS kick
 * stop coming, mail leaves once an hour, and the hosting's list of runs is where
 * it shows.
 *
 * GET with `Authorization: Bearer <CRON_SECRET>` only; with no secret
 * configured there is no caller at all (`src/jobs/cron-auth.ts`). The proxy
 * lists the path as public: the secret IS the gate.
 */

/** The drain starts sends for its first minute; the pushes get twenty seconds; the rest is headroom. */
export const maxDuration = 300;

const PUSH_BUDGET_MS = 20_000;
/** Each ends by itself well inside its time, or hangs. */
const LIMITS: RunLimits = { jobMs: 90_000, runMs: 4.5 * 60_000 };

export async function GET(request: Request): Promise<NextResponse> {
  if (!isCronRequest(request)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { results, failures } = await runJobs(
    [
      job("clientNews", () => runClientNews()),
      job("outbox", drainOutboxKick, (r) => r.broke),
      job("pushes", () => runPushes({ budgetMs: PUSH_BUDGET_MS }), pushTrouble),
    ],
    LIMITS,
  );
  return NextResponse.json({ ...results, failures }, { status: failures.length > 0 ? 500 : 200 });
}
