"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { AuthzError } from "@/authz/errors";
import { resolveTimeZone } from "@/i18n/resolve";
import { CLOCK_RE, localDateString, localTimeInstant } from "@/lib/duration";
import { errorTag } from "@/lib/error-tag";
import { field, runAction, runForm, type ActionResult, type FormResult } from "@/lib/server-actions";
import { addDays, isIsoDate } from "@/lib/week";
import { requireTenantContext } from "@/members/tenant-context";
import {
  acknowledgeNotice,
  addShift,
  changeShift,
  clockIn,
  clockOut,
  continueEntry,
  copyWeek,
  createEntry,
  deleteEntry,
  deleteShift,
  getCurrentTimerOnce,
  getNoticeStatus,
  splitEntry,
  startBreak,
  startTimer,
  stopBreak,
  stopTimer,
  undoStart,
  updateEntry,
  type ShiftChange,
  type TimeCtx,
} from "@/modules/time";
import { listItems } from "@/modules/work";
import { listServices } from "@/services/service";

import { labelOf } from "./label";

/**
 * Server actions for the time module's member surfaces (/time, the timer
 * pill). Thin: parse → service (which authorizes, locks, audits in one
 * transaction) → revalidate. Tenant and member come from the session,
 * never from the form. Every mutation returns a typed result the client
 * toasts — a failure must never look like a revert (PLAN.md trap).
 */

const PATH = "/time";
const uuid = z.uuid();
const isoDate = z.string().refine(isIsoDate); // @/lib/week: shape AND a real date within 1970–2100

const ctxOf = async (): Promise<TimeCtx> => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

/**
 * What the header pill needs — serialisable, no Date objects. `workItemId`
 * is the member's OWN running entry's task: a task's timer control reads
 * it to know whether the timer running is this task's.
 */
export type TimerPillState = {
  running: { id: string; label: string; projectKey: string | null; workItemId: string | null; startedAt: string } | null;
  serverNow: string;
  nudge: boolean;
  noticeRequired: boolean;
};

export async function getTimerStateAction(): Promise<TimerPillState | null> {
  const ctx = await ctxOf();
  try {
    // Once per request: the layout (pill) and /home (strip) share this snapshot.
    const c = await getCurrentTimerOnce(ctx.tenantId, ctx.actor.memberId, Boolean(ctx.actor.impersonated));
    return {
      running: c.running
        ? {
            id: c.running.id,
            label: labelOf(c.running),
            projectKey: c.running.project?.key ?? null,
            workItemId: c.running.workItemId,
            startedAt: c.running.startedAt.toISOString(),
          }
        : null,
      serverNow: c.serverNow.toISOString(),
      nudge: c.nudge,
      noticeRequired: c.noticeRequired,
    };
  } catch (e) {
    if (e instanceof AuthzError) return null; // no time:track / module off ⇒ no pill
    // THE BAR OF EVERY PAGE ASKS THIS (slice 145): a page without its timer is
    // drawn, where a throw here shut the member out of the whole app.
    console.error(`[time] the timer in the bar could not be read: ${errorTag(e)}`);
    return null;
  }
}

const targetSchema = z.object({
  projectId: uuid.nullable().optional(),
  workItemId: uuid.nullable().optional(),
  serviceId: uuid.nullable().optional(),
  workTypeId: uuid.nullable().optional(),
  description: z.string().max(1000).nullable().optional(),
  billable: z.boolean().nullable().optional(),
});
export type TargetInput = z.infer<typeof targetSchema>;

const revalidate = () => {
  revalidatePath(PATH);
  revalidatePath("/", "layout");
};

export async function startTimerAction(
  raw: TargetInput,
): Promise<ActionResult<{ startedId: string; stoppedId: string | null; stoppedLabel: string | null }>> {
  const parsed = targetSchema.safeParse(raw);
  const tCommon = await getTranslations("common");
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runAction(PATH, async () => {
    const { started, stopped } = await startTimer(ctx, parsed.data);
    return { startedId: started.id, stoppedId: stopped?.id ?? null, stoppedLabel: stopped ? labelOf(stopped) : null };
  });
  if (r.ok) revalidate();
  return r;
}

/**
 * The entry a stop just finished, as the stop confirm shows it (UI.md
 * rule 9: one tap stops; what was saved is then shown and adjustable —
 * no silent save). The member's OWN entry; `hasProject` decides whether
 * billable is a choice at all (an instant task is never billable).
 */
export type StoppedEntry = {
  entryId: string;
  label: string;
  durationSeconds: number;
  description: string | null;
  billable: boolean;
  hasProject: boolean;
};

export async function stopTimerAction(): Promise<ActionResult<StoppedEntry>> {
  const ctx = await ctxOf();
  const r = await runAction(PATH, async () => {
    const e = await stopTimer(ctx);
    return {
      entryId: e.id,
      label: labelOf(e),
      durationSeconds: e.durationSeconds ?? 0,
      description: e.description,
      billable: e.billable,
      hasProject: e.projectId !== null,
    };
  });
  if (r.ok) revalidate();
  return r;
}

export async function continueEntryAction(
  entryId: string,
): Promise<ActionResult<{ startedId: string; stoppedId: string | null; stoppedLabel: string | null }>> {
  const tCommon = await getTranslations("common");
  const id = uuid.safeParse(entryId);
  if (!id.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runAction(PATH, async () => {
    const { started, stopped } = await continueEntry(ctx, id.data);
    return { startedId: started.id, stoppedId: stopped?.id ?? null, stoppedLabel: stopped ? labelOf(stopped) : null };
  });
  if (r.ok) revalidate();
  return r;
}

export async function undoStartAction(input: { startedId: string; resumeId: string }): Promise<FormResult> {
  const t = await getTranslations("time");
  const tCommon = await getTranslations("common");
  const parsed = z.object({ startedId: uuid, resumeId: uuid }).safeParse(input);
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await undoStart(ctx, parsed.data);
    return t("toasts.undone");
  });
  if (r.ok) revalidate();
  return r;
}

export async function clockInAction(): Promise<FormResult> {
  const t = await getTranslations("time");
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await clockIn(ctx);
    return t("toasts.clockedIn");
  });
  if (r.ok) revalidate();
  return r;
}

export async function clockOutAction(): Promise<ActionResult<{ stoppedTimerId: string | null; workedSeconds: number }>> {
  const ctx = await ctxOf();
  const r = await runAction(PATH, async () => {
    const { shift, stoppedTimer } = await clockOut(ctx);
    return { stoppedTimerId: stoppedTimer?.id ?? null, workedSeconds: shift.workedSeconds ?? 0 };
  });
  if (r.ok) revalidate();
  return r;
}

export async function startBreakAction(): Promise<ActionResult<{ stoppedTimerId: string | null }>> {
  const ctx = await ctxOf();
  const r = await runAction(PATH, async () => {
    const { stoppedTimer } = await startBreak(ctx);
    return { stoppedTimerId: stoppedTimer?.id ?? null };
  });
  if (r.ok) revalidate();
  return r;
}

export async function stopBreakAction(): Promise<FormResult> {
  const t = await getTranslations("time");
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await stopBreak(ctx);
    return t("toasts.breakEnded");
  });
  if (r.ok) revalidate();
  return r;
}

/**
 * The staff notice for a surface that starts a timer somewhere other than
 * /time (a task's own control): the current version in the member's
 * language, fetched when the member first presses Start — never carried
 * on every render of a panel that will almost never need it. `null` once
 * acknowledged, so a stale "required" on the client costs one round trip
 * and shows nothing.
 */
export async function staffNoticeAction(): Promise<
  ActionResult<{ id: string; version: number; title: string; body: string } | null>
> {
  const [ctx, locale] = await Promise.all([ctxOf(), getLocale()]);
  return runAction(PATH, async () => {
    const status = await getNoticeStatus(ctx, locale);
    if (!status.required || status.acknowledged || !status.notice) return null;
    const { id, version, title, body } = status.notice;
    return { id, version, title, body };
  });
}

export async function acknowledgeNoticeAction(noticeId: string): Promise<FormResult> {
  const t = await getTranslations("time");
  const tCommon = await getTranslations("common");
  const id = uuid.safeParse(noticeId);
  if (!id.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await acknowledgeNotice(ctx, id.data);
    return t("notice.acknowledged");
  });
  if (r.ok) revalidate();
  return r;
}

/** Picker options for a project: its open tasks and the client's active agreements. */
export async function pickerOptionsAction(
  projectId: string,
  clientId: string,
): Promise<ActionResult<{ items: { id: string; label: string }[]; services: { id: string; name: string }[] }>> {
  const tCommon = await getTranslations("common");
  const p = uuid.safeParse(projectId);
  const c = uuid.safeParse(clientId);
  if (!p.success || !c.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  return runAction(PATH, async () => {
    const [list, services] = await Promise.all([
      listItems(ctx, p.data),
      listServices(ctx, { clientId: c.data }),
    ]);
    return {
      items: list.items
        .filter((i) => i.stateCategory !== "DONE" && i.stateCategory !== "CANCELLED" && !i.archivedAt)
        .map((i) => ({ id: i.id, label: `${i.number} · ${i.title}` })),
      services: services
        .filter((s) => s.status === "ACTIVE" && (s.projectId === null || s.projectId === p.data))
        .map((s) => ({ id: s.id, name: s.name })),
    };
  });
}

/** The "New entry" form: a duration on a date, or a start + end on a date. */
export async function createEntryAction(formData: FormData): Promise<FormResult> {
  const t = await getTranslations("time");
  const tCommon = await getTranslations("common");
  const ctx = await ctxOf();
  const date = field(formData, "date");
  if (!isIsoDate(date)) return { ok: false, message: tCommon("invalidInput") };
  const target = {
    projectId: field(formData, "projectId") || null,
    workItemId: field(formData, "workItemId") || null,
    serviceId: field(formData, "serviceId") || null,
    workTypeId: field(formData, "workTypeId") || null,
    description: field(formData, "description") || null,
    // Tri-state like the quick start: "" ⇒ null ⇒ the work type's / project's
    // default decides (resolveTarget); "1" / "0" ⇒ an explicit choice.
    billable: field(formData, "billable") === "1" ? true : field(formData, "billable") === "0" ? false : null,
  };
  for (const k of ["projectId", "workItemId", "serviceId", "workTypeId"] as const) {
    if (target[k] !== null && !uuid.safeParse(target[k]).success) return { ok: false, message: tCommon("invalidInput") };
  }
  const duration = (field(formData, "duration") ?? "").trim();
  const start = (field(formData, "start") ?? "").trim();
  const end = (field(formData, "end") ?? "").trim();
  const timeZone = await resolveTimeZone();
  const r = await runForm(PATH, async () => {
    // A half-filled pair is a time error, not a silent fall-through to
    // the duration path (the clock the member typed would be dropped).
    if ((start && !end) || (!start && end)) throw new Error("INVALID_TIME");
    if (start && end) {
      if (!CLOCK_RE.test(start) || !CLOCK_RE.test(end)) throw new Error("INVALID_TIME");
      const startedAt = localTimeInstant(date, start, timeZone);
      let stoppedAt = localTimeInstant(date, end, timeZone);
      if (stoppedAt <= startedAt) stoppedAt = localTimeInstant(addDays(date, 1), end, timeZone); // past midnight
      await createEntry(ctx, { ...target, startedAt, stoppedAt });
    } else {
      await createEntry(ctx, { ...target, durationText: duration, localDate: date });
    }
    return t("toasts.entryCreated");
  }).catch((e: unknown) =>
    e instanceof Error && e.message === "INVALID_TIME" ? { ok: false as const, message: t("errors.invalidTime") } : Promise.reject(e),
  );
  if (r.ok) revalidate();
  return r;
}

/**
 * Copy last week's rows into the grid week containing `weekFrom` (the
 * viewed week) — empty durations by default; the sum only on the explicit
 * "copy with durations". The service snaps `weekFrom` to the tenant's
 * week start and decides what "last week" is; the client names no range.
 */
export async function copyLastWeekAction(input: {
  weekFrom: string;
  withDurations: boolean;
}): Promise<ActionResult<{ created: number; alreadyPresent: number; unusable: number }>> {
  const tCommon = await getTranslations("common");
  const parsed = z.object({ weekFrom: isoDate, withDurations: z.boolean() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runAction(PATH, () => copyWeek(ctx, parsed.data));
  if (r.ok) revalidate();
  return r;
}

/**
 * The fields a member's own adjustments reach: the week grid's inline
 * duration and billable, and the stop confirm's note, duration (anchored at
 * the END — the instant Stop was pressed) and billable. Server-action
 * arguments are client-supplied: a move (projectId / workItemId / start /
 * end) is not admitted here — it would need its own UI and its own scope
 * story. `serviceId` / `workTypeId` are admitted and have no UI yet.
 */
const entryPatchSchema = z
  .object({
    durationText: z.string().max(40).optional(),
    durationAnchor: z.enum(["start", "end"]).optional(),
    description: z.string().max(1000).nullable().optional(),
    billable: z.boolean().optional(),
    serviceId: uuid.nullable().optional(),
    workTypeId: uuid.nullable().optional(),
  })
  .strict();

export async function updateEntryAction(
  entryId: string,
  patch: {
    durationText?: string;
    durationAnchor?: "start" | "end";
    description?: string | null;
    billable?: boolean;
    serviceId?: string | null;
    workTypeId?: string | null;
  },
): Promise<FormResult> {
  const t = await getTranslations("time");
  const tCommon = await getTranslations("common");
  const id = uuid.safeParse(entryId);
  const parsed = entryPatchSchema.safeParse(patch);
  if (!id.success || !parsed.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await updateEntry(ctx, id.data, parsed.data);
    return t("toasts.saved");
  });
  if (r.ok) revalidate();
  return r;
}

export async function deleteEntryAction(entryId: string): Promise<FormResult> {
  const t = await getTranslations("time");
  const tCommon = await getTranslations("common");
  const id = uuid.safeParse(entryId);
  if (!id.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await deleteEntry(ctx, id.data);
    return t("toasts.entryDeleted");
  });
  if (r.ok) revalidate();
  return r;
}

/**
 * Split a finished entry: the first part keeps the row, the second is a new
 * row with the same target and snapshot. `first` is the first part's length
 * as typed ("45m", "1h 15m", "1,5") — whole minutes, like every duration.
 */
export async function splitEntryAction(entryId: string, first: string): Promise<FormResult> {
  const [t, tCommon] = await Promise.all([getTranslations("time"), getTranslations("common")]);
  const id = uuid.safeParse(entryId);
  const text = z.string().max(40).safeParse(first);
  if (!id.success || !text.success) return { ok: false, message: tCommon("invalidInput") };
  const ctx = await ctxOf();
  // The service parses the duration text (INVALID_DURATION / SPLIT_TOO_SHORT map to their messages like every other).
  const r = await runForm(PATH, async () => {
    await splitEntry(ctx, id.data, { first: text.data });
    return t("toasts.split");
  });
  if (r.ok) revalidate();
  return r;
}

const clock = z.string().regex(CLOCK_RE);
/** More than anybody takes in a day, and an end to what one request can make. */
const BREAKS_MAX = 30;
const shiftChangeSchema = z
  .object({
    day: isoDate.optional(),
    start: clock.optional(),
    end: clock.optional(),
    breaks: z.array(z.object({ id: uuid.optional(), start: clock.optional(), end: clock.optional() }).strict()).max(BREAKS_MAX).optional(),
    removed: z.array(uuid).max(BREAKS_MAX).optional(),
  })
  .strict();
const newShiftSchema = z
  .object({
    day: isoDate,
    start: clock,
    end: clock,
    breaks: z.array(z.object({ start: clock, end: clock }).strict()).max(BREAKS_MAX),
  })
  .strict();

const shiftForm = async (said: "shiftSaved" | "shiftConfirmed" | "shiftAdded" | "shiftDeleted", work: (ctx: TimeCtx) => Promise<unknown>) => {
  const t = await getTranslations("time");
  const ctx = await ctxOf();
  const r = await runForm(PATH, async () => {
    await work(ctx);
    return t(`toasts.${said}`);
  });
  if (r.ok) revalidate();
  return r;
};

/** The times that were changed on the member's own shift — nothing else is sent (`shift-dialog.tsx`). */
export async function saveShiftAction(shiftId: string, change: ShiftChange): Promise<FormResult> {
  const id = uuid.safeParse(shiftId);
  const parsed = shiftChangeSchema.safeParse(change);
  if (!id.success || !parsed.success) return { ok: false, message: (await getTranslations("common"))("invalidInput") };
  return shiftForm("shiftSaved", (ctx) => changeShift(ctx, id.data, parsed.data));
}

/** "It's right": a shift the system closed, taken as it stands. */
export async function confirmShiftAction(shiftId: string): Promise<FormResult> {
  const id = uuid.safeParse(shiftId);
  if (!id.success) return { ok: false, message: (await getTranslations("common"))("invalidInput") };
  return shiftForm("shiftConfirmed", (ctx) => changeShift(ctx, id.data, {}));
}

export async function addShiftAction(input: {
  day: string;
  start: string;
  end: string;
  breaks: { start: string; end: string }[];
}): Promise<FormResult> {
  const parsed = newShiftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: (await getTranslations("common"))("invalidInput") };
  return shiftForm("shiftAdded", (ctx) => addShift(ctx, parsed.data));
}

export async function deleteShiftAction(shiftId: string): Promise<FormResult> {
  const id = uuid.safeParse(shiftId);
  if (!id.success) return { ok: false, message: (await getTranslations("common"))("invalidInput") };
  return shiftForm("shiftDeleted", (ctx) => deleteShift(ctx, id.data));
}

/** Today's local date for the member (used by forms as the default). */
export async function todayAction(): Promise<string> {
  return localDateString(new Date(), await resolveTimeZone());
}
