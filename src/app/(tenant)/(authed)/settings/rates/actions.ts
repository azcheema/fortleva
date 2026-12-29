"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { safeNextPath } from "@/authz/redirects";
import { dayText } from "@/lib/format";
import { field, has, runForm, type FormResult } from "@/lib/server-actions";
import { isIsoDate } from "@/lib/week";
import { requireTenantContext } from "@/members/tenant-context";
import { closeRateCard, createRateCard, repriceRateCard, type Repriced, type TimeCtx } from "@/modules/time";
import { CURRENCIES, updatePreferences } from "@/preferences/service";

/**
 * Server actions for /settings/rates (PLAN.md 2T screens; DATA_MODEL.md
 * §6.15 "RateCard"). Thin: parse → service (which authorizes —
 * rate:manage_bill / rate:manage_cost ✦ + fresh factor / time:reprice /
 * settings:edit — and audits in one transaction) → revalidate. Tenant
 * and member come from the session, never from the form. A stale factor
 * on the ✦ half is navigation (step-up → back here), not a denial.
 */

const PATH = "/settings/rates";
const uuid = z.uuid();
const isoDate = z.string().refine(isIsoDate); // @/lib/week: shape AND a real date

const ctxOf = async (): Promise<TimeCtx> => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

/**
 * The form's returnTo: the client's Agreements tab posts the same
 * action, so a step-up redirect must land back on the page that asked.
 */
const returnToOf = (fd: FormData): string => safeReturnTo(field(fd, "returnTo"));
/** The same rule as every MFA redirect (safeNextPath): in-app paths only, never protocol-relative. */
const safeReturnTo = (raw: string | null | undefined): string => safeNextPath(raw, PATH);

const revalidate = (returnTo: string) => {
  revalidatePath(PATH);
  if (returnTo !== PATH) revalidatePath(returnTo);
};

/**
 * What became of the hours already logged. Those on an invoice or a draft are told of whenever
 * there are any: "none needed changing" stood over a draft that was then issued at the old
 * price. (Nothing in the product locks an hour, so no word of `skippedLocked`.)
 */
const loggedText = (
  t: Awaited<ReturnType<typeof getTranslations<"settings.rates">>>,
  { repriced, onInvoice, limited }: Repriced,
): string =>
  [
    repriced > 0 ? t("repriceForm.done", { repriced }) : onInvoice === 0 ? t("repriceForm.none") : null,
    onInvoice > 0 ? t("repriceForm.onInvoice", { count: onInvoice }) : null,
    limited ? t("repriceForm.limited") : null,
  ]
    .filter((s) => s !== null)
    .join(" ");

const createSchema = z.object({
  kind: z.enum(["BILL", "COST"]),
  scope: z.enum(["TENANT", "MEMBER", "PROJECT", "PROJECT_MEMBER", "SERVICE"]),
  memberId: uuid.nullable(),
  projectId: uuid.nullable(),
  serviceId: uuid.nullable(),
  amount: z.string().trim().min(1).max(20),
  currency: z.enum(CURRENCIES),
  effectiveFrom: isoDate,
  alsoLogged: z.boolean(),
});

export type RateFormState = { ok: boolean; message: string } | null;

const idOrNull = (fd: FormData, name: string): string | null => {
  const v = field(fd, name);
  return v && v.trim() !== "" ? v : null;
};

/** useActionState form: add a BILL or COST card, which takes over from the one that is there. */
export async function createRateCardAction(_prev: RateFormState, formData: FormData): Promise<RateFormState> {
  const t = await getTranslations("settings.rates");
  const tCommon = await getTranslations("common");
  const locale = await getLocale();
  const parsed = createSchema.safeParse({
    kind: field(formData, "kind"),
    scope: field(formData, "scope"),
    memberId: idOrNull(formData, "memberId"),
    projectId: idOrNull(formData, "projectId"),
    serviceId: idOrNull(formData, "serviceId"),
    amount: field(formData, "amount"),
    currency: field(formData, "currency"),
    effectiveFrom: field(formData, "effectiveFrom"),
    alsoLogged: has(formData, "alsoLogged"),
  });
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const input = parsed.data;
  const ctx = await ctxOf();
  const returnTo = returnToOf(formData);
  const r = await runForm(returnTo, async () => {
    // Every posted id goes to the service as it came, and the service refuses
    // one the scope does not carry. This action used to drop them: when the
    // scope select fell back to its first option under a member already picked,
    // that person's rate was saved as the WORKSPACE's, and said "added".
    const card = await createRateCard(ctx, input);
    const appliesTo = card.appliesTo ?? t("workspaceDefault");
    const date = dayText(locale, card.effectiveFrom);
    return [
      card.lastDay === null
        ? t("form.created", { appliesTo, date })
        : t("form.createdUntil", { appliesTo, date, last: dayText(locale, card.lastDay) }),
      // Said again, for a page from before somebody else's rate said nothing of it.
      card.tookOver ? t("form.tookOver") : null,
      card.outlasts === null ? null : t("form.outlasts", { last: dayText(locale, card.outlasts) }),
      card.logged ? loggedText(t, card.logged) : t("form.pinned"),
    ]
      .filter((s) => s !== null)
      .join(" ");
  });
  if (r.ok) revalidate(returnTo);
  if (r.ok && input.alsoLogged) revalidatePath("/projects", "layout");
  return r;
}

/** `lastDay` null takes the rate back: it then applies to no day. */
const closeSchema = z.object({ id: uuid, lastDay: isoDate.nullable(), returnTo: z.string().optional() });

export async function closeRateCardAction(raw: { id: string; lastDay: string | null; returnTo?: string }): Promise<FormResult> {
  const t = await getTranslations("settings.rates");
  const tCommon = await getTranslations("common");
  const parsed = closeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const returnTo = safeReturnTo(parsed.data.returnTo);
  const r = await runForm(returnTo, async () => {
    await closeRateCard(ctx, parsed.data.id, parsed.data.lastDay);
    return t(parsed.data.lastDay === null ? "takeBackForm.done" : "closeForm.closed");
  });
  if (r.ok) revalidate(returnTo);
  return r;
}

const repriceSchema = z.discriminatedUnion("mode", [
  z.object({ id: uuid, mode: z.literal("FROM_DATE"), fromDate: isoDate, returnTo: z.string().optional() }),
  z.object({ id: uuid, mode: z.literal("ALL_UNBILLED"), returnTo: z.string().optional() }),
]);

export async function repriceRateCardAction(
  raw: { id: string; mode: "FROM_DATE" | "ALL_UNBILLED"; fromDate?: string; returnTo?: string },
): Promise<FormResult> {
  const t = await getTranslations("settings.rates");
  const tCommon = await getTranslations("common");
  const parsed = repriceSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const input = parsed.data;
  const returnTo = safeReturnTo(input.returnTo);
  const r = await runForm(returnTo, async () =>
    loggedText(
      t,
      await repriceRateCard(ctx, {
        rateCardId: input.id,
        mode: input.mode,
        ...(input.mode === "FROM_DATE" ? { fromDate: input.fromDate } : {}),
      }),
    ),
  );
  if (r.ok) {
    revalidate(returnTo);
    revalidatePath("/projects", "layout");
  }
  return r;
}

/** settings:edit — the tenant's encrypted internal-cost layer on/off (finance.costRates.enabled). */
export async function setCostLayerAction(raw: { enabled: boolean }): Promise<FormResult> {
  const tCommon = await getTranslations("common");
  const parsed = z.object({ enabled: z.boolean() }).safeParse(raw);
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await updatePreferences(ctx, { finance: { costRatesEnabled: parsed.data.enabled } });
    return tCommon("saved");
  });
  if (r.ok) {
    revalidatePath(PATH);
    revalidatePath("/projects", "layout");
  }
  return r;
}
