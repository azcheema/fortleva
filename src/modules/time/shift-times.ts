import { localClock, localDateString, secondsBetween, zoneOffsetMinutes } from "@/lib/duration";
import { addDays } from "@/lib/week";

import { workedSecondsOf } from "./worked";

/**
 * A SHIFT PUT RIGHT BY HAND (slice 145): the rules for its times. Pure, so the
 * dialog shows what the service will store before anybody presses Save.
 *
 * What is typed is a clock time, "17:10", in the shift's own zone, and means
 * the FIRST one after the shift began: a night's end is the next morning
 * without anybody saying so. Nothing typed can therefore last more than a day.
 * One the system closed can, where a workspace closes late: it is put right
 * like any other, and never confirmed at that length.
 *
 * On the two nights a year when the clocks change, a time can come twice or not
 * at all: `readings` and `meant` say which moment it is then.
 *
 * A clock that was pressed kept its seconds and the screen shows none. Two
 * times that read as the same minute are therefore the same time, and what
 * was typed gives way to what was recorded.
 */

export type BreakTimes = { id: string | null; startedAt: Date; stoppedAt: Date | null };
export type ShiftTimes = { startedAt: Date; stoppedAt: Date | null; breaks: BreakTimes[] };
/** One that is there. `needsReview`: the system closed it, and its end is a guess. */
export type RecordedShift = ShiftTimes & { needsReview: boolean };

/** What was changed and nothing else: an absent time is one nobody touched. */
export type ShiftChange = {
  /** The day it began, where that was wrong: the times nobody touched are read again from there. */
  day?: string;
  start?: string;
  end?: string;
  /** With an `id`: a finished break somebody changed. Without: a new one, both times given. */
  breaks?: readonly { id?: string; start?: string; end?: string }[];
  /** Ids of the breaks taken away. */
  removed?: readonly string[];
};

/** The shift is named and nothing else: it is right as it stands. */
export const changesNothing = (c: ShiftChange): boolean =>
  c.day === undefined && c.start === undefined && c.end === undefined && !c.breaks?.length && !c.removed?.length;

export type ShiftRefusal =
  | "SHIFT_SPAN_INVALID"
  | "SHIFT_TOO_LONG"
  | "SHIFT_IN_FUTURE"
  | "SHIFT_CHANGED"
  | "BREAK_OUT_OF_BOUNDS"
  | "BREAK_INVALID";

export type ShiftResult =
  /** `workedSeconds` is null while the shift is still open. */
  | { ok: true; times: ShiftTimes; workedSeconds: number | null }
  | { ok: false; code: ShiftRefusal };

export const MAX_SHIFT_SECONDS = 24 * 3600;
const MINUTE_MS = 60_000;
const HALF_DAY_MS = 12 * 60 * MINUTE_MS;

const sameMinute = (a: Date, b: Date): boolean =>
  Math.floor(a.getTime() / MINUTE_MS) === Math.floor(b.getTime() / MINUTE_MS);
const earlier = (a: Date, b: Date): Date => (a < b ? a : b);
const later = (a: Date, b: Date): Date => (a > b ? a : b);

/**
 * When the clock shows `clock` on a day, the earlier first: twice in the hour
 * that comes back when summer time ends. A time that is skipped when it begins
 * is the moment the clocks go forward.
 */
function readings(day: string, clock: string, timeZone: string): Date[] {
  const naive = Date.parse(`${day}T${clock}:00.000Z`);
  // By the clock of the day before and by that of the day after: the same one, but on those two nights.
  const all = [-2 * HALF_DAY_MS, 2 * HALF_DAY_MS].map(
    (ms) => new Date(naive - zoneOffsetMinutes(new Date(naive + ms), timeZone) * MINUTE_MS),
  );
  const reads = (i: Date) => `${localDateString(i, timeZone)} ${localClock(i, timeZone)}`;
  const asked = `${day} ${clock}`;
  const shown = all.filter((i) => reads(i) === asked);
  if (shown.length > 0) return shown;
  let at = all[1]!;
  while (reads(at) < asked) at = new Date(at.getTime() + MINUTE_MS);
  return [at];
}

/**
 * Which of its readings was meant: the first, or the one nearer to what was
 * recorded that same night. What reads as it was recorded IS the recorded time,
 * seconds too.
 */
function meant(all: readonly Date[], recorded: Date | null | undefined): Date {
  const first = all[0]!;
  if (!recorded || Math.abs(first.getTime() - recorded.getTime()) > HALF_DAY_MS) return first;
  const away = (i: Date) => Math.abs(i.getTime() - recorded.getTime());
  const at = all.reduce((a, b) => (away(b) < away(a) ? b : a));
  return sameMinute(at, recorded) ? recorded : at;
}

/** The first time the clock shows `clock` at or after `from`. */
function firstAt(clock: string, from: Date, timeZone: string, recorded?: Date | null): Date {
  const day = localDateString(from, timeZone);
  const ahead = readings(day, clock, timeZone).filter((i) => i >= from || sameMinute(i, from));
  return meant(ahead.length > 0 ? ahead : readings(addDays(day, 1), clock, timeZone), recorded);
}

const no = (code: ShiftRefusal): ShiftResult => ({ ok: false, code });

/** The shift as it will be after `change`, or why it cannot be. */
export function changedShift(was: RecordedShift, change: ShiftChange, at: { timeZone: string; now: Date }): ShiftResult {
  const { timeZone, now } = at;
  const began = localDateString(was.startedAt, timeZone);
  const moved = change.day !== undefined && change.day !== began;
  /** What the clock should show: as typed, or as recorded when the shift moves to another day. Undefined leaves the time where it is. */
  const shown = (typed: string | undefined, recorded: Date | null | undefined): string | undefined =>
    typed ?? (moved && recorded ? localClock(recorded, timeZone) : undefined);

  const start = shown(change.start, was.startedAt);
  const startedAt =
    start === undefined ? was.startedAt : meant(readings(change.day ?? began, start, timeZone), was.startedAt);
  const end = shown(change.end, was.stoppedAt);
  /** Typed as it reads: nobody changed it. What is longer than a shift may be is not what was typed. */
  const stands =
    !moved &&
    was.stoppedAt !== null &&
    end === localClock(was.stoppedAt, timeZone) &&
    secondsBetween(startedAt, was.stoppedAt) <= MAX_SHIFT_SECONDS;
  const stoppedAt =
    end === undefined || stands
      ? was.stoppedAt
      : // The system's guess says nothing about when somebody stopped.
        firstAt(end, startedAt, timeZone, was.needsReview ? null : was.stoppedAt);

  // A minute of slack, as for a typed entry: "now" may be typed as the minute it is.
  if (startedAt > now || (stoppedAt && stoppedAt.getTime() > now.getTime() + MINUTE_MS)) return no("SHIFT_IN_FUTURE");
  if (stoppedAt && stoppedAt <= startedAt) return no("SHIFT_SPAN_INVALID");
  /** An open shift reaches to now, and nothing in it later. */
  const until = stoppedAt ?? now;
  // One that is open longer than that, its start untouched, is the automatic close's to end.
  const placed = stoppedAt !== null || startedAt.getTime() !== was.startedAt.getTime();
  if (placed && secondsBetween(startedAt, until) > MAX_SHIFT_SECONDS) return no("SHIFT_TOO_LONG");

  const edits = change.breaks ?? [];
  const known = new Set(was.breaks.filter((b) => b.stoppedAt !== null).map((b) => b.id));
  /** When a break ended, as far as anybody knows: one the system closed with its shift ends at the same guess. */
  const endedAt = (b: BreakTimes | null): Date | null | undefined =>
    was.needsReview && b?.stoppedAt?.getTime() === was.stoppedAt?.getTime() ? null : b?.stoppedAt;
  // A break somebody ended, changed or took away since the page was drawn.
  if (edits.some((e) => e.id !== undefined && !known.has(e.id))) return no("SHIFT_CHANGED");

  const typed = (e: { start?: string; end?: string }, recorded: BreakTimes | null): BreakTimes | null => {
    const from = shown(e.start, recorded?.startedAt);
    const start = from === undefined ? recorded?.startedAt : firstAt(from, startedAt, timeZone, recorded?.startedAt);
    if (!start) return null;
    const to = shown(e.end, recorded?.stoppedAt);
    const stop = to === undefined ? recorded?.stoppedAt : firstAt(to, start, timeZone, endedAt(recorded));
    return stop && stop > start ? { id: recorded?.id ?? null, startedAt: start, stoppedAt: stop } : null;
  };
  /** One nobody touched: on another day only its clock times are known, and what lasted seconds lasts none there. */
  const kept = (b: BreakTimes): BreakTimes => {
    if (!moved) return { ...b };
    const start = firstAt(localClock(b.startedAt, timeZone), startedAt, timeZone, b.startedAt);
    return { id: b.id, startedAt: start, stoppedAt: b.stoppedAt && firstAt(localClock(b.stoppedAt, timeZone), start, timeZone, b.stoppedAt) };
  };

  const breaks: BreakTimes[] = [];
  for (const b of was.breaks) {
    if (b.id !== null && change.removed?.includes(b.id)) continue;
    const edit = edits.find((e) => e.id !== undefined && e.id === b.id);
    const next = edit ? typed(edit, b) : kept(b);
    if (!next) return no("BREAK_INVALID");
    breaks.push(next);
  }
  for (const e of edits) {
    if (e.id !== undefined) continue;
    const next = typed(e, null);
    if (!next) return no("BREAK_INVALID");
    breaks.push(next);
  }

  breaks.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  let free = startedAt;
  for (const [i, b] of breaks.entries()) {
    // Before the shift, or into the break before it: by seconds nobody sees, or really.
    if (b.startedAt < free && !sameMinute(b.startedAt, free)) return no(i === 0 ? "BREAK_OUT_OF_BOUNDS" : "BREAK_INVALID");
    b.startedAt = later(b.startedAt, free);
    if (b.stoppedAt === null) {
      // On a break right now: nothing comes after it.
      if (i !== breaks.length - 1) return no("BREAK_INVALID");
      break;
    }
    if (b.stoppedAt > until && !sameMinute(b.stoppedAt, until)) {
      // Typed to end before it starts, it reads as ending the next day.
      if (b.stoppedAt.getTime() - b.startedAt.getTime() > HALF_DAY_MS) return no("BREAK_INVALID");
      // In an open shift it is a break still to come, by this clock; or one from before the shift began, read as the next day's.
      const toCome = stoppedAt === null && b.startedAt.getTime() - startedAt.getTime() < HALF_DAY_MS;
      return no(toCome ? "SHIFT_IN_FUTURE" : "BREAK_OUT_OF_BOUNDS");
    }
    b.startedAt = earlier(b.startedAt, until);
    b.stoppedAt = later(earlier(b.stoppedAt, until), b.startedAt);
    free = b.stoppedAt;
  }

  return {
    ok: true,
    times: { startedAt, stoppedAt, breaks },
    workedSeconds: stoppedAt ? workedSecondsOf({ startedAt, stoppedAt }, breaks) : null,
  };
}

/** A shift nobody clocked, typed in whole. */
export function typedShift(
  input: { day: string; start: string; end: string; breaks: readonly { start: string; end: string }[] },
  at: { timeZone: string; now: Date },
): ShiftResult {
  const startedAt = readings(input.day, input.start, at.timeZone)[0]!;
  const empty = { startedAt, stoppedAt: startedAt, breaks: [], needsReview: false };
  return changedShift(empty, { end: input.end, breaks: input.breaks }, at);
}

/** Over five hours without a recorded break: a warning only, never a break put in (SECURITY.md §9.7.2). */
export const lacksBreak = (spanSeconds: number, breakSeconds: number): boolean => spanSeconds > 5 * 3600 && breakSeconds === 0;
