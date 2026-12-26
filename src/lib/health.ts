import type { Vitals } from "@/db";

import { errorTag } from "./error-tag";

/**
 * IS FORTLEVA WELL? (slice 146) What `/api/health` answers, for a service
 * outside that asks every few minutes and writes to whoever runs Fortleva when
 * the answer is no, or when there is none. Nothing inside can say that the
 * server is down, that the database does not answer, or that mail itself is
 * what is broken; what else fails is told by mail (`src/jobs/job-alarm.ts`).
 *
 * ONE WORD AND NO MORE: anybody may ask. It names the first thing that is wrong,
 * in the order one takes the others along.
 */
export type Failing = "database" | "jobs" | "mail";

/** The hourly run is late when it has missed two of its hours. */
const RUN_LATE_MS = 3 * 60 * 60 * 1000;

/** `onTimers`: is this a deployment whose jobs somebody starts (`runsOnTimers`, `src/config`)? Elsewhere nobody does, and nobody's mail goes out. */
export function failingOf(vitals: Vitals | null, now: Date, onTimers: boolean): Failing | null {
  if (vitals === null) return "database";
  if (!onTimers) return null;
  if (vitals.lastRunAt === null || now.getTime() - vitals.lastRunAt.getTime() > RUN_LATE_MS) return "jobs";
  return vitals.mailStuck ? "mail" : null;
}

/** An answer is good for this long, so whoever asks in a loop costs the database nothing. */
const KEPT_MS = 10_000;
/** A database that has not answered by now does not answer. */
const LIMIT_MS = 5_000;

/**
 * Ask, at most one question at a time and at most one every ten seconds,
 * however many ask here. A question that hangs is not asked again beside
 * itself: everybody waits for the same one, each for five seconds, and it ends
 * by itself soon after (`getPulseClients`, `src/db/client.ts`). One that FAILS
 * is asked once more before it counts: a connection that died while nobody
 * used it is found out by the first question put to it.
 */
export function watch(read: () => Promise<Vitals>, onTimers: boolean): () => Promise<Failing | null> {
  let last: { answer: Promise<Vitals | null>; answeredAt: number | null } | null = null;
  const asked = async (): Promise<Vitals> => read();
  const noAnswer = (e: unknown) => console.error(`health: the database did not answer: ${errorTag(e)}`);
  return async () => {
    if (last === null || (last.answeredAt !== null && Date.now() - last.answeredAt > KEPT_MS)) {
      const mine: { answer: Promise<Vitals | null>; answeredAt: number | null } = {
        answer: asked()
          .catch((e: unknown) => {
            noAnswer(e);
            return asked();
          })
          .catch((e: unknown) => {
            noAnswer(e);
            return null;
          })
          .finally(() => {
            mine.answeredAt = Date.now();
          }),
        answeredAt: null,
      };
      last = mine;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LIMIT_MS);
    });
    try {
      return failingOf(await Promise.race([last.answer, late]), new Date(), onTimers);
    } finally {
      clearTimeout(timer);
    }
  };
}
