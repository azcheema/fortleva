import { record } from "@/audit/record";
import { withTenant, type TenantDb } from "@/db";
import { MAIL_PREF_KEYS } from "@/preferences/config";

import { readClientMailToken } from "./client-mail-token";
import type { ClientMail } from "./client-mails";

/**
 * A CLIENT PERSON STOPS — OR STARTS AGAIN — THE MAILS THEY GET (Phase 5
 * slice 101; founder decision C69; RFC 8058): their Monday summary, and since
 * slice 152 the mail of the same day (C119 (c): "each person can turn it off").
 *
 * THREE DOORS, one service: the mail's `List-Unsubscribe` header, which a
 * mailbox provider POSTs to with no person in front of it
 * (`/api/client-summary/unsubscribe/<token>`), the link in the mail's
 * body, whose page asks first (`/portal/unsubscribe/<token>`), and the same page
 * inside the portal (`/portal/emails`). All carry the stateless token
 * (`client-mail-token.ts`), and the workspace and the person come from it alone:
 * the first two have no session. Everything runs under that workspace's SYSTEM
 * principal — the reply-address confirmation's shape.
 *
 * THE SETTING is the person's own `NotificationPreference` row (`receiverType
 * CONTACT`): `digestCadence = NONE` means no summary, `emailLevel = NONE` no mail
 * of the same day; no row, or any other value, means it goes. No column, no
 * migration.
 *
 * IDEMPOTENT, by the RFC's demand and the plan's non-negotiable test: a
 * second stop changes nothing and records nothing. Serialised per person by
 * an advisory lock, so a provider's POST and the person's own press at once
 * cannot both create the row and fail one on the unique key.
 *
 * NOBODY AT THE AGENCY CAN START ONE AGAIN for a person who stopped it — no
 * member surface writes this row, by design (C69): an unsubscribe the sender
 * can quietly undo is not one. And so STARTING needs more than the link
 * (slice 101's design review): the mail carries the agency's reply
 * address (C68 (c)), so a person who replies "please stop these" quotes
 * their link into a mailbox the agency reads. Stopping stays one click —
 * whoever holds the link can only ever stop mail to its owner — but starting
 * again asks that the presser be signed in to the portal AS that person. The
 * workspace's own switches (`mail.clientSummary`, `mail.clientNews`) can only
 * stop everyone's.
 */

export type ClientMailChoice = {
  /** Which of the two this person has not said no to. */
  readonly wants: Readonly<Record<ClientMail, boolean>>;
  /** Which of the two their agency sends at all. */
  readonly sent: Readonly<Record<ClientMail, boolean>>;
};

/** Which door a change came through — the audit row's only metadata. */
export type ClientMailDoor = "one_click" | "page";

type Setting = { readonly digestCadence: string; readonly emailLevel: string } | null;

const wantsOf = (row: Setting): ClientMailChoice["wants"] => ({
  news: row?.emailLevel !== "NONE",
  summary: row?.digestCadence !== "NONE",
});

/** The person the token names, if they still exist in that workspace. */
async function personOf(tx: TenantDb, tenantId: string, contactId: string): Promise<boolean> {
  // ANY status: a paused or removed person may still want their mail to
  // stop (none reaches them meanwhile, but the page must not say
  // their link is broken). Only a deleted one is gone.
  const found = await tx.contact.findFirst({ where: { tenantId, id: contactId }, select: { id: true } });
  return found !== null;
}

const settingOf = (tx: TenantDb, tenantId: string, contactId: string): Promise<Setting> =>
  tx.notificationPreference.findFirst({
    where: { tenantId, receiverType: "CONTACT", receiverId: contactId },
    select: { digestCadence: true, emailLevel: true },
  });

/**
 * The page's read: is this link good, and what does its person get? Null for every
 * bad token and for a person who no longer exists — one answer for all.
 * Writes nothing (a mail scanner opens every link).
 */
export async function readClientMailChoice(token: unknown): Promise<ClientMailChoice | null> {
  const who = readClientMailToken(token);
  if (!who) return null;
  return withTenant(who.tenantId, { type: "system" }, async (tx) => {
    if (!(await personOf(tx, who.tenantId, who.contactId))) return null;
    const wants = wantsOf(await settingOf(tx, who.tenantId, who.contactId));
    // Each is sent unless its switch says `false`, as `materializePreferences` reads them.
    const off = new Set(
      (
        await tx.tenantPreference.findMany({
          where: { tenantId: who.tenantId, key: { in: [MAIL_PREF_KEYS.clientNews, MAIL_PREF_KEYS.clientSummary] } },
          select: { key: true, value: true },
        })
      ).flatMap((p) => (p.value === false ? [p.key] : [])),
    );
    return { wants, sent: { news: !off.has(MAIL_PREF_KEYS.clientNews), summary: !off.has(MAIL_PREF_KEYS.clientSummary) } };
  });
}

/** What a stop and a start write; a start puts back the column's own default for them. */
const WRITES = {
  news: { off: { emailLevel: "NONE" }, on: { emailLevel: "PARTICIPATING" } },
  summary: { off: { digestCadence: "NONE" }, on: { digestCadence: "WEEKLY" } },
} as const;
const RECORDED = {
  news: { off: "contact.news_stopped", on: "contact.news_started" },
  summary: { off: "contact.summary_stopped", on: "contact.summary_started" },
} as const;

/**
 * Stop (`on = false`) or start again (`on = true`) one of the mails of the person
 * the token names. "dead" for every bad token and a person who no longer
 * exists; "signIn" for a start by anybody not signed in to the portal as that
 * person (`signedInAs`: the portal session's contact id, or null — the caller
 * reads it from the session, never from a form); "done" otherwise —
 * including when it already was so, which writes and records nothing.
 */
export async function setClientMail(
  token: unknown,
  mail: ClientMail,
  on: boolean,
  door: ClientMailDoor,
  signedInAs: string | null = null,
): Promise<"done" | "dead" | "signIn"> {
  const who = readClientMailToken(token);
  if (!who) return "dead";
  const { tenantId, contactId } = who;
  if (on && signedInAs !== contactId) return "signIn";
  return withTenant(tenantId, { type: "system" }, async (tx) => {
    if (!(await personOf(tx, tenantId, contactId))) return "dead" as const;
    // `$executeRaw`: the lock returns `void`, which `$queryRaw` cannot read.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`client_mail:${tenantId}:${contactId}`}))`;
    const setting = await settingOf(tx, tenantId, contactId);
    if (wantsOf(setting)[mail] === on) return "done" as const;
    const which = on ? "on" : "off";
    if (setting === null) {
      await tx.notificationPreference.create({
        data: { tenantId, receiverType: "CONTACT", receiverId: contactId, ...WRITES[mail][which] },
        select: { id: true },
      });
    } else {
      await tx.notificationPreference.updateMany({
        where: { tenantId, receiverType: "CONTACT", receiverId: contactId },
        data: WRITES[mail][which],
      });
    }
    await record(tx, {
      action: RECORDED[mail][which],
      targetType: "Contact",
      targetId: contactId,
      // A start is the person's own act, proven by their portal session —
      // said, so the log does not read it like a stop by whoever held the
      // link (the security review's nit). The actor stays SYSTEM: naming a
      // contact as actor is the brokers' seam, and this is not one.
      metadata: on ? { via: door, signedInAsThePerson: true } : { via: door },
    });
    return "done" as const;
  });
}
