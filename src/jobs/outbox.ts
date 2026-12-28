import { appUrl } from "@/config";
import { withPlatform, withTenant } from "@/db";
import type { Prisma } from "@/generated/prisma/client";
import { errorTag } from "@/lib/error-tag";
import { todayIn } from "@/lib/due-date";
import { isMailRefusal, isRecipientRefusal, isUnanswered, send, type SendOutcome } from "@/mailer";
import { sendToClient, type FromAgency } from "@/mailer/client-mail";
import { isEmailLevel, isNotificationKind, NOTIFICATION_KINDS } from "@/notify/catalog";
import { CONTACT_DIGEST_MAIL, renderContactDigest } from "@/notify/client-digest";
import { clientMailToken } from "@/notify/client-mail-token";
import { CLIENT_NEWS_MAIL, CLIENT_NEWS_TOLD, isNewsHour, NEWS_LASTS_MS, nextNewsHour, renderClientNews, summaryStillComes } from "@/notify/client-news";
import { isClientTemplate, renderClientEmail } from "@/notify/client-templates";
import { isUuid } from "@/db/context";
import { portalReportMonth } from "@/documents/portal";
import { renderReportMail, REPORT_MAIL_NOT_VISIBLE, REPORT_MAIL_UNWANTED, REPORT_PUBLISHED_MAIL } from "@/notify/report-mail";
import { synthesiseContactPrincipal } from "@/portal";
import { countClientNews } from "@/portal/day-news";
import { countClientSummary } from "@/portal/weekly-summary";
import { isTellable, tellOwnersMailGivenUp } from "@/notify/given-up";
import { mailsNow, NOT_SENT, type MailNow } from "@/notify/late-mail";
import {
  DIGEST_CATCH_UP_HOURS,
  DIGEST_DROPPED_LATE,
  DIGEST_DROPPED_UNWANTED,
  DIGEST_SEND_GRACE_HOURS,
  DIGEST_SENDING_TENANT_STATUSES,
  isOnItsWay,
  MEMBER_DIGEST_MAIL,
  summaryThatTold,
} from "@/notify/digest";
import { quietHoursOf } from "@/notify/quiet-hours";
import { MAIL_WITHOUT_REPLY_TO, resolveReplyAddress } from "@/notify/reply-address-resolve";
import { isEmailTemplate, renderEmail, type EmailTemplateKey } from "@/notify/templates";
import { isSeen, isWorkMail, reminderOvertaken, workMailVerdict, type WorkMailReceiver } from "@/notify/work-mail";
import { usableZone } from "@/notify/zone";
import { MAIL_PREF_KEYS, PREF_KEYS, workspaceTimezoneOf } from "@/preferences/config";

/**
 * The outbox drain (ARC-21; §6.18): claims due rows with FOR UPDATE SKIP
 * LOCKED under the platform system principal, resolves each one INSIDE
 * the claim transaction (a work email no longer wanted, or seen while its
 * receiver's quiet hours or a failed try held it → SKIPPED, one inside
 * their quiet hours now → back to the queue until they end (slice 105,
 * `src/notify/work-mail.ts`), debounce cancelled → SKIPPED, suppressed
 * address → SUPPRESSED, template rendered), then asks of every other mail
 * for whom it is NOW and whether it is still true (slice 146,
 * `src/notify/late-mail.ts`; one whose clients' portal is closed goes back to the
 * queue for an hour), then sends each
 * remaining message OUTSIDE any database transaction and finalises it in
 * its own short transaction. What fails is tried again for three days, and
 * only then given up, which the workspace's owners are told (`TRIES`; slice
 * 146). Invoked by Vercel Cron (slice 122,
 * `vercel.json`): every five minutes through `/api/jobs/outbox` and every
 * hour through `/api/jobs/run`, whose POST is also the manual kick. (No
 * `after()` kick was ever built, whatever older notes say.) Safe to run
 * concurrently — the claim is the lock.
 *
 * Delivery is AT-LEAST-ONCE: enqueue is exactly-once (the idempotency
 * key), but a send that succeeded just before its finalise failed is
 * re-sent when the lease is reclaimed. Two things the review found and
 * this shape fixes: a claimed row whose delivery threw stayed SENDING
 * forever (nothing reclaimed a stale lease and one throw aborted the whole
 * loop), and the external send ran inside a 5 s database transaction.
 * withPlatform writes the platform audit event for the claim and for each
 * finalise (TENANCY §12).
 */

/**
 * HOW OFTEN A MAIL IS TRIED before it is given up, for good and out loud
 * (`tellOwnersMailGivenUp`).
 *
 * One that is REFUSED FOR ITS ADDRESS (`isRecipientRefusal`) will be refused
 * tomorrow too: eight tries, about two hours. Everything else that fails is
 * the mail service, the network, our database or our own code, and none of it
 * is the mail's fault. Eight tries for that as well meant that an evening
 * without the mail service lost every mail of that evening, a contract's among
 * them, with nobody told. So it is tried for THREE DAYS: after 1, 2, 4, 8, 16
 * and 32 minutes, then every hour (`waitMinutes`).
 *
 * One that was sent and NEVER ANSWERED (`isUnanswered`) may have arrived, and
 * then each further try is one more of the same mail. Such a try counts for ten:
 * the next comes an hour later, and the eighth is the last.
 */
const TRIES = { refused: 8, failed: 78 } as const;
const UNANSWERED_COUNTS_FOR = 10;
/** How long until the next try, after so many in vain. */
const waitMinutes = (tried: number): number => Math.min(2 ** (tried - 1), 60);
/** A SENDING row older than this was abandoned mid-flight (crash, timeout) and is claimed again. */
const LEASE_MINUTES = 10;
/** Due for this long and only now claimed: no worker came by. */
const LATE_AFTER_MS = 60 * 60_000;
/**
 * How long after its claim one drain may go on (slice 103, the design
 * review's low): with a real transport each send can take seconds (SES's
 * timeouts, one more try), and a drain still sending when its rows' lease
 * ran out would race the next drain's reclaim of them — the same mail twice.
 * Two minutes short of the lease; past it the rows not attempted go back to
 * the queue (`releaseUnattempted`), re-checked by the next drain.
 *
 * HALF OF IT AT MOST GOES INTO ASKING: whether each mail is still for its person,
 * and still true (slice 146), whether a published report is still theirs to see
 * (slice 115), and counting the clients' summaries (slice 101) and mails of the day
 * (slice 152). A kick whose whole minute went into the questions handed its batch
 * back unsent, and the next began with the same ones: no mail left any workspace.
 */
const SEND_BUDGET_MS = (LEASE_MINUTES - 2) * 60_000;
/** Failed sends in a row that say the transport is down: the pass ends, and the rest of it has failed too (`failUntried`). One that was answered with a no does not count (`isMailRefusal`). */
const MAX_FAILURES_IN_A_ROW = 3;
const NOT_TRIED = new Error("mailer: not tried, the three before it had failed");
/**
 * A mail to a client's person whose portal is CLOSED TO EVERYBODY just now waits
 * for it to open: asked again every hour, for as long as any mail is tried. It
 * counts as no try, for the mail service has nothing to do with it. Left out
 * instead, a contract sent on the evening the portal was closed would never be
 * heard of, for nothing sends its mail twice.
 */
const PORTAL_ASKED_EVERY_MS = 60 * 60_000;
const PORTAL_WAITED_FOR_MS = 3 * 24 * 60 * 60_000;
const PORTAL_CLOSED = new Error(`mailer: ${NOT_SENT.closed} for three days`);
/** A client's mail of the day waits for Monday's summary to go, or to be dropped (`summaryIsLate`): asked this often. */
const SUMMARY_ASKED_EVERY_MS = 10 * 60_000;
const NOT_CLOSED = new Error("mailer: a mail that is not to be sent could not be closed");
/**
 * No claim with less than this left before the caller's `sendUntil` (the
 * fix-pass review's low): a batch claimed a moment before the deadline would
 * be leased for ten minutes and sent by nobody.
 */
const CLAIM_MARGIN_MS = 15_000;

type ClaimedRow = {
  id: string;
  tenant_id: string;
  receiver_type: string;
  receiver_id: string;
  kind: string;
  locale: string;
  to_email: string;
  params: Record<string, unknown> | null;
  notification_ids: string[];
  attempts: number;
  created_at: Date;
  send_after: Date;
  /** Held by the receiver's quiet hours at least once (slice 105). */
  quiet_held: boolean;
  /**
   * The claim's own lease stamp, AS POSTGRES WROTE IT (`locked_at::text`) —
   * the same `now()` for every row of one claim. Text, never a JS `Date`: a
   * `Date` keeps milliseconds and the column microseconds, so a `Date` read
   * back would match no row.
   */
  lease: string;
};

/** Judged by rules of their own, below; every other mail that is not a colleague's work mail is asked of `mailsNow`. */
type OwnRules = typeof MEMBER_DIGEST_MAIL | CountedForAClient | typeof REPORT_PUBLISHED_MAIL;
const hasOwnRules = (kind: EmailTemplateKey): kind is OwnRules =>
  kind === MEMBER_DIGEST_MAIL || isCountedForAClient(kind) || kind === REPORT_PUBLISHED_MAIL;

/** The two mails that say how many things there are in a client person's portal: Monday's, and the one of the same day. */
type CountedForAClient = typeof CONTACT_DIGEST_MAIL | typeof CLIENT_NEWS_MAIL;
const isCountedForAClient = (kind: string): kind is CountedForAClient => kind === CONTACT_DIGEST_MAIL || kind === CLIENT_NEWS_MAIL;
/** The switch each of them has in the workspace's preferences. */
const SWITCH_OF: Readonly<Record<CountedForAClient, string>> = {
  [CONTACT_DIGEST_MAIL]: MAIL_PREF_KEYS.clientSummary,
  [CLIENT_NEWS_MAIL]: MAIL_PREF_KEYS.clientNews,
};

/** A mail to be asked about before it goes (`mailsNow`); the claim has seen that its kind is a template. */
type AskedRow = ClaimedRow & { kind: Exclude<EmailTemplateKey, OwnRules> };

type Outcome = "sent" | "skipped" | "suppressed" | "failed" | "dead" | "held";
type Prepared = {
  row: ClaimedRow;
  subject: string;
  text: string;
  /** A client's person is written to by the agency (slice 151); null for a colleague, who is by Fortleva. */
  from: FromAgency | null;
  /** RFC 8058's one-click address — the two mails a client's person can stop only (slices 101 and 152). */
  listUnsubscribe?: string;
};

/**
 * A client person's mail that passed every check inside the claim and is
 * asked AGAIN, as the person, after it — outside the claim, because each
 * portal projection opens its own transaction:
 *   - `summary` (slice 101): their weekly summary, counted again; `since` /
 *     `until` are the window its new lines count, set by the job;
 *   - `news` (slice 152): their mail of the same day, counted for the first
 *     time, in its window;
 *   - `report` (slice 115, C91 (c)): a report published to them — is it
 *     still theirs to see, and which month is it (`portalReportMonth`)?
 */
type Recount = {
  row: ClaimedRow;
  contact: { id: string; tenantId: string; clientId: string };
  /** By the name on their record. */
  person: string;
} & ({ type: "summary" | "news"; since: Date; until: Date } | { type: "report"; documentId: string });

const SYSTEM = { type: "system", job: "outbox" } as const;

/** What a mail needs to know of the workspace it belongs to. */
type Workspace = {
  /** What it calls itself: whom its clients' mail is from. Null when it could not be read, and then none of theirs goes. */
  readonly name: string | null;
  /** WHERE A REPLY GOES (slice 100, C68 (c), (f)). */
  readonly replyTo: string | undefined;
};

/**
 * Under its OWN system principal, outside the claim (whose rows are leased). One
 * that cannot be read is logged by name and code, and its team's mail goes without
 * a reply address: a reply that bounces is a smaller failure than a notice that
 * never leaves.
 */
async function readWorkspace(tenantId: string): Promise<Workspace> {
  try {
    return await withTenant(tenantId, { type: "system" }, async (tx) => {
      const { name } = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
      return { name, replyTo: (await resolveReplyAddress(tx, tenantId)) ?? undefined };
    });
  } catch (e) {
    console.error(`outbox: tenant ${tenantId}: its name and reply address could not be read: ${errorTag(e)}`);
    return { name: null, replyTo: undefined };
  }
}

/**
 * A mail held back since it was made, by its receiver's quiet hours, by a try that
 * failed or by a worker that did not come: what a work mail points at may have
 * been seen in the inbox meanwhile, or overtaken (`workMailVerdict`).
 */
const wasDelayed = (row: ClaimedRow, now: Date): boolean =>
  row.quiet_held || row.attempts > 0 || now.getTime() - row.send_after.getTime() > LATE_AFTER_MS;

export async function drainOutbox(
  limit = 50,
  opts?: {
    /**
     * Drain ONE tenant's rows only. For a dbtest, which must never claim —
     * and "send" — another tenant's mail on the shared database (AGENTS.md:
     * no writes outside your own throwaway tenant; slice 100's design
     * review). Production drains every tenant.
     */
    readonly tenantId?: string;
    /**
     * No send STARTS after this moment (epoch ms) — the caller's own clock
     * (slice 103, the code review's medium): `POST /api/jobs/run` runs every
     * other job after the drain, inside one function's lifetime, and a slow
     * SES must not spend it all. Rows left unsent go back to the queue
     * (`releaseUnattempted`). `SEND_BUDGET_MS` from the claim bounds it either
     * way.
     */
    readonly sendUntil?: number;
  },
): Promise<{ sent: number; skipped: number; suppressed: number; failed: number; dead: number; held: number; released: number }> {
  // `held`: claimed inside its receiver's quiet hours and put back until they
  // end (slice 105), or while the clients' portal is closed (slice 146).
  // `released`: put back untried because the time was up, and due at once. Both were
  // claimed, so whoever drains counts them towards a full batch.
  const out = { sent: 0, skipped: 0, suppressed: 0, failed: 0, dead: 0, held: 0, released: 0 };
  const only = opts?.tenantId;
  const release = async (rows: readonly ClaimedRow[]): Promise<void> => {
    out.released += rows.length;
    await releaseUnattempted(rows, only);
  };
  // What failed in this pass, and whose mail was given up: one line in the log
  // at its end, and one notice to each workspace's owners.
  const reasons = new Set<string>();
  const givenUp = new Set<string>();
  const noteFailure = (row: ClaimedRow, e: unknown, outcome: Outcome): void => {
    out[outcome] += 1;
    if (outcome !== "failed" && outcome !== "dead") return;
    reasons.add(reasonOf(e));
    if (outcome === "dead" && isTellable(row.kind)) givenUp.add(row.tenant_id);
  };
  /** Not to be sent: closed, with the reason. */
  const skip = async (row: ClaimedRow, why: string | null): Promise<void> =>
    noteFailure(row, NOT_CLOSED, await finaliseUnsent(row, { status: "SKIPPED", lockedAt: null, lastError: why }, "skipped", only));
  /** Its clients' portal is closed: back for an hour, or given up like a mail nobody would take. */
  const waitForThePortal = async (row: ClaimedRow): Promise<void> => {
    const longEnough = Date.now() - row.created_at.getTime() > PORTAL_WAITED_FOR_MS;
    const data = longEnough
      ? { status: "DEAD" as const, lockedAt: null, lastError: PORTAL_CLOSED.message }
      : { status: "QUEUED" as const, lockedAt: null, lastError: NOT_SENT.closed, sendAfter: new Date(Date.now() + PORTAL_ASKED_EVERY_MS) };
    noteFailure(row, longEnough ? PORTAL_CLOSED : NOT_CLOSED, await finaliseUnsent(row, data, longEnough ? "dead" : "held", only));
  };
  // Each workspace once, however many of its mails there are.
  const workspaces = new Map<string, Promise<Workspace>>();
  const workspaceOf = (tenantId: string): Promise<Workspace> => {
    const known = workspaces.get(tenantId) ?? readWorkspace(tenantId);
    workspaces.set(tenantId, known);
    return known;
  };
  /** Whom a client's mail is from, and to whom; a workspace nobody could read the name of is a try in vain. */
  const fromTheAgency = async (row: ClaimedRow, person: string | null): Promise<FromAgency> => {
    const { name } = await workspaceOf(row.tenant_id);
    if (name === null) throw new Error("mailer: the workspace's name could not be read");
    return { agency: name, locale: row.locale, person };
  };
  // The lease starts at the claim (`locked_at = now()` in it); every budget
  // below is measured from just before it, so it can only err early.
  const claimStarted = Date.now();
  if (opts?.sendUntil !== undefined && opts.sendUntil - claimStarted < CLAIM_MARGIN_MS) return out;

  const { toSend: claimedToSend, toAsk, recount } = await withPlatform(
    SYSTEM,
    only ? `claim one tenant's due email_outbox rows (FOR UPDATE SKIP LOCKED)` : "claim due email_outbox rows (FOR UPDATE SKIP LOCKED) and resolve them",
    async (tx) => {
      // OLDEST FIRST, FOR REAL (slice 103, the narrow re-check's medium): an
      // `UPDATE … RETURNING` keeps no order — the subquery's `ORDER BY` picks
      // WHICH rows, not the order they come back in (a hash join returns them
      // by id) — so the claim is wrapped and sorted. Sends then go oldest
      // first, and a pass that stops early hands back the newest.
      const claimed = only
        ? await tx.$queryRaw<ClaimedRow[]>`
      WITH claimed AS (
        UPDATE email_outbox SET status = 'SENDING', locked_at = now(), updated_at = now()
        WHERE id IN (
          SELECT id FROM email_outbox
          WHERE tenant_id = ${only}
            AND ((status IN ('QUEUED', 'FAILED') AND send_after <= now())
             OR (status = 'SENDING' AND locked_at < now() - make_interval(mins => ${LEASE_MINUTES})))
          ORDER BY send_after
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, tenant_id, receiver_type, receiver_id, kind, locale, to_email, params, notification_ids, attempts, created_at, send_after, quiet_held, locked_at::text AS lease
      )
      SELECT * FROM claimed ORDER BY send_after, id`
        : await tx.$queryRaw<ClaimedRow[]>`
      WITH claimed AS (
        UPDATE email_outbox SET status = 'SENDING', locked_at = now(), updated_at = now()
        WHERE id IN (
          SELECT id FROM email_outbox
          WHERE (status IN ('QUEUED', 'FAILED') AND send_after <= now())
             OR (status = 'SENDING' AND locked_at < now() - make_interval(mins => ${LEASE_MINUTES}))
          ORDER BY send_after
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, tenant_id, receiver_type, receiver_id, kind, locale, to_email, params, notification_ids, attempts, created_at, send_after, quiet_held, locked_at::text AS lease
      )
      SELECT * FROM claimed ORDER BY send_after, id`;
      const toSend: Prepared[] = [];
      const toAsk: AskedRow[] = [];
      const recount: Recount[] = [];
      // The summaries' receivers, read ONCE for the whole claim rather than
      // per row (the fix-pass review: two reads per summary inside a leased
      // transaction add up over a slow link). Keyed by tenant and member.
      const digestRows = claimed.filter((r) => r.kind === MEMBER_DIGEST_MAIL);
      const standing = new Map<string, { status: string; tenantStatus: string }>();
      const summaryPrefs = new Map<string, { emailLevel: string; digestCadence: string }>();
      if (digestRows.length > 0) {
        const ids = [...new Set(digestRows.map((r) => r.receiver_id))];
        for (const m of await tx.member.findMany({
          where: { id: { in: ids } },
          select: { id: true, tenantId: true, status: true, tenant: { select: { status: true } } },
        })) {
          standing.set(`${m.tenantId}:${m.id}`, { status: m.status, tenantStatus: m.tenant.status });
        }
        for (const p of await tx.notificationPreference.findMany({
          where: { receiverType: "MEMBER", receiverId: { in: ids } },
          select: { tenantId: true, receiverId: true, emailLevel: true, digestCadence: true },
        })) {
          summaryPrefs.set(`${p.tenantId}:${p.receiverId}`, { emailLevel: p.emailLevel, digestCadence: p.digestCadence });
        }
      }
      // The receivers of the clients' summaries (slice 101) and mails of the day
      // (slice 152), read once per claim like the team's: each person's standing,
      // their own stop, and their workspace's switch — any of which may have
      // changed since the job.
      // A published report's mail (slice 115) reads the same standing: the
      // person active, invited, at a client not archived, at the address it
      // was made for, the workspace sending.
      const contactRows = claimed.filter((r) => isCountedForAClient(r.kind));
      const reportRows = claimed.filter((r) => r.kind === REPORT_PUBLISHED_MAIL);
      const contactStanding = new Map<
        string,
        { name: string; status: string; invited: boolean; tenantStatus: string; clientId: string; email: string; clientArchived: boolean }
      >();
      /** `<kind>:<tenant>:<contact>`: the person has stopped it. */
      const contactStopped = new Set<string>();
      /** `<preference>:<tenant>`: the workspace has. */
      const switchedOff = new Set<string>();
      const standingRows = [...contactRows, ...reportRows];
      if (standingRows.length > 0) {
        const ids = [...new Set(standingRows.map((r) => r.receiver_id))];
        for (const c of await tx.contact.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            tenantId: true,
            clientId: true,
            name: true,
            email: true,
            portalStatus: true,
            invitedAt: true,
            tenant: { select: { status: true } },
            client: { select: { archivedAt: true } },
          },
        })) {
          contactStanding.set(`${c.tenantId}:${c.id}`, {
            name: c.name,
            status: c.portalStatus,
            invited: c.invitedAt !== null,
            tenantStatus: c.tenant.status,
            clientId: c.clientId,
            email: c.email.toLowerCase(),
            clientArchived: c.client.archivedAt !== null,
          });
        }
      }
      if (contactRows.length > 0) {
        const ids = [...new Set(contactRows.map((r) => r.receiver_id))];
        for (const p of await tx.notificationPreference.findMany({
          where: { receiverType: "CONTACT", receiverId: { in: ids }, OR: [{ digestCadence: "NONE" }, { emailLevel: "NONE" }] },
          select: { tenantId: true, receiverId: true, digestCadence: true, emailLevel: true },
        })) {
          if (p.digestCadence === "NONE") contactStopped.add(`${CONTACT_DIGEST_MAIL}:${p.tenantId}:${p.receiverId}`);
          if (p.emailLevel === "NONE") contactStopped.add(`${CLIENT_NEWS_MAIL}:${p.tenantId}:${p.receiverId}`);
        }
        // Each switch is ON unless it says `false` — `materializePreferences`'
        // reading of a boolean key with a true default.
        for (const pref of await tx.tenantPreference.findMany({
          where: {
            tenantId: { in: [...new Set(contactRows.map((r) => r.tenant_id))] },
            key: { in: Object.values(SWITCH_OF) },
          },
          select: { tenantId: true, key: true, value: true },
        })) {
          if (pref.value === false) switchedOff.add(`${pref.key}:${pref.tenantId}`);
        }
      }
      // WORK EMAIL (slice 105, founder decision C73; src/notify/work-mail.ts):
      // each receiver's standing, email level, quiet hours and zone; what the
      // held rows point at, and whether it has been seen; and, for a held
      // "update due" reminder, whether a newer reminder or a post has overtaken it —
      // read ONCE per claim, in sequence, keyed by tenant (the ids are uuids,
      // the key is the belt). The workspace's zone is its `ui.timezone` row
      // read the way `materializePreferences` reads it (`workspaceTimezoneOf`),
      // never a tenant-less preference read: this transaction is the
      // platform's and sees every tenant (the design review's high).
      const claimNow = new Date();
      const workRows = claimed.filter((r) => r.receiver_type === "MEMBER" && isWorkMail(r.kind));
      const newsRows = claimed.filter((r) => r.kind === CLIENT_NEWS_MAIL);
      const workReceivers = new Map<string, WorkMailReceiver>();
      const workspaceZones = new Map<string, string>();
      const unseen = new Set<string>();
      const overtaken = new Set<string>();
      if (workRows.length + newsRows.length > 0) {
        for (const z of await tx.tenantPreference.findMany({
          where: { tenantId: { in: [...new Set([...workRows, ...newsRows].map((r) => r.tenant_id))] }, key: PREF_KEYS.timezone },
          select: { tenantId: true, value: true },
        })) {
          workspaceZones.set(z.tenantId, workspaceTimezoneOf(z.value));
        }
      }
      const zoneOfTenant = (tenantId: string): string => workspaceZones.get(tenantId) ?? workspaceTimezoneOf(undefined);
      /** `<tenant>:<contact>`: when Monday's summary was last made for somebody whose mail of the day is here, and whether it has gone. */
      const summaryMade = new Map<string, { readonly at: Date; readonly gone: boolean }>();
      if (newsRows.length > 0) {
        for (const s of await tx.emailOutbox.findMany({
          where: {
            tenantId: { in: [...new Set(newsRows.map((r) => r.tenant_id))] },
            receiverType: "CONTACT",
            receiverId: { in: [...new Set(newsRows.map((r) => r.receiver_id))] },
            kind: CONTACT_DIGEST_MAIL,
            // Since the oldest of them was made, and today's in any case.
            createdAt: { gt: new Date(Math.min(claimNow.getTime() - NEWS_LASTS_MS, ...newsRows.map((r) => r.created_at.getTime()))) },
            ...summaryThatTold(),
          },
          select: { tenantId: true, receiverId: true, createdAt: true, status: true },
          orderBy: [{ createdAt: "asc" }],
        })) {
          summaryMade.set(`${s.tenantId}:${s.receiverId}`, { at: s.createdAt, gone: !isOnItsWay(s.status) });
        }
      }
      if (workRows.length > 0) {
        const ids = [...new Set(workRows.map((r) => r.receiver_id))];
        const tenantIds = [...new Set(workRows.map((r) => r.tenant_id))];
        const prefOf = new Map<
          string,
          { emailLevel: string; quietHoursFrom: number | null; quietHoursTo: number | null; quietWeekends: boolean; timezone: string | null }
        >();
        for (const p of await tx.notificationPreference.findMany({
          where: { receiverType: "MEMBER", receiverId: { in: ids }, tenantId: { in: tenantIds } },
          select: {
            tenantId: true,
            receiverId: true,
            emailLevel: true,
            quietHoursFrom: true,
            quietHoursTo: true,
            quietWeekends: true,
            timezone: true,
          },
        })) {
          prefOf.set(`${p.tenantId}:${p.receiverId}`, p);
        }
        for (const m of await tx.member.findMany({
          // The tenant filter is a second belt beside the tenant-keyed maps
          // (the security review's nit): this transaction sees every tenant.
          where: { id: { in: ids }, tenantId: { in: tenantIds } },
          select: {
            id: true,
            tenantId: true,
            status: true,
            timezone: true,
            tenant: { select: { status: true } },
            user: { select: { email: true } },
          },
        })) {
          const pref = prefOf.get(`${m.tenantId}:${m.id}`);
          workReceivers.set(`${m.tenantId}:${m.id}`, {
            memberStatus: m.status,
            tenantStatus: m.tenant.status,
            // No row is the schema default (`emit`'s reading).
            emailLevel: isEmailLevel(pref?.emailLevel) ? pref.emailLevel : "PARTICIPATING",
            quiet: quietHoursOf(pref),
            zone: usableZone(pref?.timezone, m.timezone, zoneOfTenant(m.tenantId)),
            email: (m.user.email ?? "").toLowerCase(),
          });
        }
        const held = workRows.filter((r) => wasDelayed(r, claimNow) && r.notification_ids.length > 0);
        if (held.length > 0) {
          const notes = await tx.notification.findMany({
            where: { id: { in: [...new Set(held.flatMap((r) => r.notification_ids))] }, tenantId: { in: tenantIds } },
            select: { id: true, tenantId: true, entityId: true, readAt: true, archivedAt: true, snoozedTill: true },
          });
          const noteOf = new Map(notes.map((n) => [`${n.tenantId}:${n.id}`, n]));
          for (const n of notes) if (!isSeen(n, claimNow)) unseen.add(`${n.tenantId}:${n.id}`);
          // A held "update due" reminder's project (its notification's
          // entity); the newest post since that counts for it — PUBLISHED,
          // and the client's to see while the portal is on (C70 (g),
          // `lastCountingPostAt`); and any NEWER reminder for that project to
          // the same member (the code review's L4: newer, never "another day").
          const dueRows = held.filter((r) => r.kind === "project_update.due");
          const projectOfRow = new Map<string, string>();
          for (const r of dueRows) {
            const n = noteOf.get(`${r.tenant_id}:${r.notification_ids[0]}`);
            if (n) projectOfRow.set(r.id, n.entityId);
          }
          if (projectOfRow.size > 0) {
            const projectIds = [...new Set(projectOfRow.values())];
            const portalOn = new Map(
              (
                await tx.project.findMany({
                  where: { id: { in: projectIds }, tenantId: { in: tenantIds } },
                  select: { id: true, tenantId: true, portalEnabled: true },
                })
              ).map((p) => [`${p.tenantId}:${p.id}`, p.portalEnabled]),
            );
            const earliest = new Date(Math.min(...dueRows.map((r) => r.created_at.getTime())));
            const posts = await tx.projectUpdate.findMany({
              where: { projectId: { in: projectIds }, tenantId: { in: tenantIds }, status: "PUBLISHED", publishedAt: { gt: earliest } },
              select: { tenantId: true, projectId: true, visibility: true, publishedAt: true },
            });
            const later = await tx.notification.findMany({
              where: {
                tenantId: { in: tenantIds },
                kind: "project_update.due",
                receiverType: "MEMBER",
                receiverId: { in: [...new Set(dueRows.map((r) => r.receiver_id))] },
                entityId: { in: projectIds },
                createdAt: { gt: earliest },
              },
              select: { id: true, tenantId: true, receiverId: true, entityId: true, createdAt: true },
            });
            for (const r of dueRows) {
              const projectId = projectOfRow.get(r.id);
              if (projectId === undefined) continue;
              const shared = portalOn.get(`${r.tenant_id}:${projectId}`) ?? false;
              let last: Date | null = null;
              for (const p of posts) {
                if (p.tenantId !== r.tenant_id || p.projectId !== projectId || p.publishedAt === null) continue;
                if (shared && p.visibility !== "CLIENT_VISIBLE") continue;
                if (last === null || p.publishedAt > last) last = p.publishedAt;
              }
              const newer = later.some(
                (n) =>
                  n.tenantId === r.tenant_id &&
                  n.receiverId === r.receiver_id &&
                  n.entityId === projectId &&
                  n.createdAt.getTime() > r.created_at.getTime() &&
                  !r.notification_ids.includes(n.id),
              );
              if (reminderOvertaken(r.created_at, last, newer)) overtaken.add(r.id);
            }
          }
        }
      }
      for (const row of claimed) {
        // TEMPLATE key, not notification kind (see notify/templates.ts):
        // outbox rows exist that no fan-out produced — the 2T weekly
        // self-reminder — and treating those as unknown killed them. A kind
        // this build really does not know was made by a newer one (a deploy
        // taken back): it is tried again like any failure, never killed at once.
        if (!isEmailTemplate(row.kind)) {
          const e = new Error("unknown kind");
          const { outcome, data } = failed(row, e);
          await tx.emailOutbox.update({ where: { id: row.id }, data, select: { id: true } });
          noteFailure(row, e, outcome);
          continue;
        }
        const kind = row.kind;
        if (row.receiver_type === "MEMBER" && isWorkMail(kind)) {
          const verdict = workMailVerdict(
            {
              kind,
              toEmail: row.to_email,
              delayed: wasDelayed(row, claimNow),
              notificationCount: row.notification_ids.length,
              unseenCount: row.notification_ids.filter((id) => unseen.has(`${row.tenant_id}:${id}`)).length,
              overtaken: overtaken.has(row.id),
            },
            workReceivers.get(`${row.tenant_id}:${row.receiver_id}`),
            claimNow,
          );
          if (verdict.action === "hold") {
            await tx.emailOutbox.update({
              where: { id: row.id },
              data: { status: "QUEUED", sendAfter: verdict.until, quietHeld: true, lockedAt: null },
              select: { id: true },
            });
            out.held += 1;
            continue;
          }
          if (verdict.action === "skip") {
            await tx.emailOutbox.update({
              where: { id: row.id },
              data: { status: "SKIPPED", lockedAt: null, lastError: verdict.why },
              select: { id: true },
            });
            out.skipped += 1;
            continue;
          }
        }
        // Debounce cancellation: an assignment read within the window is
        // SKIPPED, not sent (§6.18). Only a fan-out kind has one — a row
        // with no notification behind it has nothing that could be read.
        const spec = isNotificationKind(kind) ? NOTIFICATION_KINDS[kind] : null;
        if (spec?.email?.cancelledIfRead && row.notification_ids.length > 0) {
          const unread = await tx.notification.count({ where: { id: { in: row.notification_ids }, readAt: null } });
          if (unread === 0) {
            await tx.emailOutbox.update({ where: { id: row.id }, data: { status: "SKIPPED", lockedAt: null } });
            out.skipped += 1;
            continue;
          }
        }
        // Asked after this claim, in the workspace's own transaction: who it is
        // for now, at which address, and whether it is still true.
        if (!hasOwnRules(kind) && !(row.receiver_type === "MEMBER" && isWorkMail(kind))) {
          toAsk.push({ ...row, kind });
          continue;
        }
        // Suppression re-checked at send (a bounce may have landed since enqueue).
        const suppressed = await tx.emailSuppression.findUnique({ where: { email: row.to_email } });
        if (suppressed) {
          await tx.emailOutbox.update({ where: { id: row.id }, data: { status: "SUPPRESSED", lockedAt: null } });
          out.suppressed += 1;
          continue;
        }
        // A member's SUMMARY (slice 100) is rendered from the rows it covers
        // that are STILL unread now — bodies at send time (§6.18) — so it
        // never reports news its reader has already opened, and one whose
        // rows have all been read since is SKIPPED, like a read assignment.
        // A CLIENT PERSON'S weekly summary (slice 101, C69): still WANTED —
        // the person active, invited, at a client not archived, at the address
        // it was made for, not stopped by them, the workspace sending with its
        // switch on — and still ON TIME, as the team's is; then COUNTED AGAIN,
        // as the person, after this claim (`recount`, below). Their mail of the
        // same day is asked the same, but for the time: what still stands when it
        // is counted is worth saying, however long the mail service was away. Only
        // the HOUR it goes at is asked again, or a mail that waited would come at
        // night, or on a Monday before the summary.
        if (isCountedForAClient(kind)) {
          const at = `${row.tenant_id}:${row.receiver_id}`;
          const person = contactStanding.get(at);
          const since = typeof row.params?.["since"] === "string" ? new Date(row.params["since"]) : null;
          const until = typeof row.params?.["until"] === "string" ? new Date(row.params["until"]) : null;
          const wanted =
            row.receiver_type === "CONTACT" &&
            person !== undefined &&
            person.status === "ACTIVE" &&
            person.invited &&
            !person.clientArchived &&
            person.email === row.to_email &&
            (DIGEST_SENDING_TENANT_STATUSES as readonly string[]).includes(person.tenantStatus) &&
            !contactStopped.has(`${kind}:${at}`) &&
            !switchedOff.has(`${SWITCH_OF[kind]}:${row.tenant_id}`) &&
            since !== null &&
            until !== null &&
            Number.isFinite(since.getTime()) &&
            Number.isFinite(until.getTime());
          const late = kind === CONTACT_DIGEST_MAIL && summaryIsLate(row, new Date());
          if (!wanted || late) {
            // Tagged, so the next summary does not count from a summary
            // nobody received (`DIGEST_DROPPED_*`, src/notify/digest.ts).
            await tx.emailOutbox.update({
              where: { id: row.id },
              data: { status: "SKIPPED", lockedAt: null, lastError: late ? DIGEST_DROPPED_LATE : DIGEST_DROPPED_UNWANTED },
            });
            out.skipped += 1;
            continue;
          }
          if (kind === CLIENT_NEWS_MAIL) {
            const summary = summaryMade.get(at);
            const newerSummary = summary !== undefined && summary.at > row.created_at;
            if (newerSummary && summary.gone) {
              await tx.emailOutbox.update({
                where: { id: row.id },
                data: { status: "SKIPPED", lockedAt: null, lastError: CLIENT_NEWS_TOLD },
                select: { id: true },
              });
              out.skipped += 1;
              continue;
            }
            const zone = zoneOfTenant(row.tenant_id);
            const getsSummary =
              !contactStopped.has(`${CONTACT_DIGEST_MAIL}:${at}`) && !switchedOff.has(`${SWITCH_OF[CONTACT_DIGEST_MAIL]}:${row.tenant_id}`);
            const summaryComes = summaryStillComes(getsSummary, summary?.at, claimNow, zone);
            // Gone, the summary has told them all of this; dropped, none of it.
            const later = newerSummary
              ? new Date(claimNow.getTime() + SUMMARY_ASKED_EVERY_MS)
              : isNewsHour(claimNow, zone, summaryComes)
                ? null
                : nextNewsHour(claimNow, zone, summaryComes);
            if (later !== null) {
              await tx.emailOutbox.update({
                where: { id: row.id },
                data: { status: "QUEUED", sendAfter: later, quietHeld: true, lockedAt: null },
                select: { id: true },
              });
              out.held += 1;
              continue;
            }
          }
          recount.push({
            type: kind === CLIENT_NEWS_MAIL ? "news" : "summary",
            row,
            contact: { id: row.receiver_id, tenantId: row.tenant_id, clientId: person.clientId },
            person: person.name,
            since: since!,
            until: until!,
          });
          continue;
        }
        // A REPORT PUBLISHED TO A CLIENT'S PERSON (slice 115, C91 (c)): still
        // WANTED — the person active, invited, at a client not archived, at the
        // address it was made for, the workspace sending — then asked AGAIN,
        // as the person, after this claim, whether the report is theirs to see
        // (`recount`, below). No "late": a report stays news until it is read.
        if (kind === REPORT_PUBLISHED_MAIL) {
          const person = contactStanding.get(`${row.tenant_id}:${row.receiver_id}`);
          const documentId = row.params?.["documentId"];
          const wanted =
            row.receiver_type === "CONTACT" &&
            person !== undefined &&
            person.status === "ACTIVE" &&
            person.invited &&
            !person.clientArchived &&
            person.email === row.to_email &&
            (DIGEST_SENDING_TENANT_STATUSES as readonly string[]).includes(person.tenantStatus) &&
            typeof documentId === "string" &&
            isUuid(documentId);
          if (!wanted) {
            // Tagged: it told nobody, so publishing the report again queues it
            // again (`enqueueReportMails`, the design review's L2).
            await tx.emailOutbox.update({ where: { id: row.id }, data: { status: "SKIPPED", lockedAt: null, lastError: REPORT_MAIL_UNWANTED } });
            out.skipped += 1;
            continue;
          }
          recount.push({
            type: "report",
            row,
            contact: { id: row.receiver_id, tenantId: row.tenant_id, clientId: person.clientId },
            person: person.name,
            documentId,
          });
          continue;
        }
        let params = row.params;
        // Made the day before, or earlier: "due today" has become "late".
        if (kind === "project_update.due") {
          const zone = zoneOfTenant(row.tenant_id);
          if (todayIn(zone, row.created_at) !== todayIn(zone, claimNow)) params = { ...params, late: "1" };
        }
        if (kind === MEMBER_DIGEST_MAIL) {
          const now = new Date();
          // Still WANTED, and still on time (the code review's low): a member
          // who chose Never — or no email at all — after it was made, a
          // suspended member or workspace, or a summary still unsent hours
          // after it was made (a retrying transport) is dropped, not sent:
          // "each morning", never in the afternoon.
          const member = standing.get(`${row.tenant_id}:${row.receiver_id}`);
          const pref = summaryPrefs.get(`${row.tenant_id}:${row.receiver_id}`);
          const wanted =
            member?.status === "ACTIVE" &&
            (DIGEST_SENDING_TENANT_STATUSES as readonly string[]).includes(member.tenantStatus) &&
            pref?.emailLevel !== "NONE" &&
            pref?.digestCadence !== "NONE";
          const late = summaryIsLate(row, now);
          if (!wanted || late) {
            // Tagged, so the next summary does not count from a summary
            // nobody received (`DIGEST_DROPPED_*`, src/notify/digest.ts).
            await tx.emailOutbox.update({
              where: { id: row.id },
              data: { status: "SKIPPED", lockedAt: null, lastError: late ? DIGEST_DROPPED_LATE : DIGEST_DROPPED_UNWANTED },
            });
            out.skipped += 1;
            continue;
          }
          const things = await tx.notification.groupBy({
            by: ["kind", "dedupeKey"],
            where: {
              // The row's own receiver, a second belt: the ids came from the
              // job, but a summary must never count anyone else's inbox.
              tenantId: row.tenant_id,
              receiverType: "MEMBER",
              receiverId: row.receiver_id,
              id: { in: row.notification_ids },
              readAt: null,
              archivedAt: null,
              OR: [{ snoozedTill: null }, { snoozedTill: { lte: now } }],
            },
            _count: { _all: true },
          });
          if (things.length === 0) {
            await tx.emailOutbox.update({ where: { id: row.id }, data: { status: "SKIPPED", lockedAt: null } });
            out.skipped += 1;
            continue;
          }
          // THINGS, not rows (`SUMMARY_LINES`): what came after a row was snoozed
          // has a row of its own, and both are about the one task.
          const counts: Record<string, number> = {};
          for (const g of things) counts[g.kind] = (counts[g.kind] ?? 0) + (g.dedupeKey === null ? g._count._all : 1);
          params = { counts };
        }
        try {
          // Only a colleague's comes this far: a client's were all asked about above.
          if (isClientTemplate(kind)) throw new Error("mailer: a client's mail among the team's");
          toSend.push({ row, ...renderEmail(kind, row.locale, params, row.notification_ids), from: null });
        } catch (e) {
          const { outcome, data } = failed(row, e);
          await tx.emailOutbox.update({ where: { id: row.id }, data, select: { id: true } });
          noteFailure(row, e, outcome);
        }
      }
      return { toSend, toAsk, recount };
    },
    // A one-tenant drain's audit row is THAT tenant's (TENANCY §12) — and so
    // a dbtest's goes with its throwaway tenant (the code review's low).
    { readOnly: false, ...(only ? { targetTenantId: only } : {}) },
  );

  const prepared: Prepared[] = [...claimedToSend];
  /** Inside the lease, or two drains would have the same rows; and before the caller's own end (`SEND_BUDGET_MS`). */
  const sendDeadline = Math.min(claimStarted + SEND_BUDGET_MS, opts?.sendUntil ?? Number.POSITIVE_INFINITY);
  const askUntil = Date.now() + (sendDeadline - Date.now()) / 2;
  let asked = 0;
  /** The first question is always asked: however slow they are, each pass has something to show for it. */
  const outOfTime = (): boolean => asked > 0 && Date.now() > askUntil;

  // FOR WHOM IS IT NOW, AND IS IT STILL TRUE? (slice 146) One question for all
  // of a workspace's mails, in a transaction of its own as that workspace. What
  // may not go is SKIPPED with the reason. A question that fails is a failed
  // try like any other.
  const byTenant = new Map<string, AskedRow[]>();
  for (const row of toAsk) byTenant.set(row.tenant_id, [...(byTenant.get(row.tenant_id) ?? []), row]);
  for (const [tenantId, rows] of byTenant) {
    if (outOfTime()) {
      await release(rows);
      continue;
    }
    asked += 1;
    let answers: ReadonlyMap<string, MailNow>;
    try {
      answers = await withTenant(tenantId, { type: "system" }, (tx) =>
        mailsNow(
          tx,
          tenantId,
          rows.map((r) => ({ id: r.id, kind: r.kind, receiverType: r.receiver_type, receiverId: r.receiver_id, params: r.params, createdAt: r.created_at })),
        ),
      );
    } catch (e) {
      const why = new Error(`mail check failed: ${errorTag(e)}`);
      for (const row of rows) {
        const { outcome, data } = failed(row, why);
        noteFailure(row, why, await finaliseUnsent(row, data, outcome, only));
      }
      continue;
    }
    for (const row of rows) {
      const mail = answers.get(row.id)!;
      if (!mail.go) {
        await (mail.why === "closed" ? waitForThePortal(row) : skip(row, NOT_SENT[mail.why]));
        continue;
      }
      try {
        const theirs = { ...row, to_email: mail.to };
        if (isClientTemplate(row.kind)) {
          const from = await fromTheAgency(row, mail.name);
          prepared.push({ row: theirs, ...renderClientEmail(row.kind, row.locale, from.agency, mail.paused ? { ...row.params, paused: "1" } : row.params), from });
        } else prepared.push({ row: theirs, ...renderEmail(row.kind, row.locale, row.params, row.notification_ids), from: null });
      } catch (e) {
        const { outcome, data } = failed(row, e);
        noteFailure(row, e, await finaliseUnsent(row, data, outcome, only));
      }
    }
  }

  // THE CLIENTS' SUMMARIES, COUNTED AGAIN AT SEND (slice 101; the design
  // review's medium): the job counted to decide there was something to say,
  // but an hour or more can pass before this drain, in which a file can be
  // made internal, a sign-off answered, a profile changed. So each is counted
  // now, as the person, through the very function the job used — the
  // portal's own projections under their principal — outside the claim
  // (each projection opens its own transaction; the rows stay leased), in
  // sequence. Nothing left to say → SKIPPED, untagged (it still chains: it
  // lost nothing). A failure → FAILED with the usual backoff, never a mail of
  // zeros; logged by ids, name and code only. THEIR MAIL OF THE SAME DAY (slice
  // 152) is counted here and nowhere before: its job only sees that it is due.
  for (const [i, item] of recount.entries()) {
    const { row } = item;
    // Past the budget the rest go back to the queue, for the next drain to
    // check again (and drop if too late by then).
    if (outOfTime()) {
      await release(recount.slice(i).map((r) => r.row));
      break;
    }
    asked += 1;
    if (item.type === "report") {
      // A PUBLISHED REPORT (slice 115): the portal's own projection, as the
      // person — the report's month if they can see it now, else null (hidden
      // or deleted since, the person paused, the portal or the reports module
      // off). Null → SKIPPED, nothing sent; a failure → FAILED with the usual
      // backoff, logged by ids, name and code only.
      let month: string | null;
      try {
        const principal = await synthesiseContactPrincipal(row.tenant_id, item.contact);
        month = await portalReportMonth(principal, item.documentId);
      } catch (e) {
        const what = errorTag(e);
        console.error(`outbox: report mail ${row.id} could not be checked: ${what}`);
        const why = new Error(`report check failed: ${what}`);
        const { outcome, data } = failed(row, why);
        noteFailure(row, why, await finaliseUnsent(row, data, outcome, only));
        continue;
      }
      if (month === null) {
        // Tagged, as the claim's drop is: a later publish queues it again.
        await skip(row, REPORT_MAIL_NOT_VISIBLE);
        continue;
      }
      // Rendered inside a try, as the claim's renders are (both reviews' nit):
      // a throw here must fail this row, never the whole drain.
      try {
        const from = await fromTheAgency(row, item.person);
        prepared.push({ row, ...renderReportMail(row.locale, month, from.agency, new URL("/portal/reports", appUrl).toString()), from });
      } catch (e) {
        const { outcome, data } = failed(row, e);
        noteFailure(row, e, await finaliseUnsent(row, data, outcome, only));
      }
      continue;
    }
    let mail: Prepared | null = null;
    let refused = false;
    try {
      const token = clientMailToken(item.type, row.tenant_id, row.receiver_id);
      const links = {
        portal: new URL("/portal", appUrl).toString(),
        unsubscribe: new URL(`/portal/unsubscribe/${token}`, appUrl).toString(),
      };
      const principal = await synthesiseContactPrincipal(row.tenant_id, item.contact);
      let say: ((agency: string) => { subject: string; text: string } | null) | null;
      if (item.type === "news") {
        const counts = await countClientNews(principal, item.since, item.until);
        say = counts && ((agency) => renderClientNews(row.locale, counts, agency, links));
      } else {
        const counts = await countClientSummary(principal, item.since, item.until);
        say = counts && ((agency) => renderContactDigest(row.locale, counts, agency, links));
      }
      if (say === null) refused = true;
      else {
        const from = await fromTheAgency(row, item.person);
        const words = say(from.agency);
        if (words !== null) {
          mail = { row, ...words, from, listUnsubscribe: new URL(`/api/client-summary/unsubscribe/${token}`, appUrl).toString() };
        }
      }
    } catch (e) {
      // The NAME and code only, in the log and in the row's `lastError` (the
      // security review's nit): a Prisma message prints the query's
      // arguments, and the row is kept 90 days and goes into the tenant's
      // own export.
      const what = errorTag(e);
      console.error(`outbox: client ${item.type} ${row.id} could not be counted: ${what}`);
      const why = new Error(`client ${item.type} count failed: ${what}`);
      const { outcome, data } = failed(row, why);
      noteFailure(row, why, await finaliseUnsent(row, data, outcome, only));
      continue;
    }
    if (refused) {
      // Refused EVERYWHERE — the person paused, or the portal switched off,
      // since the claim's checks: no longer wanted, and tagged so the next
      // summary does not count from it (the code review's low).
      await skip(row, DIGEST_DROPPED_UNWANTED);
      continue;
    }
    if (mail === null) {
      // `lastError` cleared: a row that failed once and has nothing to say on
      // its retry lost nothing, so it must still be a link in the chain — the
      // job chains only from an untagged SKIPPED (the security review's nit).
      await skip(row, null);
      continue;
    }
    prepared.push(mail);
  }

  // One row's failure never blocks the next: each send + finalise is
  // isolated and every path below resolves to an outcome — until the
  // transport looks DOWN: three transport failures in a row end the pass (the
  // code review's medium — each failed SES call can take half a minute). A
  // refusal of ONE recipient (a reserved domain, a dev allowlist) costs
  // nothing and says nothing about the transport, so it does not count (the
  // fix-pass review's low).
  // Oldest first across BOTH kinds — the claim's order, with the counted-again
  // client summaries put back in it (the final check's nit) — so a pass that
  // stops early hands back the newest, whatever they are.
  prepared.sort((a, b) => a.row.send_after.getTime() - b.row.send_after.getTime() || (a.row.id < b.row.id ? -1 : 1));
  let failedInARow = 0;
  for (const [i, item] of prepared.entries()) {
    if (failedInARow >= MAX_FAILURES_IN_A_ROW) {
      for (const { row, outcome } of await failUntried(prepared.slice(i).map((p) => p.row), claimStarted, only)) noteFailure(row, NOT_TRIED, outcome);
      break;
    }
    // Inside the lease (`SEND_BUDGET_MS`) and the caller's own deadline. The
    // rows not attempted go straight back to the queue (the fix-pass review's
    // low) — never left leased for ten minutes, never sent by two drains.
    if (Date.now() > sendDeadline) {
      await release(prepared.slice(i).map((p) => p.row));
      break;
    }
    // A security notice to the workspace's own members carries none: a reply
    // to it would go to an address an admin may have set
    // (`MAIL_WITHOUT_REPLY_TO`).
    const address = MAIL_WITHOUT_REPLY_TO.has(item.row.kind) ? undefined : (await workspaceOf(item.row.tenant_id)).replyTo;
    const { outcome, transportDown, sendError } = await sendAndFinalise(item, address, only);
    noteFailure(item.row, sendError, outcome);
    // Only a SENT mail proves the transport up; a refusal of one recipient or
    // a blocked address never reached it, so it leaves the streak as it was
    // (the narrow re-check's nit).
    if (transportDown) failedInARow += 1;
    else if (outcome === "sent") failedInARow = 0;
  }
  if (out.failed + out.dead > 0) {
    // How many and why, never whose: the rows hold that.
    console.error(`outbox: ${out.failed} mail(s) failed, ${out.dead} given up: ${[...reasons].sort().join("; ")}`);
  }
  // Each in a transaction of its own, after every row has its outcome: a
  // notice that cannot be written takes no mail along.
  for (const tenantId of givenUp) await tellOwnersMailGivenUp(tenantId);
  return out;
}

/** Why, for the log: our mail service's and our mailer's own errors carry a name and a status; of any other its name and code. */
const reasonOf = (e: unknown): string =>
  e instanceof Error && /^(amazon-ses|mailer|mail check failed|report check failed|client (?:summary|news) count failed|unknown kind)\b/.test(e.message) ? e.message.slice(0, 160) : errorTag(e);

/**
 * Hand claimed rows that were never attempted back to the queue, in one short
 * transaction: QUEUED again, unleased, their attempts and `send_after` as they
 * were — the next drain takes them up. ONLY while the lease is still THIS
 * drain's (`locked_at` = the claim's own stamp — the narrow re-check's low): a
 * recount stalled past the lease may already have had its rows reclaimed by
 * another drain, and releasing those would let a third send them twice. A
 * release that fails leaves them for the lease reclaim, as before.
 */
async function releaseUnattempted(rows: readonly ClaimedRow[], only: string | undefined): Promise<void> {
  if (rows.length === 0) return;
  try {
    await withPlatform(
      SYSTEM,
      `release ${rows.length} unattempted outbox row(s)`,
      // Every row of one claim carries the same lease stamp, compared in SQL
      // against the text Postgres gave us.
      (tx) => tx.$executeRaw`
        UPDATE email_outbox SET status = 'QUEUED', locked_at = NULL, updated_at = now()
        WHERE id = ANY(${rows.map((r) => r.id)}::text[]) AND status = 'SENDING' AND locked_at = ${rows[0]!.lease}::timestamptz`,
      { readOnly: false, ...(only ? { targetTenantId: only } : {}) },
    );
  } catch (e) {
    // The lease reclaim takes them up in ten minutes. The NAME and code only,
    // as every catch here (a Prisma message prints its arguments).
    const code = typeof e === "object" && e !== null && "code" in e ? ` (${String((e as { code: unknown }).code)})` : "";
    console.error(`outbox: releasing ${rows.length} unattempted row(s) failed: ${e instanceof Error ? e.name : typeof e}${code}`);
  }
}

/**
 * THE REST OF A PASS THAT FOUND THE MAIL SERVICE DOWN (slice 146): each mail had
 * its turn, and it counts as a try in vain. Handed back uncounted, all but three
 * would wait for a turn of their own, the longer the more of them there are, and
 * the three days (`TRIES`) would be weeks in which nobody hears that a contract
 * never left. Their wait ends a little before the three's, and in the ORDER they
 * stood in: was it the fault of those three, or of the next three, a pass that
 * began with the same ones again would hold up every other mail until it was
 * given up. One statement, for the rows still on this pass's lease; if it cannot
 * be written, the lease brings them back uncounted.
 */
async function failUntried(
  rows: readonly ClaimedRow[],
  passBegan: number,
  only: string | undefined,
): Promise<readonly { readonly row: ClaimedRow; readonly outcome: "failed" | "dead" }[]> {
  // From before the pass began, a millisecond apart: the three failed after it did.
  const became = rows.map((row, i) => ({ row, ...failed(row, NOT_TRIED, passBegan - rows.length + i) }));
  try {
    const written = await withPlatform(
      SYSTEM,
      `count ${rows.length} outbox row(s) as tried in vain: the mail service is down`,
      (tx) => tx.$queryRaw<{ id: string }[]>`
        UPDATE email_outbox AS o
           SET status = v.status::email_outbox_status, attempts = o.attempts + 1, last_error = ${NOT_TRIED.message},
               send_after = v.send_after, locked_at = NULL, updated_at = now()
          FROM unnest(${became.map((b) => b.row.id)}::text[], ${became.map((b) => b.data.status)}::text[],
                      ${became.map((b) => b.data.sendAfter.toISOString())}::timestamptz[]) AS v(id, status, send_after)
         WHERE o.id = v.id AND o.status = 'SENDING' AND o.locked_at = ${rows[0]!.lease}::timestamptz
        RETURNING o.id`,
      { readOnly: false, ...(only ? { targetTenantId: only } : {}) },
    );
    const ours = new Set(written.map((w) => w.id));
    return became.filter((b) => ours.has(b.row.id));
  } catch (e) {
    console.error(`outbox: ${rows.length} row(s) not tried, and not counted as tried: ${errorTag(e)}`);
    return [];
  }
}

/**
 * A summary — the team's or a client person's — still unsent four hours after
 * its time: its three catch-up hours and one of grace. Measured from the
 * SUMMARY'S TIME (`params.dueAt`), else — a row made without one — from its
 * creation.
 */
function summaryIsLate(row: ClaimedRow, now: Date): boolean {
  const dueAt = typeof row.params?.["dueAt"] === "string" ? Date.parse(row.params["dueAt"]) : NaN;
  const from = Number.isFinite(dueAt) ? dueAt : new Date(row.created_at).getTime();
  return now.getTime() > from + (DIGEST_CATCH_UP_HOURS + DIGEST_SEND_GRACE_HOURS) * 3_600_000;
}

/** What a failed row becomes: tried again after a while, or given up (`TRIES`). */
function failed(row: ClaimedRow, e: unknown, since = Date.now()) {
  const counts = isUnanswered(e) ? UNANSWERED_COUNTS_FOR : 1;
  const tried = row.attempts + counts;
  const dead = tried >= (isRecipientRefusal(e) ? TRIES.refused : TRIES.failed);
  return {
    outcome: dead ? ("dead" as const) : ("failed" as const),
    data: {
      status: dead ? ("DEAD" as const) : ("FAILED" as const),
      attempts: { increment: counts },
      lastError: (e instanceof Error ? e.message : String(e)).slice(0, 500),
      sendAfter: new Date(since + waitMinutes(tried) * 60_000),
      lockedAt: null,
    },
  };
}

/**
 * Is the row still this pass's? One that stood still for longer than its lease
 * (`LEASE_MINUTES`) may find that another has the row, or has sent it by now:
 * "failed" written over that would send the mail once more. Holds the row until
 * the caller has written.
 */
async function stillOurs(tx: Prisma.TransactionClient, row: ClaimedRow): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM email_outbox
     WHERE id = ${row.id} AND status = 'SENDING' AND locked_at = ${row.lease}::timestamptz
       FOR UPDATE`;
  return rows.length > 0;
}

/**
 * Write what becomes of a claimed row that is not sent, in its own short
 * transaction: a mail that may not go any more, or not yet, a client summary with
 * nothing left to say, or one that could not be asked about. "failed" when that did
 * not come about: a finalise that itself fails leaves the row SENDING for the lease
 * reclaim, as `sendAndFinalise` does, and a row that is another's by now is left to
 * them.
 */
async function finaliseUnsent(
  row: ClaimedRow,
  data:
    | ReturnType<typeof failed>["data"]
    | { status: "SKIPPED" | "DEAD"; lockedAt: null; lastError: string | null }
    | { status: "QUEUED"; lockedAt: null; lastError: string; sendAfter: Date },
  outcome: Outcome,
  only: string | undefined,
): Promise<Outcome> {
  try {
    return await withPlatform(
      SYSTEM,
      `finalise outbox row ${row.id} (${row.kind}) unsent`,
      async (tx) => {
        if (!(await stillOurs(tx, row))) return "failed";
        await tx.emailOutbox.update({ where: { id: row.id }, data, select: { id: true } });
        return outcome;
      },
      { readOnly: false, ...(only ? { targetTenantId: only } : {}) },
    );
  } catch {
    return "failed";
  }
}

/**
 * Send one row and finalise it; `transportDown` when the send failed for a
 * reason other than a no to this one mail — what the pass counts.
 */
async function sendAndFinalise(
  prepared: Prepared,
  replyTo: string | undefined,
  only: string | undefined,
): Promise<{ outcome: Outcome; transportDown: boolean; sendError: unknown }> {
  const { outcome, sendError } = await sendAndFinaliseRow(prepared, replyTo, only);
  return { outcome, sendError, transportDown: sendError !== null && !isMailRefusal(sendError) };
}

async function sendAndFinaliseRow(
  { row, subject, text, from, listUnsubscribe }: Prepared,
  replyTo: string | undefined,
  only: string | undefined,
): Promise<{ outcome: Outcome; sendError: unknown }> {
  let sendError: unknown = null;
  let outcome: SendOutcome | null = null;
  // Where it went, which for most mails is asked just before (`mailsNow`).
  const toEmail = row.to_email;
  try {
    const letter = {
      to: row.to_email,
      subject,
      text,
      ...(replyTo ? { replyTo } : {}),
      ...(listUnsubscribe ? { listUnsubscribe } : {}),
    };
    outcome = await (from === null ? send(letter) : sendToClient(from, letter));
  } catch (e) {
    sendError = e;
  }
  try {
    const finalised = await withPlatform(
      SYSTEM,
      `finalise outbox row ${row.id} (${row.kind})`,
      async (tx) => {
        if (outcome === "sent") {
          // Whoever has the row by now: the mail has gone.
          await tx.emailOutbox.update({
            where: { id: row.id },
            data: { status: "SENT", toEmail, sentAt: new Date(), attempts: { increment: 1 }, lockedAt: null },
          });
          // `emailedAt` says the mail ABOUT that one notification went. A
          // summary is an overview of many (C68 (h)) and counts them by time
          // instead (`digestSince`), so it stamps nothing.
          if (row.notification_ids.length > 0 && row.kind !== MEMBER_DIGEST_MAIL) {
            await tx.notification.updateMany({
              where: { id: { in: row.notification_ids } },
              data: { emailedAt: new Date() },
            });
          }
          return "sent" as const;
        }
        const notOurs = !(await stillOurs(tx, row));
        if (outcome === "suppressed") {
          // `send()` asks for itself and sent nothing: the address is blocked.
          // Said as the claim says it of the mails it looks up there.
          if (!notOurs) await tx.emailOutbox.update({ where: { id: row.id }, data: { status: "SUPPRESSED", toEmail, lockedAt: null } });
          return "suppressed" as const;
        }
        if (notOurs) return "failed" as const;
        const { outcome: became, data } = failed(row, sendError);
        await tx.emailOutbox.update({ where: { id: row.id }, data: { ...data, toEmail }, select: { id: true } });
        return became;
      },
      { readOnly: false, ...(only ? { targetTenantId: only } : {}) },
    );
    return { outcome: finalised, sendError };
  } catch {
    // The finalise itself failed (connection, timeout): the row stays
    // SENDING and the lease reclaim revisits it — at-least-once.
    return { outcome: outcome === "suppressed" ? "suppressed" : sendError === null ? "sent" : "failed", sendError };
  }
}
