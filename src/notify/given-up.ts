import { record } from "@/audit/record";
import { resolveScope, type MemberActor } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { withTenant, type TenantDb } from "@/db";
import { accessibleCodes, requireAccess } from "@/entitlements/resolver";
import { errorTag } from "@/lib/error-tag";

import { CONTACT_DIGEST_MAIL } from "./client-digest";
import { CLIENT_NEWS_MAIL } from "./client-news";
import { MEMBER_DIGEST_MAIL } from "./digest";
import { emit } from "./emit";
import { mailsNow, NOT_SENT, type WhyNot } from "./late-mail";
import { mailSubject } from "./templates";
import { undeliverableAmong } from "./undeliverable";
import { WEEKLY_REMINDER_KIND } from "./weekly-reminder";

/**
 * EMAILS THAT WERE GIVEN UP (slice 146). The mail worker tries a mail for three
 * days, or for two hours when its one address is refused (`TRIES`,
 * `src/jobs/outbox.ts`), waits as long for a client portal that is closed, and
 * then stops. Until now it stopped in silence: a
 * client never told of a contract, and nobody at the agency who could know. So
 * the workspace's OWNERS get a line in their inbox (`mail.given_up`), and
 * Settings → Preferences lists the mails, each with "Send again".
 *
 * NOT IN THE LIST, and told to nobody (`COMES_AGAIN`): the two summaries and the
 * weekly reminder to log one's time, for the next one says what still stands, and
 * the client's mail of the same day, for Monday's summary says it. Whoever gets no
 * summary finds it in the portal.
 *
 * WHO SEES IT: a holder of `settings:edit` who reaches every client. It shows
 * the addresses of colleagues and of clients' people, and what each was written
 * about, in the words of the subject such a mail has: never what it said.
 */

export const COMES_AGAIN: readonly string[] = [MEMBER_DIGEST_MAIL, CONTACT_DIGEST_MAIL, CLIENT_NEWS_MAIL, WEEKLY_REMINDER_KIND];

/** Is a mail of this kind worth telling about once it is given up? */
export const isTellable = (kind: string): boolean => !COMES_AGAIN.includes(kind);

/** The notice's entity: the workspace itself. */
export const GIVEN_UP_ENTITY = "Tenant";
export const isGivenUpKind = (kind: string): boolean => kind === "mail.given_up";

/** A mail given up longer ago than this is no longer news to the one it was for. */
const LISTED_DAYS = 30;
const LISTED_AT_MOST = 50;
/** "Send all again" in one press; an outage that lost more takes another. */
const SENT_AT_MOST = 2_000;

const listedWhere = (tenantId: string, now: Date) => ({
  tenantId,
  status: "DEAD" as const,
  kind: { notIn: [...COMES_AGAIN] },
  updatedAt: { gt: new Date(now.getTime() - LISTED_DAYS * 86_400_000) },
});

/**
 * ONE LINE IN EVERY OWNER'S INBOX, called by the worker after a pass in which
 * mail of this workspace was given up. Deduplicated while unread: fifty mails
 * lost to one outage are one thing to know. In a transaction of its own and
 * never throwing, for the worker has other workspaces' mail to finish. Answers how
 * many were told, or null when it could not be written, which the hourly run makes
 * good (`src/jobs/given-up-notices.ts`).
 */
export async function tellOwnersMailGivenUp(
  tenantId: string,
  /** The hourly run's: when mail was last given up. Whoever has been told of it since is not told again. */
  lostAt?: Date,
): Promise<number | null> {
  try {
    return await withTenant(tenantId, { type: "system" }, async (tx) => {
      const owners = await tx.member.findMany({
        where: { tenantId, status: "ACTIVE", memberRoles: { some: { role: { isSystem: true, templateKey: "owner" } } } },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      const told = lostAt === undefined ? new Set<string>() : await toldOf(tx, tenantId, lostAt);
      const untold = owners.filter((o) => !told.has(o.id));
      await emit(tx, tenantId, {
        kind: "mail.given_up",
        entity: { type: GIVEN_UP_ENTITY, id: tenantId },
        receivers: new Map(untold.map((o) => [o.id, "OWNER" as const])),
        dedupeKey: `mail.given_up:${tenantId}`,
      });
      return untold.length;
    });
  } catch (e) {
    console.error(`outbox: tenant ${tenantId}: the owners were not told of mail given up: ${errorTag(e)}`);
    return null;
  }
}

/**
 * Who knows of the mail that was given up at `lostAt`: whoever has had a notice
 * since, or one that still stood in their inbox then, for a notice says what the
 * list holds when it is read. One that they had read or archived by then does not
 * say it, nor one they have put off until later.
 */
async function toldOf(tx: TenantDb, tenantId: string, lostAt: Date, now: Date = new Date()): Promise<ReadonlySet<string>> {
  const rows = await tx.notification.findMany({
    where: {
      tenantId,
      kind: "mail.given_up",
      receiverType: "MEMBER",
      OR: [
        // A minute's grace: the two times may be two clocks'.
        { createdAt: { gt: new Date(lostAt.getTime() - 60_000) } },
        {
          AND: [
            { OR: [{ readAt: null }, { readAt: { gt: lostAt } }] },
            { OR: [{ archivedAt: null }, { archivedAt: { gt: lostAt } }] },
            { OR: [{ snoozedTill: null }, { snoozedTill: { lte: now } }] },
          ],
        },
      ],
    },
    select: { receiverId: true },
  });
  return new Set(rows.map((r) => r.receiverId));
}

export type GivenUpCtx = { readonly tenantId: string; readonly actor: MemberActor };

export type GivenUpMail = {
  readonly id: string;
  /** The address it was for. */
  readonly to: string;
  /** The address it goes to if it is sent again, where that is another one by now. */
  readonly goesTo: string | null;
  /** What it was about: the subject such a mail has, in the reader's language; null for a kind this build does not know. */
  readonly about: string | null;
  /** When it was written, which is the day its sender remembers. */
  readonly writtenAt: Date;
};

export type GivenUpList = {
  readonly mails: readonly GivenUpMail[];
  /** Older ones the list does not show. */
  readonly more: number;
};

/** May this member read the list, and send from it? (`settings:edit` on all four gates, and every client within reach.) */
async function maySee(tx: TenantDb, ctx: GivenUpCtx): Promise<boolean> {
  const may = await accessibleCodes(tx, ctx.tenantId, ctx.actor, ["settings:edit"]);
  return may.has("settings:edit") && (await resolveScope(tx, ctx.actor)).all === true;
}

/** What the check before a mail goes needs to know of it (`mailsNow`). */
const ASKED_OF = { id: true, kind: true, receiverType: true, receiverId: true, params: true, createdAt: true } as const;

/** The list, newest first; null for a member who may not see it. */
export async function readGivenUpMail(ctx: GivenUpCtx, locale: string, now: Date = new Date()): Promise<GivenUpList | null> {
  return withTenant(ctx.tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    if (!(await maySee(tx, ctx))) return null;
    const where = listedWhere(ctx.tenantId, now);
    const rows = await tx.emailOutbox.findMany({
      where,
      select: { ...ASKED_OF, toEmail: true },
      orderBy: { id: "desc" },
      take: LISTED_AT_MOST,
    });
    if (rows.length === 0) return { mails: [], more: 0 };
    const all = rows.length < LISTED_AT_MOST ? rows.length : await tx.emailOutbox.count({ where });
    const answers = await mailsNow(tx, ctx.tenantId, rows);
    const { name } = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { name: true } });
    return {
      mails: rows.map((r) => {
        const mail = answers.get(r.id)!;
        const goesTo = mail.go && mail.to !== r.toEmail.toLowerCase() ? mail.to : null;
        return { id: r.id, to: r.toEmail, goesTo, about: mailSubject(r.kind, locale, name), writtenAt: r.createdAt };
      }),
      more: all - rows.length,
    };
  });
}

/** What became of the mails somebody asked to send again. */
export type SentAgain = {
  /** Back in the queue. */
  readonly again: number;
  /** Off the list, unsent: their person no longer has access. */
  readonly gone: number;
  /** Off the list, unsent: no longer so, or said by a newer mail. */
  readonly over: number;
  /** Off the list, unsent: a contract that has to be sent again itself, for its signer has another address by now. */
  readonly readdressed: number;
  /** Still in the list: a client's person who cannot sign in just now. They are invited or paused, or the portal is closed. */
  readonly away: number;
  /** Still in the list: nothing we send arrives at that address. */
  readonly blocked: number;
};

/**
 * SEND AGAIN: back into the queue, to the address the person has NOW. A mail is
 * most often refused for an address that was wrong, and correcting it is the
 * cure. Each starts as one that was tried once (`attempts: 1`), so that a
 * colleague's is still left out if they have seen in the inbox what it is about
 * (`workMailVerdict`), and is tried for its three days anew. It is not waited with
 * that long again: one three days old that finds the portal closed is back in the
 * list at the first asking.
 *
 * ASKED BEFORE IT GOES, as the worker asks (`mailsNow`), and the answer says
 * what came of it: what nobody can or need read any more leaves the list. What
 * waits for something STAYS in it: a person whose address was corrected must
 * first accept their invitation, one who is paused may be let in again, a closed
 * portal opened, and support can lift a block.
 *
 * Only what still stands in the list is touched (`status: "DEAD"`, in the
 * statements themselves): two people pressing at once send one mail.
 */
export async function sendGivenUpMailAgain(
  ctx: GivenUpCtx,
  /** Some of the list, or every mail it stands for. */
  which: readonly string[] | "all",
  now: Date = new Date(),
): Promise<SentAgain> {
  return withTenant(ctx.tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "settings:edit");
    if (!(await maySee(tx, ctx))) throw new AuthzError("FORBIDDEN");
    const rows = await tx.emailOutbox.findMany({
      where: { ...listedWhere(ctx.tenantId, now), ...(which === "all" ? {} : { id: { in: [...which] } }) },
      select: ASKED_OF,
      orderBy: { id: "asc" },
      take: SENT_AT_MOST,
    });
    const answers = await mailsNow(tx, ctx.tenantId, rows);
    const mayGo = rows.flatMap((r) => {
      const mail = answers.get(r.id)!;
      return mail.go ? [{ id: r.id, to: mail.to }] : [];
    });
    const blocked = await undeliverableAmong(tx, mayGo.map((m) => m.to));
    const going = mayGo.filter((m) => !blocked.has(m.to));
    const unsent = (why: WhyNot): string[] =>
      rows.flatMap((r) => {
        const mail = answers.get(r.id)!;
        return !mail.go && mail.why === why ? [r.id] : [];
      });

    // One statement however many: each row has an address of its own.
    const again =
      going.length === 0
        ? 0
        : await tx.$executeRaw`
            UPDATE email_outbox AS o
               SET status = 'QUEUED', to_email = m.to_email, attempts = 1, send_after = now(),
                   locked_at = NULL, last_error = NULL, updated_at = now()
              FROM unnest(${going.map((m) => m.id)}::text[], ${going.map((m) => m.to)}::text[]) AS m(id, to_email)
             WHERE o.tenant_id = ${ctx.tenantId} AND o.id = m.id AND o.status = 'DEAD'`;
    const offTheList = async (why: Exclude<WhyNot, "away" | "closed">): Promise<number> => {
      const { count } = await tx.emailOutbox.updateMany({
        where: { tenantId: ctx.tenantId, id: { in: unsent(why) }, status: "DEAD" },
        data: { status: "SKIPPED", lockedAt: null, lastError: NOT_SENT[why] },
      });
      return count;
    };
    const gone = await offTheList("gone");
    const over = await offTheList("over");
    const readdressed = await offTheList("readdressed");
    if (again + gone + over + readdressed > 0) {
      await record(tx, {
        action: "email.sent_again",
        targetType: GIVEN_UP_ENTITY,
        targetId: ctx.tenantId,
        metadata: { again, gone, over, readdressed },
      });
    }
    const away = unsent("away").length + unsent("closed").length;
    return { again, gone, over, readdressed, away, blocked: mayGo.length - going.length };
  });
}

/**
 * What the notice may name in the inbox (`src/notify/inbox.ts`), at read time:
 * the first address still waiting and how many more there are, with a link to the
 * list. For a reader who may see the list, and only while something is in it.
 */
export async function givenUpSubject(
  tx: TenantDb,
  ctx: GivenUpCtx,
  now: Date = new Date(),
): Promise<{ readonly title: string; readonly href: string } | null> {
  if (!(await maySee(tx, ctx))) return null;
  const where = listedWhere(ctx.tenantId, now);
  const newest = await tx.emailOutbox.findFirst({ where, select: { toEmail: true }, orderBy: { id: "desc" } });
  if (!newest) return null;
  const others = (await tx.emailOutbox.count({ where })) - 1;
  return { title: others > 0 ? `${newest.toEmail} +${others}` : newest.toEmail, href: "/settings/preferences#unsent" };
}
