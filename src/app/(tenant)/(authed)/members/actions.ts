"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import type { DeliveryOutcome } from "@/mailer";
import { createInvite } from "@/members/invites";
import {
  EscalationDenied,
  reactivateMember,
  revokeInvite,
  changeMemberRoles,
  suspendMember,
} from "@/members/admin";
import { requireTenantContext } from "@/members/tenant-context";
import { resetMemberTwoFactor, signOutMemberEverywhere } from "@/auth/member-reset";
import { signedOut } from "@/auth/session";
import { verifyStepUpWithHeaders } from "@/auth/step-up";
import { STEP_UP_WINDOW_MINUTES, factorNeeded } from "@/authz/authorize";
import { AuthzError, type MfaRemedy } from "@/authz/errors";
import { field, messageForError, type FormResult } from "@/lib/server-actions";
import { handleAuthzRedirect } from "@/authz/redirects";

const inviteSchema = z.object({
  email: z.email(),
  roleIds: z.array(z.string()).min(1),
});

/**
 * `caution`: the invitation is saved, but its mail did not go (slice 103).
 * `factor`: what a role with protected powers would ask of this member at the
 * next press — in every answer, since the page's own knowledge is from when it
 * was drawn. `asked`: it is what this press was refused for, whatever the page
 * believed of the roles that were ticked.
 */
export type InviteFormState = {
  ok: boolean;
  message: string;
  caution?: boolean;
  factor: MfaRemedy | null;
  asked?: true;
} | null;

export async function inviteMemberAction(
  _prev: InviteFormState,
  formData: FormData,
): Promise<InviteFormState> {
  const { membership, actor: signedIn } = await requireTenantContext();
  const t = await getTranslations("members");
  const tCommon = await getTranslations("common");
  const tStep = await getTranslations("account.stepUp");

  const parsed = inviteSchema.safeParse({
    email: formData.get("email"),
    roleIds: formData.getAll("roleIds").map(String),
  });
  let actor = signedIn;
  const says = (ok: boolean, message: string, isCaution?: true) => ({
    ok,
    message,
    factor: factorNeeded(actor, STEP_UP_WINDOW_MINUTES),
    ...(isCaution ? { caution: true } : {}),
  });
  const asks = (factor: MfaRemedy, message: string) => ({ ok: false, message, factor, asked: true as const });
  if (!parsed.success) {
    const roleIssue = parsed.error.issues.some((i) => i.path[0] === "roleIds");
    return says(false, roleIssue ? t("invite.pickRole") : tCommon("invalidInput"));
  }

  // THE CODE IS TYPED IN THE FORM: the page that asks for one everywhere else
  // is another page, and the address and the ticks would not be here on return.
  // One that was right is not asked for again, whatever else is refused.
  const code = (field(formData, "code") ?? "").trim();
  if (code !== "") {
    if (code.length < 6 || code.length > 32) return asks("step_up", tStep("enterCode"));
    const verified = await verifyStepUpWithHeaders(code, await headers());
    if (!verified.ok) {
      if (verified.reason === "no_session") return signedOut("/login");
      if (verified.reason === "not_enrolled") return asks("enrol", t("invite.needsFactor"));
      return asks("step_up", verified.reason === "rate_limited" ? tStep("tooManyAttempts") : tStep("mismatch"));
    }
    actor = { ...signedIn, mfa: { enrolled: true, verifiedAt: verified.verifiedAt } };
  }

  let mailed: DeliveryOutcome;
  try {
    ({ mailed } = await createInvite({
      tenantId: membership.tenantId,
      actor,
      email: parsed.data.email,
      roleIds: parsed.data.roleIds,
    }));
  } catch (e) {
    if (e instanceof AuthzError && e.reason === "MFA_REQUIRED") {
      return e.mfaRemedy === "enrol" ? asks("enrol", t("invite.needsFactor")) : asks("step_up", tStep("enterCode"));
    }
    const message = await messageForError(e);
    if (message) return says(false, message);
    throw e;
  }

  revalidatePath("/members");
  // The invitation is saved in every branch; what differs is whether its mail
  // went (slice 103) — a caution, never a failure, so the form does not read
  // as if nothing happened.
  const { email } = parsed.data;
  if (mailed === "suppressed") return says(true, t("invite.undeliverable", { email }), true);
  if (mailed === "failed") return says(true, t("invite.notSent", { email }), true);
  return says(true, t("invite.sent", { email }));
}

/** Shared state shape for the per-member admin forms. */
export type AdminFormState = { ok: boolean; message: string } | null;

const uuid = z.uuid();

/**
 * Runs an admin mutation with the standard denial handling: MFA_REQUIRED
 * → step-up/enrolment redirect (member:manage_roles is ✦, the first real
 * ✦ path in the UI); every other refusal in the member's language, and the page
 * is read again, since what it showed is often why (an invitation accepted a
 * moment ago); anything else rethrows.
 */
async function runAdmin(fn: () => Promise<string>): Promise<FormResult> {
  let refusal: string | null;
  try {
    const message = await fn();
    revalidatePath("/members");
    return { ok: true, message };
  } catch (e) {
    handleAuthzRedirect(e, "/members", true);
    refusal = e instanceof EscalationDenied ? (await getTranslations("members"))(beyond(e.audit.rule)) : await messageForError(e);
    if (!refusal) throw e;
  }
  revalidatePath("/members");
  return { ok: false, message: refusal };
}

/** What a member may not do to somebody who holds more than they do, in the words of what they tried. */
const beyond = (rule: string) => {
  if (rule === "last_owner") return "roles.lastOwner";
  return rule === "reset_subset" ? "security.beyondYours" : "roles.beyondYours";
};

const roleIdsOf = (formData: FormData, name: "add" | "remove") =>
  z.array(uuid).safeParse(formData.getAll(name).map(String));

/** The boxes that were changed, and only those (`useTicks`). */
export async function changeMemberRolesAction(
  _prev: AdminFormState,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("members");
  const tCommon = await getTranslations("common");
  const memberId = uuid.safeParse(formData.get("memberId"));
  const add = roleIdsOf(formData, "add");
  const remove = roleIdsOf(formData, "remove");
  if (!memberId.success || !add.success || !remove.success) return { ok: false, message: tCommon("invalidInput") };
  return runAdmin(async () => {
    const r = await changeMemberRoles({
      tenantId: membership.tenantId,
      actor,
      memberId: memberId.data,
      add: add.data,
      remove: remove.data,
    });
    const n = r.added.length + r.removed.length;
    return n === 0
      ? t("roles.noChanges")
      : t("roles.updated", { added: r.added.length, removed: r.removed.length });
  });
}

export async function setMemberStatusAction(
  _prev: AdminFormState,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("members");
  const tCommon = await getTranslations("common");
  const memberId = uuid.safeParse(formData.get("memberId"));
  const op = formData.get("op");
  if (!memberId.success || (op !== "suspend" && op !== "reactivate")) {
    return { ok: false, message: tCommon("invalidInput") };
  }
  return runAdmin(async () => {
    if (op === "suspend") {
      const { flagged, revoked, invites } = await suspendMember({
        tenantId: membership.tenantId,
        actor,
        memberId: memberId.data,
      });
      // No number: it would count logins across the whole workspace, some
      // past a scoped remover's reach. `/vault` gives each reader their own
      // count (slice 94's reviews). Cancelled links are SAID (C62 (a)): a
      // link meant for a client is sent again by a colleague, who must know.
      const said = t(
        revoked > 0 ? "status.suspendedLinks" : flagged === 0 ? "status.suspended" : "status.suspendedFlagged",
      );
      if (invites === 0) return said;
      // So is a withdrawn invitation: whoever it was for has to be asked again.
      return `${said.replace(/\.$/, "")}. ${t("status.invitesWithdrawn", { count: invites })}`;
    }
    await reactivateMember({ tenantId: membership.tenantId, actor, memberId: memberId.data });
    return t("status.reactivated");
  });
}

export async function revokeInviteAction(
  _prev: AdminFormState,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("members");
  const tCommon = await getTranslations("common");
  const inviteId = uuid.safeParse(formData.get("inviteId"));
  if (!inviteId.success) return { ok: false, message: tCommon("invalidInput") };
  return runAdmin(async () => {
    await revokeInvite({ tenantId: membership.tenantId, actor, inviteId: inviteId.data });
    return t("pending.revoked");
  });
}

/**
 * An owner's two verbs on a teammate's sign-in (slice 84, founder decision
 * C50; `@/auth/member-reset`): reset their two-factor, or sign them out
 * on every device.
 */
export async function resetMemberTwoFactorAction(memberId: unknown): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("members.security");
  const tCommon = await getTranslations("common");
  // A string first: a server action's argument can decode into an object.
  const id = uuid.safeParse(typeof memberId === "string" ? memberId : null);
  if (!id.success) return { ok: false, message: tCommon("invalidInput") };
  return runAdmin(async () => {
    await resetMemberTwoFactor({ tenantId: membership.tenantId, actor, memberId: id.data });
    return t("resetDone");
  });
}

export async function signOutMemberEverywhereAction(memberId: unknown): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("members.security");
  const tCommon = await getTranslations("common");
  const id = uuid.safeParse(typeof memberId === "string" ? memberId : null);
  if (!id.success) return { ok: false, message: tCommon("invalidInput") };
  return runAdmin(async () => {
    await signOutMemberEverywhere({ tenantId: membership.tenantId, actor, memberId: id.data });
    return t("signedOut");
  });
}
