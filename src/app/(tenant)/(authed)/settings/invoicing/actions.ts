"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";

import { field, runAction, runForm, type ActionResult, type FormResult } from "@/lib/server-actions";
import { requireTenantContext } from "@/members/tenant-context";
import {
  beginFortnoxConnect,
  checkFortnox,
  disconnectFortnox,
  fortnoxConnectBlocker,
  type FortnoxCheck,
  COMPANY_FIELDS,
  normalizeCompanyPatch,
  normalizePaymentPatch,
  PAYMENT_FIELDS,
  isBookkeepingField,
  setFirstInvoiceNumber,
  updateBookkeepingSettings,
  updateCompanyDetails,
  updateDefaultPaymentTerms,
  updatePaymentDetails,
  type CompanyPatch,
  type PaymentPatch,
} from "@/modules/invoicing";

import type { ProtectedResult } from "../protected-card";
import { pick, refusalOf, withCode } from "../with-code";

/**
 * Server actions for /settings/invoicing (Phase 4 slice 107). Tenant and
 * actor come from the session; `src/modules/invoicing/seller.ts` checks
 * `settings:edit`, the invoicing module and the factor's age, and audits.
 *
 * THE TWO PROTECTED CARDS carry the member's authenticator code IN THE FORM
 * (founder decisions C75 (h)–(j): "their authenticator code at that moment"):
 * `../with-code.ts`, shared with Settings → Preferences' company card.
 */

const PATH = "/settings/invoicing";

/** The company card's save: the fields edited since the form opened (blank removes one), with the code. */
export async function updateCompanyAction(raw: unknown, code: unknown): Promise<ProtectedResult> {
  const tCommon = await getTranslations("common");
  const t = await getTranslations("settings");
  const patch = pick(raw, COMPANY_FIELDS);
  if (!patch || ("fSkattApproved" in patch && typeof patch.fSkattApproved !== "boolean")) {
    return { ok: false, message: tCommon("invalidInput") };
  }
  for (const key of COMPANY_FIELDS) {
    if (key !== "fSkattApproved" && key in patch && typeof patch[key] === "boolean") return { ok: false, message: tCommon("invalidInput") };
  }
  const typo = await refusalOf(() => normalizeCompanyPatch(patch as CompanyPatch));
  if (typo) return typo;
  const verified = await withCode(PATH, code);
  if (!("ctx" in verified)) return verified;
  const r = await runForm(PATH, async () => {
    const changed = await updateCompanyDetails(verified.ctx, patch as CompanyPatch);
    return changed.length === 0 ? t("protected.unchanged") : t("invoicing.company.saved");
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

/** The payment card's save: the fields edited since the form opened (blank removes one), with the code. */
export async function updatePaymentAction(raw: unknown, code: unknown): Promise<ProtectedResult> {
  const tCommon = await getTranslations("common");
  const t = await getTranslations("settings");
  const patch = pick(raw, PAYMENT_FIELDS);
  if (!patch || Object.values(patch).some((v) => typeof v === "boolean")) return { ok: false, message: tCommon("invalidInput") };
  const typo = await refusalOf(() => normalizePaymentPatch(patch as PaymentPatch));
  if (typo) return typo;
  const verified = await withCode(PATH, code);
  if (!("ctx" in verified)) return verified;
  const r = await runForm(PATH, async () => {
    const changed = await updatePaymentDetails(verified.ctx, patch as PaymentPatch);
    return changed.length === 0 ? t("protected.unchanged") : t("invoicing.payment.saved");
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

/** The default payment terms (an AutoForm with one field). */
export async function updateTermsAction(formData: FormData): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const tCommon = await getTranslations("common");
  const r = await runForm(PATH, async () => {
    await updateDefaultPaymentTerms({ tenantId: membership.tenantId, actor }, field(formData, "paymentTermsDays"));
    return tCommon("saved");
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

/**
 * The first invoice number (slice 108, C76 (b)) — `invoice:manage_series` ✦:
 * a stale second factor sends the owner to the step-up page and back here
 * (`runForm`'s MFA_REQUIRED). Fixed once an invoice holds a number.
 */
export async function setFirstNumberAction(formData: FormData): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("settings.invoicing.numbering");
  const r = await runForm(PATH, async () => {
    await setFirstInvoiceNumber({ tenantId: membership.tenantId, actor }, field(formData, "firstNumber"));
    return t("saved");
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

/**
 * The Bookkeeping card (slice 111; C82): one field at a time — its name and
 * typed value. `settings:edit` + `invoice:view`; the method refused a change
 * once a file exists; audited with what changed (`bookkeeping.ts`).
 */
export async function updateBookkeepingAction(patch: unknown): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const tCommon = await getTranslations("common");
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, message: tCommon("invalidInput") };
  const entries = Object.entries(patch as Record<string, unknown>);
  if (entries.length === 0 || entries.some(([k, v]) => !isBookkeepingField(k) || typeof v !== "string")) {
    return { ok: false, message: tCommon("invalidInput") };
  }
  const r = await runForm(PATH, async () => {
    await updateBookkeepingSettings({ tenantId: membership.tenantId, actor }, Object.fromEntries(entries));
    return tCommon("saved");
  });
  if (r.ok) {
    revalidatePath(PATH);
    revalidatePath("/invoices/bookkeeping");
  }
  return r;
}

/**
 * "Connect to Fortnox" (slice 114; founder decision C89 (d)): the code typed
 * in the dialog — the protected cards' pattern above — then
 * `beginFortnoxConnect` writes the attempt and answers the consent screen's
 * address, which the card opens. Owners only (`invoice:connect_bookkeeping`
 * ✦); every refusal is a sentence.
 */
export async function beginFortnoxConnectAction(code: unknown): Promise<ActionResult<{ url: string }> & { codeChecked?: boolean }> {
  // A plain refusal (no org. number, connected already, not available) is
  // answered BEFORE the code is checked, so it never spends one of the
  // owner's six code attempts (the code review's 9).
  const { membership, actor } = await requireTenantContext();
  const blocked = await runAction(PATH, () => fortnoxConnectBlocker({ tenantId: membership.tenantId, actor }));
  if (!blocked.ok) return { ok: false, message: blocked.message, codeChecked: false };
  const verified = await withCode(PATH, code);
  if (!("ctx" in verified)) return { ok: false, message: verified.message, ...(verified.codeChecked === false ? { codeChecked: false } : {}) };
  return runAction(PATH, () => beginFortnoxConnect(verified.ctx));
}

/** "Disconnect…" (slice 114; C89 (d)): the code typed in the dialog; every owner is mailed. */
export async function disconnectFortnoxAction(code: unknown): Promise<ProtectedResult> {
  const t = await getTranslations("settings.invoicing.fortnox");
  const verified = await withCode(PATH, code);
  if (!("ctx" in verified)) return verified;
  const r = await runForm(PATH, async () => {
    await disconnectFortnox(verified.ctx);
    return t("disconnected");
  });
  if (r.ok) {
    revalidatePath(PATH);
    revalidatePath("/invoices/bookkeeping");
  }
  return r;
}

/** "Check again" (slice 114): read-only questions to the connected Fortnox company. */
export async function checkFortnoxAction(): Promise<ActionResult<FortnoxCheck>> {
  const { membership, actor } = await requireTenantContext();
  return runAction(PATH, () => checkFortnox({ tenantId: membership.tenantId, actor }));
}
