import { localClock } from "@/lib/duration";
import { dateFormat } from "@/lib/format";
import type { ShiftRow } from "@/modules/time";
import { lacksBreak, type RecordedShift } from "@/modules/time/shift-times";
import { breakSecondsOf } from "@/modules/time/worked";

/**
 * One of the member's own shifts, as /time shows it. The words and clock times
 * are written HERE, on the server, in the shift's own zone: a browser's Intl
 * does not always write what the server's did (TimeWeek's note), and "17:10"
 * has to mean the same to the one who reads it and the one who changes it.
 */
export type ShiftView = {
  id: string;
  /** The day it began, as `<input type="date">` has it. */
  day: string;
  /** "Thu 24 Dec", with its year when it is not this one. */
  dayLabel: string;
  /** "08:02–17:10", or "08:02–…" while it is open. */
  timeLabel: string;
  start: string;
  /** Null while it is open. */
  end: string | null;
  startedAt: string;
  stoppedAt: string | null;
  timeZone: string;
  breaks: { id: string; start: string; end: string | null; startedAt: string; stoppedAt: string | null }[];
  breakSeconds: number;
  workedSeconds: number | null;
  /** The system closed it, and its member has not said that the time is right. */
  unconfirmed: boolean;
  lacksBreak: boolean;
};

export function shiftView(s: ShiftRow, at: { locale: string; today: string; now: Date }): ShiftView {
  const clock = (instant: Date): string => localClock(instant, s.timezone);
  const day = s.localDate.toISOString().slice(0, 10);
  const until = s.stoppedAt ?? at.now;
  const breakSeconds = breakSecondsOf(s.breaks, until);
  return {
    id: s.id,
    day,
    dayLabel: dateFormat(at.locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(day.slice(0, 4) === at.today.slice(0, 4) ? {} : { year: "numeric" }),
      timeZone: "UTC",
    }).format(s.localDate),
    timeLabel: `${clock(s.startedAt)}–${s.stoppedAt ? clock(s.stoppedAt) : "…"}`,
    start: clock(s.startedAt),
    end: s.stoppedAt ? clock(s.stoppedAt) : null,
    startedAt: s.startedAt.toISOString(),
    stoppedAt: s.stoppedAt?.toISOString() ?? null,
    timeZone: s.timezone,
    breaks: s.breaks.map((b) => ({
      id: b.id,
      start: clock(b.startedAt),
      end: b.stoppedAt ? clock(b.stoppedAt) : null,
      startedAt: b.startedAt.toISOString(),
      stoppedAt: b.stoppedAt?.toISOString() ?? null,
    })),
    breakSeconds,
    workedSeconds: s.workedSeconds,
    unconfirmed: s.needsReview,
    lacksBreak: s.stoppedAt !== null && lacksBreak((s.stoppedAt.getTime() - s.startedAt.getTime()) / 1000, breakSeconds),
  };
}

/** Back to instants, for the rules in `shift-times.ts`. */
export const timesOf = (s: ShiftView): RecordedShift => ({
  startedAt: new Date(s.startedAt),
  stoppedAt: s.stoppedAt === null ? null : new Date(s.stoppedAt),
  needsReview: s.unconfirmed,
  breaks: s.breaks.map((b) => ({
    id: b.id,
    startedAt: new Date(b.startedAt),
    stoppedAt: b.stoppedAt === null ? null : new Date(b.stoppedAt),
  })),
});

/**
 * The shifts of this week. One begun last night belongs to last week by its
 * day, and is still going on: it stands in this one too.
 */
export const withOpenShift = <T extends { id: string }>(ofWeek: readonly T[], open: T | null): readonly T[] =>
  open === null || ofWeek.some((s) => s.id === open.id) ? ofWeek : [open, ...ofWeek];
