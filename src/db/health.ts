import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { getPulseClients } from "./client";

/**
 * THE DATABASE'S PULSE (slice 146), for `/api/health` and nothing else: does it
 * answer, when did the timers' hourly run last finish, does mail go out. A
 * SEVENTH narrow entry point (`./index`), read-only, whose one importer is
 * pinned in `import-boundary.test.ts`.
 *
 * BOTH ROLES ARE ASKED, each on a client of the pulse's own: the app's and the
 * platform's have passwords of their own, and either can be the one that is
 * wrong. A question that gets no answer ends by itself, here
 * (`getPulseClients`) and at the database (`limited`).
 *
 * NO AUDIT ROW, which is why this is not `withPlatform`: whoever watches asks
 * all day long, and the platform's log would hold little else. What it reads is
 * no workspace's data: a time, and whether there is any mail that does not go
 * out. Nobody signed in asks, so nothing more may ever come out of here.
 */
export type Vitals = {
  /** The end of the last hourly run within a day (`src/jobs/job-alarm.ts`), or null. */
  readonly lastRunAt: Date | null;
  /** Mail of two hours ago has not gone out, nor has any other since it was written; or what was given up since the last that went says that none does. */
  readonly mailStuck: boolean;
};

const HOUR_MS = 60 * 60 * 1000;
/** Tried this often in vain, a mail that is two hours old is one that does not go out. */
const TRIED = 3;
/** And this often for as long as any mail is (`TRIES.failed`, `src/jobs/outbox.ts`): the mail service never took it. */
const TRIED_TO_THE_END = 78;

/** The database ends a question of the pulse after this long, a little before we do (`getPulseClients`). */
const SERVER_LIMIT_MS = 3_000;

/**
 * One that waits there for a lock, behind a migration say, would wait on after
 * we have stopped listening, and another beside it for every time somebody asks.
 */
export const limited = <T>(client: PrismaClient, questions: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
  client.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(SERVER_LIMIT_MS)}, true)`;
      return questions(tx);
    },
    { maxWait: 4_000, timeout: 15_000 },
  );

export async function readVitals(
  now: Date = new Date(),
  /** One workspace's mail only: a test's, whose database has everybody's. */
  only: { readonly tenantId?: string } = {},
): Promise<Vitals> {
  const { app, platform } = getPulseClients();
  await app.$queryRaw`SELECT 1`;
  return limited(platform, async (tx) => {
    const run = await tx.auditEvent.findFirst({
      where: { tenantId: null, action: "platform.jobs_finished", createdAt: { gt: new Date(now.getTime() - 24 * HOUR_MS) } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    return { lastRunAt: run?.createdAt ?? null, mailStuck: await isMailStuck(tx, now, only) };
  });
}

async function isMailStuck(tx: Prisma.TransactionClient, now: Date, only: { readonly tenantId?: string }): Promise<boolean> {
  const twoHoursAgo = new Date(now.getTime() - 2 * HOUR_MS);
  const lastSent = await tx.emailOutbox.findFirst({
    where: { ...only, status: "SENT" },
    orderBy: { sendAfter: "desc" },
    select: { sendAfter: true, sentAt: true },
  });
  // When it went, which is hours after it was due if the worker came by late.
  const lastWent = lastSent === null ? null : lastSent.sentAt !== null && lastSent.sentAt > lastSent.sendAfter ? lastSent.sentAt : lastSent.sendAfter;
  // The newest mail that ought to have gone out by now.
  const waiting = await tx.emailOutbox.findFirst({
    where: {
      ...only,
      createdAt: { lt: twoHoursAgo },
      OR: [
        { status: "FAILED", attempts: { gte: TRIED } },
        // Given back untried by a pass that ran out of time.
        { status: "QUEUED", attempts: { gte: TRIED }, sendAfter: { lte: now } },
        // Nobody has as much as tried it: the worker does not run, or never gets this far.
        { status: "QUEUED", sendAfter: { lt: twoHoursAgo } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  // Has any other gone out since it was written? Then it is that one mail's own
  // fault, which the hourly run tells about; if not, it is the mail service's or
  // the worker's. The last mail before a quiet night can fail by itself, and
  // reads as the second until the next one goes.
  if (waiting !== null && (lastWent === null || lastWent <= waiting.createdAt)) return true;
  // What has been given up waits no more, and the trouble is no smaller for it:
  // it goes on until a mail has gone. One address that is refused is a wrong
  // address; two are the service's own no to everybody. One that was never tried
  // has waited three days for a portal that stayed closed.
  const givenUp = await tx.emailOutbox.findMany({
    where: { ...only, status: "DEAD", attempts: { gt: 0 }, ...(lastWent ? { updatedAt: { gt: lastWent } } : {}) },
    distinct: ["toEmail"],
    orderBy: { attempts: "desc" },
    take: 2,
    select: { attempts: true },
  });
  return givenUp.length > 1 || (givenUp[0]?.attempts ?? 0) >= TRIED_TO_THE_END;
}
