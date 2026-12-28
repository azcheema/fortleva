import type { TenantDb } from "@/db";
import { isUuid } from "@/db/context";
import { moduleOpenForWorkspace } from "@/entitlements/resolver";
import { contractsStillOut } from "@/modules/contracts/mail";
import { sealedMailsStillTrue, stillAskedForALogin } from "@/modules/vault";
import { readPreferences } from "@/preferences/service";

import { CONTRACT_SENT_MAIL } from "./contract-mail-keys";
import { DIGEST_SENDING_TENANT_STATUSES } from "./digest";
import { DOOR_ALARM_CONTACT_MAIL } from "./door-alarm-mail-keys";
import { LOGIN_ASK_MAIL } from "./login-ask-mail-key";
import { SEALED_MAIL_KEYS } from "./sealed-mail-keys";
import { isThisWeeks, selectOptIns, WEEKLY_REMINDER_KIND } from "./weekly-reminder";
import { usableZone } from "./zone";

/**
 * MAY THIS MAIL STILL GO, AND WHERE TO? (slice 146) Asked as a mail is about to
 * be sent (`src/jobs/outbox.ts`), and when somebody presses "Send again"
 * (`./given-up`).
 *
 * A mail service that is down for two days no longer loses a mail, it delays it,
 * and in two days a good deal happens. The person's access ends, or their
 * address changes. The contract is signed, or taken back. The logins that open
 * "48 hours after the confirmation" have opened, and the notice that let the
 * agency refuse is worth nothing. So three things are asked at that moment:
 *
 *   1. THE PERSON. A colleague is still active. A client's person can still sign
 *      in: their access stands, their client is kept, the workspace is running
 *      and its portal open. The mail goes to the address they have NOW, which
 *      for either of them is the address they sign in with.
 *   2. WHAT IT SAYS. Some mails are true only for a while, and each module
 *      answers for its own: the contract is still out for a signature, at an
 *      address its signer still has (`contractsStillOut`), the person is still
 *      asked for a login (`stillAskedForALogin`), the sealed logins are where the
 *      mail has them (`sealedMailsStillTrue`). The reminder to log one's time is
 *      still wanted, and it is still that week. Every other mail says that
 *      something has HAPPENED, and that stays true.
 *   3. A NEWER ONE. Asks and reminders that piled up all say the same: only the
 *      newest goes, and none of them once a newer one has gone.
 *
 * A colleague's WORK mail, the two summaries and a published report's mail have
 * rules of their own in the worker (`./work-mail`, `./digest`, `./report-mail`);
 * about those this answers for the person alone.
 *
 * A PORTAL THAT IS CLOSED TO EVERYBODY WILL OPEN AGAIN, and what was written to
 * its people meanwhile is news to them then: a contract sent for signature, which
 * nobody would send twice. So that is an answer of its own (`closed`), and the
 * worker lets such a mail wait.
 *
 * It decides, and changes nothing. In the caller's transaction and in SEQUENCE
 * (AGENTS.md), with the same few reads however many mails there are.
 */

export type QueuedMail = {
  readonly id: string;
  /** Its template key. */
  readonly kind: string;
  /** `MEMBER` or `CONTACT`. */
  readonly receiverType: string;
  readonly receiverId: string;
  readonly params: unknown;
  readonly createdAt: Date;
};

export type WhyNot =
  /** Its person has no access any more, or is no longer here. */
  | "gone"
  /** A client's person who cannot sign in just now: invited and not yet accepted, or paused. */
  | "away"
  /** Nobody at a client can sign in just now: the workspace has closed its portal, or has stopped. */
  | "closed"
  /** What it says is no longer so, or a newer mail has said it. */
  | "over"
  /** Its contract names an address the signer no longer has: nobody can sign that one, and it is sent again from its own page. */
  | "readdressed";

export type MailNow =
  | {
      readonly go: true;
      readonly to: string;
      /** A client's person, by the name on their record: what their mail calls them. Null for a colleague, whose mail does not. */
      readonly name: string | null;
      /** It goes to somebody whose access is paused, or everybody's with it (`TOLD_THOUGH_PAUSED`), and has to say so. */
      readonly paused: boolean;
    }
  | { readonly go: false; readonly why: WhyNot };

/** Why a mail left the queue unsent, or waits there for a closed portal to open: its row's `lastError`. */
export const NOT_SENT: Readonly<Record<WhyNot, string>> = {
  gone: "its receiver no longer has access",
  away: "its receiver could not sign in at the time",
  closed: "the client portal was closed",
  over: "no longer so, or said by a newer mail",
  readdressed: "its contract names an address the signer no longer has",
};

const SEALED: ReadonlySet<string> = new Set(SEALED_MAIL_KEYS);

/**
 * "Was this you?" reaches a paused person too. Pausing them, or closing the
 * portal, is what an owner who hears the same alarm does first, often before this
 * mail has left; and whoever has their password has it still when they are let in
 * again. Their portal says nothing of it.
 */
const TOLD_THOUGH_PAUSED: ReadonlySet<string> = new Set([DOOR_ALARM_CONTACT_MAIL]);

/** An id the writer put into the mail's params, or null. */
const idIn = (m: QueuedMail, key: string): string | null => {
  const v = typeof m.params === "object" && m.params !== null ? (m.params as Record<string, unknown>)[key] : undefined;
  return typeof v === "string" && isUuid(v) ? v : null;
};
const idsIn = (mails: readonly QueuedMail[], key: string): string[] => [...new Set(mails.flatMap((m) => idIn(m, key) ?? []))];
const receiversOf = (mails: readonly QueuedMail[]): string[] => [...new Set(mails.map((m) => m.receiverId))];

/** What several mails to one person may all be about; null for a mail that stands by itself. */
const topicOf = (m: QueuedMail): string | null => {
  // One mail stands for all the logins somebody is asked for: their portal lists them.
  if (m.kind === LOGIN_ASK_MAIL) return `${m.receiverId}:login-asks`;
  return SEALED.has(m.kind) ? `${m.receiverType}:${m.receiverId}:${idIn(m, "requestId")}` : null;
};

const isNewer = (a: QueuedMail, b: QueuedMail): boolean => {
  const later = a.createdAt.getTime() - b.createdAt.getTime();
  return later > 0 || (later === 0 && a.id > b.id);
};

/** Every mail's answer, by its own id. */
export async function mailsNow(tx: TenantDb, tenantId: string, mails: readonly QueuedMail[]): Promise<ReadonlyMap<string, MailNow>> {
  const people = await peopleNow(tx, tenantId, mails);

  // The mails about the same things, to the same people, that went meanwhile or are on their way.
  const topical = mails.filter((m) => topicOf(m) !== null);
  const others =
    topical.length === 0
      ? []
      : await tx.emailOutbox.findMany({
          where: {
            tenantId,
            id: { notIn: topical.map((m) => m.id) },
            kind: { in: [LOGIN_ASK_MAIL, ...SEALED_MAIL_KEYS] },
            receiverId: { in: receiversOf(topical) },
            createdAt: { gte: new Date(Math.min(...topical.map((m) => m.createdAt.getTime()))) },
            status: { in: ["QUEUED", "SENDING", "FAILED", "SENT"] },
          },
          select: { id: true, kind: true, receiverType: true, receiverId: true, params: true, createdAt: true },
        });
  const untrue = await noLongerTrue(tx, tenantId, [...mails, ...others]);
  /**
   * Of each topic, the newest mail that is still so, gone already or not. One that
   * no longer is stands in nobody's way: an older one is then no longer so either,
   * or says something else.
   */
  const newest = new Map<string, QueuedMail>();
  for (const m of [...topical, ...others]) {
    const topic = topicOf(m)!;
    if (untrue.has(m.id)) continue;
    const best = newest.get(topic);
    if (best === undefined || isNewer(m, best)) newest.set(topic, m);
  }
  const overtaken = (m: QueuedMail): boolean => {
    const best = newest.get(topicOf(m) ?? "");
    return best !== undefined && isNewer(best, m);
  };

  return new Map(
    mails.map((m): [string, MailNow] => {
      const person = people.get(`${m.receiverType}:${m.receiverId}`);
      if (person === undefined) return [m.id, { go: false, why: "gone" }];
      // Before whether they can sign in: what is no longer so waits for nobody.
      const why = untrue.get(m.id) ?? (overtaken(m) ? "over" : null);
      if (why !== null) return [m.id, { go: false, why }];
      const { to, name } = person;
      if (person.can === "sign in") return [m.id, { go: true, to, name, paused: false }];
      if (person.can !== "not yet" && TOLD_THOUGH_PAUSED.has(m.kind)) return [m.id, { go: true, to, name, paused: true }];
      return [m.id, { go: false, why: person.can === "once open" ? "closed" : "away" }];
    }),
  );
}

/** Somebody who may be written to: where, and whether they can sign in just now. */
type Person = { readonly to: string; readonly name: string | null; readonly can: "sign in" | "once open" | "once resumed" | "not yet" };

/** Who the mails' people are now; a person who is not in the answer is gone. */
async function peopleNow(tx: TenantDb, tenantId: string, mails: readonly QueuedMail[]): Promise<ReadonlyMap<string, Person>> {
  const idsOf = (type: string) => receiversOf(mails.filter((m) => m.receiverType === type));
  const members = await tx.member.findMany({
    where: { tenantId, status: "ACTIVE", id: { in: idsOf("MEMBER") } },
    select: { id: true, user: { select: { email: true } } },
  });
  const contacts = await tx.contact.findMany({
    where: {
      tenantId,
      id: { in: idsOf("CONTACT") },
      portalStatus: { in: ["ACTIVE", "INVITED", "SUSPENDED"] },
      invitedAt: { not: null },
      client: { archivedAt: null },
    },
    select: { id: true, name: true, email: true, emailVerified: true, portalStatus: true, tenant: { select: { status: true } } },
  });
  const [anybody] = contacts;
  const open =
    anybody !== undefined &&
    // The team's own mail goes on when their workspace is stopped, their clients' does not.
    (DIGEST_SENDING_TENANT_STATUSES as readonly string[]).includes(anybody.tenant.status) &&
    (await moduleOpenForWorkspace(tx, tenantId, "portal"));
  const canOf = (c: (typeof contacts)[number]): Person["can"] => {
    if (c.portalStatus === "ACTIVE") return open ? "sign in" : "once open";
    // Paused, and given another address since: nobody has proven that one, and
    // letting them in again invites them there.
    return c.portalStatus === "SUSPENDED" && c.emailVerified ? "once resumed" : "not yet";
  };
  const out = new Map<string, Person>();
  for (const m of members) if (m.user.email) out.set(`MEMBER:${m.id}`, { to: m.user.email.toLowerCase(), name: null, can: "sign in" });
  for (const c of contacts) out.set(`CONTACT:${c.id}`, { to: c.email.toLowerCase(), name: c.name, can: canOf(c) });
  return out;
}

/** The mails that say something which is no longer so, and why. */
async function noLongerTrue(tx: TenantDb, tenantId: string, mails: readonly QueuedMail[]): Promise<ReadonlyMap<string, WhyNot>> {
  const of = (is: (kind: string) => boolean) => mails.filter((m) => is(m.kind));
  const contracts = of((kind) => kind === CONTRACT_SENT_MAIL);
  const asks = of((kind) => kind === LOGIN_ASK_MAIL);
  const sealed = of((kind) => SEALED.has(kind));
  const reminders = of((kind) => kind === WEEKLY_REMINDER_KIND);
  const stillOut = await contractsStillOut(tx, tenantId, idsIn(contracts, "contractId"));
  // The PERSON, not the one ask it was written for: only the first of half a
  // day's asks is mailed (`ASK_MAIL_EVERY_HOURS`, the vault's), and the others
  // depend on that mail when the first is answered or cancelled.
  const asked = await stillAskedForALogin(tx, tenantId, receiversOf(asks));
  const current = await sealedMailsStillTrue(
    tx,
    tenantId,
    sealed.map((m) => ({ id: m.id, kind: m.kind, requestId: idIn(m, "requestId") })),
  );
  const wanted = await remindersStillWanted(tx, tenantId, reminders);
  const why = new Map<string, WhyNot>();
  for (const m of contracts) {
    const is = stillOut.get(idIn(m, "contractId") ?? "");
    if (is !== "waits") why.set(m.id, is ?? "over");
  }
  for (const m of asks) if (!asked.has(m.receiverId)) why.set(m.id, "over");
  for (const m of sealed) if (!current.has(m.id)) why.set(m.id, "over");
  for (const m of reminders) if (!wanted.has(m.id)) why.set(m.id, "over");
  return why;
}

/** Of these reminders to log one's time, the ones their member still wants, in the week they were written in. */
async function remindersStillWanted(tx: TenantDb, tenantId: string, mails: readonly QueuedMail[]): Promise<ReadonlySet<string>> {
  if (mails.length === 0) return new Set();
  const ids = receiversOf(mails);
  const members = await tx.member.findMany({
    where: { tenantId, id: { in: ids }, tenant: { status: { in: [...DIGEST_SENDING_TENANT_STATUSES] } } },
    select: { id: true, timezone: true },
  });
  const preferences = await tx.notificationPreference.findMany({
    where: { tenantId, receiverType: "MEMBER", receiverId: { in: ids } },
    select: { tenantId: true, receiverId: true, perKind: true, emailLevel: true, timezone: true },
  });
  const workspace = await readPreferences(tx, tenantId);
  const wanting = new Set(selectOptIns(preferences).map((o) => o.memberId));
  const now = new Date();
  return new Set(
    mails
      .filter((m) => {
        const member = members.find((one) => one.id === m.receiverId);
        if (member === undefined || !wanting.has(member.id)) return false;
        const own = preferences.find((p) => p.receiverId === member.id)?.timezone;
        return isThisWeeks(m.createdAt, now, usableZone(own, member.timezone, workspace.timezone));
      })
      .map((m) => m.id),
  );
}
