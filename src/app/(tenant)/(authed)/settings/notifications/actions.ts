"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";

import { field, runForm, tickOf, type FormResult } from "@/lib/server-actions";
import { requireTenantContext } from "@/members/tenant-context";
import { isEmailLevel } from "@/notify/catalog";
import { isDigestCadence } from "@/notify/digest";
import { isDigestHour, isDigestWeekday, updateOwnPreferences } from "@/notify/preferences";
import { isQuietHour } from "@/notify/quiet-hours";

/** A whole number from the form, or null — never NaN, never "". */
const numberField = (fd: FormData, name: string): number | null => {
  const raw = field(fd, name);
  if (raw === null || !/^\d{1,2}$/.test(raw)) return null;
  return Number(raw);
};

/**
 * `/settings/notifications` — the member's own notification settings.
 *
 * The form auto-saves per field (`AutoForm`, UI.md §5.10): a save carries
 * the field that changed, so an absent one means "unchanged", never "off" —
 * and a box says "off" itself (`tickOf`).
 */
export async function updateNotificationPreferencesAction(
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("common");
  const level = field(formData, "emailLevel");
  const pushLevel = field(formData, "pushLevel");
  const cadence = field(formData, "digestCadence");
  const hour = numberField(formData, "digestHour");
  const weekday = numberField(formData, "digestWeekday");
  const weeklyTimeReminder = tickOf(formData, "weeklyTimeReminder");
  const quietWeekends = tickOf(formData, "quietWeekends");
  const quiet = tickOf(formData, "quietHours");
  const from = numberField(formData, "quietHoursFrom");
  const to = numberField(formData, "quietHoursTo");
  const hours = { ...(isQuietHour(from) ? { from } : {}), ...(isQuietHour(to) ? { to } : {}) };
  return runForm("/settings/notifications", async () => {
    await updateOwnPreferences(
      { tenantId: membership.tenantId, actor },
      {
        ...(isEmailLevel(level) ? { emailLevel: level } : {}),
        // The phone's own level (slice 106, C74 (b)): the same four steps.
        ...(isEmailLevel(pushLevel) ? { pushLevel } : {}),
        // The summary (slice 100), each value only when it is in range.
        ...(isDigestCadence(cadence) ? { digestCadence: cadence } : {}),
        ...(isDigestHour(hour) ? { digestHour: hour } : {}),
        ...(isDigestWeekday(weekday) ? { digestWeekday: weekday } : {}),
        ...(weeklyTimeReminder === undefined ? {} : { weeklyTimeReminder }),
        // Quiet hours (slice 105, C73 (f)). Unticked is off. Ticked keeps the
        // saved hours, else 19:00–07:00 (the service's rule), and so does the
        // OTHER hour when one is picked: its select is there only while quiet
        // hours are on.
        ...(quiet === false ? { quietHours: null } : quiet || Object.keys(hours).length > 0 ? { quietHours: hours } : {}),
        ...(quietWeekends === undefined ? {} : { quietWeekends }),
      },
    );
    revalidatePath("/settings/notifications");
    return t("saved");
  });
}
