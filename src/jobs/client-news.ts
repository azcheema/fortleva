import { withPlatform, withTenant, type TenantDb } from "@/db";
import { CONTACT_DIGEST_MAIL } from "@/notify/client-digest";
import { CLIENT_NEWS_MAIL, clientNewsKey, isNewsHour, NEWS_LASTS_MS, newsIsDue, summaryStillComes } from "@/notify/client-news";
import {
  DIGEST_DROPPED_UNWANTED,
  DIGEST_SENDING_TENANT_STATUSES,
  DIGEST_SETTLE_MS,
  isOnItsWay,
  ON_ITS_WAY,
  summaryThatTold,
} from "@/notify/digest";
import { resolvePortalModuleGates } from "@/portal";
import { readPreferences } from "@/preferences/service";

import { lockClientNews } from "./client-news-lock";
import { eachWorkspace } from "./each-workspace";

/**
 * THE MAIL OF THE SAME DAY — the job (slice 152; founder decision C119 (c)). WHEN
 * one goes and what it says are `src/notify/client-news.ts`'s; WHAT it counts is
 * `src/portal/day-news.ts`'s, as the person, just before it goes. This file
 * decides who is owed one now.
 *
 * It looks at what the agency has put to its clients in the last day: a comment,
 * a task handed over, an approval asked, a request answered or finished, an
 * update, a file. Somebody is owed a mail when there is anything of it they have
 * not been mailed about, once the agency has been still for half an hour. The
 * acts found here decide only THAT a mail is due; one that turns out to have
 * nothing to say to this person is dropped by the outbox. What the team wrote for
 * itself first and showed the client later was put to them when it was shown.
 *
 * WHO: every person at a client whom the portal admits, at a client not archived,
 * who has not stopped these mails (`emailLevel NONE`,
 * `src/notify/client-mail-choice.ts`) and whose address takes mail, in a
 * workspace that sends and has the mail on (`mail.clientNews`).
 *
 * NEW counts from their last mail of this kind (`toldUntil`), from their last Monday
 * summary, or from the day they came in, whichever is latest. ONE ON ITS WAY AT A TIME: while one waits for the mail service,
 * no other is made. When it has left at last, or was dropped or given up, the next
 * one tells of the days between, however many they were. Nor is one made while
 * Monday's summary waits: sent, it has told them; dropped for being late, it has
 * not. And one run at a time per workspace, or two kicks at once would each make
 * theirs.
 *
 * Asked by every light kick (five minutes) and, should that one stop coming, by
 * the hourly run. Discovery is the one cross-tenant read (`withPlatform`, ids
 * only); each workspace then runs as itself, for half a minute in all
 * (`eachWorkspace`), and one left over or failed is asked again five minutes later.
 */

const SYSTEM = { type: "system" } as const;
const SENDING = DIGEST_SENDING_TENANT_STATUSES as readonly string[];
/** The other run is done in a moment, or it hangs: then this one gives up, and the next is five minutes away. */
const LIMITS = { lockTimeoutMs: 5_000, timeoutMs: 20_000 } as const;
/** The mail itself goes after this, in the same kick. */
const BUDGET_MS = 30_000;

export async function runClientNews(
  now: Date = new Date(),
): Promise<{ tenants: number; enqueued: number; failed: number; outOfTime: boolean }> {
  const tenantIds = await withPlatform(
    { type: "system", job: "client-news" },
    "list sending tenants with client people who have portal access",
    async (tx) => {
      const rows = await tx.contact.findMany({
        where: {
          portalStatus: "ACTIVE",
          invitedAt: { not: null },
          tenant: { status: { in: [...DIGEST_SENDING_TENANT_STATUSES] } },
        },
        select: { tenantId: true },
        distinct: ["tenantId"],
      });
      return rows.map((r) => r.tenantId);
    },
  );
  let enqueued = 0;
  const went = await eachWorkspace("client-news", tenantIds, BUDGET_MS, async (tenantId) => {
    enqueued += await enqueueClientNews(tenantId, now);
  });
  return { tenants: tenantIds.length, enqueued, ...went };
}

/** Something the agency put to a client, and when: to all of its people, to one of them, or to those who may approve. */
type Act = { readonly clientId: string; readonly at: Date; readonly to: "all" | "main" | { readonly contactId: string } };

/**
 * What was put to these clients in `[from, until)`. In SEQUENCE, never a
 * `Promise.all` (AGENTS.md's standing trap). Wider than what a mail says is
 * allowed, narrower is not: an act missed here is a mail that never goes.
 */
async function actsOf(tx: TenantDb, tenantId: string, clientIds: readonly string[], from: Date, until: Date): Promise<readonly Act[]> {
  const then = { gte: from, lt: until };
  const shown = { tenantId, clientId: { in: [...clientIds] }, visibility: "CLIENT_VISIBLE" as const, portalEnabled: true };
  const acts: Act[] = [];
  const add = (clientId: string | null, at: Date | null, to: Act["to"] = "all"): void => {
    if (clientId !== null && at !== null) acts.push({ clientId, at, to });
  };

  const comments = await tx.comment.findMany({
    where: {
      ...shown,
      subjectType: "WORK_ITEM",
      authorContactId: null,
      deletedAt: null,
      OR: [{ sharedAt: then }, { sharedAt: null, createdAt: then }],
    },
    select: { clientId: true, createdAt: true, sharedAt: true },
  });
  for (const c of comments) add(c.clientId, c.sharedAt ?? c.createdAt);

  const handed = await tx.workItem.findMany({
    where: { ...shown, deletedAt: null, assigneeContactId: { not: null }, contactAskedAt: then },
    select: { clientId: true, contactAskedAt: true, assigneeContactId: true },
  });
  for (const t of handed) if (t.assigneeContactId !== null) add(t.clientId, t.contactAskedAt, { contactId: t.assigneeContactId });

  const answered = await tx.workItem.findMany({
    where: { ...shown, deletedAt: null, kind: "REQUEST", requestAnsweredAt: then },
    select: { clientId: true, requestAnsweredAt: true },
  });
  for (const t of answered) add(t.clientId, t.requestAnsweredAt);

  const finished = await tx.workItem.findMany({
    where: { ...shown, deletedAt: null, kind: "REQUEST", stateCategory: "DONE", completedAt: then },
    select: { clientId: true, completedAt: true },
  });
  for (const t of finished) add(t.clientId, t.completedAt);

  const updates = await tx.projectUpdate.findMany({
    where: { ...shown, status: "PUBLISHED", OR: [{ sharedAt: then }, { sharedAt: null, publishedAt: then }] },
    select: { clientId: true, publishedAt: true, sharedAt: true },
  });
  for (const u of updates) add(u.clientId, u.sharedAt ?? u.publishedAt);

  // A report has a mail of its own (`src/documents/report-mail.ts`), and an export is no client's.
  const files = { ...shown, deletedAt: null, kind: { in: ["GENERAL" as const, "DELIVERABLE" as const] } };
  // What their own people sent (slice 153) is no news to them. With a version of ours on
  // it, made while it was hidden from them, showing it again is.
  const shared = await tx.document.findMany({
    where: {
      ...files,
      sharedAt: then,
      OR: [{ createdByContactId: null }, { versions: { some: { uploadedByContactId: null } } }],
    },
    select: { clientId: true, sharedAt: true },
  });
  for (const d of shared) add(d.clientId, d.sharedAt);

  const versions = await tx.fileVersion.findMany({
    where: { tenantId, createdAt: then, uploadedByContactId: null, fileObject: { status: "COMMITTED" }, document: files },
    select: { createdAt: true, document: { select: { clientId: true } } },
  });
  for (const v of versions) add(v.document.clientId, v.createdAt);

  const deliverables = await tx.document.findMany({
    where: { ...files, approvalStatus: "PENDING", approvalRequestedAt: then },
    select: { clientId: true, approvalRequestedAt: true },
  });
  for (const d of deliverables) add(d.clientId, d.approvalRequestedAt, "main");

  // A version has no visibility of its own: from the ask on it is the client's to see.
  const launches = await tx.projectVersion.findMany({
    where: { tenantId, clientId: { in: [...clientIds] }, portalEnabled: true, approvalStatus: "PENDING", approvalRequestedAt: then },
    select: { clientId: true, approvalRequestedAt: true },
  });
  for (const v of launches) add(v.clientId, v.approvalRequestedAt, "main");
  return acts;
}

/**
 * How far one that is closed told: up to when it was made. Not at all, when it was
 * DROPPED because they were not to get it: paused, stopped, or at another address.
 * They are to get it again by now (`people`, by the outbox's own terms), and the
 * next one starts where that one did. One given up is counted as told: an address
 * that takes no mail would be written to for ever.
 */
function toldUntil(mail: { createdAt: Date; status: string; lastError: string | null; params: unknown }): Date {
  if (mail.status !== "SKIPPED" || mail.lastError !== DIGEST_DROPPED_UNWANTED) return mail.createdAt;
  const since = new Date(String((mail.params as { since?: unknown } | null)?.since));
  return Number.isFinite(since.getTime()) ? since : mail.createdAt;
}

const latest = (...dates: readonly (Date | null | undefined)[]): Date =>
  new Date(Math.max(...dates.map((d) => d?.getTime() ?? Number.NEGATIVE_INFINITY)));

/** Put this workspace's due mails into the queue; how many. Exported for the dbtest, which runs it for its own throwaway tenant. */
export async function enqueueClientNews(tenantId: string, now: Date): Promise<number> {
  // Closed to everybody: a mail whose button opens nothing. The job asks again.
  if ((await resolvePortalModuleGates(tenantId)).portal !== "ok") return 0;
  // Counted up to a minute ago, and the next one starts there (`DIGEST_SETTLE_MS`):
  // what was stamped just before a read and committed just after it is the next one's.
  const until = new Date(now.getTime() - DIGEST_SETTLE_MS);
  const from = new Date(now.getTime() - NEWS_LASTS_MS);

  return withTenant(tenantId, SYSTEM, async (tx) => {
    const tenant = await tx.tenant.findFirst({ where: { id: tenantId }, select: { status: true, defaultLocale: true } });
    if (!tenant || !SENDING.includes(tenant.status)) return 0;
    const settings = await readPreferences(tx, tenantId);
    if (!settings.mail.clientNews || !isNewsHour(now, settings.timezone, false)) return 0;
    await lockClientNews(tx, tenantId);

    const people = await tx.contact.findMany({
      where: { tenantId, portalStatus: "ACTIVE", invitedAt: { not: null }, client: { archivedAt: null } },
      select: { id: true, clientId: true, email: true, locale: true, portalProfile: true, activatedAt: true },
    });
    if (people.length === 0) return 0;
    const theirs = { tenantId, receiverType: "CONTACT" as const, receiverId: { in: people.map((p) => p.id) } };
    const waiting = new Set<string>();
    /** How far their last one told; days back, when it was closed only now. */
    const lastNews = new Map<string, Date>();
    for (const r of await tx.emailOutbox.findMany({
      where: {
        ...theirs,
        kind: CLIENT_NEWS_MAIL,
        // `updatedAt`: sent, dropped or given up in the last day, however long ago it was made.
        OR: [{ createdAt: { gte: from } }, { updatedAt: { gte: from } }, { status: { in: [...ON_ITS_WAY] } }],
      },
      select: { receiverId: true, createdAt: true, status: true, lastError: true, params: true },
      orderBy: [{ createdAt: "asc" }],
    })) {
      if (isOnItsWay(r.status)) waiting.add(r.receiverId);
      else lastNews.set(r.receiverId, toldUntil(r));
    }
    const earliest = new Date(Math.min(from.getTime(), ...[...lastNews.values()].map((at) => at.getTime())));
    const acts = await actsOf(tx, tenantId, [...new Set(people.map((p) => p.clientId))], earliest, until);
    if (acts.length === 0) return 0;

    const stoppedNews = new Set<string>();
    const stoppedSummary = new Set<string>();
    for (const p of await tx.notificationPreference.findMany({
      where: { ...theirs, OR: [{ emailLevel: "NONE" }, { digestCadence: "NONE" }] },
      select: { receiverId: true, emailLevel: true, digestCadence: true },
    })) {
      if (p.emailLevel === "NONE") stoppedNews.add(p.receiverId);
      if (p.digestCadence === "NONE") stoppedSummary.add(p.receiverId);
    }
    const refused = new Set(
      (
        await tx.emailSuppression.findMany({
          where: { email: { in: people.map((p) => p.email.toLowerCase()) } },
          select: { email: true },
        })
      ).map((s) => s.email),
    );
    const lastSummary = new Map<string, Date>();
    for (const s of await tx.emailOutbox.findMany({
      where: { ...theirs, kind: CONTACT_DIGEST_MAIL, createdAt: { gte: earliest }, ...summaryThatTold() },
      select: { receiverId: true, createdAt: true, status: true },
      orderBy: [{ createdAt: "asc" }],
    })) {
      if (isOnItsWay(s.status)) waiting.add(s.receiverId);
      else lastSummary.set(s.receiverId, s.createdAt);
    }

    const due = people.flatMap((p) => {
      if (stoppedNews.has(p.id) || waiting.has(p.id) || refused.has(p.email.toLowerCase())) return [];
      const getsSummary = settings.mail.clientSummary && !stoppedSummary.has(p.id);
      if (!isNewsHour(now, settings.timezone, summaryStillComes(getsSummary, lastSummary.get(p.id), now, settings.timezone))) return [];
      const since = latest(lastNews.get(p.id) ?? from, p.activatedAt, lastSummary.get(p.id));
      const untold = acts.filter(
        (a) =>
          a.clientId === p.clientId &&
          a.at >= since &&
          (a.to === "all" || (a.to === "main" ? p.portalProfile === "CONTACT_PRIMARY" : a.to.contactId === p.id)),
      );
      return newsIsDue(untold.map((a) => a.at), now) ? [{ person: p, since }] : [];
    });
    if (due.length === 0) return 0;

    const { count } = await tx.emailOutbox.createMany({
      data: due.map(({ person, since }) => ({
        tenantId,
        idempotencyKey: clientNewsKey(person.id, until),
        receiverType: "CONTACT" as const,
        receiverId: person.id,
        toEmail: person.email.toLowerCase(),
        kind: CLIENT_NEWS_MAIL,
        locale: (person.locale ?? tenant.defaultLocale) === "sv" ? "sv" : "en",
        // Times only: the outbox counts at send, as the person.
        params: { since: since.toISOString(), until: until.toISOString() },
        // Due at once, stated a minute back: an app clock ahead of the database's
        // cannot hold it out of the drain that follows.
        sendAfter: until,
        // Stated, not defaulted: the next one counts from exactly here.
        createdAt: until,
      })),
      skipDuplicates: true,
    });
    return count;
  }, LIMITS);
}
