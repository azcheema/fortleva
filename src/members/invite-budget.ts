import type { TenantDb } from "@/db";
import { fail } from "@/lib/domain-error";

/**
 * HOW MANY INVITATIONS MAY GO OUT (SECURITY.md §4) — a teammate's and a client
 * person's counted together, since each is a mail from the product's own domain
 * to an address somebody typed: without a limit, one stolen sign-in could send as
 * many as it liked, and the domain's good name is everybody's.
 *
 * COUNTED IN THE AUDIT LOG, not among the invitations: a client person's go when
 * the person is deleted, and a count that falls with them is one that can be
 * reset. The audit row is written with the invitation and nobody can take it back.
 *
 * Asked before anything is written, behind one lock per workspace (two sent at
 * once would both see one too few); the window runs on the database's clock.
 *
 * A MEMBER'S DAY IS SHORTER THAN THE WORKSPACE'S, so nobody uses up the others'.
 */
export const INVITES_PER_HOUR = 20;
export const INVITES_PER_MEMBER_DAY = 60;
export const INVITES_PER_DAY = 100;

const HOUR_MS = 60 * 60_000;

/**
 * THE WORKSPACE'S INVITATIONS, ONE HAND AT A TIME. Whoever sends one, and whoever
 * ends or moves the access of a client's person, takes this first and reads
 * afterwards. Without it an invitation being written at that very moment is
 * missed: a statement that waited for a row looks again at that row, and at none
 * that was written meanwhile.
 *
 * Nobody takes a row of an invitation or of a person and then this key.
 */
export async function holdInvitations(tx: TenantDb, tenantId: string): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`
    WITH locked AS (SELECT pg_advisory_xact_lock(hashtext(${`invitations:${tenantId}`})))
    SELECT now() AS now FROM locked`;
  if (!rows[0]) throw new Error("holdInvitations: no clock row");
  return rows[0].now;
}

export async function assertInviteBudget(tx: TenantDb, tenantId: string, memberId: string): Promise<void> {
  const now = await holdInvitations(tx, tenantId);
  const sentSince = (ms: number, by?: string) =>
    tx.auditEvent.count({
      where: {
        tenantId,
        action: { in: ["member.invited", "contact.invited"] },
        createdAt: { gte: new Date(now.getTime() - ms) },
        ...(by ? { actorType: "MEMBER", actorId: by } : {}),
      },
    });
  if ((await sentSince(HOUR_MS, memberId)) >= INVITES_PER_HOUR) fail("INVITE_LIMITED", "hour");
  if ((await sentSince(24 * HOUR_MS, memberId)) >= INVITES_PER_MEMBER_DAY) fail("INVITE_LIMITED", "member day");
  if ((await sentSince(24 * HOUR_MS)) >= INVITES_PER_DAY) fail("INVITE_LIMITED", "day");
}
