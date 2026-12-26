import { errorTag } from "@/lib/error-tag";

/**
 * ONE RUN OF THE TIMERS' JOBS (slice 146): one after the other, in the order
 * they stand, EACH CAUGHT ALONE.
 *
 * Nine of the hourly run's jobs once ran without a catch: the first that threw
 * took every job below it along, hour after hour, for every workspace, and the
 * only trace was a line in the server's log. So a job is a row in a list now,
 * and no row can be written that is not caught.
 *
 * AND EACH IS WAITED FOR ONLY SO LONG (`RunLimits`). One that hangs, on another
 * company's server or a database that has gone away, was as bad as one that
 * throws: nothing below it ran, the hosting ended the whole run, and so nobody
 * was told either. A job cannot be stopped. One that was given up goes on beside
 * the others, which every job here bears: two kicks may meet at any time.
 *
 * WHAT WENT WRONG IS SAID, not only survived. A job that threw, one that did not
 * end, one there was no time left for, and one that reports a part of its work as
 * failed all stand in `failures`, with a job's name, an error's name and code, or
 * a count: never a message, a workspace or a person. Each is a line in the log
 * that begins with `jobs:` and the job's name. The route answers 500 when there
 * is one, so the hosting's own list of runs shows it, and the hourly run tells
 * the operator (`./job-alarm`).
 *
 * A JOB THAT DID ITS WORK CAN HAVE FOUND SOMETHING THE OPERATOR MUST HEAR OF: that is
 * a NOTICE. It goes the same way under a name of its own, for it can stand for
 * months, and a failure of the same job must not be taken for told meanwhile. It
 * makes no run a 500.
 */

export type Job = {
  /** Its name in the answer, in the log and in the operator's mail. */
  readonly name: string;
  /** Does the work. `trouble` says in a few words what of it failed; null when nothing did. */
  readonly run: () => Promise<{ readonly result: unknown; readonly trouble: string | null; readonly notice: JobFailure | null }>;
};

export type JobFailure = { readonly job: string; readonly why: string };

export type RunLimits = {
  /** How long one job is waited for. */
  readonly jobMs: number;
  /** How long the whole run may take: none is begun after it, and none is waited for past it. */
  readonly runMs: number;
};

export type JobsRun = {
  /** Every job's own answer under its name. `failed` is a word where there is none: `discovery` (it threw), `unfinished` or `not started`. */
  readonly results: Record<string, unknown>;
  readonly failures: readonly JobFailure[];
  readonly notices: readonly JobFailure[];
};

/** `failed` counts what a job could not do, nearly everywhere: workspaces, documents, posts. */
export const failedOf = (result: object): string | null =>
  "failed" in result && typeof result.failed === "number" && result.failed > 0 ? `${result.failed} failed` : null;

/** A row of the list. `trouble` is given where `failed` means something else, or is not all of it. */
export const job = <T extends object>(
  name: string,
  work: () => Promise<T>,
  trouble: (result: T) => string | null = failedOf,
  notice: (result: T) => JobFailure | null = () => null,
): Job => ({
  name,
  run: async () => {
    const result = await work();
    return { result, trouble: trouble(result), notice: notice(result) };
  },
});

const LATE = Symbol("late");

/** Its answer, or `LATE` when it has not come by then; what it throws after that goes to `afterwards`. */
async function within<T>(work: () => Promise<T>, ms: number, afterwards: (e: unknown) => void): Promise<T | typeof LATE> {
  let gaveUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => {
      gaveUp = true;
      resolve(LATE);
    }, ms);
  });
  // Its own turn first: a job that throws before its first await is caught like any other.
  const answer = Promise.resolve().then(work);
  answer.catch((e: unknown) => {
    if (gaveUp) afterwards(e);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runJobs(jobs: readonly Job[], limits: RunLimits): Promise<JobsRun> {
  const results: Record<string, unknown> = {};
  const failures: JobFailure[] = [];
  const notices: JobFailure[] = [];
  const failed = (job: string, why: string): void => {
    console.error(`jobs: ${job}: ${why}`);
    failures.push({ job, why });
  };
  const until = Date.now() + limits.runMs;
  for (const { name, run } of jobs) {
    const ms = Math.min(limits.jobMs, until - Date.now());
    if (ms <= 0) {
      results[name] = { failed: "not started" };
      failed(name, "not started, the run had no time left");
      continue;
    }
    try {
      const ended = await within(run, ms, (e) => console.error(`jobs: ${name}: given up by then, and failed: ${errorTag(e)}`));
      if (ended === LATE) {
        results[name] = { failed: "unfinished" };
        failed(name, `not done after ${Math.max(1, Math.round(ms / 60_000))} min`);
        continue;
      }
      results[name] = ended.result;
      if (ended.trouble !== null) failed(name, ended.trouble);
      if (ended.notice !== null) {
        console.warn(`jobs: ${ended.notice.job}: ${ended.notice.why}`);
        notices.push(ended.notice);
      }
    } catch (e) {
      results[name] = { failed: "discovery" };
      failed(name, errorTag(e));
    }
  }
  return { results, failures, notices };
}
