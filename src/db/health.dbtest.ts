import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { newId } from "@/lib/ids";

import { getPlatformClient, getPulseClients, runtimeClient } from "./client";
import { limited, readVitals } from "./health";
import { recordPlatformEvent } from "./platform-audit";

/**
 * THE DATABASE'S PULSE (slice 146), asked for real: what `/api/health` is told
 * of the hourly run and of the mail. The mail is one bare tenant's
 * (`vitals-…`, registered in `DBTEST_PREFIXES`), since the shared database
 * holds everybody's. A run's own row belongs to no tenant: the ones written
 * here carry this run's name and are taken out again.
 */

const db = getPlatformClient();
const run = randomUUID().slice(0, 8);
const tenantId = randomUUID();
const JOB = `vitals-${run}`;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

const vitals = (now?: Date) => readVitals(now, { tenantId });

type Row = {
  status: "QUEUED" | "SENDING" | "FAILED" | "SENT" | "DEAD" | "SKIPPED";
  /** When it was written. */
  createdAt: Date;
  /** When its next try is due, or its last was. */
  sendAfter: Date;
  attempts?: number;
  /** When it went; it was due at `sendAfter`. */
  sentAt?: Date;
  /** When it became what it is. */
  updatedAt?: Date;
  toEmail?: string;
};
async function mail(row: Row): Promise<void> {
  const id = newId();
  await db.emailOutbox.create({
    data: {
      id,
      tenantId,
      idempotencyKey: `vitals:${id}`,
      receiverType: "MEMBER",
      receiverId: randomUUID(),
      toEmail: `nobody-${run}@test.invalid`,
      kind: "time.weekly_reminder",
      locale: "en",
      ...row,
    },
  });
}

const ours = () => db.auditEvent.findMany({ where: { tenantId: null, action: "platform.jobs_finished" }, select: { id: true, metadata: true } }).then((rows) => rows.filter((r) => JSON.stringify(r.metadata).includes(JOB)).map((r) => r.id));

beforeAll(async () => {
  await db.tenant.create({ data: { id: tenantId, name: `vitals ${run}`, slug: `vitals-${run}`, entitlements: {} } });
});

afterEach(async () => {
  await db.emailOutbox.deleteMany({ where: { tenantId } });
});

afterAll(async () => {
  const ids = await ours();
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.deleteMany({ where: { id: { in: ids } } });
  });
  await db.emailOutbox.deleteMany({ where: { tenantId } });
  await db.tenant.deleteMany({ where: { id: tenantId } });
  const pulse = getPulseClients();
  for (const client of [db, runtimeClient, pulse.app, pulse.platform]) await client.$disconnect();
});

describe("the hourly run", () => {
  it("its last end, within a day", async () => {
    const before = Date.now();
    await recordPlatformEvent({ action: "platform.jobs_finished", metadata: { failed: [JOB], told: [] } });
    const { lastRunAt } = await vitals();
    expect(lastRunAt).not.toBeNull();
    expect(Math.abs(lastRunAt!.getTime() - before)).toBeLessThan(60_000);
    // A day and an hour later it is as if there had been none.
    expect((await vitals(new Date(Date.now() + 25 * 3_600_000))).lastRunAt).toBeNull();
  });
});

describe("the mail", () => {
  const stuck = async () => (await vitals()).mailStuck;
  const hoursAgo = (h: number) => minutesAgo(h * 60);

  it("no mail, and mail that waits its turn, is no trouble", async () => {
    expect(await stuck()).toBe(false);
    await mail({ status: "QUEUED", createdAt: minutesAgo(30), sendAfter: minutesAgo(30) });
    // Held until the morning, one of them after three tries in vain.
    await mail({ status: "QUEUED", createdAt: hoursAgo(9), sendAfter: minutesAgo(-60) });
    await mail({ status: "QUEUED", createdAt: hoursAgo(9), sendAfter: minutesAgo(-60), attempts: 3 });
    // Two hours are not over, or it has hardly been tried.
    await mail({ status: "FAILED", createdAt: minutesAgo(110), sendAfter: minutesAgo(-10), attempts: 7 });
    await mail({ status: "FAILED", createdAt: hoursAgo(9), sendAfter: minutesAgo(-1), attempts: 2 });
    // One address that was refused until it was given up is a wrong address.
    await mail({ status: "DEAD", createdAt: hoursAgo(9), sendAfter: hoursAgo(6), attempts: 8 });
    await mail({ status: "DEAD", createdAt: hoursAgo(9), sendAfter: hoursAgo(5), attempts: 8 });
    expect(await stuck()).toBe(false);
  });

  it("two addresses given up are, and one mail tried for all its days, until the next has gone", async () => {
    const refused = (toEmail: string, hours: number) => mail({ status: "DEAD", createdAt: hoursAgo(hours + 3), sendAfter: hoursAgo(hours), updatedAt: hoursAgo(hours), attempts: 8, toEmail });
    for (const hours of [31, 30]) await refused(`one-${run}@test.invalid`, hours);
    expect(await stuck()).toBe(false);
    await refused(`two-${run}@test.invalid`, 29);
    expect(await stuck()).toBe(true);
    // One went before the second was given up, which leaves one; then after both.
    await mail({ status: "SENT", createdAt: hoursAgo(29.5), sendAfter: hoursAgo(29.5) });
    expect(await stuck()).toBe(false);
    await refused(`one-${run}@test.invalid`, 28);
    expect(await stuck()).toBe(true);
    await mail({ status: "SENT", createdAt: hoursAgo(27), sendAfter: hoursAgo(27) });
    expect(await stuck()).toBe(false);
    // A mail service that took nothing for three days.
    await mail({ status: "DEAD", createdAt: hoursAgo(80), sendAfter: hoursAgo(5), updatedAt: hoursAgo(5), attempts: 77 });
    expect(await stuck()).toBe(false);
    await db.emailOutbox.updateMany({ where: { tenantId, attempts: 77 }, data: { attempts: 78, updatedAt: hoursAgo(5) } });
    expect(await stuck()).toBe(true);
    await mail({ status: "SENT", createdAt: hoursAgo(1), sendAfter: hoursAgo(1) });
    expect(await stuck()).toBe(false);
  });

  it("mail nobody has tried for two hours is", async () => {
    await mail({ status: "QUEUED", createdAt: minutesAgo(125), sendAfter: minutesAgo(125) });
    expect(await stuck()).toBe(true);
  });

  it("mail tried in vain and two hours old is, waiting for its next try or given back by a pass that ended early", async () => {
    await mail({ status: "FAILED", createdAt: minutesAgo(125), sendAfter: minutesAgo(-60), attempts: 3 });
    expect(await stuck()).toBe(true);
    await db.emailOutbox.deleteMany({ where: { tenantId } });
    await mail({ status: "QUEUED", createdAt: minutesAgo(125), sendAfter: minutesAgo(1), attempts: 3 });
    expect(await stuck()).toBe(true);
  });

  it("not once another has gone since: then it is that one mail's own fault, through a quiet night too", async () => {
    await mail({ status: "FAILED", createdAt: hoursAgo(9), sendAfter: minutesAgo(-60), attempts: 14 });
    await mail({ status: "SENT", createdAt: hoursAgo(10), sendAfter: hoursAgo(10) }); // from before it was written
    expect(await stuck()).toBe(true);
    await mail({ status: "SENT", createdAt: hoursAgo(8), sendAfter: hoursAgo(8) });
    expect(await stuck()).toBe(false);
  });

  it("one that went late, for the worker had stood still, went when it went and not when it was due", async () => {
    await mail({ status: "FAILED", createdAt: hoursAgo(5), sendAfter: minutesAgo(-60), attempts: 9 });
    await mail({ status: "SENT", createdAt: hoursAgo(7), sendAfter: hoursAgo(7), sentAt: hoursAgo(6) });
    expect(await stuck()).toBe(true);
    await db.emailOutbox.updateMany({ where: { tenantId, status: "SENT" }, data: { sentAt: hoursAgo(4) } });
    expect(await stuck()).toBe(false);
  });

  it("mail given up without a single try says nothing of the mail service: its clients' portal stayed closed", async () => {
    for (const who of ["one", "two"]) await mail({ status: "DEAD", createdAt: hoursAgo(80), sendAfter: hoursAgo(8), attempts: 0, toEmail: `${who}-${run}@test.invalid` });
    expect(await stuck()).toBe(false);
    await db.emailOutbox.updateMany({ where: { tenantId }, data: { attempts: 8 } });
    expect(await stuck()).toBe(true);
  });

  it("the newest that waits is the one that counts: mail went between two that do not", async () => {
    await mail({ status: "FAILED", createdAt: hoursAgo(70), sendAfter: minutesAgo(-20), attempts: 74 });
    await mail({ status: "SENT", createdAt: hoursAgo(20), sendAfter: hoursAgo(20) });
    expect(await stuck()).toBe(false);
    await mail({ status: "FAILED", createdAt: hoursAgo(3), sendAfter: minutesAgo(-20), attempts: 8 });
    expect(await stuck()).toBe(true);
  });
});

describe("a question that gets no answer", () => {
  it("is ended at the database too, before we stop listening, and leaves nothing standing there", async () => {
    const { platform } = getPulseClients();
    // The database's own word for it, which had we stopped listening first would be another.
    await expect(limited(platform, (tx) => tx.$queryRaw`SELECT 1 AS n FROM pg_sleep(8)`)).rejects.toThrow(/57014|statement timeout/);
    const standing = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid() AND query LIKE '%pg_sleep(8)%'`;
    expect(standing).toEqual([{ n: 0 }]);
    // The limit is that one transaction's own, and the connection is good for the next question.
    expect(await platform.$queryRaw`SELECT current_setting('statement_timeout') AS ms`).toEqual([{ ms: "0" }]);
  }, 30_000);

  it("is the answer for either role: the app's password can be the wrong one, or the platform's", async () => {
    const both = getPulseClients();
    const refused = { $queryRaw: () => Promise.reject(new Error("no")), $transaction: () => Promise.reject(new Error("no")) } as unknown as typeof both.app;
    const pulse = globalThis as unknown as { __fortlevaPulseClients?: typeof both };
    try {
      pulse.__fortlevaPulseClients = { app: refused, platform: both.platform };
      await expect(vitals()).rejects.toThrow("no");
      pulse.__fortlevaPulseClients = { app: both.app, platform: refused };
      await expect(vitals()).rejects.toThrow("no");
    } finally {
      pulse.__fortlevaPulseClients = both;
    }
    expect((await vitals()).mailStuck).toBe(false);
  });

  it("ends by itself, for either role, and the next is asked on a new connection", async () => {
    for (const client of Object.values(getPulseClients())) {
      const from = Date.now();
      await expect(client.$queryRaw`SELECT 1 AS n FROM pg_sleep(9)`).rejects.toThrow();
      expect(Date.now() - from).toBeLessThan(8_000);
      expect(await client.$queryRaw`SELECT 1 AS n`).toEqual([{ n: 1 }]);
    }
    expect((await vitals()).mailStuck).toBe(false);
  }, 60_000);
});
