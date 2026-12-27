"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { auth } from "@/auth";
import { getMemberSession, requireMemberSession } from "@/auth/session";
import { LOCALES } from "@/i18n/config";
import { runForm, type FormResult } from "@/lib/server-actions";
import { recordOwnProfileChange, setOwnTimezone } from "@/members/profile";
import { requireTenantContext } from "@/members/tenant-context";
import { TIMEZONES } from "@/preferences/config";

const schema = z.object({
  locale: z.union([z.literal(""), z.enum(LOCALES)]),
});

/**
 * Persist the member's UI language on their global identity
 * (User.locale — first step of locale resolution, UI.md §8). "" clears
 * the preference so the workspace default applies again. The user is
 * the session's, never a form parameter. Goes through Better Auth's
 * updateUser so the session cache sees the new value at once.
 */
export async function setLocaleAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  await requireMemberSession();
  const t = await getTranslations("account.language");
  const parsed = schema.safeParse({ locale: formData.get("locale") ?? "" });
  if (!parsed.success) return { ok: false, message: t("failed") };

  try {
    await auth.api.updateUser({
      headers: await headers(),
      body: { locale: parsed.data.locale === "" ? null : parsed.data.locale },
    });
  } catch {
    return { ok: false, message: t("failed") };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: t("saved") };
}

/** Palette "Switch language": same write, no form. */
export async function switchLocaleAction(locale: string): Promise<void> {
  await requireMemberSession();
  const parsed = z.enum(LOCALES).safeParse(locale);
  if (!parsed.success) return;
  await auth.api.updateUser({ headers: await headers(), body: { locale: parsed.data } });
  revalidatePath("/", "layout");
}

const nameSchema = z.object({
  // A tab or a line break that came with a paste is a space: others read this
  // name on one line, the operator's own terminal among them.
  name: z
    .string()
    .transform((typed) => typed.replace(/[\p{Cc}\s]+/gu, " ").trim())
    .pipe(z.string().min(1).max(80)),
});

/**
 * Display name on the global identity (User.name). The user is the
 * session's, never a form parameter. Goes through Better Auth's
 * updateUser so the session cache sees it immediately, then records
 * member.profile_updated in the active tenant's own log — the name is
 * what colleagues see, so its change belongs in the record they can
 * read. Field names only in the metadata, never the value. The name they
 * already have is not a change: nothing is written, nothing recorded.
 */
export async function setNameAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("account.name");
  const parsed = nameSchema.safeParse({ name: formData.get("name") ?? "" });
  if (!parsed.success) return { ok: false, message: t("invalid") };

  return runForm("/account", async () => {
    if ((await getMemberSession())?.user.name !== parsed.data.name) {
      await auth.api.updateUser({ headers: await headers(), body: { name: parsed.data.name } });
      await recordOwnProfileChange({ tenantId: membership.tenantId, actor }, "name");
    }
    revalidatePath("/", "layout");
    return t("saved");
  });
}

const timezoneSchema = z.object({
  timezone: z.union([z.literal(""), z.enum(TIMEZONES)]),
});

/**
 * Member.timezone for the active membership ("" clears it so the
 * workspace `ui.timezone` preference applies again). Own row only — the
 * member id comes from the session's active membership.
 */
export async function setTimezoneAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("account.timezone");
  const parsed = timezoneSchema.safeParse({ timezone: formData.get("timezone") ?? "" });
  if (!parsed.success) return { ok: false, message: t("failed") };
  const r = await runForm("/account", async () => {
    await setOwnTimezone(
      { tenantId: membership.tenantId, actor },
      parsed.data.timezone === "" ? null : parsed.data.timezone,
    );
    return t("saved");
  });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
