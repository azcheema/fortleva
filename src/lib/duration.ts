/**
 * Pure time arithmetic shared by the time module, its server actions
 * and its client components (no database import). Three concerns:
 *
 *  1. Whole-second instants. Every timestamp the time module writes is
 *     truncated to the second, and a duration is floor(stop − start) in
 *     seconds — the `*_duration_exact` CHECKs in the 2T migration pin
 *     exactly that arithmetic, so the app and the database can never
 *     disagree by a rounding mode.
 *  2. Local dates. `TimeEntry.localDate` / `Shift.localDate` is the
 *     calendar date of the START instant in the row's IANA zone (UI.md
 *     rule 9: a midnight-spanning entry stays ONE row, attributed to
 *     its start date). Computed from Intl parts — never from wall-clock
 *     subtraction, which breaks across DST (PLAN.md 2T risk 3).
 *  3. Duration text. `1h 30m` / `90m` / `1,5` / `1:30` → seconds for
 *     manual entries (UI.md rule 9); a bare number is HOURS.
 */

export const SECOND_MS = 1000;

/** Truncate an instant to whole seconds (the only precision we store). */
export const floorToSecond = (d: Date): Date => new Date(Math.floor(d.getTime() / SECOND_MS) * SECOND_MS);

/** Whole seconds between two instants (floor), never negative. */
export const secondsBetween = (start: Date, stop: Date): number =>
  Math.max(0, Math.floor((floorToSecond(stop).getTime() - floorToSecond(start).getTime()) / SECOND_MS));

export const addSeconds = (d: Date, seconds: number): Date => new Date(d.getTime() + seconds * SECOND_MS);
/** Whole seconds from a server ISO instant to a "now" in ms (a skew-corrected browser clock), never negative — the live clocks' arithmetic. */
export const secondsSince = (startedAtIso: string, nowMs: number): number =>
  Math.max(0, Math.floor((nowMs - Date.parse(startedAtIso)) / SECOND_MS));
export const addHours = (d: Date, hours: number): Date => addSeconds(d, Math.round(hours * 3600));

/** ISO calendar date ("YYYY-MM-DD") of an instant in an IANA zone. */
export function localDateString(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** A `@db.Date` column value for an ISO date: UTC midnight of that date. */
export const dateColumn = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

/** Back from a `@db.Date` value (UTC midnight) to its ISO date. */
export const isoDateOf = (dateColumnValue: Date): string => dateColumnValue.toISOString().slice(0, 10);

/** The `localDate` column value for an instant in a zone. */
export const localDateColumn = (instant: Date, timeZone: string): Date =>
  dateColumn(localDateString(instant, timeZone));

/** First day of the month of an ISO date (the ProjectTimeSummary key). */
export const monthStartOf = (isoDate: string): string => `${isoDate.slice(0, 7)}-01`;

/**
 * The instant at which a local calendar date starts (00:00) in a zone.
 * Used to anchor duration-only entries; resolved by probing the zone's
 * offset at that date (DST-safe, no library).
 */
export function startOfLocalDay(isoDate: string, timeZone: string): Date {
  // Guess UTC midnight, then correct by the zone's offset at that instant
  // (one more pass handles a DST transition at midnight itself).
  const utcMidnight = Date.parse(`${isoDate}T00:00:00.000Z`);
  let guess = new Date(utcMidnight);
  for (let i = 0; i < 2; i += 1) {
    const offsetMinutes = zoneOffsetMinutes(guess, timeZone);
    const corrected = new Date(utcMidnight - offsetMinutes * 60_000);
    if (corrected.getTime() === guess.getTime()) break;
    guess = corrected;
  }
  // A zone whose spring-forward gap sits AT local midnight (Santiago,
  // Havana, Azores…) has no 00:00 on that date: the passes above oscillate
  // and end on 23:00 of the day before. The day then starts at the first
  // instant that reads as isoDate — the post-gap offset applied once more.
  if (localDateString(guess, timeZone) < isoDate) {
    const before = zoneOffsetMinutes(guess, timeZone);
    const after = zoneOffsetMinutes(new Date(guess.getTime() + 3 * 3_600_000), timeZone);
    guess = new Date(guess.getTime() + (after - before) * 60_000); // skip the gap
  }
  return guess;
}

/**
 * The instant a local wall-clock time ("08:05") falls at, on a date, in a
 * zone — DST-safe on the day of a change, which "local midnight + N hours" is
 * not: on the last Sunday of October that put Stockholm's 08:00 at 07:00
 * local, because the day is 25 hours long. Resolved like `startOfLocalDay`,
 * by probing the zone's offset at the instant itself. A time the clocks skip
 * that day (spring) resolves to the instant an hour later on the wall clock,
 * and one that comes twice (autumn) to its second occurrence — in Europe and
 * east of it. West of Greenwich it is an hour earlier, and the first. Who needs
 * to know of both asks for both (`readings` in `modules/time/shift-times.ts`).
 */
export function localTimeInstant(isoDate: string, clock: string, timeZone: string): Date {
  const naive = Date.parse(`${isoDate}T${clock}:00.000Z`);
  const first = naive - zoneOffsetMinutes(new Date(naive), timeZone) * 60_000;
  return new Date(naive - zoneOffsetMinutes(new Date(first), timeZone) * 60_000);
}

/** The same, for a whole hour. */
export const localHourInstant = (isoDate: string, hour: number, timeZone: string): Date =>
  localTimeInstant(isoDate, `${String(hour).padStart(2, "0")}:00`, timeZone);

/** Back again: an instant on a zone's wall clock, "08:05" — as `<input type="time">` writes it. */
export const localClock = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant);

/** A clock time as `<input type="time">` posts it. */
export const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Offset of a zone at an instant, in minutes east of UTC. */
export function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - floorToSecond(instant).getTime()) / 60_000);
}

export const MAX_ENTRY_SECONDS = 24 * 3600;

/** A split leaves BOTH halves at least a whole minute — the grid's inline editor can reproduce nothing shorter. */
export const MIN_SPLIT_HALF_SECONDS = 60;
/** May a finished row of `durationSeconds` be split at all? (The UI's menu rule and the service's refusal agree through this.) */
export const canSplitSeconds = (durationSeconds: number | null): boolean =>
  durationSeconds !== null && durationSeconds >= 2 * MIN_SPLIT_HALF_SECONDS;
/** Is `firstSeconds` a valid split point of `durationSeconds` — both halves ≥ a minute? */
export const isValidSplit = (durationSeconds: number, firstSeconds: number): boolean =>
  Number.isInteger(firstSeconds) && firstSeconds >= MIN_SPLIT_HALF_SECONDS && durationSeconds - firstSeconds >= MIN_SPLIT_HALF_SECONDS;

/**
 * The shared duration GRAMMAR: text → whole-minute seconds, or null
 * when the text matches no accepted form. Accepted: `1h 30m`, `1h30m`,
 * `1 h 30 min`, `2h`, `90m`, `45 min`, `1:30` (h:mm), `1,5` / `1.5` /
 * `2` (HOURS — decimal comma or point), Swedish unit words. Carries NO
 * policy (positivity, caps) — each caller applies its own, which is why
 * time entries and work-item estimates share one grammar without
 * sharing the 24 h entry ceiling.
 */
function durationTextSeconds(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (s === "") return null;
  let seconds: number | null = null;

  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  if (clock) {
    seconds = Number(clock[1]) * 3600 + Number(clock[2]) * 60;
  } else {
    const hm = /^(?:(\d+(?:[.,]\d+)?) ?(?:h|hours?|tim(?:mar|me)?))? ?(?:(\d+) ?(?:m|min|minutes?|minuter))?$/.exec(s);
    if (hm && (hm[1] !== undefined || hm[2] !== undefined)) {
      const hours = hm[1] !== undefined ? Number(hm[1].replace(",", ".")) : 0;
      const minutes = hm[2] !== undefined ? Number(hm[2]) : 0;
      seconds = Math.round(hours * 3600) + minutes * 60;
    } else {
      const bare = /^(\d+(?:[.,]\d+)?)$/.exec(s);
      if (bare) seconds = Math.round(Number(bare[1]!.replace(",", ".")) * 3600);
    }
  }
  if (seconds === null || !Number.isFinite(seconds)) return null;
  return Math.floor(seconds / 60) * 60;
}

/**
 * Duration text → seconds for a TIME ENTRY, or null when unparseable /
 * non-positive / over 24 h (UI.md rule 9). Whole minutes only (seconds
 * are dropped) so what the member typed is what the grid shows.
 */
export function parseDurationSeconds(input: string): number | null {
  const seconds = durationTextSeconds(input);
  if (seconds === null || seconds <= 0 || seconds > MAX_ENTRY_SECONDS) return null;
  return seconds;
}

/** One ceiling for estimates, shared by the zod schema and the parser
 * so the two can never drift: 600 000 min = 10 000 h. */
export const MAX_ESTIMATE_MINUTES = 600_000;

/**
 * Estimate text → whole MINUTES (UI.md §5.2: `2h`, `1,5`, `90m` — the
 * same grammar as time entries, without the 24 h entry ceiling: an
 * epic's `40h` is legal). "" and a typed zero → null (CLEAR — a zero
 * estimate and no estimate say the same thing); unparseable or outside
 * (0, MAX_ESTIMATE_MINUTES] → undefined (refused; the caller toasts
 * and the field keeps the member's text).
 */
export function parseEstimateMinutes(input: string): number | null | undefined {
  if (input.trim() === "" || isZeroDurationText(input)) return null;
  const seconds = durationTextSeconds(input);
  if (seconds === null) return undefined;
  const minutes = seconds / 60;
  if (minutes <= 0 || minutes > MAX_ESTIMATE_MINUTES) return undefined;
  return minutes;
}

/**
 * "0", "0m", "0h", "0:00", "0,0" … — a typed zero. `parseDurationSeconds`
 * refuses it (a NEW entry of nothing is a mistake), but an anchored
 * DURATION row may be emptied back to 0 (the state copy-last-week
 * creates: a row whose hours are still to be filled in).
 */
export const isZeroDurationText = (input: string): boolean =>
  /^0+(?:[.,]0+)?(?: ?(?:h|hours?|tim(?:mar|me)?|m|min|minutes?|minuter))?$|^0{1,2}:00$/.test(
    input.trim().toLowerCase().replace(/\s+/g, " "),
  );

/** Two half-open intervals intersect (a running interval is open-ended). */
export const intervalsOverlap = (
  aStart: Date,
  aStop: Date | null,
  bStart: Date,
  bStop: Date | null,
): boolean => {
  const aEnd = aStop?.getTime() ?? Number.POSITIVE_INFINITY;
  const bEnd = bStop?.getTime() ?? Number.POSITIVE_INFINITY;
  return aStart.getTime() < bEnd && bStart.getTime() < aEnd;
};
