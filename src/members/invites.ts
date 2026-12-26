import { createHash, randomBytes } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import { withPlatform, type TenantDb } from "@/db";
import {
  STEP_UP_WINDOW_MINUTES,
  effectivePermissions,
  isProtectedCode,
  requireRecentMfa,
  type MemberActor,
} from "@/authz/authorize";
import { AuthzError, deny } from "@/authz/errors";
import { record } from "@/audit/record";
import { inviteUrl } from "@/auth";
import { requireAccess } from "@/entitlements/resolver";
import { fail } from "@/lib/domain-error";
import { send, type DeliveryOutcome } from "@/mailer";
import { MEMBER_INVITED_MAIL, MEMBER_JOINED_MAIL } from "@/notify/member-mail-keys";
import { noticeToOwners } from "@/notify/owner-notice";
import { resolveReplyAddress } from "@/notify/reply-address-resolve";

import { EscalationDenied, assertActorHoldsAll, runGuarded } from "./guards";
import { assertInviteBudget } from "./invite-budget";
import { missingFrom } from "./subset";

/**
 * Member invitations (ours, not Better Auth's — DATA_MODEL §6.1).
 * Raw tokens never touch the database: sha256 hash stored, link
 * carries the token once. Subset guard (AUTHZ.md §7.1): an inviter may
 * propose only roles whose combined permission set they hold.
 *
 * AN INVITATION IS A WAY IN, SO IT IS GUARDED LIKE ONE (slice 144): to a role
 * with a protected power it takes the inviter's code, as giving a member that
 * role does, and the owners are mailed; so are they when somebody joins. One
 * live invitation per address, and it lives no longer than its sender's own
 * right to send it (`rolesStillGiven`).
 */

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

/** Those of the named roles that exist, each with every code it gives. */
async function rolesWithCodes(tx: TenantDb, tenantId: string, roleIds: readonly string[]) {
  const roles = await tx.role.findMany({
    where: { tenantId, id: { in: [...roleIds] } },
    select: {
      id: true,
      rolePermissions: {
        where: { source: { not: "TENANT_REVOKE" } },
        select: { permission: { select: { code: true } } },
      },
    },
  });
  return roles.map((r) => ({ id: r.id, codes: r.rolePermissions.map((p) => p.permission.code) }));
}

type SentInvite = { readonly id: string; readonly proposedRoleIds: unknown; readonly invitedByMemberId: string };

/**
 * What each invitation gives TODAY: the roles it names that still exist, while
 * whoever sent it could still send it — else nothing, and its link is dead.
 * Somebody who has left, or lost a power, hands none on through a link they sent
 * before; and with every role it named deleted there is nothing to join as (that
 * person used to arrive as a member who could see nothing).
 */
export async function rolesStillGiven(
  tx: TenantDb,
  tenantId: string,
  invites: readonly SentInvite[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const named = new Map(invites.map((i) => [i.id, (i.proposedRoleIds as string[] | null) ?? []]));
  const roles = await rolesWithCodes(tx, tenantId, [...new Set([...named.values()].flat())]);
  const held = new Map<string, ReadonlySet<string>>();
  for (const by of new Set(invites.map((i) => i.invitedByMemberId))) {
    // Nothing at all for a member who is not ACTIVE.
    held.set(by, await effectivePermissions(tx, by));
  }
  return new Map(
    invites.map((i) => {
      const theirs = held.get(i.invitedByMemberId)!;
      const gives = roles.filter((r) => named.get(i.id)!.includes(r.id));
      const couldSend = theirs.has("member:invite") && gives.every((r) => missingFrom(theirs, r.codes).length === 0);
      return [i.id, couldSend ? gives.map((r) => r.id) : []];
    }),
  );
}

/**
 * The platform's transaction, for a helper written for a tenant's: the same
 * client, typed without its extension (`withTenant` does the same). It sees
 * EVERY workspace, so a helper handed it must name its tenant, or an id, in each
 * read — as the three given it here do.
 */
const acrossTenants = (tx: Prisma.TransactionClient): TenantDb => tx as unknown as TenantDb;

const givenBy = async (tx: TenantDb, invite: SentInvite & { readonly tenantId: string }) =>
  (await rolesStillGiven(tx, invite.tenantId, [invite])).get(invite.id)!;

export async function createInvite(input: {
  tenantId: string;
  /** From requireTenantContext() — carries the session's MFA posture. */
  actor: MemberActor;
  email: string;
  roleIds: string[];
}): Promise<{ inviteId: string; mailed: DeliveryOutcome }> {
  const email = input.email.trim().toLowerCase();
  const token = randomBytes(32).toString("base64url");
  const actorMemberId = input.actor.memberId;

  const { inviteId, replyTo } = await runGuarded(
    input.tenantId,
    input.actor,
    async (tx) => {
      await requireAccess(tx, input.tenantId, input.actor, "member:invite");

      const roles = await rolesWithCodes(tx, input.tenantId, input.roleIds);
      if (roles.length !== input.roleIds.length) {
        deny("NOT_FOUND", "unknown role in proposal");
      }

      // Subset guard: assigning a role grants its whole set — the
      // actor's effective set must be a superset (§7.1 rule 1).
      for (const role of roles) {
        await assertActorHoldsAll(tx, input.actor, role.codes, {
          rule: "grant_subset",
          targetType: "Role",
          targetId: role.id,
          detail: "cannot invite to a role you do not hold all of",
        });
      }

      // A role with a ✦ power is that power: `member:manage_roles` asks for a
      // code before it is given to a colleague, and an invitation gives it to
      // anybody with an address.
      const guarded = roles.some((r) => r.codes.some(isProtectedCode));
      if (guarded) await requireRecentMfa(input.actor, STEP_UP_WINDOW_MINUTES);

      const existingMember = await tx.member.findFirst({
        where: { user: { email } },
        select: { status: true },
      });
      if (existingMember) fail(existingMember.status === "ACTIVE" ? "MEMBER_ALREADY_HERE" : "MEMBER_SUSPENDED_HERE");

      await assertInviteBudget(tx, input.tenantId, actorMemberId);

      // One live invitation per address: sent again, the link in the first mail
      // stops working, and what the newer one says is what they join as.
      const { count: replaced } = await tx.memberInvite.updateMany({
        where: { tenantId: input.tenantId, email, status: "PENDING" },
        data: { status: "REVOKED" },
      });

      const invite = await tx.memberInvite.create({
        data: {
          tenantId: input.tenantId,
          email,
          proposedRoleIds: input.roleIds,
          tokenHash: hashToken(token),
          invitedByMemberId: actorMemberId,
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        },
      });

      await record(tx, {
        action: "member.invited",
        targetType: "MemberInvite",
        targetId: invite.id,
        metadata: { email, roleCount: input.roleIds.length, ...(replaced > 0 ? { replaced } : {}) },
      });
      if (guarded) {
        await noticeToOwners(tx, input.tenantId, { kind: MEMBER_INVITED_MAIL, key: `member_invited:${invite.id}` });
      }

      // Where a reply to the invitation goes: the workspace's own address
      // (Phase 5 slice 100, C68 (c)).
      return { inviteId: invite.id, replyTo: await resolveReplyAddress(tx, input.tenantId) };
    },
  ).catch((e: unknown) => {
    if (e instanceof EscalationDenied) fail("INVITE_ROLE_BEYOND_YOURS", e.detail);
    throw e;
  });

  // AFTER THE COMMIT, AND NEVER A THROW OVER IT (slice 103; the design
  // review's medium): the invitation exists whether or not its mail went, so a
  // failed send is an answer — "saved, not sent" — not an error page over a
  // row the member can see in the list. With a real transport that is an
  // everyday state (a throttle, an outage, SES's sandbox refusing an
  // unverified address); `contact-access.ts`'s invitation has always said so.
  // A blocked address (`send()` answers "suppressed", C71 (e)) is said too:
  // the list shows the invitation with the undelivered note.
  let mailed: DeliveryOutcome;
  try {
    mailed = await send({
      to: email,
      subject: "You have been invited to Fortleva",
      text: `You have been invited to a Fortleva workspace.\n\nAccept the invitation: ${inviteUrl(token)}\n\nThis link expires in 7 days.`,
      ...(replyTo ? { replyTo } : {}),
    });
  } catch (e) {
    // The NAME only: a transport's message may quote the address.
    console.error(`invites: the invitation mail could not be sent: ${e instanceof Error ? e.name : typeof e}`);
    mailed = "failed";
  }

  return { inviteId, mailed };
}

export type InvitePreview = {
  tenantName: string;
  email: string;
  status: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED";
  expired: boolean;
};

/** Token → preview for the acceptance page. Cross-tenant by nature
 * (the acceptor has no tenant context yet) — system path, read-only.
 * One that gives nothing any more reads as REVOKED, before anybody has made
 * an account for it. */
export async function previewInvite(token: string): Promise<InvitePreview | null> {
  return withPlatform(
    { type: "system", job: "invite-preview" },
    "resolve invite token for acceptance page",
    async (tx) => {
      const invite = await tx.memberInvite.findUnique({
        where: { tokenHash: hashToken(token) },
        include: { tenant: { select: { name: true } } },
      });
      if (!invite) return null;
      const dead = invite.status === "PENDING" && (await givenBy(acrossTenants(tx), invite)).length === 0;
      return {
        tenantName: invite.tenant.name,
        email: invite.email,
        status: dead ? "REVOKED" : invite.status,
        expired: invite.expiresAt.getTime() < Date.now(),
      };
    },
  );
}

/**
 * Acceptance: Member + MemberRole rows + status flip in ONE
 * transaction (DATA_MODEL §6.3). The signed-in user's email must match
 * the invitation — decision 6 keeps identities separate; an invite
 * never creates a portal identity (PLAN.md non-negotiable test).
 */
export async function acceptInvite(input: {
  token: string;
  userId: string;
  userEmail: string;
}): Promise<{ tenantId: string; memberId: string }> {
  return withPlatform(
    { type: "system", job: "invite-acceptance" },
    "accept member invitation",
    async (tx) => {
      const invite = await tx.memberInvite.findUnique({
        where: { tokenHash: hashToken(input.token) },
      });
      if (!invite) throw new AuthzError("NOT_FOUND");
      if (invite.status !== "PENDING") {
        throw new AuthzError("FORBIDDEN", `invite is ${invite.status}`);
      }
      // `expires_at` is what every reader goes by; the status is not stamped.
      if (invite.expiresAt.getTime() < Date.now()) throw new AuthzError("FORBIDDEN", "invite expired");
      if (invite.email !== input.userEmail.trim().toLowerCase()) {
        throw new AuthzError("FORBIDDEN", "invitation was issued to a different email");
      }

      const roleIds = await givenBy(acrossTenants(tx), invite);
      if (roleIds.length === 0) throw new AuthzError("FORBIDDEN", "the invitation gives nothing any more");

      // CONSUMED FIRST, AND ONLY WHILE IT IS PENDING: two presses, or a press and
      // the suspension that withdraws it, meet on this row and one of them wins.
      const { count } = await tx.memberInvite.updateMany({
        where: { id: invite.id, status: "PENDING" },
        data: { status: "ACCEPTED", acceptedAt: new Date() },
      });
      if (count === 0) throw new AuthzError("FORBIDDEN", "the invitation was used or withdrawn meanwhile");

      const here = await tx.member.findFirst({
        where: { tenantId: invite.tenantId, userId: input.userId },
        select: { id: true, status: true },
      });
      if (here) {
        // Already in, by another invitation to the same address. It changes
        // nothing about them: a suspension above all.
        if (here.status !== "ACTIVE") throw new AuthzError("FORBIDDEN", "the member is suspended");
        return { tenantId: invite.tenantId, memberId: here.id };
      }

      // Before the member exists, so nobody is mailed about themself.
      await noticeToOwners(acrossTenants(tx), invite.tenantId, {
        kind: MEMBER_JOINED_MAIL,
        key: `member_joined:${invite.id}`,
      });

      const member = await tx.member.create({
        data: {
          tenantId: invite.tenantId,
          userId: input.userId,
          invitedById: invite.invitedByMemberId,
        },
      });
      for (const roleId of roleIds) {
        await tx.memberRole.create({
          data: {
            tenantId: invite.tenantId,
            memberId: member.id,
            roleId,
            assignedById: invite.invitedByMemberId,
          },
        });
      }

      await tx.auditEvent.create({
        data: {
          tenantId: invite.tenantId,
          actorType: "MEMBER",
          actorId: input.userId,
          action: "member.joined",
          targetType: "Member",
          targetId: member.id,
          metadata: { inviteId: invite.id, roleCount: roleIds.length },
          visibility: "TENANT",
        },
      });

      return { tenantId: invite.tenantId, memberId: member.id };
    },
    { readOnly: false, targetTenantId: undefined },
  );
}
