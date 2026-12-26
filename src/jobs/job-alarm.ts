import { recordPlatformEvent, withPlatform } from "@/db";
import { errorTag } from "@/lib/error-tag";
import { send } from "@/mailer";

import type { JobFailure } from "./run-jobs";

/**
 * THE END OF AN HOURLY RUN (slice 146): it is written down, and whoever runs
 * Fortleva is told when a part of it keeps failing.
 *
 * WRITTEN DOWN as one platform audit row, `platform.jobs_finished`, naming the
 * parts that failed or found something (a notice, `run-jobs.ts`) and those a
 * mail went out about. Two read it: the next runs, to know what there was
 * within the last day and what has been told of it; and `/api/health`, to know
 * that the timers run at all.
 *
 * TOLD AT THE SECOND FAILURE WITHIN A DAY, once a day for each part. One failed
 * hour is most often a database that was restarted under it: a mail for each
 * would teach its reader to delete them. The two need not follow each other,
 * for not every part tries again within the hour: a report that could not be
 * drafted and a key Google refuses wait six (`DRAFT_AGAIN_AFTER_MS`,
 * `RETRY_AFTER_MS`), and the hours between look well. It comes again every day
 * the part goes on failing. That none comes proves little, since mail may be
 * what is broken: how each run ended stands in the hosting's own list.
 *
 * TO WHOM: the accounts that may open the console (`user.platformRole`), who
 * run Fortleva itself. No workspace is told from here, and the mail names none:
 * a job's name with an error's name or a count is all that stands in it. The
 * server's log has the rest.
 *
 * IT NEVER FAILS THE RUN. A database that does not answer can be neither read
 * nor written, and when mail itself is what is broken no mail says so:
 * `/api/health`, asked from the outside, is there for both.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type FinishedRun = { readonly failed: readonly string[]; readonly told: readonly string[] };

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : []);

/** What a run wrote down about itself, from its row's metadata. */
export const finishedOf = (metadata: unknown): FinishedRun => {
  const m = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>) : {};
  return { failed: names(m["failed"]), told: names(m["told"]) };
};

/** Which failures a mail is owed for: another run of the last day had them too, and none of them has told of them. */
export const toTell = (failures: readonly JobFailure[], before: readonly FinishedRun[]): JobFailure[] =>
  failures.filter((f) => before.some((r) => r.failed.includes(f.job)) && !before.some((r) => r.told.includes(f.job)));

/** English, like the server's log it sends its reader to. `at` is the end of the run. */
export function failureMail(failures: readonly JobFailure[], at: Date): { readonly subject: string; readonly text: string } {
  return {
    subject: "Fortleva: the hourly run needs a look",
    text: [
      "More than once within a day, these parts of the hourly run have failed or found something that needs you:",
      "",
      ...failures.map((f) => `- ${f.job}: ${f.why}`),
      "",
      "Each is tried again by itself, most of them every hour. This mail comes once a day for as long as it lasts.",
      "",
      `What happened is in the server's log (Vercel, Logs), in the quarter of an hour before ${at.toISOString().slice(0, 16).replace("T", " ")} UTC. Look for "jobs:" and the part's name.`,
    ].join("\n"),
  };
}

export async function finishRun(failures: readonly JobFailure[], now: Date = new Date()): Promise<void> {
  let told: string[] = [];
  if (failures.length > 0) {
    try {
      told = await tellOperators(failures, now);
    } catch (e) {
      console.error(`jobs: telling the operator failed: ${errorTag(e)}`);
    }
  }
  try {
    await recordPlatformEvent({ action: "platform.jobs_finished", metadata: { failed: failures.map((f) => f.job), told } });
  } catch (e) {
    console.error(`jobs: writing the run down failed: ${errorTag(e)}`);
  }
}

/** Mails what is owed; answers with the parts at least one person has been mailed about. */
async function tellOperators(failures: readonly JobFailure[], now: Date): Promise<string[]> {
  const { before, operators } = await withPlatform(
    { type: "system", job: "hourly-run" },
    "read what the last day's runs wrote down, and who runs Fortleva",
    async (tx) => {
      const runs = await tx.auditEvent.findMany({
        where: { tenantId: null, action: "platform.jobs_finished", createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
        select: { metadata: true },
      });
      const people = await tx.user.findMany({
        where: { platformRole: { not: null }, banned: false },
        select: { email: true, platformRole: true },
        orderBy: { id: "asc" },
      });
      return { before: runs.map((r) => finishedOf(r.metadata)), operators: people.filter((p) => p.platformRole !== "").map((p) => p.email) };
    },
  );
  const owed = toTell(failures, before);
  if (owed.length === 0) return [];
  const mail = failureMail(owed, now);
  // Side by side: a mail service that does not answer is waited for once, and
  // the run has still to be written down in the time that is left.
  const sent = await Promise.all(
    operators.map(async (to) => {
      try {
        return (await send({ to, ...mail })) === "sent";
      } catch (e) {
        console.error(`jobs: a mail to the operator was not sent: ${errorTag(e)}`);
        return false;
      }
    }),
  );
  if (sent.includes(true)) return owed.map((f) => f.job);
  console.error(`jobs: nobody could be told of ${owed.map((f) => f.job).join(", ")}`);
  return [];
}
