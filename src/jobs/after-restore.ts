import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { AUDIT_EVENTS } from "@/audit/catalog";
import { platformAuditRow } from "@/audit/platform-record";
import { withPlatform } from "@/db";
import type { Prisma } from "@/generated/prisma/client";
import { askWaitState, isAnswerable } from "@/lib/ask-and-wait";
import { SEALED_RULES } from "@/modules/vault";
import { REPLY_TO_PENDING_KEY } from "@/notify/reply-address-resolve";
import { VAULT_PREF_KEYS, moduleKey } from "@/preferences/config";

import type { ChangesCompared, Restored } from "./after-restore-policy";

/**
 * AFTER A DATABASE WAS BROUGHT BACK as it was at an earlier time (C118; RUNBOOK
 * §4), by a backup of ours or by the hosting's own way back: WHAT WAS TRUE THEN
 * AND MUST NOT BE TRUE AGAIN. Run once through `scripts/after-restore.ts`, before
 * anybody is let in, by nothing in the product (`src/db/import-boundary.test.ts`).
 *
 *  - CLIENTS' PEOPLE ARE PAUSED, everyone who could sign in. What was hidden from
 *    a client since then is marked as shown again, a contract that was withdrawn is
 *    out to be signed again, whoever was taken out has access again, and nothing in
 *    this database knows. The owner puts a client's things right and then lets its
 *    people in, one by one. The PORTAL stays as it was: to close it would take away
 *    the very screens this needs (a project's Client portal tab, "End access"), and to open
 *    it again would let everybody in at once.
 *  - EVERYBODY IS SIGNED OUT. A sign-in that was ended since then, because a
 *    laptop was stolen, would be one again. A backup of ours holds none; the
 *    hosting's holds them all.
 *  - WHAT WAITED TO BE USED IS ENDED: links to a new password, sign-ins past the
 *    password, devices that were trusted, a reply address nobody had confirmed,
 *    invitations. Some of them have been used or taken back since.
 *  - LINKS TO A LOGIN ARE STOPPED, by the workspace's own stamp for it
 *    (`vault.shareLinksStoppedAt`), which leaves the record of who was sent what.
 *    One that has been opened since could be opened again.
 *  - MAIL THAT WAITED IS HELD BACK. Most of it has gone out since, and a client
 *    would get the same invoice twice. It is given up, not deleted: Settings >
 *    Workspace lists it, each with "Send again".
 *  - A PROGRESS POST THAT WAITED FOR ITS HOUR is a draft without one. It may have
 *    gone out since, or been taken back.
 *
 * What only a person can judge is counted and said (`./after-restore-policy`):
 * somebody who was taken out since, a client's ask to open their sealed logins
 * (only a person who may answer it can end one: the database's own rule), the
 * invoice numbers, what is booked.
 *
 * ONE TRANSACTION. ONCE: a second time it would end what people have begun since,
 * so it says when it was run before, and a look is enough to have its list again.
 * What an earlier run has written down goes into that list: the moment it named (a
 * sign-in after it is something somebody did, too), what it ended, and whom it has
 * paused and nobody has let in since. Left out, or taken for somebody the owner had
 * paused, they would stay locked out for good.
 */

/** Everybody, or a test's own workspaces in a database that has everybody's. */
export type RestoredScope = "everybody" | { readonly tenantIds: readonly string[] };

const HELD_BACK = "held back: the database was brought back as it was before this was sent";
const LINKS_STOPPED = VAULT_PREF_KEYS.shareLinksStoppedAt;

/** What a run has written down about itself. */
const RUN = z.object({
  until: z.coerce.date().nullable().catch(null),
  invitations: z.number().catch(0),
  shareLinks: z.number().catch(0),
  mails: z.number().catch(0),
  posts: z.number().catch(0),
  workspaces: z.array(z.string()).catch([]),
});
/** One this cannot read was a run all the same. */
const runOf = (metadata: unknown): z.infer<typeof RUN> => RUN.safeParse(metadata).data ?? RUN.parse({});
/** Whom it has paused, as its row in the workspace's own log says. */
const pausedBy = (metadata: unknown): readonly string[] => z.object({ paused: z.array(z.string()) }).safeParse(metadata).data?.paused ?? [];
/** A new reply address nobody has confirmed: until when its link works. */
const waitsUntil = (pending: unknown): Date | null => z.object({ expiresAt: z.coerce.date() }).safeParse(pending).data?.expiresAt ?? null;

/**
 * A database that was brought back has the tables of its own time, and this
 * program reads and writes today's.
 */
export async function compareChanges(folder = join(process.cwd(), "prisma", "migrations")): Promise<ChangesCompared> {
  const known = (await readdir(folder, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const done = await withPlatform(
    { type: "system", job: "after-restore" },
    "are the tables of this database the ones this program knows?",
    (tx) => tx.$queryRaw<{ name: string }[]>`
      SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
  );
  const [here, there] = [new Set(known), new Set(done.map((row) => row.name))];
  return { missing: known.filter((name) => !there.has(name)).sort(), unknown: [...there].filter((name) => !here.has(name)).sort() };
}

async function whereOf(tx: Prisma.TransactionClient, scope: RestoredScope) {
  if (scope === "everybody") {
    return { tenant: {}, inTenant: {}, session: {}, contactSession: {}, verification: {}, contactVerification: {} };
  }
  const tenantId = { in: [...scope.tenantIds] };
  const members = await tx.member.findMany({ where: { tenantId }, select: { userId: true } });
  const contacts = await tx.contact.findMany({ where: { tenantId }, select: { id: true } });
  const userIds = { in: members.map((m) => m.userId) };
  const contactIds = { in: contacts.map((c) => c.id) };
  return {
    tenant: { id: tenantId },
    inTenant: { tenantId },
    session: { userId: userIds },
    contactSession: { contactId: contactIds },
    verification: { value: userIds },
    contactVerification: { value: contactIds },
  };
}

export async function afterRestore(request: { readonly scope: RestoredScope; readonly dryRun: boolean }): Promise<Restored> {
  const { dryRun, scope } = request;
  return withPlatform(
    { type: "system", job: "after-restore" },
    `${dryRun ? "(only looked) " : ""}a database was brought back: end what was true then and must not be true again`,
    async (tx): Promise<Restored> => {
      const where = await whereOf(tx, scope);
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      if (!clock) throw new Error("the database did not say what time it is");
      const live = { expiresAt: { gt: clock.now } };

      // Read before anything is written, or it would be what this wrote. What the
      // server does by itself is nobody's work, and the seed has just done some.
      const last = await tx.auditEvent.findFirst({
        where: { ...where.inTenant, NOT: { tenantId: null }, actorType: { not: "SYSTEM" } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      const until = last?.createdAt ?? null;
      const runs = (
        await tx.auditEvent.findMany({
          where: { tenantId: null, action: "platform.brought_back" },
          orderBy: { createdAt: "asc" },
          select: { createdAt: true, metadata: true },
        })
      )
        .map((row) => ({ at: row.createdAt, ...runOf(row.metadata) }))
        .filter((run) => scope === "everybody" || run.workspaces.some((id) => scope.tenantIds.includes(id)));
      const tenants = await tx.tenant.findMany({
        where: where.tenant,
        // One series a workspace, whatever the relation's shape says (C76).
        select: { id: true, name: true, invoiceSeries: { select: { firstNumber: true, nextNumber: true } } },
        orderBy: { name: "asc" },
      });
      const preferences = await tx.tenantPreference.findMany({
        where: { ...where.inTenant, key: { in: [moduleKey("portal"), moduleKey("invoicing"), LINKS_STOPPED, REPLY_TO_PENDING_KEY] } },
        select: { tenantId: true, key: true, value: true },
      });
      const preference = (tenantId: string, key: string): unknown => preferences.find((row) => row.tenantId === tenantId && row.key === key)?.value;
      // No row is an open one (`preferenceOn`, `src/entitlements/resolver.ts`).
      const isOpen = (tenantId: string, module: "portal" | "invoicing"): boolean => preference(tenantId, moduleKey(module)) !== false;
      const connected = await tx.integrationConnection.findMany({
        where: { ...where.inTenant, provider: "FORTNOX", status: { in: ["ACTIVE", "BROKEN"] } },
        select: { tenantId: true, createdAt: true },
      });
      const withClients = await tx.client.findMany({ where: where.inTenant, distinct: ["tenantId"], select: { tenantId: true } });
      // Those paused already are named, with their client: whoever lets people in again must leave them out.
      const people = await tx.contact.findMany({
        where: { ...where.inTenant, portalStatus: { in: ["ACTIVE", "SUSPENDED"] } },
        select: { id: true, tenantId: true, name: true, portalStatus: true, client: { select: { name: true } } },
        orderBy: [{ client: { name: "asc" } }, { name: "asc" }],
      });
      // Not among them is whom an earlier run paused, unless somebody has paused them after it, which takes letting them in first.
      const told = await tx.auditEvent.findMany({ where: { ...where.inTenant, action: "tenant.brought_back" }, select: { createdAt: true, metadata: true } });
      const pauses = await tx.auditEvent.findMany({ where: { ...where.inTenant, action: "contact.suspended" }, select: { targetId: true, createdAt: true } });
      const ours = new Set(
        told.flatMap((run) => pausedBy(run.metadata).filter((id) => !pauses.some((pause) => pause.targetId === id && pause.createdAt > run.createdAt))),
      );
      const suspended = (tenantId: string, byThis: boolean): string[] =>
        people.filter((p) => p.tenantId === tenantId && p.portalStatus === "SUSPENDED" && ours.has(p.id) === byThis).map((p) => `${p.name} (${p.client.name})`);
      const asks = (
        await tx.sealedOpenRequest.findMany({
          where: { ...where.inTenant, deniedAt: null, withdrawnAt: null },
          select: {
            tenantId: true,
            client: { select: { name: true } },
            askedAt: true,
            waitDays: true,
            confirmedAt: true,
            approvedAt: true,
            deniedAt: true,
            withdrawnAt: true,
            opensAt: true,
            openUntil: true,
          },
        })
      ).map((ask) => ({ tenantId: ask.tenantId, client: ask.client.name, state: askWaitState(ask, SEALED_RULES, clock.now) }));

      const signIns =
        (await tx.session.count({ where: { ...where.session, ...live } })) +
        (await tx.contactSession.count({ where: { ...where.contactSession, ...live } }));
      const waiting =
        (await tx.verification.count({ where: { ...where.verification, ...live } })) +
        (await tx.contactVerification.count({ where: { ...where.contactVerification, ...live } })) +
        preferences.filter((row) => row.key === REPLY_TO_PENDING_KEY && (waitsUntil(row.value) ?? clock.now) > clock.now).length;
      const open = { ...where.inTenant, status: "PENDING", ...live } as const;
      const invitations = (await tx.memberInvite.count({ where: open })) + (await tx.contactInvite.count({ where: open }));

      const unopened = (
        await tx.credentialShareLink.findMany({
          where: { ...where.inTenant, viewedAt: null, revokedAt: null, ...live },
          select: { tenantId: true, createdAt: true },
        })
      ).filter((link) => {
        const stopped = preference(link.tenantId, LINKS_STOPPED);
        return typeof stopped !== "string" || link.createdAt > new Date(stopped);
      });
      const unsent = { ...where.inTenant, status: { in: ["QUEUED", "SENDING", "FAILED"] } } satisfies Prisma.EmailOutboxWhereInput;
      const mails = await tx.emailOutbox.count({ where: unsent });
      const scheduled = { ...where.inTenant, status: "DRAFT", scheduledFor: { not: null } } as const;
      const posts = await tx.projectUpdate.count({ where: scheduled });

      const found: Restored = {
        until,
        runs,
        signIns,
        waiting,
        invitations,
        shareLinks: unopened.length,
        mails,
        posts,
        workspaces: tenants.map(({ id, name, invoiceSeries: [series] }) => ({
          name,
          people: people.filter((p) => p.tenantId === id && p.portalStatus === "ACTIVE").length,
          stillPaused: suspended(id, true),
          pausedBefore: suspended(id, false),
          clients: withClients.some((c) => c.tenantId === id),
          portal: isOpen(id, "portal"),
          invoicing: isOpen(id, "invoicing"),
          sealedAsks: asks.filter((ask) => ask.tenantId === id && isAnswerable(ask.state.kind)).length,
          sealedOpening: asks.flatMap(({ tenantId, client, state }) => (tenantId === id && state.kind === "opening" ? [{ client, at: state.opensAt }] : [])),
          sealedOpen: asks.flatMap(({ tenantId, client, state }) => (tenantId === id && state.kind === "open" ? [{ client, until: state.openUntil }] : [])),
          fortnox: connected.find((c) => c.tenantId === id)?.createdAt ?? null,
          nextInvoice: series !== undefined && series.nextNumber > series.firstNumber ? series.nextNumber : null,
        })),
      };
      if (dryRun) return found;

      await tx.contact.updateMany({ where: { ...where.inTenant, portalStatus: "ACTIVE" }, data: { portalStatus: "SUSPENDED" } });
      await tx.session.deleteMany({ where: where.session });
      await tx.contactSession.deleteMany({ where: where.contactSession });
      await tx.verification.deleteMany({ where: where.verification });
      await tx.contactVerification.deleteMany({ where: where.contactVerification });
      await tx.tenantPreference.deleteMany({ where: { ...where.inTenant, key: REPLY_TO_PENDING_KEY } });
      await tx.memberInvite.updateMany({ where: open, data: { status: "REVOKED" } });
      await tx.contactInvite.updateMany({ where: open, data: { status: "REVOKED" } });
      const stopped = { key: LINKS_STOPPED, value: clock.now.toISOString() };
      for (const tenantId of new Set(unopened.map((link) => link.tenantId))) {
        await tx.tenantPreference.upsert({
          where: { tenantId_key: { tenantId, key: stopped.key } },
          create: { tenantId, ...stopped },
          update: { value: stopped.value, updatedByMemberId: null },
          select: { id: true },
        });
      }
      await tx.emailOutbox.updateMany({
        where: unsent,
        // Never tried, as this database has it: the health check asks what a service refused.
        data: { status: "DEAD", attempts: 0, lockedAt: null, lastError: HELD_BACK },
      });
      await tx.projectUpdate.updateMany({ where: scheduled, data: { scheduledFor: null, scheduledByMemberId: null, scheduledVisibility: null } });

      const pausedNow = people.filter((p) => p.portalStatus === "ACTIVE");
      const metadata = {
        until: until?.toISOString() ?? null,
        signIns,
        people: pausedNow.length,
        waiting,
        invitations,
        shareLinks: found.shareLinks,
        mails,
        posts,
        workspaces: tenants.map((t) => t.id),
      };
      await tx.auditEvent.create({
        data: platformAuditRow({ action: "platform.brought_back", actorUserId: null, metadata }),
        select: { id: true },
      });
      // In every workspace's own log, since its people will miss what they did; with
      // whom this paused, which tells them from those who were paused before.
      for (const tenant of tenants) {
        await tx.auditEvent.create({
          data: {
            tenantId: tenant.id,
            actorType: "SYSTEM",
            action: "tenant.brought_back",
            targetType: "Tenant",
            targetId: tenant.id,
            metadata: { until: metadata.until, paused: pausedNow.filter((p) => p.tenantId === tenant.id).map((p) => p.id) },
            visibility: AUDIT_EVENTS["tenant.brought_back"].visibility,
          },
          select: { id: true },
        });
      }
      return found;
    },
    { readOnly: dryRun, timeoutMs: 60_000 },
  );
}
