import { runAgreementRenewals } from "./agreement-renewals";
import { backupNotice, runBackupOverdue } from "./backup-overdue";
import { runClientDigests } from "./client-digests";
import { runClientNews } from "./client-news";
import { runContractPdfs } from "./contract-pdfs";
import { runMemberDigests } from "./digests";
import { runExpirationReminders } from "./expiration-reminders";
import { expirePendingUploads } from "./expire-pending-uploads";
import { runFortnoxSend } from "./fortnox-send";
import { runGivenUpNotices } from "./given-up-notices";
import { runInvoicePdfs } from "./invoice-pdfs";
import { finishRun } from "./job-alarm";
import { runNotificationRetention } from "./notification-retention";
import { countStuckMail, drainOutboxKick } from "./outbox-kick";
import { pushTrouble, runPushes } from "./push-sweep";
import { runRepeatingTasks } from "./repeating-tasks";
import { runReportDrafts, storageFull } from "./report-drafts";
import { failedOf, job, runJobs, type Job, type JobsRun, type RunLimits } from "./run-jobs";
import { runScheduledUpdates } from "./scheduled-updates";
import { runSealedAskMail } from "./sealed-requests";
import { runBudgetAlerts, runTimeSweep } from "./time-sweep";
import { runUpdateReminders } from "./update-reminders";
import { runVaultRetention } from "./vault-retention";
import { runWebsiteSpeed } from "./website-speed";
import { runWeeklyReminders } from "./weekly-reminders";

/**
 * THE HOURLY RUN's jobs, in their order. Each one's own file says what it does
 * and to whom; the route (`src/app/api/jobs/run/route.ts`) says what a kick of
 * all of them means: IT DELETES, MAILS, PUBLISHES AND DRAFTS, in every
 * workspace of the database this server points at. A test calls one job's
 * function on its own workspace, never this list.
 *
 * WHERE A JOB STANDS HAS A REASON, given on its line. What a job enqueues is
 * sent by the NEXT drain: draining again at the end would send this minute's
 * reminder a minute earlier and hide a fault in the queue behind it.
 */

/** How long the pushes' backstop may go on starting sends, across every workspace. */
const PUSH_BUDGET_MS = 60_000;
/**
 * No job needs five minutes. The mail and the pushes have a budget of their own, of
 * about one minute, and so has what publishes, drafts, copies, sends to Fortnox or
 * asks Google for one client or project after another. The reminders, the summaries,
 * the PDFs and the deletions have none, and are nowhere near it. The whole run ends
 * with time left, inside the function's lifetime (`maxDuration`, the route), to be
 * written down and told of.
 */
const LIMITS: RunLimits = { jobMs: 5 * 60_000, runMs: 12.5 * 60_000 };

export const HOURLY_JOBS: readonly Job[] = [
  // The light kick's, every five minutes; here for the day that one stops coming, and
  // before the mail as there: made after it, it would wait an hour more, and its last
  // hour in the evening with it. Half a minute at most.
  job("clientNews", () => runClientNews()),
  // Then, before anything else may take its time, the mail that waits
  // (`outbox-kick.ts` holds its bounds). Its `failed` counts
  // mails, each of which is tried again: the drain itself broke, or did not.
  job("outbox", drainOutboxKick, (r) => r.broke),
  job("stuckMail", () => countStuckMail(), (r) => (r.stuck > 0 ? `${r.stuck} not sent after two hours of trying` : null)),
  // After the drain, which tells the owners itself: this is for the times it could not.
  job("givenUpNotices", () => runGivenUpNotices()),
  // Reads two rows. It never fails for being overdue: that is a notice, like the full storage's.
  job("backupOverdue", () => runBackupOverdue(), failedOf, backupNotice),
  // Second, so a post chosen for 09:00 goes out minutes after the hour; and
  // before the update reminders, so a post published now clears today's.
  job("scheduledUpdates", () => runScheduledUpdates()),
  job("timeSweep", () => runTimeSweep()),
  job("budgets", () => runBudgetAlerts()),
  job("weeklyReminders", () => runWeeklyReminders()),
  job("expirationReminders", () => runExpirationReminders()),
  job("sealedAsks", () => runSealedAskMail()),
  job("vaultRetention", () => runVaultRetention()),
  job("digests", () => runMemberDigests()),
  job("clientDigests", () => runClientDigests()),
  job("updateReminders", () => runUpdateReminders()),
  // The PDFs an issue or a signature did not make, before the two jobs below
  // that may hold the route longest, and before the voucher that carries one.
  job("invoicePdfs", () => runInvoicePdfs()),
  job("contractPdfs", () => runContractPdfs()),
  job("agreementRenewals", () => runAgreementRenewals(), (r) => {
    const failed = r.failed + r.agreementsFailed;
    return failed > 0 ? `${failed} failed` : null;
  }),
  job("fortnoxSend", () => runFortnoxSend()),
  // A key Google refuses is refused next week too.
  job("websiteSpeed", () => runWebsiteSpeed(), (r) => ("keyRefused" in r && r.keyRefused ? "Google refused the key" : failedOf(r))),
  // Before the reports, which may need the room that these hold.
  job("expiredUploads", () => expirePendingUploads()),
  // A full storage is told of too: the workspace itself hears of it nowhere.
  job("reportDrafts", () => runReportDrafts(), failedOf, storageFull),
  // Before the pushes, so that their backstop carries the copies' notices too.
  job("repeatingTasks", () => runRepeatingTasks()),
  // Its `failed` counts pushes a phone's service did not take, most of them nobody's fault here.
  job("pushes", () => runPushes({ budgetMs: PUSH_BUDGET_MS }), pushTrouble),
  // Last: it deletes, and nothing waits for it.
  job("notificationRetention", () => runNotificationRetention()),
];

/** The whole run, written down at its end; whoever runs Fortleva is told when a part of it keeps failing. */
export async function runHourly(): Promise<JobsRun> {
  const run = await runJobs(HOURLY_JOBS, LIMITS);
  await finishRun([...run.failures, ...run.notices]);
  return run;
}
