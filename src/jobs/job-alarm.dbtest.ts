import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/* eslint-disable no-restricted-imports -- dbtest provisions bare users on the raw layer */
import { getPlatformClient, runtimeClient } from "@/db/client";
import { setTransport, type MailMessage, type MailTransport } from "@/mailer";

import { finishedOf, finishRun } from "./job-alarm";

/**
 * THE END OF AN HOURLY RUN (slice 146), against the real database: what is
 * written down, and who is mailed when a part of it keeps failing. It calls
 * `finishRun` with names of its own, never `runHourly`, which would do every
 * workspace's work.
 *
 * Whoever may open the console is an account of this run's
 * (`job-alarm-…@test.invalid`, registered in `DBTEST_USER_PREFIXES`). A console
 * account that is there already would be written to as well: the transport is
 * this file's, so nothing leaves, and only our own are looked at.
 */

const db = getPlatformClient();
const run = randomUUID().slice(0, 8);
const address = (who: string) => `job-alarm-${who}-${run}@test.invalid`;
const JOB = `probe-${run}`;
const failure = (part: string, why = "Error (P1001)") => ({ job: `${JOB}-${part}`, why });

let realTransport: MailTransport;
let sent: (MailMessage & { from: string })[] = [];
let mailWorks = true;
const toOperator = () => sent.filter((m) => m.to === address("operator"));

const ours = async () =>
  (
    await db.auditEvent.findMany({
      where: { tenantId: null, action: "platform.jobs_finished" },
      orderBy: { createdAt: "asc" },
      select: { id: true, metadata: true, actorType: true, actorId: true },
    })
  ).filter((r) => JSON.stringify(r.metadata).includes(JOB));

beforeAll(async () => {
  await db.user.createMany({
    data: [
      { name: "Operator", email: address("operator"), emailVerified: true, platformRole: "SUPERADMIN" },
      { name: "Banned", email: address("banned"), emailVerified: true, platformRole: "SUPERADMIN", banned: true },
      { name: "Nobody special", email: address("member"), emailVerified: true },
    ],
  });
  realTransport = setTransport(async (msg) => {
    if (!mailWorks) throw new Error("amazon-ses: ServiceUnavailable (503)");
    sent.push(msg);
  });
});

afterEach(() => {
  sent = [];
  mailWorks = true;
});

afterAll(async () => {
  if (realTransport) setTransport(realTransport);
  const ids = (await ours()).map((r) => r.id);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.deleteMany({ where: { id: { in: ids } } });
  });
  await db.user.deleteMany({ where: { email: { in: ["operator", "banned", "member"].map(address) } } });
  await db.$disconnect();
  await runtimeClient.$disconnect();
});

describe("finishRun", () => {
  it("one failed hour is written down and told to nobody; the second within the day is mailed, once a day", async () => {
    await finishRun([failure("a")]);
    expect(sent).toEqual([]);
    const [first] = await ours();
    expect(first).toMatchObject({ actorType: "SYSTEM" });
    expect(finishedOf(first!.metadata)).toEqual({ failed: [`${JOB}-a`], told: [] });

    await finishRun([failure("a")]);
    expect(toOperator()).toHaveLength(1);
    expect(toOperator()[0]!.text).toContain(`- ${JOB}-a: Error (P1001)`);
    expect(finishedOf((await ours())[1]!.metadata)).toEqual({ failed: [`${JOB}-a`], told: [`${JOB}-a`] });
    // Whoever may open the console and nobody else.
    expect(sent.map((m) => m.to)).not.toContain(address("banned"));
    expect(sent.map((m) => m.to)).not.toContain(address("member"));

    sent = [];
    await finishRun([failure("a")]);
    expect(sent).toEqual([]);

    // Another part that fails is news of its own.
    await finishRun([failure("a"), failure("b")]);
    expect(sent).toEqual([]);
    await finishRun([failure("a"), failure("b", "2 failed")]);
    expect(toOperator()).toHaveLength(1);
    expect(toOperator()[0]!.text).toContain(`- ${JOB}-b: 2 failed`);
    expect(toOperator()[0]!.text).not.toContain(`${JOB}-a`);
  });

  it("a good run writes itself down, and mails nobody", async () => {
    const all = () => db.auditEvent.findMany({ where: { tenantId: null, action: "platform.jobs_finished" }, select: { id: true, metadata: true } });
    const before = new Set((await all()).map((r) => r.id));
    await finishRun([]);
    expect(sent).toEqual([]);
    // It names no part, so it is known by being the one that was not there.
    const added = (await all()).filter((r) => !before.has(r.id));
    expect(added.map((r) => finishedOf(r.metadata))).toEqual([{ failed: [], told: [] }]);
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
      await tx.auditEvent.deleteMany({ where: { id: { in: added.map((r) => r.id) } } });
    });
  });

  it("mail that does not go is not counted as told, and never fails the run", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await finishRun([failure("c")]);
      mailWorks = false;
      await expect(finishRun([failure("c")])).resolves.toBeUndefined();
      expect(finishedOf((await ours()).at(-1)!.metadata)).toEqual({ failed: [`${JOB}-c`], told: [] });
      expect(log.mock.calls.flat().join("\n")).toContain(`nobody could be told of ${JOB}-c`);
      // The next hour tries again, and now somebody is.
      mailWorks = true;
      await finishRun([failure("c")]);
      expect(toOperator()).toHaveLength(1);
      expect(finishedOf((await ours()).at(-1)!.metadata).told).toEqual([`${JOB}-c`]);
    } finally {
      log.mockRestore();
    }
  });
});
