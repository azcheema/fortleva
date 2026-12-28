"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { LOCALES } from "@/i18n/config";
import { caution, field, has, runForm, tickOf, type FormResult } from "@/lib/server-actions";
import { requireTenantContext } from "@/members/tenant-context";
import { sendGivenUpMailAgain } from "@/notify/given-up";
import { cancelReplyAddressRequest, removeReplyAddress, requestReplyAddressAndMail } from "@/notify/reply-address";
import { COMPANY_FACE_FIELDS, normalizeCompanyFace, updateCompanyFace } from "@/preferences/company";
import {
  CURRENCIES,
  DURATION_STYLES,
  setModuleEnabled,
  TIMEZONES,
  TOGGLEABLE_MODULES,
  updatePreferences,
  WEEK_STARTS,
  type PreferencePatch,
  type ToggleableModule,
} from "@/preferences/service";

import type { ProtectedResult } from "../protected-card";
import { pick as pickKeys, refusalOf, withCode } from "../with-code";

/**
 * Server actions for /settings/preferences. Tenant + actor come from
 * the session; the service authorizes (settings:edit /
 * settings:manage_modules ✦) and audits in one transaction. The
 * AutoForm posts the field that changed; only fields present are
 * written, and the service skips unchanged values.
 */

const PATH = "/settings/preferences";

const ctxOf = async () => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

const pick = <T extends string>(fd: FormData, name: string, allowed: readonly T[]): T | undefined => {
  if (!has(fd, name)) return undefined;
  const v = field(fd, name);
  return (allowed as readonly string[]).includes(v ?? "") ? (v as T) : undefined;
};

export async function updatePreferencesAction(formData: FormData): Promise<FormResult> {
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const patch: PreferencePatch = {
    defaultLocale: pick(formData, "defaultLocale", LOCALES),
    timezone: pick(formData, "timezone", TIMEZONES),
    weekStart: pick(formData, "weekStart", WEEK_STARTS),
    durationStyle: pick(formData, "durationStyle", DURATION_STYLES),
    currencyDefault: pick(formData, "currencyDefault", CURRENCIES),
    showIsoWeek: tickOf(formData, "showIsoWeek"),
  };
  // 2T time knobs; the numbers are whole hours.
  const time: NonNullable<PreferencePatch["time"]> = {};
  for (const k of ["shiftsEnabled", "allowOverlap", "allowAdhocEntries", "allowEntriesWithoutItem"] as const) {
    const on = tickOf(formData, `time.${k}`);
    if (on !== undefined) time[k] = on;
  }
  for (const k of ["autoStopHours", "nudgeHours", "shiftAutoStopHours"] as const) {
    if (!has(formData, `time.${k}`)) continue;
    // An emptied field is refused: skipped, it read "Saved" over the old hours.
    const raw = (field(formData, `time.${k}`) ?? "").trim();
    if (!/^\d+$/.test(raw)) return { ok: false, message: tCommon("invalidInput") };
    time[k] = Number(raw);
  }
  if (Object.keys(time).length > 0) patch.time = time;
  // Phase 5 slice 101 and slice 152: the clients' weekly summary, and their same-day mail.
  const clientSummary = tickOf(formData, "mail.clientSummary");
  if (clientSummary !== undefined) patch.mail = { ...patch.mail, clientSummary };
  const clientNews = tickOf(formData, "mail.clientNews");
  if (clientNews !== undefined) patch.mail = { ...patch.mail, clientNews };
  // Phase 7 slice 120: the monthly reports drafted by themselves.
  const draftMonthly = tickOf(formData, "reports.draftMonthly");
  if (draftMonthly !== undefined) patch.reports = { draftMonthly };
  // Phase 6 slice 121: the getting-started list on Home.
  const checklist = tickOf(formData, "onboarding.checklist");
  if (checklist !== undefined) patch.onboarding = { checklist };
  const r = await runForm(PATH, async () => {
    await updatePreferences(ctx, patch);
    return tCommon("saved");
  });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/**
 * "YOUR COMPANY" (slice 151; C119 (a)): the name and the privacy page a client
 * reads, with the code typed in the form. A value that cannot be saved is said
 * before the code is checked, so a typo spends none.
 */
export async function updateCompanyFaceAction(raw: unknown, code: unknown): Promise<ProtectedResult> {
  const patch = pickKeys(raw, COMPANY_FACE_FIELDS);
  if (!patch) return { ok: false, message: (await getTranslations("common"))("invalidInput") };
  const typo = await refusalOf(() => normalizeCompanyFace(patch));
  if (typo) return typo;
  const verified = await withCode(PATH, code);
  if (!("ctx" in verified)) return verified;
  const t = await getTranslations("settings");
  const r = await runForm(PATH, async () => {
    const changed = await updateCompanyFace(verified.ctx, patch);
    return changed.length === 0 ? t("protected.unchanged") : t("preferences.company.saved");
  });
  // Every page names the workspace: the team's menu, and what a member sees of the portal.
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

const moduleSchema = z.object({ module: z.string(), enabled: z.boolean() });

export async function setModuleEnabledAction(raw: {
  module: string;
  enabled: boolean;
}): Promise<FormResult> {
  const parsed = moduleSchema.safeParse(raw);
  const tCommon = await getTranslations("common");
  if (!parsed.success || !(TOGGLEABLE_MODULES as readonly string[]).includes(parsed.data.module)) {
    return { ok: false, message: tCommon("invalidInput") };
  }
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await setModuleEnabled(ctx, parsed.data.module as ToggleableModule, parsed.data.enabled);
    return tCommon("saved");
  });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/**
 * THE WORKSPACE'S REPLY ADDRESS (Phase 5 slice 100; founder decision C68 (c),
 * (f), (i)) — three verbs, each only parsing: `src/notify/reply-address.ts`
 * checks `settings:edit`, the address, the budgets, and audits. Asking for an
 * address MAILS a link to it and changes nothing else until somebody holding
 * that mailbox confirms; the answer says so. A refusal is a typed result the
 * card toasts, never a revert.
 */
export async function requestReplyAddressAction(rawEmail: unknown): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("settings.preferences.replies");
  const r = await runForm(PATH, async () => {
    const made = await requestReplyAddressAndMail({ tenantId: membership.tenantId, actor }, rawEmail);
    return t("sent", { email: made.email });
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

export async function cancelReplyAddressRequestAction(): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("settings.preferences.replies");
  const r = await runForm(PATH, async () => {
    await cancelReplyAddressRequest({ tenantId: membership.tenantId, actor });
    return t("cancelled");
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

export async function removeReplyAddressAction(): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("settings.preferences.replies");
  const r = await runForm(PATH, async () => {
    await removeReplyAddress({ tenantId: membership.tenantId, actor });
    return t("removed");
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

const unsentSchema = z.union([z.literal("all"), z.array(z.uuid()).min(1).max(50)]);

/**
 * MAIL THAT WAS GIVEN UP, SENT AGAIN (slice 146): one of the list, or all of it.
 * `src/notify/given-up.ts` checks and audits, and the answer says what came of
 * each: a plain success only when all of them go.
 */
export async function sendUnsentMailAgainAction(raw: unknown): Promise<FormResult> {
  const parsed = unsentSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: (await getTranslations("common"))("invalidInput") };
  const ctx = await ctxOf();
  const t = await getTranslations("settings.preferences.unsent");
  const r = await runForm(PATH, async () => {
    const done = await sendGivenUpMailAgain(ctx, parsed.data);
    const said = (["again", "gone", "over", "readdressed", "away", "blocked"] as const).flatMap((what) =>
      done[what] > 0 ? [t(`outcome.${what}`, { count: done[what] })] : [],
    );
    if (said.length === 0) return caution(t("none"));
    return said.length === 1 && done.again > 0 ? said[0]! : caution(said.join(" "));
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}
