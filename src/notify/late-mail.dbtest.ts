import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { changeContactAddress } from "@/clients/contact-access";
import { resetTenantDekCache } from "@/crypto/tenant-key";
import { drainOutbox } from "@/jobs/outbox";
import { newId } from "@/lib/ids";
import { setTransport, type MailTransport } from "@/mailer";
import { clientMail } from "@/mailer/client-mail";
import { setupTenant, type Seat } from "@/members/dbtest-fixture";
import { readContract, sendContract, startContract, updateContractDraft, withdrawContract } from "@/modules/contracts";
import {
  askForLogin,
  askToOpenSealedLogins,
  cancelLoginAsk,
  createCredential,
  sealLogin,
  withdrawSealedAsk,
  type PasswordCheck,
} from "@/modules/vault";
import { resolvePortalModuleGates } from "@/portal";
import { resetLocalLimiter } from "@/ratelimit";
import { LocalDiskTransport, setStorage } from "@/storage";

import { renderClientEmail } from "./client-templates";
import { CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL } from "./contract-mail-keys";
import { DOOR_ALARM_CONTACT_MAIL } from "./door-alarm-mail-keys";
import { sendGivenUpMailAgain } from "./given-up";
import { mailsNow, NOT_SENT, type MailNow } from "./late-mail";
import { LOGIN_ASK_MAIL } from "./login-ask-mail-key";
import { REPLY_ADDRESS_CHANGED_MAIL } from "./reply-address-mail-key";
import { updateOwnPreferences } from "./preferences";
import { SEALED_CONTACT_MAIL, SEALED_MEMBER_MAIL } from "./sealed-mail-keys";
import { WEEKLY_REMINDER_KIND } from "./weekly-reminder";

/**
 * MAIL THAT HAD TO WAIT (slice 146), against the real database and
 * `app_runtime`: what the worker asks of a mail just before it goes. Contracts,
 * asks for a login and asks to open sealed logins are made by their own
 * services; the mails about them are planted, each written when the test says.
 *
 * It drains ITS OWN tenant only (`drainOutbox(…, { tenantId })`), and through a
 * transport of its own, so nothing leaves. The slug `latemail-…` is registered
 * in `DBTEST_PREFIXES`.
 */

// The real thing; one test makes it fail.
vi.mock("./late-mail", async (original) => {
  const real = await original<typeof import("./late-mail")>();
  return { ...real, mailsNow: vi.fn(real.mailsNow) };
});
/** What was left for after the answer, so that a test can wait for it. */
const later = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("@/auth/after-response", () => ({
  afterResponse: (_label: string, task: () => Promise<unknown>) => void later.push(task()),
}));

let f: Awaited<ReturnType<typeof setupTenant>>;
let gates: Awaited<ReturnType<typeof resolvePortalModuleGates>>;
let realTransport: MailTransport;
/** Every address a mail went to, in the order they went, and what each said. */
const sentTo: string[] = [];
const said: string[] = [];

const run = randomUUID().slice(0, 8);
const acme = randomUUID();
const kept = randomUUID();
const at = (who: string) => `${who}-latemail-${run}@test.invalid`;
const ctx = (seat: Seat) => ({ tenantId: f.tenantId, actor: seat.actor });
const drain = () => drainOutbox(200, { tenantId: f.tenantId });
const right: PasswordCheck = async () => "ok";

type Person = { readonly id: string; readonly email: string };
type Standing = "ACTIVE" | "INVITED" | "SUSPENDED" | "REVOKED" | "NO_ACCESS";
async function person(who: string, over: { clientId?: string; portalStatus?: Standing; emailVerified?: boolean } = {}): Promise<Person> {
  const { clientId = acme, portalStatus = "ACTIVE", emailVerified = portalStatus === "ACTIVE" || portalStatus === "SUSPENDED" } = over;
  const one = { id: randomUUID(), email: at(who) };
  await f.platform.contact.create({
    data: {
      ...one,
      tenantId: f.tenantId,
      clientId,
      name: who,
      portalProfile: "CONTACT_PRIMARY",
      portalStatus,
      invitedAt: portalStatus === "NO_ACCESS" ? null : new Date("2026-09-01T09:00:00Z"),
      emailVerified,
    },
  });
  return one;
}

/** A mail to a client's person, or to the owner; due now, written so many hours ago. */
async function mail(
  kind: string,
  params: Record<string, string>,
  over: { to?: Person; hoursAgo?: number; status?: "QUEUED" | "SENT" | "SKIPPED" | "DEAD"; toEmail?: string; memberId?: string } = {},
): Promise<string> {
  const id = newId();
  await f.platform.emailOutbox.create({
    data: {
      id,
      tenantId: f.tenantId,
      idempotencyKey: `latemail:${id}`,
      receiverType: over.to ? "CONTACT" : "MEMBER",
      receiverId: over.to?.id ?? over.memberId ?? f.seats.owner.memberId,
      toEmail: over.toEmail ?? over.to?.email ?? at("a-former-address"),
      kind,
      locale: "en",
      params,
      notificationIds: [],
      status: over.status ?? "QUEUED",
      createdAt: new Date(Date.now() - (over.hoursAgo ?? 30) * 3_600_000),
    },
    select: { id: true },
  });
  return id;
}

/** Each mail as `[status, why]`, in the order asked for. */
async function stand(...ids: string[]): Promise<readonly (readonly [string, string | null])[]> {
  const rows = await f.platform.emailOutbox.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, lastError: true } });
  return ids.map((id) => {
    const row = rows.find((r) => r.id === id)!;
    return [row.status, row.lastError] as const;
  });
}
const WENT = ["SENT", null] as const;
const OVER = ["SKIPPED", NOT_SENT.over] as const;
const GONE = ["SKIPPED", NOT_SENT.gone] as const;
const AWAY = ["SKIPPED", NOT_SENT.away] as const;
const READDRESSED = ["SKIPPED", NOT_SENT.readdressed] as const;

/** What the services themselves queued while a test set its scene. */
const nothingQueued = () => f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });

beforeAll(async () => {
  f = await setupTenant("latemail");
  setStorage(new LocalDiskTransport(mkdtempSync(join(tmpdir(), "fortleva-late-mail-"))));
  gates = await resolvePortalModuleGates(f.tenantId);
  realTransport = setTransport(async (msg) => {
    sentTo.push(msg.to);
    said.push(msg.text);
  });
  await f.platform.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: "Acme AB", orgNr: "556677-8899", addressLine1: "Storgatan 1", postalCode: "111 22", city: "Stockholm", countryCode: "SE" },
      { id: kept, tenantId: f.tenantId, name: "Archived AB", archivedAt: new Date() },
    ],
  });
  await f.platform.tenant.update({
    where: { id: f.tenantId },
    data: { legalName: "Late Mail AB", orgNr: "556016-0680", addressLine1: "Kungsgatan 2", postalCode: "411 19", city: "Göteborg", countryCode: "SE" },
  });
}, 180_000);

beforeEach(() => resetLocalLimiter());

afterEach(async () => {
  await Promise.all(later.splice(0));
  sentTo.length = 0;
  said.length = 0;
  if (!f) return;
  await nothingQueued();
  await f.platform.notification.deleteMany({ where: { tenantId: f.tenantId, kind: "mail.given_up" } });
});

afterAll(async () => {
  if (realTransport) setTransport(realTransport);
  setStorage(null);
  if (f) {
    const where = { where: { tenantId: f.tenantId } };
    await f.deleteInvoices(); // contracts, their signatures and PDFs too
    await f.platform.notification.deleteMany(where);
    await f.platform.emailOutbox.deleteMany(where);
    await f.platform.notificationPreference.deleteMany(where);
    await f.platform.credentialAsk.deleteMany(where);
    await f.platform.contact.deleteMany(where);
    await f.platform.credentialItem.updateMany({ ...where, data: { sealedAt: null } });
    await f.platform.credentialItem.deleteMany(where);
    await f.platform.client.deleteMany(where);
    await f.platform.tenantPreference.deleteMany(where);
    await f.platform.tenantKey.deleteMany(where);
  }
  resetTenantDekCache();
  await f?.cleanup();
}, 180_000);

describe("the person", () => {
  it("a colleague: at the address they sign in with now; not one who has left", async () => {
    const { userId, memberId } = f.seats.employee;
    await f.platform.user.update({ where: { id: userId }, data: { email: at("Employee-Now") } });
    const first = await mail(REPLY_ADDRESS_CHANGED_MAIL, {}, { memberId });
    expect(await drain()).toMatchObject({ sent: 1, skipped: 0 });
    expect(sentTo).toEqual([at("employee-now")]);
    // The row says where it went, not what it was made with.
    expect(await f.platform.emailOutbox.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ toEmail: at("employee-now") });

    await f.platform.member.update({ where: { id: memberId }, data: { status: "SUSPENDED" } });
    try {
      const second = await mail(REPLY_ADDRESS_CHANGED_MAIL, {}, { memberId });
      expect(await drain()).toMatchObject({ sent: 0, skipped: 1 });
      expect(await stand(first, second)).toEqual([WENT, GONE]);
    } finally {
      await f.platform.member.update({ where: { id: memberId }, data: { status: "ACTIVE" } });
    }
  });

  it("a client's: one who can sign in, at a client that is not archived", async () => {
    const signed = async (to: Person) => mail(CONTRACT_SIGNED_MAIL, { contractId: randomUUID() }, { to });
    const ids = [
      await signed(await person("in")),
      await signed(await person("invited", { portalStatus: "INVITED" })),
      await signed(await person("paused", { portalStatus: "SUSPENDED" })),
      await signed(await person("ended", { portalStatus: "REVOKED" })),
      await signed(await person("never", { portalStatus: "NO_ACCESS" })),
      await signed(await person("archived", { clientId: kept })),
      // Somebody who was deleted, as the ones after a restored backup would be.
      await signed({ id: randomUUID(), email: at("deleted") }),
    ];
    expect(await drain()).toMatchObject({ sent: 1, skipped: 6 });
    expect(await stand(...ids)).toEqual([WENT, AWAY, AWAY, GONE, GONE, GONE, GONE]);
    expect(sentTo).toEqual([at("in")]);
  });
});

describe("the workspace and its portal", () => {
  /** A client's person signed a contract; the workspace's reply address was changed. */
  const written = async (hoursAgo: number) => ({
    theirs: await mail(CONTRACT_SIGNED_MAIL, { contractId: randomUUID() }, { to: await person(`seen-${newId().slice(-6)}`), hoursAgo }),
    ours: await mail(REPLY_ADDRESS_CHANGED_MAIL, {}, { hoursAgo }),
  });
  const rowOf = (id: string) => f.platform.emailOutbox.findUniqueOrThrow({ where: { id } });
  const setTenant = (data: { status?: "ACTIVE" | "SUSPENDED" | "PAST_DUE"; entitlements?: object }) => f.platform.tenant.update({ where: { id: f.tenantId }, data });
  const running = () => setTenant({ status: "ACTIVE", entitlements: {} });
  const noPortal = { schemaVersion: 2, modules: { portal: false } };

  it.each([
    ["the portal closed", { entitlements: noPortal }],
    ["the workspace stopped", { status: "SUSPENDED" as const }],
  ])("%s: what was written to its clients waits, an hour at a time and as no try, and the team's own goes", async (_, state) => {
    // Three days all but an hour.
    const { theirs, ours } = await written(71);
    await setTenant(state);
    try {
      const from = Date.now();
      expect(await drain()).toEqual({ sent: 1, skipped: 0, suppressed: 0, failed: 0, dead: 0, held: 1, released: 0 });
      expect(await stand(ours)).toEqual([WENT]);
      const row = await rowOf(theirs);
      expect(row).toMatchObject({ status: "QUEUED", attempts: 0, lockedAt: null, lastError: NOT_SENT.closed });
      const minutes = (row.sendAfter.getTime() - from) / 60_000;
      expect(minutes).toBeGreaterThan(59.9);
      expect(minutes).toBeLessThan(61);
      expect(await drain()).toMatchObject({ sent: 0, held: 0 });
    } finally {
      await running();
    }
    await f.platform.emailOutbox.update({ where: { id: theirs }, data: { sendAfter: new Date() } });
    expect(await drain()).toMatchObject({ sent: 1, held: 0 });
    expect(await rowOf(theirs)).toMatchObject({ status: "SENT", attempts: 1 });
  });

  it("behind on a payment: all of it goes", async () => {
    const { theirs, ours } = await written(1);
    await setTenant({ status: "PAST_DUE" });
    try {
      await drain();
    } finally {
      await running();
    }
    expect(await stand(theirs, ours)).toEqual([WENT, WENT]);
  });

  it("closed for three days: it is given up, the owners are told, and it can be sent again once the portal is open", async () => {
    const { theirs } = await written(72.1);
    const again = () => sendGivenUpMailAgain(ctx(f.seats.owner), "all");
    await setTenant({ entitlements: noPortal });
    try {
      expect(await drain()).toMatchObject({ sent: 1, dead: 1, held: 0 });
      expect(await rowOf(theirs)).toMatchObject({ status: "DEAD", attempts: 0, lockedAt: null, lastError: `mailer: ${NOT_SENT.closed} for three days` });
      expect(await f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "mail.given_up" }, select: { receiverId: true } })).toEqual([
        { receiverId: f.seats.owner.memberId },
      ]);
      // Pressed while it is still closed, it stays where it is.
      expect(await again()).toEqual({ again: 0, gone: 0, over: 0, readdressed: 0, away: 1, blocked: 0 });
      expect(await rowOf(theirs)).toMatchObject({ status: "DEAD" });
    } finally {
      await running();
    }
    expect(await again()).toMatchObject({ again: 1, away: 0 });
    expect(await drain()).toMatchObject({ sent: 1 });
  });
});

describe('"Was this you?"', () => {
  const alarm = async (who: Person) => mail(DOOR_ALARM_CONTACT_MAIL, {}, { to: who });
  const textFor = (who: string) => said[sentTo.indexOf(at(who))];
  let agency: string;
  beforeAll(async () => {
    agency = (await f.platform.tenant.findUniqueOrThrow({ where: { id: f.tenantId } })).name;
  });
  /** The letter as it reaches them: from the agency, to them by name (slice 151). */
  const letter = (who: string, params: Record<string, string>) =>
    clientMail({ agency, locale: "en", person: who }, { to: at(who), ...renderClientEmail(DOOR_ALARM_CONTACT_MAIL, "en", agency, params) }).text;

  it("reaches a person whose access was paused meanwhile, and says so; not one who has none", async () => {
    const ids = [
      await alarm(await person("alarmed")),
      await alarm(await person("alarmed-paused", { portalStatus: "SUSPENDED" })),
      await alarm(await person("alarmed-ended", { portalStatus: "REVOKED" })),
      await alarm(await person("alarmed-invited", { portalStatus: "INVITED" })),
      // Paused, and given another address since, which nobody has proven to be theirs.
      await alarm(await person("alarmed-unproven", { portalStatus: "SUSPENDED", emailVerified: false })),
    ];
    expect(await drain()).toMatchObject({ sent: 2, skipped: 3 });
    expect(await stand(...ids)).toEqual([WENT, WENT, GONE, AWAY, AWAY]);
    expect(textFor("alarmed")).toBe(letter("alarmed", {}));
    expect(textFor("alarmed-paused")).toBe(letter("alarmed-paused", { paused: "1" }));
    expect(textFor("alarmed-paused")).toContain(`tell ${agency}. Your access is paused`);
    expect(textFor("alarmed")).not.toContain("paused");
  });

  it("waits for no portal: closing it to everybody is what an owner may have done about the same alarm", async () => {
    const ids = [await alarm(await person("closed-out")), await alarm(await person("closed-invited", { portalStatus: "INVITED" }))];
    await f.platform.tenant.update({ where: { id: f.tenantId }, data: { entitlements: { schemaVersion: 2, modules: { portal: false } } } });
    try {
      expect(await drain()).toMatchObject({ sent: 1, skipped: 1, held: 0 });
    } finally {
      await f.platform.tenant.update({ where: { id: f.tenantId }, data: { entitlements: {} } });
    }
    expect(await stand(...ids)).toEqual([WENT, AWAY]);
    expect(textFor("closed-out")).toBe(letter("closed-out", { paused: "1" }));
  });
});

describe("the reminder to log one's time", () => {
  it("goes while its member wants it, and in the week it was written in", async () => {
    const ctxEmployee = ctx(f.seats.employee);
    const reminder = (hoursAgo = 0) => mail(WEEKLY_REMINDER_KIND, {}, { memberId: f.seats.employee.memberId, hoursAgo });
    const became = async (id: string) => (await drain(), (await stand(id))[0]);

    // Nobody gets it who has not asked for it.
    expect(await became(await reminder())).toEqual(OVER);
    await updateOwnPreferences(ctxEmployee, { weeklyTimeReminder: true });
    expect(await became(await reminder())).toEqual(WENT);
    expect(await became(await reminder(8 * 24))).toEqual(OVER);
    await updateOwnPreferences(ctxEmployee, { emailLevel: "NONE" });
    expect(await became(await reminder())).toEqual(OVER);
    await updateOwnPreferences(ctxEmployee, { emailLevel: "PARTICIPATING" });
    expect(await became(await reminder())).toEqual(WENT);
    await updateOwnPreferences(ctxEmployee, { weeklyTimeReminder: false });
    expect(await became(await reminder())).toEqual(OVER);

    await updateOwnPreferences(ctxEmployee, { weeklyTimeReminder: true });
    try {
      await f.platform.tenant.update({ where: { id: f.tenantId }, data: { status: "SUSPENDED" } });
      expect(await became(await reminder())).toEqual(OVER);
    } finally {
      await f.platform.tenant.update({ where: { id: f.tenantId }, data: { status: "ACTIVE" } });
    }
  });
});

describe("a contract to sign", () => {
  async function contractFor(signer: Person): Promise<string> {
    const manager = ctx(f.seats.manager);
    const { id } = await startContract(manager, { clientId: acme, templateId: null, title: "A website", signerContactId: signer.id });
    const started = await readContract(manager, id);
    const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Scope: a website." }] }] };
    const written = await updateContractDraft(manager, id, { body }, started.updatedAt);
    await sendContract(manager, id, { seen: written.updatedAt.toISOString(), typedName: "Maja Manager" });
    await nothingQueued();
    return id;
  }

  it("goes while it waits for its signature, and not once it was taken back", async () => {
    const eva = await person("eva");
    const contractId = await contractFor(eva);
    const waiting = await mail(CONTRACT_SENT_MAIL, { contractId }, { to: eva });
    expect(await drain()).toMatchObject({ sent: 1 });
    await withdrawContract(ctx(f.seats.manager), contractId);
    const late = await mail(CONTRACT_SENT_MAIL, { contractId }, { to: eva });
    expect(await drain()).toMatchObject({ sent: 0, skipped: 1 });
    expect(await stand(waiting, late)).toEqual([WENT, OVER]);
    expect(sentTo).toEqual([eva.email]);
  });

  it("not once its signer has another address: it names the one they had, and has to be sent again itself", async () => {
    const mia = await person("mia");
    const contractId = await contractFor(mia);
    await changeContactAddress(ctx(f.seats.owner), mia.id, at("mia-now"));
    await Promise.all(later.splice(0));
    sentTo.length = 0;
    const whileInvited = await mail(CONTRACT_SENT_MAIL, { contractId }, { to: mia });
    expect(await drain()).toMatchObject({ sent: 0, skipped: 1 });
    // They accepted the invitation to the new one: what was signed for is still the old.
    await f.platform.contact.update({ where: { id: mia.id }, data: { portalStatus: "ACTIVE", emailVerified: true } });
    const afterwards = await mail(CONTRACT_SENT_MAIL, { contractId }, { to: mia });
    // What has happened is told all the same, where they read mail now.
    const signed = await mail(CONTRACT_SIGNED_MAIL, { contractId }, { to: mia });
    expect(await drain()).toMatchObject({ sent: 1, skipped: 1 });
    expect(await stand(whileInvited, afterwards, signed)).toEqual([READDRESSED, READDRESSED, WENT]);
    expect(sentTo).toEqual([at("mia-now")]);

    // Whoever presses "Send again" on such a mail hears that the contract is what has to go again.
    const givenUp = await mail(CONTRACT_SENT_MAIL, { contractId }, { to: mia, status: "DEAD" });
    expect(await sendGivenUpMailAgain(ctx(f.seats.owner), [givenUp])).toEqual({ again: 0, gone: 0, over: 0, readdressed: 1, away: 0, blocked: 0 });
    expect(await stand(givenUp)).toEqual([READDRESSED]);
    expect((await f.audits("email.sent_again")).at(-1)!.metadata).toEqual({ again: 0, gone: 0, over: 0, readdressed: 1 });
    // Taken back since: then that is what is said of it, whatever their address.
    await withdrawContract(ctx(f.seats.manager), contractId);
    const takenBack = await mail(CONTRACT_SENT_MAIL, { contractId }, { to: mia });
    await drain();
    expect(await stand(takenBack)).toEqual([OVER]);
  });
});

describe("asks for a login", () => {
  const askFor = async (who: Person, name: string): Promise<string> => {
    const made = await askForLogin(ctx(f.seats.owner), { clientId: acme, projectId: null, contactId: who.id, type: "LOGIN", name, note: null });
    await nothingQueued();
    return made.id;
  };
  const about = (askId: string, to: Person, hoursAgo: number, status?: "SENT" | "SKIPPED" | "DEAD") =>
    mail(LOGIN_ASK_MAIL, { askId }, { to, hoursAgo, status });

  it("of several to one person the newest; another's own beside it", async () => {
    const [ola, pia] = [await person("ola"), await person("pia")];
    const [hosting, domain, shop] = [await askFor(ola, "Hosting"), await askFor(ola, "Domain"), await askFor(pia, "Shop")];
    const piled = [await about(hosting, ola, 40), await about(domain, ola, 20), await about(shop, pia, 50)];
    expect(await drain()).toMatchObject({ sent: 2, skipped: 1 });
    expect(await stand(...piled)).toEqual([OVER, WENT, WENT]);
    expect([...sentTo].sort()).toEqual([ola.email, pia.email]);
  });

  it("the newest as long as any ask is open, whichever was cancelled; none once they are all closed", async () => {
    const ulf = await person("ulf");
    const [hosting, domain] = [await askFor(ulf, "Hosting"), await askFor(ulf, "Domain")];
    await cancelLoginAsk(ctx(f.seats.owner), domain);
    const first = [await about(hosting, ulf, 40), await about(domain, ulf, 20)];
    expect(await drain()).toMatchObject({ sent: 1, skipped: 1 });
    expect(await stand(...first)).toEqual([OVER, WENT]);
    await nothingQueued();
    await cancelLoginAsk(ctx(f.seats.owner), hosting);
    const second = [await about(hosting, ulf, 40), await about(domain, ulf, 20)];
    expect(await drain()).toMatchObject({ sent: 0, skipped: 2 });
    expect(await stand(...second)).toEqual([OVER, OVER]);
  });

  it("the ONE MAIL of half a day's asks goes although the ask it was written for was cancelled: the others count on it", async () => {
    const eli = await person("eli");
    const ask = (name: string) =>
      askForLogin(ctx(f.seats.owner), { clientId: acme, projectId: null, contactId: eli.id, type: "LOGIN", name, note: null });
    const [first, second] = [await ask("Hosting"), await ask("Domain")];
    expect([first.mail, second.mail]).toEqual(["sent", "recent"]);
    await cancelLoginAsk(ctx(f.seats.owner), first.id);
    expect(await drain()).toMatchObject({ sent: 1, skipped: 0 });
    expect(sentTo).toEqual([eli.email]);
  });

  it("a newer one that never went does not stand in the way of an older one", async () => {
    const isa = await person("isa");
    const hosting = await askFor(isa, "Hosting");
    await about(hosting, isa, 20, "SKIPPED");
    await about(hosting, isa, 10, "DEAD");
    const older = await about(hosting, isa, 40);
    expect(await drain()).toMatchObject({ sent: 1, skipped: 0 });
    expect(await stand(older)).toEqual([WENT]);
  });

  it("none once a newer one has gone, whatever became of that one's ask: its link shows every ask that is open", async () => {
    const tor = await person("tor");
    const [hosting, domain] = [await askFor(tor, "Hosting"), await askFor(tor, "Domain")];
    await cancelLoginAsk(ctx(f.seats.owner), domain);
    await about(domain, tor, 20, "SENT");
    const older = await about(hosting, tor, 40);
    expect(await drain()).toMatchObject({ sent: 0, skipped: 1 });
    // One that went before it was written says nothing about it.
    await nothingQueued();
    await about(domain, tor, 50, "SENT");
    const newer = await about(hosting, tor, 40);
    expect(await drain()).toMatchObject({ sent: 1, skipped: 0 });
    expect(await stand(newer)).toEqual([WENT]);
    expect(older).not.toBe(newer);
  });
});

describe("an ask to open sealed logins", () => {
  it("of the ask and its reminders the newest, while the client still waits; the client is told their news all the same", async () => {
    const kim = await person("kim");
    const owner = ctx(f.seats.owner);
    const { id: loginId } = await createCredential(owner, {
      clientId: acme,
      type: "LOGIN",
      name: "Hosting",
      username: "acme",
      url: "https://panel.example.test",
      secret: { password: `sealed-${run}` },
    });
    await sealLogin(owner, loginId);
    const asKim = { principal: { contactId: kim.id, tenantId: f.tenantId, clientId: acme, gates }, sessionId: randomUUID() };
    expect(await askToOpenSealedLogins(asKim, right, "Our developer left.")).toEqual({ ok: true });
    const { id: requestId } = await f.platform.sealedOpenRequest.findFirstOrThrow({ where: { tenantId: f.tenantId, clientId: acme }, select: { id: true } });
    await nothingQueued();

    const to = await f.platform.user.findUniqueOrThrow({ where: { id: f.seats.owner.userId }, select: { email: true } });
    const piled = () =>
      Promise.all([
        mail(SEALED_MEMBER_MAIL.asked, { requestId }, { hoursAgo: 72 }),
        mail(SEALED_MEMBER_MAIL.reminder, { requestId }, { hoursAgo: 48 }),
        mail(SEALED_MEMBER_MAIL.reminder, { requestId }, { hoursAgo: 24 }),
        // Written for a state it is not in: "the client has confirmed".
        mail(SEALED_MEMBER_MAIL.confirmed, { requestId }, { hoursAgo: 1 }),
        mail(SEALED_CONTACT_MAIL, { requestId }, { to: kim, hoursAgo: 72 }),
      ]);
    const waiting = await piled();
    expect(await drain()).toMatchObject({ sent: 2, skipped: 3 });
    expect(await stand(...waiting)).toEqual([OVER, OVER, WENT, OVER, WENT]);
    expect([...sentTo].sort()).toEqual([kim.email, to.email].sort());

    await nothingQueued();
    expect(await withdrawSealedAsk(asKim, requestId)).toEqual({ ok: true });
    await nothingQueued();
    const withdrawn = await piled();
    expect(await drain()).toMatchObject({ sent: 1, skipped: 4 });
    expect(await stand(...withdrawn)).toEqual([OVER, OVER, OVER, OVER, WENT]);
  });
});

describe("a question that fails", () => {
  it("is a try in vain like any other, and the next pass asks again", async () => {
    const liv = await person("liv");
    const ids = [
      await mail(REPLY_ADDRESS_CHANGED_MAIL, {}, {}),
      await mail(CONTRACT_SIGNED_MAIL, { contractId: randomUUID() }, { to: liv }),
    ];
    vi.mocked(mailsNow).mockRejectedValueOnce(new Error("no database for a moment"));
    expect(await drain()).toMatchObject({ sent: 0, skipped: 0, failed: 2, dead: 0 });
    // The error's name and never its words: they can hold what a query was asked with.
    expect(await stand(...ids)).toEqual(ids.map(() => ["FAILED", "mail check failed: Error"]));
    expect(sentTo).toEqual([]);
    await f.platform.emailOutbox.updateMany({ where: { id: { in: ids } }, data: { sendAfter: new Date() } });
    expect(await drain()).toMatchObject({ sent: 2, failed: 0 });
    expect((await stand(...ids)).map(([status]) => status)).toEqual(["SENT", "SENT"]);
  });

  it("nor is a row closed that another pass has by then, whatever was decided about it; the log says so", async () => {
    const nia = await person("nia");
    const ids = [await mail(REPLY_ADDRESS_CHANGED_MAIL, {}), await mail(CONTRACT_SIGNED_MAIL, { contractId: randomUUID() }, { to: nia })];
    await f.platform.emailSuppression.create({ data: { email: nia.email, reason: "HARD_BOUNCE", source: "dbtest" } });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(mailsNow).mockImplementationOnce(async () => {
      await f.platform.$executeRaw`UPDATE email_outbox SET locked_at = now() WHERE id = ANY(${ids}::text[])`;
      return new Map<string, MailNow>([
        [ids[0]!, { go: false, why: "gone" }],
        [ids[1]!, { go: true, to: nia.email, name: "nia", paused: false }],
      ]);
    });
    try {
      expect(await drain()).toMatchObject({ skipped: 0, failed: 1, suppressed: 1 });
      expect(log.mock.calls.flat()).toEqual([expect.stringContaining("a mail that is not to be sent could not be closed")]);
    } finally {
      log.mockRestore();
      await f.platform.emailSuppression.deleteMany({ where: { email: nia.email } });
    }
    expect(await stand(...ids)).toEqual([["SENDING", null], ["SENDING", null]]);
  });
});
