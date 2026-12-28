import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { AuthzError } from "@/authz/errors";
import { readVitals } from "@/db/health";
import { runGivenUpNotices } from "@/jobs/given-up-notices";
import { drainOutbox } from "@/jobs/outbox";
import { countStuckMail } from "@/jobs/outbox-kick";
import { newId } from "@/lib/ids";
import { setTransport, type MailTransport } from "@/mailer";
import { MailUnansweredError, RecipientRefusedError } from "@/mailer/amazon-ses";
import { setupTenant, whileHeld, type Seat } from "@/members/dbtest-fixture";

import { CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL } from "./contract-mail-keys";
import { MEMBER_DIGEST_MAIL } from "./digest";
import { emit } from "./emit";
import { readGivenUpMail, sendGivenUpMailAgain, type SentAgain } from "./given-up";
import { listInbox, markRead } from "./inbox";
import { NOT_SENT } from "./late-mail";
import { REPLY_ADDRESS_CHANGED_MAIL } from "./reply-address-mail-key";
import { mailSubject } from "./templates";
import { WEEKLY_REMINDER_KIND } from "./weekly-reminder";
import { WORK_MAIL_SKIPPED } from "./work-mail";

/**
 * MAIL THAT FAILS (slice 146), against the real database and `app_runtime`:
 * how long it is tried, when it is given up, who is told, what Settings lists
 * and what "Send again" does.
 *
 * It drains ITS OWN tenant only (`drainOutbox(…, { tenantId })`), and through a
 * transport of its own, so nothing leaves. The slugs `givenup-…` (the fixture's
 * and one bare tenant's) are registered in `DBTEST_PREFIXES`.
 */

// The real thing; one test makes it fail.
vi.mock("./emit", async (original) => {
  const real = await original<typeof import("./emit")>();
  return { ...real, emit: vi.fn(real.emit) };
});

let f: Awaited<ReturnType<typeof setupTenant>>;
let realTransport: MailTransport;
/** Every address a mail went to; `failWith` makes the transport fail instead. */
const sentTo: string[] = [];
let failWith: (() => Error) | null = null;
const serviceDown = () => new Error("amazon-ses: ServiceUnavailable (503)");
const addressRefused = () => new RecipientRefusedError("ReservedRecipientDomain");

const run = randomUUID().slice(0, 8);
const at = (who: string) => `${who}-givenup-${run}@test.invalid`;
const acme = randomUUID();
const gone = randomUUID();
const people = { anna: randomUUID(), sue: randomUUID(), gus: randomUUID(), ivy: randomUUID() };
/** Somebody else's workspace, with a mail of its own that was given up. */
const other = { tenantId: randomUUID(), mailId: newId() };
const seatEmail: Record<"owner" | "admin" | "manager" | "employee", string> = { owner: "", admin: "", manager: "", employee: "" };

const ctx = (seat: Seat) => ({ tenantId: f.tenantId, actor: seat.actor });
const drain = () => drainOutbox(200, { tenantId: f.tenantId });
const rowOf = (id: string) => f.platform.emailOutbox.findUniqueOrThrow({ where: { id } });

type Row = {
  kind?: string;
  status?: "QUEUED" | "FAILED" | "DEAD" | "SENT";
  attempts?: number;
  receiverType?: "MEMBER" | "CONTACT";
  receiverId?: string;
  toEmail?: string;
  notificationIds?: string[];
  lastError?: string;
  createdAt?: Date;
  updatedAt?: Date;
};
const rowData = (over: Row) => {
  const id = newId();
  return {
    id,
    tenantId: f.tenantId,
    idempotencyKey: `givenup:${id}`,
    receiverType: "MEMBER" as const,
    receiverId: f.seats.owner.memberId,
    toEmail: seatEmail.owner,
    kind: REPLY_ADDRESS_CHANGED_MAIL as string,
    locale: "en",
    params: {},
    notificationIds: [],
    sendAfter: new Date(Date.now() - 1_000),
    ...over,
  };
};
/** A row of the outbox; by default a security notice to the owner, due now. */
async function mail(over: Row = {}): Promise<string> {
  const data = rowData(over);
  await f.platform.emailOutbox.create({ data });
  return data.id;
}
/** One that stays true whatever happens: what it says has happened. */
const toAnna = { kind: CONTRACT_SIGNED_MAIL, receiverType: "CONTACT", receiverId: people.anna, toEmail: at("anna") } as const;
/** What "Send again" answers; nought where a test says nothing. */
const came = (of: Partial<SentAgain>): SentAgain => ({ again: 0, gone: 0, over: 0, readdressed: 0, away: 0, blocked: 0, ...of });

const notices = () =>
  f.platform.notification.findMany({
    where: { tenantId: f.tenantId, kind: "mail.given_up" },
    select: { id: true, receiverId: true, reason: true, class: true, entityType: true, entityId: true },
    orderBy: { id: "asc" },
  });

beforeAll(async () => {
  f = await setupTenant("givenup");
  for (const k of ["owner", "admin", "manager", "employee"] as const) {
    seatEmail[k] = (await f.platform.user.findUniqueOrThrow({ where: { id: f.seats[k].userId }, select: { email: true } })).email;
  }
  await f.platform.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: "Acme" },
      { id: gone, tenantId: f.tenantId, name: "Gone", archivedAt: new Date() },
    ],
  });
  const person = (who: keyof typeof people, clientId: string, portalStatus: "ACTIVE" | "SUSPENDED" | "INVITED") => ({
    id: people[who],
    tenantId: f.tenantId,
    clientId,
    name: who,
    email: at(who),
    portalStatus,
    portalProfile: "CONTACT_PRIMARY" as const,
    invitedAt: new Date(),
    emailVerified: true,
  });
  await f.platform.contact.createMany({ data: [person("anna", acme, "ACTIVE"), person("sue", acme, "SUSPENDED"), person("ivy", acme, "INVITED"), person("gus", gone, "ACTIVE")] });
  await f.platform.tenant.create({ data: { id: other.tenantId, name: `givenup-other-${run}`, slug: `givenup-other-${run}`, entitlements: {} } });
  await f.platform.emailOutbox.create({
    data: { ...rowData({ status: "DEAD", attempts: 78 }), id: other.mailId, idempotencyKey: `givenup:${other.mailId}`, tenantId: other.tenantId, toEmail: at("stranger") },
  });
  realTransport = setTransport(async (msg) => {
    if (failWith) throw failWith();
    sentTo.push(msg.to);
  });
}, 120_000);

afterEach(async () => {
  failWith = null;
  sentTo.length = 0;
  if (!f) return;
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.notificationPreference.deleteMany({ where: { tenantId: f.tenantId } });
});

afterAll(async () => {
  if (realTransport) setTransport(realTransport);
  if (!f) return;
  const where = { where: { tenantId: { in: [f.tenantId, other.tenantId] } } };
  await f.platform.emailOutbox.deleteMany(where);
  await f.platform.notification.deleteMany(where);
  await f.platform.contact.deleteMany(where);
  await f.platform.client.deleteMany(where);
  await f.platform.tenant.deleteMany({ where: { id: other.tenantId } });
  await f.cleanup();
}, 120_000);

describe("how long a mail is tried", () => {
  it.each([
    [0, 1],
    [1, 2],
    [5, 32],
    [6, 60],
    [40, 60],
  ])("after %i tries in vain and one more, the next comes %i minutes on", async (tried, minutes) => {
    const id = await mail({ attempts: tried });
    failWith = serviceDown;
    const from = Date.now();
    expect(await drain()).toMatchObject({ sent: 0, failed: 1, dead: 0 });
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "FAILED", attempts: tried + 1, lockedAt: null, lastError: "amazon-ses: ServiceUnavailable (503)" });
    const wait = (row.sendAfter.getTime() - from) / 60_000;
    expect(wait).toBeGreaterThan(minutes - 0.05);
    expect(wait).toBeLessThan(minutes + 1);
  });

  /** One mail for each number of tries before its last, all of them tried once more; how long the tries stretch, in hours. */
  async function triedThrough(tries: number, why: () => Error): Promise<number> {
    await f.platform.emailOutbox.createMany({ data: Array.from({ length: tries }, (_, tried) => rowData({ attempts: tried })) });
    failWith = why;
    const from = Date.now();
    expect(await drain()).toMatchObject({ failed: tries - 1, dead: 1 });
    const rows = await f.platform.emailOutbox.findMany({ where: { tenantId: f.tenantId }, select: { attempts: true, status: true, sendAfter: true } });
    expect(rows.filter((r) => r.status === "DEAD").map((r) => r.attempts)).toEqual([tries]);
    return rows.filter((r) => r.status === "FAILED").reduce((sum, r) => sum + (r.sendAfter.getTime() - from), 0) / 3_600_000;
  }

  it("what is nobody's fault here: 78 times, which is three days", async () => {
    // The service is down: three are tried, and the others have failed with them.
    const hours = await triedThrough(78, serviceDown);
    // And for `/api/health` the mail stands still from then on, until one goes: it knows the number.
    expect((await readVitals(new Date(), { tenantId: f.tenantId })).mailStuck).toBe(true);
    expect(hours).toBeGreaterThan(71.5);
    expect(hours).toBeLessThan(73);
  });

  it("an address that is refused: eight times, which is two hours", async () => {
    const hours = await triedThrough(8, addressRefused);
    expect(hours).toBeGreaterThan(2);
    expect(hours).toBeLessThan(2.2);
  });

  it("one that was sent and never answered may have arrived: an hour between two tries, and eight at the most", async () => {
    const first = await mail();
    const last = await mail({ attempts: 70 });
    failWith = () => new MailUnansweredError("TimeoutError");
    const from = Date.now();
    expect(await drain()).toMatchObject({ failed: 1, dead: 1 });
    const row = await rowOf(first);
    expect(row).toMatchObject({ status: "FAILED", attempts: 10 });
    expect((row.sendAfter.getTime() - from) / 60_000).toBeGreaterThan(59.9);
    expect(await rowOf(last)).toMatchObject({ status: "DEAD", attempts: 80 });
  });

  it("one tried in vain for two hours is counted for whoever runs Fortleva, long before it is given up", async () => {
    const createdAt = new Date(Date.now() - 125 * 60_000);
    await mail({ status: "FAILED", attempts: 7, createdAt });
    // Sent once and never answered, which counts for ten: an hour ago.
    await mail({ status: "FAILED", attempts: 10, createdAt: new Date(Date.now() - 60 * 60_000) });
    expect(await countStuckMail({ tenantId: f.tenantId })).toEqual({ stuck: 0 });
    await mail({ status: "FAILED", attempts: 8, createdAt });
    await mail({ status: "FAILED", attempts: 40, createdAt });
    // Given up: its workspace has been told, and it stands in the list.
    await mail({ status: "DEAD", attempts: 78, createdAt });
    expect(await countStuckMail({ tenantId: f.tenantId })).toEqual({ stuck: 2 });
  });

  it("the log says how many failed and why, and nothing of what was only left out", async () => {
    await mail({ ...toAnna, receiverId: people.gus, toEmail: at("gus") });
    await mail();
    failWith = serviceDown;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await drain()).toMatchObject({ failed: 1, skipped: 1 });
      expect(log.mock.calls.flat()).toEqual(["outbox: 1 mail(s) failed, 0 given up: amazon-ses: ServiceUnavailable (503)"]);
    } finally {
      log.mockRestore();
    }
  });

  it("a kind this build does not know is tried again, never killed at once", async () => {
    const id = await mail({ kind: "contract.unheard_of" });
    expect(await drain()).toMatchObject({ failed: 1, dead: 0 });
    expect(await rowOf(id)).toMatchObject({ status: "FAILED", attempts: 1, lastError: "unknown kind" });
  });

  it("a work mail whose notice was seen in the inbox between two tries is not sent any more; on its first try it is", async () => {
    const noteId = newId();
    await f.platform.notification.create({
      data: {
        id: noteId,
        tenantId: f.tenantId,
        receiverType: "MEMBER",
        receiverId: f.seats.employee.memberId,
        kind: "comment.mentioned",
        class: "INSTANT",
        entityType: "WorkItem",
        entityId: randomUUID(),
        reason: "MENTIONED",
        readAt: new Date(),
      },
    });
    const mention = { kind: "comment.mentioned", receiverId: f.seats.employee.memberId, toEmail: seatEmail.employee, notificationIds: [noteId] };
    const triedBefore = await mail({ ...mention, attempts: 1 });
    const firstTry = await mail(mention);
    expect(await drain()).toMatchObject({ sent: 1, skipped: 1 });
    expect(await rowOf(triedBefore)).toMatchObject({ status: "SKIPPED", lastError: WORK_MAIL_SKIPPED.seen });
    expect(await rowOf(firstTry)).toMatchObject({ status: "SENT" });
  });
});

describe("who is told", () => {
  it("the owners, in the inbox, once until they have read it, however many were lost", async () => {
    await mail({ attempts: 77 });
    await mail({ attempts: 77 });
    failWith = serviceDown;
    expect(await drain()).toMatchObject({ dead: 2 });
    const told = { receiverId: f.seats.owner.memberId, reason: "OWNER", class: "COALESCED", entityType: "Tenant", entityId: f.tenantId };
    const [first, ...rest] = await notices();
    expect(first).toMatchObject(told);
    expect(rest).toEqual([]);

    await mail({ attempts: 77 });
    await drain();
    expect(await notices()).toHaveLength(1);

    await markRead(ctx(f.seats.owner), [first!.id]);
    await mail({ attempts: 77 });
    await drain();
    expect(await notices()).toHaveLength(2);
    // Never by mail: that is what does not go out.
    expect(await f.platform.emailOutbox.count({ where: { tenantId: f.tenantId, kind: "mail.given_up" } })).toBe(0);
  });

  it("nobody of a reminder to log one's time: the next one says it again", async () => {
    // They want it, so it is not the reminder's own rule that ends it here.
    await f.platform.notificationPreference.create({
      data: { tenantId: f.tenantId, receiverType: "MEMBER", receiverId: f.seats.owner.memberId, perKind: { [WEEKLY_REMINDER_KIND]: { email: true } } },
    });
    const id = await mail({ kind: WEEKLY_REMINDER_KIND, attempts: 77 });
    failWith = serviceDown;
    expect(await drain()).toMatchObject({ dead: 1 });
    expect(await rowOf(id)).toMatchObject({ status: "DEAD" });
    expect(await notices()).toEqual([]);
    expect(await readGivenUpMail(ctx(f.seats.owner), "en")).toEqual({ mails: [], more: 0 });
  });

  it("a notice that was never written is made good within the hour, once", async () => {
    const made = () => runGivenUpNotices({ tenantId: f.tenantId });
    // What comes again was told to nobody, and what was lost three days ago is no news.
    await mail({ status: "DEAD", kind: MEMBER_DIGEST_MAIL });
    await mail({ status: "DEAD", updatedAt: new Date(Date.now() - 49 * 3_600_000) });
    expect(await made()).toEqual({ told: 0, failed: 0 });

    // The worker was cut off when it had written these two off, and not yet said so.
    await mail({ status: "DEAD" });
    await mail({ status: "DEAD" });
    expect(await made()).toEqual({ told: 1, failed: 0 });
    const [first] = await notices();
    expect(first).toMatchObject({ receiverId: f.seats.owner.memberId, reason: "OWNER" });
    // Read or not, it says all there is to say.
    expect(await made()).toEqual({ told: 0, failed: 0 });
    await markRead(ctx(f.seats.owner), [first!.id]);
    expect(await made()).toEqual({ told: 0, failed: 0 });
    expect(await notices()).toHaveLength(1);

    // One read an hour ago says nothing of what is lost now; one still unread does.
    const hourAgo = new Date(Date.now() - 3_600_000);
    await f.platform.notification.update({ where: { id: first!.id }, data: { createdAt: hourAgo, readAt: null } });
    await mail({ status: "DEAD" });
    expect(await made()).toEqual({ told: 0, failed: 0 });
    await f.platform.notification.update({ where: { id: first!.id }, data: { readAt: hourAgo } });
    expect(await made()).toEqual({ told: 1, failed: 0 });
    expect(await notices()).toHaveLength(2);
  });

  it("one that could not be written is counted as failed, and written the next hour", async () => {
    await mail({ status: "DEAD" });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(emit).mockRejectedValueOnce(new Error("no database for a moment"));
    try {
      expect(await runGivenUpNotices({ tenantId: f.tenantId })).toEqual({ told: 0, failed: 1 });
    } finally {
      log.mockRestore();
    }
    expect(await notices()).toEqual([]);
    expect(await runGivenUpNotices({ tenantId: f.tenantId })).toEqual({ told: 1, failed: 0 });
  });

  describe("with two owners, each is asked about by themselves", () => {
    const lostAt = new Date(Date.now() - 2 * 3_600_000);
    const minutes = (m: number) => new Date(lostAt.getTime() + m * 60_000);
    const second = () => ({ tenantId: f.tenantId, memberId: f.seats.admin.memberId, roleId: f.seats.owner.roleId });
    beforeAll(async () => {
      await f.platform.memberRole.create({ data: second() });
    });
    afterAll(async () => {
      if (f) await f.platform.memberRole.deleteMany({ where: second() });
    });

    /** The second owner's notice of an earlier loss, an hour before this one unless a case says otherwise; the first has had this one's. */
    async function tellsTheSecond(their: { createdAt?: Date; readAt?: Date; archivedAt?: Date; snoozedTill?: Date } | null): Promise<boolean> {
      const notice = (receiverId: string) => ({
        id: newId(),
        tenantId: f.tenantId,
        receiverType: "MEMBER" as const,
        receiverId,
        kind: "mail.given_up",
        class: "COALESCED" as const,
        entityType: "Tenant",
        entityId: f.tenantId,
        reason: "OWNER" as const,
      });
      await mail({ status: "DEAD", updatedAt: lostAt });
      const theirs = their === null ? [] : [{ ...notice(f.seats.admin.memberId), createdAt: minutes(-60), ...their }];
      await f.platform.notification.createMany({ data: [{ ...notice(f.seats.owner.memberId), createdAt: minutes(1), readAt: minutes(2) }] });
      await f.platform.notification.createMany({ data: theirs });
      const had = (await notices()).map((n) => n.id);
      const { told, failed } = await runGivenUpNotices({ tenantId: f.tenantId });
      const news = (await notices()).filter((n) => !had.includes(n.id)).map((n) => n.receiverId);
      expect(failed).toBe(0);
      expect(news).toEqual(told === 0 ? [] : [f.seats.admin.memberId]);
      return told === 1;
    }

    it.each([
      ["never had a notice", null, true],
      ["had read it before", { readAt: minutes(-30) }, true],
      ["has it unread still", {}, false],
      ["read it since", { readAt: minutes(5) }, false],
      ["had put it away before, unread", { archivedAt: minutes(-30) }, true],
      ["put it away since, unread", { archivedAt: minutes(5) }, false],
      ["has put it off until tomorrow", { snoozedTill: new Date(Date.now() + 86_400_000) }, true],
      ["has it back from being put off", { snoozedTill: minutes(30) }, false],
      ["read one written half a minute before, by another clock", { createdAt: minutes(-0.5), readAt: minutes(-0.25) }, false],
      ["read one written two minutes before", { createdAt: minutes(-2), readAt: minutes(-1) }, true],
    ] as const)("one who %s", async (_, their, told) => {
      expect(await tellsTheSecond(their)).toBe(told);
    });
  });

  it("the notice names the newest address and how many more, and opens the list; nothing once the list is empty", async () => {
    await mail({ attempts: 77 });
    await mail({ ...toAnna, attempts: 77 });
    failWith = serviceDown;
    await drain();
    const subject = async () => (await listInbox(ctx(f.seats.owner), { filter: "all" })).rows.find((r) => r.kind === "mail.given_up")?.subject;
    expect(await subject()).toEqual({ title: `${at("anna")} +1`, href: "/settings/preferences#unsent" });
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId, receiverType: "MEMBER" } });
    expect(await subject()).toEqual({ title: at("anna"), href: "/settings/preferences#unsent" });
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    expect(await subject()).toBeNull();
  });
});

describe("the list in Settings", () => {
  it("newest first, each with its address and what it was about in the reader's language", async () => {
    const first = await mail({ status: "DEAD" });
    const second = await mail({ ...toAnna, status: "DEAD" });
    await mail({ status: "SENT" });
    await mail({ status: "QUEUED", attempts: 9 });
    await mail({ status: "DEAD", kind: MEMBER_DIGEST_MAIL });
    await mail({ status: "DEAD", updatedAt: new Date(Date.now() - 31 * 86_400_000) });
    const list = await readGivenUpMail(ctx(f.seats.owner), "sv");
    const { name: agency } = await f.platform.tenant.findUniqueOrThrow({ where: { id: f.tenantId } });
    expect(list).toMatchObject({
      mails: [
        { id: second, to: at("anna"), goesTo: null, about: mailSubject(CONTRACT_SIGNED_MAIL, "sv", agency) },
        { id: first, to: seatEmail.owner, goesTo: null, about: mailSubject(REPLY_ADDRESS_CHANGED_MAIL, "sv", agency) },
      ],
      more: 0,
    });
    // An Admin may change the settings and reaches every client: the same list.
    expect((await readGivenUpMail(ctx(f.seats.admin), "en"))?.mails.map((m) => m.id)).toEqual([second, first]);
  });

  it("says where one goes now, if its person has another address; not for one that would not go", async () => {
    const moved = await mail({ ...toAnna, status: "DEAD", toEmail: at("typo") });
    const sameButForCase = await mail({ ...toAnna, status: "DEAD", toEmail: at("anna").toUpperCase() });
    const paused = await mail({ ...toAnna, status: "DEAD", receiverId: people.sue, toEmail: at("former") });
    const unheardOf = await mail({ status: "DEAD", kind: "contract.unheard_of" });
    const list = await readGivenUpMail(ctx(f.seats.owner), "en");
    expect(new Map(list?.mails.map((m) => [m.id, m.goesTo]))).toEqual(
      new Map([
        [unheardOf, null],
        [paused, null],
        [sameButForCase, null],
        [moved, at("anna")],
      ]),
    );
    expect(list?.mails.find((m) => m.id === unheardOf)?.about).toBeNull();
  });

  it("not for who may not change the settings, or does not reach every client", async () => {
    await mail({ status: "DEAD" });
    expect(await readGivenUpMail(ctx(f.seats.manager), "en")).toBeNull();
    expect(await readGivenUpMail(ctx(f.seats.employee), "en")).toBeNull();

    const reach = { tenantId: f.tenantId, roleId: f.seats.admin.roleId, permission: { code: "client:view_all" } };
    const row = await f.platform.rolePermission.findFirstOrThrow({ where: reach });
    await f.platform.rolePermission.deleteMany({ where: reach });
    try {
      expect(await readGivenUpMail(ctx(f.seats.admin), "en")).toBeNull();
      await expect(sendGivenUpMailAgain(ctx(f.seats.admin), "all")).rejects.toSatisfy((e) => e instanceof AuthzError);
    } finally {
      await f.platform.rolePermission.create({ data: row });
    }
    await expect(sendGivenUpMailAgain(ctx(f.seats.manager), "all")).rejects.toSatisfy((e) => e instanceof AuthzError);
    expect(await f.platform.emailOutbox.count({ where: { tenantId: f.tenantId, status: "DEAD" } })).toBe(1);
  });

  it("shows fifty and counts the rest; sending all again sends those too", async () => {
    await f.platform.emailOutbox.createMany({ data: Array.from({ length: 53 }, () => rowData({ status: "DEAD", attempts: 78 })) });
    const list = await readGivenUpMail(ctx(f.seats.owner), "en");
    expect(list?.mails).toHaveLength(50);
    expect(list?.more).toBe(3);
    expect(await sendGivenUpMailAgain(ctx(f.seats.owner), "all")).toEqual(came({ again: 53 }));
    expect(await readGivenUpMail(ctx(f.seats.owner), "en")).toEqual({ mails: [], more: 0 });
  });
});

describe("send again", () => {
  it("goes to the address the person has now, and is tried anew", async () => {
    const id = await mail({ ...toAnna, status: "DEAD", attempts: 8, toEmail: at("typo"), lastError: "amazon-ses: ReservedRecipientDomain" });
    expect(await sendGivenUpMailAgain(ctx(f.seats.owner), [id])).toEqual(came({ again: 1 }));
    expect(await rowOf(id)).toMatchObject({ status: "QUEUED", attempts: 1, toEmail: at("anna"), lastError: null });
    expect(await drain()).toMatchObject({ sent: 1 });
    expect(sentTo).toEqual([at("anna")]);
    // Said in the workspace's log: how many, not whose.
    const [entry] = await f.audits("email.sent_again").then((rows) => rows.slice(-1));
    expect(entry).toMatchObject({ actorId: f.seats.owner.memberId, targetType: "Tenant", targetId: f.tenantId, metadata: { again: 1, gone: 0, over: 0, readdressed: 0 } });
    expect(JSON.stringify(entry!.metadata)).not.toContain("anna");
  });

  /** Two people press at once: both have found the mail in the list, and wait for their turn to change it. */
  const bothPress = (id: string): Promise<SentAgain[]> =>
    whileHeld(
      (tx) => tx.$executeRaw`UPDATE email_outbox SET locale = locale WHERE id = ${id}`,
      () => Promise.all([sendGivenUpMailAgain(ctx(f.seats.owner), [id]), sendGivenUpMailAgain(ctx(f.seats.admin), [id])]),
      // The one waits for whoever holds the row, and the other for the one to have had it.
      () =>
        expect
          .poll(
            async () => {
              const [row] = await f.platform.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks
                 WHERE NOT granted AND locktype = 'tuple' AND relation = 'email_outbox'::regclass
                   AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
              return row!.n;
            },
            { timeout: 8_000 },
          )
          .toBe(1),
    );

  it("two people pressing at once send one mail; a press on what is gone from the list does nothing", async () => {
    const id = await mail({ ...toAnna, status: "DEAD" });
    const before = (await f.audits("email.sent_again")).length;
    expect((await bothPress(id)).map((r) => r.again).sort()).toEqual([0, 1]);
    expect(await sendGivenUpMailAgain(ctx(f.seats.owner), [id])).toEqual(came({}));
    expect(await f.audits("email.sent_again")).toHaveLength(before + 1);
  });

  it("nor is what leaves the list unsent counted for both, and it is in the log although nothing was sent", async () => {
    const id = await mail({ ...toAnna, status: "DEAD", receiverId: people.gus, toEmail: at("gus") });
    const before = (await f.audits("email.sent_again")).length;
    expect((await bothPress(id)).map((r) => r.gone).sort()).toEqual([0, 1]);
    const audits = await f.audits("email.sent_again");
    expect(audits).toHaveLength(before + 1);
    expect(audits.at(-1)!.metadata).toEqual({ again: 0, gone: 1, over: 0, readdressed: 0 });
  });

  it("one whose person no longer has access, or that says what is no longer so, leaves the list unsent; the summaries are never touched", async () => {
    await f.platform.member.update({ where: { id: f.seats.employee.memberId }, data: { status: "SUSPENDED" } });
    try {
      const anna = await mail({ ...toAnna, status: "DEAD" });
      const archived = await mail({ ...toAnna, status: "DEAD", receiverId: people.gus, toEmail: at("gus") });
      const left = await mail({ status: "DEAD", receiverId: f.seats.employee.memberId, toEmail: seatEmail.employee });
      // A contract to sign that is out for nobody's signature any more.
      const settled = await mail({ ...toAnna, status: "DEAD", kind: CONTRACT_SENT_MAIL });
      const summary = await mail({ status: "DEAD", kind: MEMBER_DIGEST_MAIL });
      expect(await sendGivenUpMailAgain(ctx(f.seats.owner), "all")).toEqual(came({ again: 1, gone: 2, over: 1 }));
      expect(await rowOf(anna)).toMatchObject({ status: "QUEUED" });
      for (const id of [archived, left]) expect(await rowOf(id)).toMatchObject({ status: "SKIPPED", lastError: NOT_SENT.gone });
      expect(await rowOf(settled)).toMatchObject({ status: "SKIPPED", lastError: NOT_SENT.over });
      expect(await rowOf(summary)).toMatchObject({ status: "DEAD" });
      expect(await readGivenUpMail(ctx(f.seats.owner), "en")).toEqual({ mails: [], more: 0 });
      const [entry] = await f.audits("email.sent_again").then((rows) => rows.slice(-1));
      expect(entry!.metadata).toEqual({ again: 1, gone: 2, over: 1, readdressed: 0 });
    } finally {
      await f.platform.member.update({ where: { id: f.seats.employee.memberId }, data: { status: "ACTIVE" } });
    }
  });

  it("one that has to wait stays in the list: its person paused or not yet in, or at an address nothing arrives at", async () => {
    await f.platform.emailSuppression.create({ data: { email: at("anna"), reason: "HARD_BOUNCE", source: "dbtest" } });
    try {
      const before = (await f.audits("email.sent_again")).length;
      const ids = [
        await mail({ ...toAnna, status: "DEAD", receiverId: people.sue, toEmail: at("sue") }),
        await mail({ ...toAnna, status: "DEAD", receiverId: people.ivy, toEmail: at("ivy") }),
        await mail({ ...toAnna, status: "DEAD" }),
      ];
      expect(await sendGivenUpMailAgain(ctx(f.seats.owner), "all")).toEqual(came({ away: 2, blocked: 1 }));
      for (const id of ids) expect(await rowOf(id)).toMatchObject({ status: "DEAD", lastError: null });
      expect((await readGivenUpMail(ctx(f.seats.owner), "en"))?.mails).toHaveLength(3);
      // Nothing was done, so nothing is said to have been.
      expect(await f.audits("email.sent_again")).toHaveLength(before);
    } finally {
      await f.platform.emailSuppression.deleteMany({ where: { email: at("anna") } });
    }
  });

  it("another workspace's mail is neither listed nor sent", async () => {
    expect(await readGivenUpMail(ctx(f.seats.owner), "en")).toEqual({ mails: [], more: 0 });
    expect(await sendGivenUpMailAgain(ctx(f.seats.owner), [other.mailId])).toEqual(came({}));
    expect(await sendGivenUpMailAgain(ctx(f.seats.owner), "all")).toEqual(came({}));
    expect(await rowOf(other.mailId)).toMatchObject({ status: "DEAD", toEmail: at("stranger") });
  });
});
