import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { isAddressSuppressed, withPlatform } from "@/db";
import { send, setTransport, type MailTransport } from "@/mailer";
import { MailRefusedError, RecipientRefusedError } from "@/mailer/amazon-ses";
import { setupTenant, type Seat } from "@/members/dbtest-fixture";
import { REPLY_ADDRESS_CHANGED_MAIL } from "@/notify/reply-address-mail-key";

import { liftMailBlock } from "./lift-mail-block";
import { recordMailFeedback } from "./mail-feedback";
import { drainOutbox } from "./outbox";

/**
 * Amazon SES's feedback, written down — and every `send()` honouring it
 * (Phase 5 slice 103, founder decision C71 (e)).
 *
 * **`email_suppression` IS GLOBAL** — no tenant, so no throwaway tenant can
 * hold these rows. Every address here is `<uuid>@dbtest-mail-feedback.invalid`
 * (RFC 2606: `.invalid` is never a real mailbox), made fresh per run; afterAll
 * deletes this run's rows by exact address, and beforeAll sweeps any the
 * domain left behind by a run that died. Nothing else in the table is read or
 * touched.
 */

const DOMAIN = "dbtest-mail-feedback.invalid";
const run = randomUUID().slice(0, 8);
const made: string[] = [];
const address = (label: string) => {
  const a = `${label}-${run}-${randomUUID().slice(0, 8)}@${DOMAIN}`;
  made.push(a);
  return a;
};

const SYSTEM = { type: "system", job: "dbtest-mail-feedback" } as const;

async function rowOf(email: string) {
  return withPlatform(SYSTEM, "dbtest: read one suppression row", (tx) =>
    tx.emailSuppression.findUnique({ where: { email } }),
  );
}

beforeAll(async () => {
  await withPlatform(
    SYSTEM,
    "dbtest: sweep this suite's leftover suppression rows",
    (tx) => tx.emailSuppression.deleteMany({ where: { email: { endsWith: `@${DOMAIN}` } } }),
    { readOnly: false },
  );
});

afterAll(async () => {
  if (made.length === 0) return;
  await withPlatform(
    SYSTEM,
    "dbtest: delete this run's suppression rows",
    (tx) => tx.emailSuppression.deleteMany({ where: { email: { in: made.map((a) => a.toLowerCase()) } } }),
    { readOnly: false },
  );
});

describe("recordMailFeedback", () => {
  it("blocks each address once, as SES reported it", async () => {
    const a = address("bounce");
    const b = address("bounce");
    expect(await recordMailFeedback({ reason: "HARD_BOUNCE", addresses: [a, b, a] })).toBe(2);
    expect(await rowOf(a)).toMatchObject({ email: a, reason: "HARD_BOUNCE", source: "ses-sns" });
    expect(await rowOf(b)).toMatchObject({ reason: "HARD_BOUNCE" });
  });

  it("is idempotent — SNS delivers at least once", async () => {
    const a = address("again");
    expect(await recordMailFeedback({ reason: "COMPLAINT", addresses: [a] })).toBe(1);
    expect(await recordMailFeedback({ reason: "COMPLAINT", addresses: [a] })).toBe(0);
  });

  it("THE FIRST REASON STANDS — a support block is never rewritten by later feedback", async () => {
    const a = address("manual");
    await withPlatform(
      SYSTEM,
      "dbtest: a support block",
      (tx) => tx.emailSuppression.create({ data: { email: a, reason: "MANUAL", source: "manual" } }),
      { readOnly: false },
    );
    expect(await recordMailFeedback({ reason: "COMPLAINT", addresses: [a] })).toBe(0);
    expect(await rowOf(a)).toMatchObject({ reason: "MANUAL", source: "manual" });
  });

  it("writes nothing for an empty list", async () => {
    expect(await recordMailFeedback({ reason: "HARD_BOUNCE", addresses: [] })).toBe(0);
  });

  it("audits as the platform, with a count — never an address", async () => {
    const before = new Date(Date.now() - 1_000);
    const a = address("audited");
    await recordMailFeedback({ reason: "HARD_BOUNCE", addresses: [a] });
    const rows = await withPlatform(SYSTEM, "dbtest: read the feedback job's audit rows", (tx) =>
      tx.auditEvent.findMany({
        where: { action: "platform.system_job", createdAt: { gte: before }, metadata: { path: ["job"], equals: "mail-feedback" } },
        select: { tenantId: true, visibility: true, metadata: true },
      }),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.tenantId).toBeNull();
      expect(r.visibility).toBe("PLATFORM");
      expect(JSON.stringify(r.metadata)).not.toContain(DOMAIN);
    }
  });
});

describe("liftMailBlock — support's audited step (C71 (f))", () => {
  it("a dry run reports and removes nothing; the real run removes the row and audits address and reason", async () => {
    const a = address("lift");
    await recordMailFeedback({ reason: "COMPLAINT", addresses: [a] });
    const dry = await liftMailBlock(a.toUpperCase(), "asked by phone", true);
    expect(dry).toMatchObject({ found: true, removed: false, reason: "COMPLAINT", source: "ses-sns" });
    expect(await rowOf(a)).not.toBeNull();

    const before = new Date(Date.now() - 1_000);
    expect(await liftMailBlock(a, "asked by phone", false)).toMatchObject({ found: true, removed: true });
    expect(await rowOf(a)).toBeNull();
    expect(await isAddressSuppressed(a)).toBe(false);
    const audited = await withPlatform(SYSTEM, "dbtest: read the lift's audit row", (tx) =>
      tx.auditEvent.findMany({
        where: { action: "platform.system_job", createdAt: { gte: before }, metadata: { path: ["job"], equals: "lift-mail-block" } },
        select: { metadata: true },
      }),
    );
    expect(audited.some((r) => JSON.stringify(r.metadata).includes(a) && JSON.stringify(r.metadata).includes("asked by phone"))).toBe(
      true,
    );
  });

  it("says when there is nothing to lift, and refuses no reason", async () => {
    expect(await liftMailBlock(address("absent"), "check", false)).toEqual({ found: false });
    await expect(liftMailBlock(address("noreason"), "  ", false)).rejects.toThrow(/reason/);
  });
});

/**
 * The outbox at the moment of sending: an address that is blocked, which `send()`
 * finds for itself; a transport that is down, which ends the pass; a pass that ran
 * out of its time; and a row that is another pass's by then. On its own throwaway
 * tenant (`mailfb-`, in DBTEST_PREFIXES), drained alone.
 */
describe("the outbox at send: a row blocked meanwhile, a transport that is down, the caller's deadline", () => {
  let f: Awaited<ReturnType<typeof setupTenant>>;
  let restore: MailTransport | null = null;
  const handed: string[] = [];

  beforeAll(async () => {
    f = await setupTenant("mailfb");
    restore = setTransport(async (msg) => {
      handed.push(msg.to);
    });
  }, 60_000);

  afterAll(async () => {
    if (restore) setTransport(restore);
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    await f.cleanup();
  }, 60_000);

  /**
   * Due rows of this tenant, returned OLDEST FIRST — the order the claim must
   * send them in. Created NEWEST first (falling `send_after`), so a claim that came
   * back in creation, id or heap order would attempt the wrong rows and fail these
   * tests (the final check's nit). Of a kind that is true whatever happens
   * (`mailsNow`), so that each of them reaches the transport.
   */
  const dueRows = async (count: number, tag: string, receiverOf: (place: number) => Seat = () => f.seats.employee) => {
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    const ids: string[] = [];
    for (let place = count - 1; place >= 0; place -= 1) {
      const receiver = receiverOf(place).memberId;
      const row = await f.platform.emailOutbox.create({
        data: {
          tenantId: f.tenantId,
          idempotencyKey: `mailfb:${receiver}:${tag}:${place}`,
          receiverType: "MEMBER",
          receiverId: receiver,
          toEmail: `${tag}-${place}-${run}@mailfb-dbtest.example.org`,
          kind: REPLY_ADDRESS_CHANGED_MAIL,
          locale: "en",
          params: {},
          notificationIds: [],
          sendAfter: new Date(Date.now() - 60_000 + place * 1_000),
        },
      });
      ids.push(row.id);
    }
    return ids.reverse();
  };
  const fiveRows = (tag: string, receiverOf?: (place: number) => Seat) => dueRows(5, tag, receiverOf);
  /** A transport that answers each send in turn from `script` ("ok" sends). */
  const scripted = (script: ("down" | "refused" | "ok")[]) => {
    let n = 0;
    return async () => {
      const step = script[n++] ?? "ok";
      if (step === "down") throw new Error("transport down");
      if (step === "refused") throw new RecipientRefusedError("ReservedRecipientDomain");
    };
  };
  const statusOf = async (ids: string[]) =>
    (
      await f.platform.emailOutbox.findMany({
        where: { id: { in: ids } },
        select: { id: true, status: true, lockedAt: true, attempts: true, lastError: true, sendAfter: true },
      })
    ).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const NOT_TRIED = "mailer: not tried, the three before it had failed";
  const down = () => Promise.reject(new Error("transport down"));
  /** Another pass takes the row, as it may once this one has stood still for longer than its lease. */
  const takenOver = (id: string) => f.platform.$executeRaw`UPDATE email_outbox SET locked_at = now() WHERE id = ${id}`;

  it("THREE TRANSPORT FAILURES IN A ROW END THE PASS, and the rest of it counts as tried in vain", async () => {
    const ids = await fiveRows("down");
    let tried = 0;
    const swapped = setTransport(() => {
      tried += 1;
      return down();
    });
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 0, failed: 5 });
    } finally {
      setTransport(swapped);
    }
    expect(tried).toBe(3);
    // None is leased for ten minutes, and the two are a try nearer to being given
    // up: handed back uncounted, mail that piles up would never get there.
    expect((await statusOf(ids)).map((r) => [r.status, r.attempts, r.lockedAt, r.lastError])).toEqual([
      ["FAILED", 1, null, "transport down"],
      ["FAILED", 1, null, "transport down"],
      ["FAILED", 1, null, "transport down"],
      ["FAILED", 1, null, NOT_TRIED],
      ["FAILED", 1, null, NOT_TRIED],
    ]);
  });

  it("THREE MAILS THAT CAN NEVER GO HOLD UP NOBODY: the ones not tried come before them the next time", async () => {
    const { email: stuck } = await f.platform.user.findUniqueOrThrow({ where: { id: f.seats.employee.userId }, select: { email: true } });
    // The three oldest are the employee's, and it is theirs that never go.
    const ids = await fiveRows("stuck", (place) => (place < 3 ? f.seats.employee : f.seats.manager));
    const swapped = setTransport((msg) => (msg.to === stuck ? down() : Promise.resolve()));
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 0, failed: 5 });
      // The minute they wait for is over.
      await f.platform.$executeRaw`UPDATE email_outbox SET send_after = send_after - interval '1 hour' WHERE tenant_id = ${f.tenantId}`;
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 2, failed: 3 });
    } finally {
      setTransport(swapped);
    }
    expect((await statusOf(ids)).map((r) => r.status)).toEqual(["FAILED", "FAILED", "FAILED", "SENT", "SENT"]);
  });

  it("NOR DO SEVEN: every pass begins with the ones that have not had their turn, in the order they stood in", async () => {
    const { email: stuck } = await f.platform.user.findUniqueOrThrow({ where: { id: f.seats.employee.userId }, select: { email: true } });
    await dueRows(9, "seven", (place) => (place < 7 ? f.seats.employee : f.seats.manager));
    const swapped = setTransport((msg) => (msg.to === stuck ? down() : Promise.resolve()));
    const sent: number[] = [];
    try {
      for (let pass = 0; pass < 3; pass += 1) {
        sent.push((await drainOutbox(50, { tenantId: f.tenantId })).sent);
        await f.platform.$executeRaw`UPDATE email_outbox SET send_after = send_after - interval '1 hour' WHERE tenant_id = ${f.tenantId}`;
      }
    } finally {
      setTransport(swapped);
    }
    // One, two and three; four, five and six; then seven, and behind it the two that can.
    expect(sent).toEqual([0, 0, 2]);
  });

  it("ONLY WHAT IS STILL ON THIS PASS'S LEASE is counted, never a row another has taken since", async () => {
    const ids = await fiveRows("lease");
    let first = true;
    const swapped = setTransport(async () => {
      if (first) await takenOver(ids[4]!);
      first = false;
      return down();
    });
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ failed: 4 });
    } finally {
      setTransport(swapped);
    }
    const rows = await statusOf(ids);
    expect(rows[3]).toMatchObject({ status: "FAILED", attempts: 1, lockedAt: null });
    // The other pass may be sending it this moment: written over, it would go twice.
    expect(rows[4]).toMatchObject({ status: "SENDING", attempts: 0, lastError: null });
    expect(rows[4]!.lockedAt).not.toBeNull();
  });

  it("A PASS THAT RAN OUT OF TIME hands back what it did not try: as it was, and again only what is on its own lease", async () => {
    const ids = await fiveRows("slow");
    const due = (await statusOf(ids)).map((r) => r.sendAfter);
    const clock = vi.spyOn(Date, "now");
    const swapped = setTransport(async () => {
      await takenOver(ids[4]!);
      // One send that took nine minutes: past this pass's time, and not its lease's.
      clock.mockReturnValue(performance.timeOrigin + performance.now() + 9 * 60_000);
    });
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 1, failed: 0 });
    } finally {
      clock.mockRestore();
      setTransport(swapped);
    }
    const rows = await statusOf(ids);
    expect(rows.map((r) => [r.status, r.attempts])).toEqual([["SENT", 1], ["QUEUED", 0], ["QUEUED", 0], ["QUEUED", 0], ["SENDING", 0]]);
    expect(rows.slice(1, 4).map((r) => [r.lockedAt, r.sendAfter])).toEqual(due.slice(1, 4).map((at) => [null, at]));
  });

  it("A SEND THAT OUTLASTED ITS LEASE: failed, it leaves the row to whoever has it now; gone, it is written down as gone", async () => {
    const [id] = await fiveRows("outlasted");
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId, id: { not: id! } } });
    let gone = false;
    const swapped = setTransport(async () => {
      await takenOver(id!);
      if (!gone) throw new Error("transport down");
    });
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 0, failed: 1 });
      expect((await statusOf([id!]))[0]).toMatchObject({ status: "SENDING", attempts: 0, lastError: null });

      gone = true;
      await f.platform.emailOutbox.update({ where: { id: id! }, data: { status: "QUEUED", lockedAt: null }, select: { id: true } });
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 1, failed: 0 });
      expect((await statusOf([id!]))[0]).toMatchObject({ status: "SENT", attempts: 1, lockedAt: null });
    } finally {
      setTransport(swapped);
    }
  });

  it("the streak: a refusal leaves it alone, a SENT mail resets it", async () => {
    // down, down, refused, down → three transport failures: the fifth is not tried.
    let ids = await fiveRows("streak-a");
    let swapped = setTransport(scripted(["down", "down", "refused", "down", "ok"]));
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 0, failed: 5 });
    } finally {
      setTransport(swapped);
    }
    expect((await statusOf(ids))[4]).toMatchObject({ status: "FAILED", lockedAt: null, lastError: NOT_TRIED });
    // down, down, ok, down, down → never three in a row: all five attempted.
    ids = await fiveRows("streak-b");
    swapped = setTransport(scripted(["down", "down", "ok", "down", "down"]));
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ sent: 1, failed: 4 });
    } finally {
      setTransport(swapped);
    }
    const rows = await statusOf(ids);
    expect(rows.map((r) => r.status)).toEqual(["FAILED", "FAILED", "SENT", "FAILED", "FAILED"]);
    expect(rows.map((r) => r.lastError)).not.toContain(NOT_TRIED);
  });

  it.each([
    ["its address", () => new RecipientRefusedError("ReservedRecipientDomain")],
    ["itself", () => new MailRefusedError("BadRequestException (400)")],
  ])("a NO to one mail, for %s, is not 'the transport is down' — the pass goes on", async (what, no) => {
    const ids = await fiveRows(`refused for ${what}`);
    let tried = 0;
    const swapped = setTransport(async () => {
      tried += 1;
      throw no();
    });
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId })).toMatchObject({ failed: 5 });
    } finally {
      setTransport(swapped);
    }
    expect(tried).toBe(5);
    expect((await statusOf(ids)).every((r) => r.status === "FAILED")).toBe(true);
  });

  it("claims nothing with under fifteen seconds left before the caller's deadline", async () => {
    const ids = await fiveRows("late");
    // Just under the 15-second margin: a claim made here, then released after
    // a slow round trip, would leave the same rows — so the margin must be
    // what refuses it, with time to spare for nothing else.
    const out = await drainOutbox(50, { tenantId: f.tenantId, sendUntil: Date.now() + 14_000 });
    expect(out).toEqual({ sent: 0, skipped: 0, suppressed: 0, failed: 0, dead: 0, held: 0, released: 0 });
    expect((await statusOf(ids)).every((r) => r.status === "QUEUED" && r.lockedAt === null)).toBe(true);
    expect(handed).toEqual([]);
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  });

  it("SUPPRESSED, no attempt counted, nothing handed to the transport", async () => {
    // Since slice 146 a mail goes to the address its receiver has NOW, so that is
    // the one that is blocked here, and the row was made with their former one.
    // Nothing asks about it before `send()` does.
    const { email: a } = await f.platform.user.findUniqueOrThrow({ where: { id: f.seats.employee.userId }, select: { email: true } });
    await recordMailFeedback({ reason: "HARD_BOUNCE", addresses: [a] });
    const [id] = await fiveRows("former");
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId, id: { not: id! } } });
    const out = await drainOutbox(50, { tenantId: f.tenantId });
    await f.platform.emailSuppression.deleteMany({ where: { email: a } });
    expect(out).toMatchObject({ sent: 0, suppressed: 1 });
    expect(handed).toEqual([]);
    expect(await f.platform.emailOutbox.findUniqueOrThrow({ where: { id: id! } })).toMatchObject({
      status: "SUPPRESSED",
      // Which address it was, for whoever asks why nothing came.
      toEmail: a,
      attempts: 0,
      sentAt: null,
      lockedAt: null,
    });
  });
});

describe("every send() honours the list (C71 (e))", () => {
  let real: MailTransport | null = null;
  const handed: string[] = [];

  beforeAll(() => {
    real = setTransport(async (msg) => {
      handed.push(msg.to);
    });
  });
  afterEach(() => {
    handed.length = 0;
  });
  afterAll(() => {
    if (real) setTransport(real);
  });

  it("answers 'suppressed' for a blocked address and never reaches the transport — whatever the case it is written in", async () => {
    const a = address("blocked");
    await recordMailFeedback({ reason: "COMPLAINT", addresses: [a] });
    expect(await isAddressSuppressed(a.toUpperCase())).toBe(true);
    expect(await send({ to: ` ${a.toUpperCase()} `, subject: "s", text: "t" })).toBe("suppressed");
    expect(handed).toEqual([]);
  });

  it("answers 'sent' for any other address, through the transport", async () => {
    const a = address("fine");
    expect(await isAddressSuppressed(a)).toBe(false);
    expect(await send({ to: a, subject: "s", text: "t" })).toBe("sent");
    expect(handed).toEqual([a]);
  });
});
