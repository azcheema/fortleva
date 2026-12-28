import { NextResponse } from "next/server";

import { isProduction } from "@/config";
import { isCronRequest, secretMatches } from "@/jobs/cron-auth";
import { runHourly } from "@/jobs/hourly-run";

/**
 * Manual job kick (ARC-21 dev fallback): drains the email outbox, runs
 * the 2T timer/shift sweep (12 h / 14 h auto-stops — the reads already
 * settle lazily, this catches members who never came back), the
 * budget-threshold check and the opt-in weekly time reminder (2T D6 —
 * once per member per ISO week, the idempotency key being the whole
 * guard) and the renewal reminders (3V slice 89 — at 60/30/14/7/1 days,
 * once per band, `ExpirationReminderSent` being the guard) and the
 * sealed asks' mail (3V slice 93 — the answerers' reminders, day 3, 6, then
 * daily, and "it has opened"; the ask's own stamps being the guard) and the
 * vault's retention (3V slice 99 — a login 30 days in the bin is erased, a
 * share link's record 12 months after it expired — it DELETES DATA, in every
 * tenant of the database this server points at),
 * and the team's summary email (Phase 5 slice 100 — once per member per
 * period, only in the hours after their own hour; the outbox key the guard)
 * and the clients' weekly summary (slice 101 — once per client person per ISO
 * week, Monday morning in the workspace's time; the outbox key the guard)
 * and their mail of the same day (slice 152 — what the agency has put to them
 * since the last one, 07:00–21:00 workspace time; one on its way per person the
 * guard; the light kick makes it every five minutes)
 * and the progress-update reminders (slice 102 — the due day and the next
 * two working days, each once, 09:00–17:00 workspace time;
 * `ProjectUpdateReminderSent` the guard) and the inbox's housekeeping (slice
 * 104 — a notification over 90 days old or beyond its receiver's newest 500
 * is archived, an archived one DELETED a year later; the second job here that
 * deletes data, in every tenant), and phone and browser notifications (slice 106
 * — the backstop for a lost kick, SENDING REAL PUSHES to devices registered
 * against this server's key in every tenant, and forgetting device records:
 * gone, refused three times, a member no longer active, 90 days dormant),
 * and the invoice PDFs' backstop (Phase 4 slice 108 — an issued invoice
 * still without its PDF five minutes on gets one; it only adds files),
 * and the agreements' renewals (Phase 4 slices 113, 113b — 14 days before
 * a running recurring agreement renews, its coming period is DRAFTED onto its
 * client's renewal invoice draft and the people who may issue it are told;
 * then its passed renewal date MOVES ON to the next one, unless a started
 * period is still owed a draft — in every sending tenant),
 * and the nightly send to Fortnox (Phase 4 slice 114b — it SENDS VOUCHERS,
 * each with its invoice's PDF, into the Fortnox company of every workspace
 * connected by this deployment, and makes the night's bookkeeping file; while
 * `FORTNOX_TRANSPORT` is off — the default — it does nothing),
 * and the weekly website speed fetch (Phase 6 slice 118 — it ASKS GOOGLE's
 * Chrome UX Report about every measured site, in every sending workspace,
 * about once a week each, and keeps the answers; while `CRUX_TRANSPORT` is
 * off — the default — it does nothing),
 * and the monthly reports drafted by themselves (Phase 7 slice 120 — for
 * the month that just ended, every client with someone in the portal and
 * something to show gets the report the Make a report button would make,
 * private, in every sending workspace whose switch is on; it ADDS a PDF per
 * client per month, deletes nothing),
 * and the repeating tasks (slice 127 — on each repeat day a series' newest
 * task gets its next copy, private, and its assignee is told; it MAKES TASKS
 * in every sending workspace, deletes nothing),
 * and the scheduled progress updates (slice 135 — every draft whose chosen
 * hour has come is PUBLISHED, to the client when that was the choice, as the
 * member who scheduled it if they still may; in every sending workspace),
 * — and, since slice 122 (founder decision C98, going live), Vercel Cron
 * calls it every hour with GET (`vercel.json`), its `CRON_SECRET` the gate;
 * mail additionally leaves every five minutes through `/api/jobs/outbox`.
 * A POST is the manual kick: whenever a JOBS_RUN_TOKEN is configured the
 * caller must present it (constant-time compare); without one the POST
 * exists only outside production (local convenience) — a preview/staging
 * deployment without a token is closed. The proxy lists this path as
 * public: the secret IS the gate.
 *
 * THE LIST ITSELF, in its order, is `src/jobs/hourly-run.ts`. Each job is
 * caught alone (slice 146); `failures` in the answer says what of the run was
 * not done, and makes it a 500, so that the hosting's own list of runs shows
 * it. Whoever runs Fortleva is mailed about a part that fails more than once
 * within a day (`src/jobs/job-alarm.ts`), and about the `notices`, which make it none.
 */

/**
 * THE FUNCTION'S LIFETIME, declared (slice 103, the code review's medium):
 * with a real transport a send takes real time, and every job below the drain
 * must still run in the same kick. The drain may START sends for its first
 * minute only (`sendUntil`), a pass ends after three failed sends in a row, and
 * the rest of the run is the other jobs'.
 */
// Raised from 300 (slice 122's review): the jobs' own budgets add up to about
// five minutes on a heavy hour, and a kill would skip the last two. 800 is
// Vercel Pro's ceiling with Fluid compute (on by default for new projects;
// RUNBOOK §11 says to keep it on).
export const maxDuration = 800;

const notFound = () => NextResponse.json({ error: "not found" }, { status: 404 });

/** The manual kick: `x-jobs-token`, or — without a configured token — outside production only. */
export async function POST(request: Request): Promise<NextResponse> {
  const token = process.env["JOBS_RUN_TOKEN"];
  if (token ? !secretMatches(request.headers.get("x-jobs-token"), token) : isProduction) return notFound();
  return runAll();
}

/**
 * VERCEL CRON (slice 122, founder decision C98 — going live): the hourly
 * full run (`vercel.json`). Vercel's scheduler calls with GET and
 * `Authorization: Bearer <CRON_SECRET>`; with no secret configured there is
 * no GET caller at all, in any environment (`src/jobs/cron-auth.ts`).
 */
export async function GET(request: Request): Promise<NextResponse> {
  if (!isCronRequest(request)) return notFound();
  return runAll();
}

async function runAll(): Promise<NextResponse> {
  const { results, failures, notices } = await runHourly();
  return NextResponse.json({ ...results, failures, notices }, { status: failures.length > 0 ? 500 : 200 });
}
