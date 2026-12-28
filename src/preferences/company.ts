import { lastChange, type LastChange } from "@/audit/last-change";
import { record } from "@/audit/record";
import { requireRecentMfa } from "@/authz/authorize";
import { withTenant, type TenantDb } from "@/db";
import { hasAccess, requireAccess } from "@/entitlements/resolver";
import { fail } from "@/lib/domain-error";
import { COMPANY_CHANGED_MAIL } from "@/notify/company-mail-key";
import { noticeToOwners } from "@/notify/owner-notice";

import { PORTAL_PREF_KEYS, privacyPageUrl, workspaceNameOf } from "./config";
import type { PreferenceCtx } from "./service";

/**
 * WHO THE AGENCY IS TO ITS CLIENTS (slice 151; founder decision C119 (a)): the
 * workspace's name and its own privacy page. The name is at the top of the
 * portal, in its sentences and the sender of every mail; the page is linked
 * under the form where a client gives their password.
 *
 * Changing either is therefore guarded as the bank details are (C75 (h)-(j),
 * `src/modules/invoicing/seller.ts`): `settings:edit` AND the member's
 * authenticator code typed in the form, no older than a minute, so that a
 * colleague's open sign-in is not enough to give the portal another company's
 * face; every active owner is mailed in the same transaction, whatever their
 * email level; and the card says who changed it and when.
 *
 * Storage: `Tenant.name`, and a `TenantPreference` row for the page (no row:
 * none). AUDIT: `tenant.company_changed`, with the old and the new value of
 * what changed. Nothing in it is secret: every client is shown both.
 */

export const COMPANY_FACE_FIELDS = ["name", "privacyUrl"] as const;
export type CompanyFaceField = (typeof COMPANY_FACE_FIELDS)[number];
/** Only the fields present are written; a privacy page that is null or blank is taken away. */
export type CompanyFacePatch = Partial<Record<CompanyFaceField, unknown>>;
type CompanyFace = { readonly name: string; readonly privacyUrl: string | null };

/** The code typed in the form, checked by the action seconds before: the invoice details' own window. */
export const COMPANY_STEP_UP_MINUTES = 1;

export type CompanyFaceCard = CompanyFace & { readonly changed: LastChange; readonly canEdit: boolean };

async function readCompanyFace(tx: TenantDb, tenantId: string): Promise<CompanyFace> {
  const tenant = await tx.tenant.findFirst({ where: { id: tenantId }, select: { name: true } });
  if (!tenant) return fail("INVALID_INPUT", "tenant");
  const page = await tx.tenantPreference.findFirst({
    where: { tenantId, key: PORTAL_PREF_KEYS.privacyUrl },
    select: { value: true },
  });
  return { name: tenant.name, privacyUrl: privacyPageUrl(page?.value) };
}

/** `settings:view`: the card, with who last changed it. */
export async function readCompanyFaceCard(ctx: PreferenceCtx): Promise<CompanyFaceCard> {
  return withTenant(ctx.tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "settings:view");
    const face = await readCompanyFace(tx, ctx.tenantId);
    const changed = await lastChange(tx, ctx.tenantId, "tenant.company_changed");
    return { ...face, changed, canEdit: await hasAccess(tx, ctx.tenantId, ctx.actor, "settings:edit") };
  });
}

/** Held to their shape; throws the refusal of the first that is not. */
export function normalizeCompanyFace(patch: CompanyFacePatch): Partial<CompanyFace> {
  const next: { name?: string; privacyUrl?: string | null } = {};
  if ("name" in patch) {
    const name = workspaceNameOf(patch.name);
    if (name === null) return fail("WORKSPACE_NAME_INVALID");
    next.name = name;
  }
  if ("privacyUrl" in patch) {
    const none = patch.privacyUrl === null || (typeof patch.privacyUrl === "string" && patch.privacyUrl.trim() === "");
    const url = none ? null : privacyPageUrl(patch.privacyUrl);
    if (url === null && !none) return fail("PRIVACY_URL_INVALID");
    next.privacyUrl = url;
  }
  return next;
}

/** `settings:edit` + the code typed in the form. Returns what changed; nothing changed writes nothing and tells nobody. */
export async function updateCompanyFace(
  ctx: PreferenceCtx,
  patch: CompanyFacePatch,
  now: Date = new Date(),
): Promise<CompanyFaceField[]> {
  const next = normalizeCompanyFace(patch);
  const { tenantId, actor } = ctx;
  return withTenant(tenantId, { type: "member", id: actor.memberId }, async (tx) => {
    await requireAccess(tx, tenantId, actor, "settings:edit");
    await requireRecentMfa(actor, COMPANY_STEP_UP_MINUTES);
    // Locked, so that two changes at once cannot each record the same "before".
    await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${tenantId} FOR NO KEY UPDATE`;
    const before = await readCompanyFace(tx, tenantId);
    const changed = COMPANY_FACE_FIELDS.filter((f) => f in next && next[f] !== before[f]);
    if (changed.length === 0) return [];
    if (changed.includes("name")) {
      await tx.tenant.update({ where: { id: tenantId }, data: { name: next.name }, select: { id: true } });
    }
    if (changed.includes("privacyUrl")) {
      const key = PORTAL_PREF_KEYS.privacyUrl;
      const value = next.privacyUrl ?? null;
      if (value === null) await tx.tenantPreference.deleteMany({ where: { tenantId, key } });
      else {
        await tx.tenantPreference.upsert({
          where: { tenantId_key: { tenantId, key } },
          create: { tenantId, key, value, updatedByMemberId: actor.memberId },
          update: { value, updatedByMemberId: actor.memberId },
          select: { id: true },
        });
      }
    }
    await record(tx, {
      action: "tenant.company_changed",
      targetType: "Tenant",
      targetId: tenantId,
      metadata: { changes: Object.fromEntries(changed.map((f) => [f, { from: before[f], to: next[f] ?? null }])) },
    });
    await noticeToOwners(tx, tenantId, { kind: COMPANY_CHANGED_MAIL, key: `company_changed:${now.toISOString()}` });
    return changed;
  });
}
