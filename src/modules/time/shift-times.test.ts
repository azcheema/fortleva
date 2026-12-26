import { describe, expect, it } from "vitest";

import { changedShift, changesNothing, lacksBreak, typedShift, type RecordedShift, type ShiftChange, type ShiftTimes } from "./shift-times";

const TZ = "Europe/Stockholm"; // UTC+1 in December
const NOW = new Date("2026-12-23T12:00:30Z");
const at = { timeZone: TZ, now: NOW };
const d = (iso: string) => new Date(iso);

/** Tuesday 22 December: in at 08:03:27, a break 12:00:10-12:30:20, never out — closed at 22:03:27. */
const forgotten = (): ShiftTimes => ({
  startedAt: d("2026-12-22T07:03:27Z"),
  stoppedAt: d("2026-12-22T21:03:27Z"),
  breaks: [{ id: "lunch", startedAt: d("2026-12-22T11:00:10Z"), stoppedAt: d("2026-12-22T11:30:20Z") }],
});
/** By a clock that was pressed, unless it says that the system closed it. */
const recorded = (was: ShiftTimes): RecordedShift => ({ needsReview: false, ...was });
const change = (c: ShiftChange, was = forgotten()) => changedShift(recorded(was), c, at);
const code = (r: ReturnType<typeof changedShift>) => (r.ok ? "ok" : r.code);
const times = (r: ReturnType<typeof changedShift>) => {
  if (!r.ok) throw new Error(r.code);
  return r;
};

describe("a shift put right by hand", () => {
  it("takes the real end, and leaves everything nobody touched as it was recorded, seconds too", () => {
    const r = times(change({ end: "17:10" }));
    expect(r.times.startedAt).toEqual(d("2026-12-22T07:03:27Z"));
    expect(r.times.stoppedAt).toEqual(d("2026-12-22T16:10:00Z"));
    expect(r.times.breaks).toEqual(forgotten().breaks);
    // 08:03:27 to 17:10:00, less the 30 min 10 s of lunch.
    expect(r.workedSeconds).toBe(9 * 3600 + 6 * 60 + 33 - (30 * 60 + 10));
  });

  it("nothing changed is the shift as it stands: that is how it is confirmed", () => {
    const r = times(change({}));
    expect(r.times).toEqual(forgotten());
    expect(r.workedSeconds).toBe(14 * 3600 - (30 * 60 + 10));
  });

  it("a time that reads as it was recorded is the recorded one", () => {
    const r = times(change({ start: "08:03", end: "22:03", breaks: [{ id: "lunch", start: "12:00", end: "12:30" }] }));
    expect(r.times).toEqual(forgotten());
  });

  it("an end after midnight is the next morning's", () => {
    const night: ShiftTimes = { startedAt: d("2026-12-21T21:00:00Z"), stoppedAt: d("2026-12-22T11:00:00Z"), breaks: [] };
    const r = times(change({ end: "06:15", breaks: [{ start: "02:00", end: "02:30" }] }, night));
    expect(r.times.stoppedAt).toEqual(d("2026-12-22T05:15:00Z"));
    expect(r.times.breaks).toEqual([{ id: null, startedAt: d("2026-12-22T01:00:00Z"), stoppedAt: d("2026-12-22T01:30:00Z") }]);
    // A break across midnight ends on the day after it began.
    const across = times(change({ end: "06:15", breaks: [{ start: "23:45", end: "00:15" }] }, night));
    expect(across.workedSeconds).toBe(8 * 3600 + 15 * 60 - 30 * 60);
  });

  it("never ends in the future, nor starts there — but may say the minute it is", () => {
    const today: ShiftTimes = { startedAt: d("2026-12-23T07:00:00Z"), stoppedAt: d("2026-12-23T11:00:00Z"), breaks: [] };
    expect(code(change({ end: "13:01" }, today))).toBe("ok"); // it is 13:00:30
    expect(code(change({ end: "13:02" }, today))).toBe("SHIFT_IN_FUTURE");
    // Seven in the morning, typed for a shift that began at eight, is tomorrow's.
    expect(code(change({ end: "07:00" }, today))).toBe("SHIFT_IN_FUTURE");
    const open: ShiftTimes = { ...today, stoppedAt: null };
    expect(code(change({ start: "13:05" }, open))).toBe("SHIFT_IN_FUTURE");
  });

  it("must end after it starts, within a day", () => {
    expect(code(change({ end: "08:03" }))).toBe("SHIFT_SPAN_INVALID");
    // Closed after 32 hours by a workspace that closes late: it cannot be confirmed as it stands,
    // and the time that reads the same is the first one, eight hours in.
    const long: ShiftTimes = { startedAt: d("2026-12-21T07:00:00Z"), stoppedAt: d("2026-12-22T15:00:00Z"), breaks: [] };
    expect(code(change({}, long))).toBe("SHIFT_TOO_LONG");
    expect(code(change({ day: "2026-12-21" }, long))).toBe("SHIFT_TOO_LONG");
    expect(times(change({ end: "16:00" }, long)).workedSeconds).toBe(8 * 3600);
    // A whole day is the most, to the second.
    const day: ShiftTimes = { startedAt: d("2026-12-21T07:00:05Z"), stoppedAt: d("2026-12-22T07:00:05Z"), breaks: [] };
    expect(times(change({}, day)).workedSeconds).toBe(24 * 3600);
    expect(code(change({}, { ...day, stoppedAt: d("2026-12-22T07:00:06Z") }))).toBe("SHIFT_TOO_LONG");
    // Its end reads as its start does, and typed again it is still its end.
    expect(times(change({ end: "08:00" }, day)).times).toEqual(day);
    expect(code(change({ day: "2026-12-20", end: "08:00" }, day))).toBe("SHIFT_SPAN_INVALID");
  });

  it("begins on another day when that is what was wrong: over midnight, either way", () => {
    // Clocked in ten past midnight on Tuesday, having worked since ten to twelve on Monday.
    const late: ShiftTimes = {
      startedAt: d("2026-12-21T23:10:05Z"),
      stoppedAt: d("2026-12-22T05:00:27Z"),
      breaks: [{ id: "tea", startedAt: d("2026-12-22T01:00:10Z"), stoppedAt: d("2026-12-22T01:30:20Z") }],
    };
    const monday = times(change({ day: "2026-12-21", start: "23:50" }, late));
    expect(monday.times).toEqual({ ...late, startedAt: d("2026-12-21T22:50:00Z") });
    // The same with its end, which the automatic close had put at ten past two.
    const guessed = times(change({ day: "2026-12-21", start: "23:50", end: "06:00" }, { ...late, stoppedAt: d("2026-12-22T13:10:05Z") }));
    expect(guessed.times.stoppedAt).toEqual(d("2026-12-22T05:00:00Z"));
    // Without the day, 23:50 is Tuesday's, and the shift ended that morning.
    expect(code(change({ start: "23:50" }, late))).toBe("SHIFT_SPAN_INVALID");

    // And back: clocked in at five to midnight, really at five past.
    const early: ShiftTimes = { ...late, startedAt: d("2026-12-21T22:55:00Z") };
    expect(times(change({ day: "2026-12-22", start: "00:05" }, early)).times).toEqual({ ...early, startedAt: d("2026-12-21T23:05:00Z") });
    expect(code(change({ start: "00:05" }, early))).toBe("SHIFT_TOO_LONG");
  });

  it("moves to another day whole, by its clock times", () => {
    const r = times(change({ day: "2026-12-21" }));
    expect(r.times).toEqual({
      startedAt: d("2026-12-21T07:03:00Z"),
      stoppedAt: d("2026-12-21T21:03:00Z"),
      breaks: [{ id: "lunch", startedAt: d("2026-12-21T11:00:00Z"), stoppedAt: d("2026-12-21T11:30:00Z") }],
    });
    // With one break changed on the way, and one that lasted no time at all.
    const two = forgotten();
    two.breaks.push({ id: "blink", startedAt: d("2026-12-22T13:00:05Z"), stoppedAt: d("2026-12-22T13:00:05Z") });
    const cut = times(change({ day: "2026-12-21", breaks: [{ id: "lunch", end: "13:00" }] }, two));
    expect(cut.times.breaks.map((b) => [b.id, b.startedAt.toISOString(), b.stoppedAt?.toISOString()])).toEqual([
      ["lunch", "2026-12-21T11:00:00.000Z", "2026-12-21T12:00:00.000Z"],
      ["blink", "2026-12-21T13:00:00.000Z", "2026-12-21T13:00:00.000Z"],
    ]);
    // The day it began on, sent though nobody changed it, moves nothing.
    expect(times(change({ day: "2026-12-22" })).times).toEqual(forgotten());
    expect(code(change({ day: "2026-12-24" }))).toBe("SHIFT_IN_FUTURE");
  });

  it("an open shift's start and finished breaks can be changed, and it stays open", () => {
    const open: ShiftTimes = {
      startedAt: d("2026-12-23T08:30:00Z"),
      stoppedAt: null,
      breaks: [{ id: "now", startedAt: d("2026-12-23T11:45:00Z"), stoppedAt: null }],
    };
    const r = times(change({ start: "08:00", breaks: [{ start: "10:00", end: "10:15" }] }, open));
    expect(r.times.startedAt).toEqual(d("2026-12-23T07:00:00Z"));
    expect(r.times.stoppedAt).toBeNull();
    expect(r.workedSeconds).toBeNull();
    expect(r.times.breaks.map((b) => b.id)).toEqual([null, "now"]);
    // Nothing comes after the break somebody is on, nor over it.
    expect(code(change({ breaks: [{ start: "12:40", end: "12:50" }] }, open))).toBe("BREAK_INVALID");
    expect(code(change({ breaks: [{ start: "12:50", end: "12:55" }] }, open))).toBe("BREAK_INVALID");
    expect(code(change({ start: "12:46" }, open))).toBe("BREAK_OUT_OF_BOUNDS");
    // One still to come, by this clock at least, is said as that: the clock may be slow. One from before the shift began is outside it.
    const plain = { ...open, breaks: [] };
    expect(code(change({ breaks: [{ start: "12:45", end: "13:02" }] }, plain))).toBe("SHIFT_IN_FUTURE");
    expect(code(change({ breaks: [{ start: "13:10", end: "13:30" }] }, plain))).toBe("SHIFT_IN_FUTURE");
    expect(code(change({ breaks: [{ start: "12:45", end: "13:00" }] }, plain))).toBe("ok");
    expect(code(change({ breaks: [{ start: "09:00", end: "09:15" }] }, plain))).toBe("BREAK_OUT_OF_BOUNDS");
    // The break itself ends with the clock's own button: a page that thinks it has ended is behind.
    expect(code(change({ breaks: [{ id: "now", end: "12:55" }] }, open))).toBe("SHIFT_CHANGED");
  });

  it("an open shift's start is never put a day back by midnight", () => {
    // In since five to midnight; it is one in the afternoon, and really it was five past.
    const open: ShiftTimes = {
      startedAt: d("2026-12-22T22:55:00Z"),
      stoppedAt: null,
      breaks: [{ id: "now", startedAt: d("2026-12-23T11:45:00Z"), stoppedAt: null }],
    };
    expect(code(change({ start: "00:05" }, open))).toBe("SHIFT_TOO_LONG");
    const r = times(change({ day: "2026-12-23", start: "00:05" }, open));
    expect(r.times).toEqual({ ...open, startedAt: d("2026-12-22T23:05:00Z") });
    // One left open longer than a day still takes the break its member forgot.
    const old: ShiftTimes = { startedAt: d("2026-12-22T07:00:00Z"), stoppedAt: null, breaks: [] };
    expect(code(change({ breaks: [{ start: "12:00", end: "12:30" }] }, old))).toBe("ok");
  });
});

describe("its breaks", () => {
  it("are added, moved and taken away", () => {
    const r = times(change({ end: "17:10", removed: ["lunch"], breaks: [{ start: "15:00", end: "15:20" }, { start: "11:30", end: "12:00" }] }));
    expect(r.times.breaks.map((b) => [b.startedAt.toISOString(), b.stoppedAt?.toISOString()])).toEqual([
      ["2026-12-22T10:30:00.000Z", "2026-12-22T11:00:00.000Z"],
      ["2026-12-22T14:00:00.000Z", "2026-12-22T14:20:00.000Z"],
    ]);
    const moved = times(change({ breaks: [{ id: "lunch", end: "13:00" }] }));
    expect(moved.times.breaks).toEqual([{ id: "lunch", startedAt: d("2026-12-22T11:00:10Z"), stoppedAt: d("2026-12-22T12:00:00Z") }]);
  });

  it("lie inside the shift", () => {
    expect(code(change({ end: "12:10" }))).toBe("BREAK_OUT_OF_BOUNDS");
    expect(code(change({ start: "12:10" }))).toBe("BREAK_OUT_OF_BOUNDS");
    expect(code(change({ end: "17:00", breaks: [{ start: "16:50", end: "17:05" }] }))).toBe("BREAK_OUT_OF_BOUNDS");
    // Before the shift began is a day later on the clock: outside too.
    expect(code(change({ breaks: [{ start: "07:30", end: "07:45" }] }))).toBe("BREAK_OUT_OF_BOUNDS");
  });

  it("end after they start, and do not overlap", () => {
    expect(code(change({ breaks: [{ start: "15:00", end: "15:00" }] }))).toBe("BREAK_INVALID");
    expect(code(change({ breaks: [{ start: "12:20", end: "12:50" }] }))).toBe("BREAK_INVALID");
    expect(code(change({ breaks: [{ start: "15:00", end: undefined as never }] }))).toBe("BREAK_INVALID");
    // An end typed before the start is said as that, not as a time to come or one outside the shift.
    expect(code(change({ breaks: [{ start: "15:00", end: "14:50" }] }))).toBe("BREAK_INVALID");
    const open: ShiftTimes = { startedAt: d("2026-12-23T08:00:00Z"), stoppedAt: null, breaks: [] };
    expect(code(change({ breaks: [{ start: "10:00", end: "09:50" }] }, open))).toBe("BREAK_INVALID");
  });

  it("seconds nobody can see are nobody's mistake", () => {
    // The day ends in the minute lunch did: 12:30, recorded as 12:30:20.
    const early = times(change({ end: "12:30" }));
    expect(early.times.breaks[0]!.stoppedAt).toEqual(d("2026-12-22T11:30:00Z"));
    // Another break from the minute the first one ended.
    const next = times(change({ breaks: [{ start: "12:30", end: "12:45" }] }));
    expect(next.times.breaks[1]!.startedAt).toEqual(d("2026-12-22T11:30:20Z"));
    // A break ended in the second it began is legal in the record, and stays so.
    const blink = forgotten();
    blink.breaks.push({ id: "blink", startedAt: d("2026-12-22T13:00:05Z"), stoppedAt: d("2026-12-22T13:00:05Z") });
    expect(code(change({ end: "17:10" }, blink))).toBe("ok");
  });

  it("one that is gone, or is going on, was changed somewhere else", () => {
    expect(code(change({ breaks: [{ id: "gone", end: "13:00" }] }))).toBe("SHIFT_CHANGED");
    // Taken away twice is taken away.
    expect(code(change({ removed: ["gone"] }))).toBe("ok");
  });
});

describe("a shift nobody clocked", () => {
  it("is typed in whole, in the zone's own time", () => {
    const r = typedShift({ day: "2026-12-22", start: "08:00", end: "16:30", breaks: [{ start: "12:00", end: "12:30" }] }, at);
    if (!r.ok) throw new Error(r.code);
    expect(r.times.startedAt).toEqual(d("2026-12-22T07:00:00Z"));
    expect(r.times.stoppedAt).toEqual(d("2026-12-22T15:30:00Z"));
    expect(r.workedSeconds).toBe(8 * 3600);
  });

  it("is right on the night the clocks change: ten hours from 22 to 7", () => {
    const later = { timeZone: TZ, now: d("2026-10-26T12:00:00Z") };
    const r = typedShift({ day: "2026-10-24", start: "22:00", end: "07:00", breaks: [] }, later);
    if (!r.ok) throw new Error(r.code);
    expect(r.workedSeconds).toBe(10 * 3600);
  });

  it("means the hour that was recorded, in the one that comes twice", () => {
    // 25 October: 02:30 is at 00:30 UTC, and an hour later again.
    const night = (from: string, to: string): ShiftTimes => ({
      startedAt: d("2026-10-24T20:00:00Z"),
      stoppedAt: d("2026-10-25T06:00:00Z"),
      breaks: [{ id: "b", startedAt: d(`2026-10-25T${from}:00Z`), stoppedAt: d(`2026-10-25T${to}:00Z`) }],
    });
    const later = { timeZone: TZ, now: d("2026-10-26T12:00:00Z") };
    const put = (was: ShiftTimes, c: ShiftChange) => {
      const r = times(changedShift(recorded(was), c, later)).times;
      return [r.startedAt, r.breaks[0]?.startedAt, r.breaks[0]?.stoppedAt, r.stoppedAt].map((i) => i?.toISOString().slice(11, 16));
    };
    expect(put(night("00:30", "00:50"), { breaks: [{ id: "b", end: "02:55" }] })).toEqual(["20:00", "00:30", "00:55", "06:00"]);
    expect(put(night("00:30", "00:50"), { breaks: [{ id: "b", start: "02:25" }] })).toEqual(["20:00", "00:25", "00:50", "06:00"]);
    expect(put(night("01:30", "01:50"), { breaks: [{ id: "b", end: "02:55" }] })).toEqual(["20:00", "01:30", "01:55", "06:00"]);
    expect(put(night("01:30", "01:50"), { breaks: [{ id: "b", start: "02:25" }] })).toEqual(["20:00", "01:25", "01:50", "06:00"]);
    const first: ShiftTimes = { startedAt: d("2026-10-24T20:00:00Z"), stoppedAt: d("2026-10-25T00:30:00Z"), breaks: [] };
    expect(put(first, { end: "02:25" })[3]).toBe("00:25");
    expect(put({ ...first, stoppedAt: d("2026-10-25T01:30:00Z") }, { end: "02:25" })[3]).toBe("01:25");
    expect(put({ ...first, startedAt: d("2026-10-25T00:30:00Z"), stoppedAt: d("2026-10-25T06:00:00Z") }, { start: "02:25" })[0]).toBe("00:25");
    // Nothing recorded to go by: the first of the two.
    expect(put(first, { breaks: [{ start: "02:10", end: "02:20" }] }).slice(1, 3)).toEqual(["00:10", "00:20"]);
    const typed = typedShift({ day: "2026-10-25", start: "02:15", end: "07:00", breaks: [] }, later);
    expect(times(typed).times.startedAt).toEqual(d("2026-10-25T00:15:00Z"));
  });

  it("nothing of another night, nor the system's guess, says which of the two it was", () => {
    // The night after, 22 to 6 with a break from ten to two till twenty past: really Saturday's.
    const sunday: ShiftTimes = {
      startedAt: d("2026-10-25T21:00:00Z"),
      stoppedAt: d("2026-10-26T05:00:00Z"),
      breaks: [{ id: "b", startedAt: d("2026-10-26T00:50:00Z"), stoppedAt: d("2026-10-26T01:20:00Z") }],
    };
    const later = { timeZone: TZ, now: d("2026-10-27T12:00:00Z") };
    const put = (was: RecordedShift, c: ShiftChange) => times(changedShift(was, c, later));
    const saturday = put(recorded(sunday), { day: "2026-10-24" });
    expect(saturday.times.breaks).toEqual([{ id: "b", startedAt: d("2026-10-24T23:50:00Z"), stoppedAt: d("2026-10-25T00:20:00Z") }]);
    expect(saturday.workedSeconds).toBe(8.5 * 3600);
    const short = { ...sunday, stoppedAt: d("2026-10-26T01:30:00Z"), breaks: [] };
    expect(put(recorded(short), { day: "2026-10-24" }).workedSeconds).toBe(4.5 * 3600);

    // Put back an evening while it is open, what was clocked that night stays where it was: the second ten past two.
    const open: ShiftTimes = {
      startedAt: d("2026-10-24T22:05:00Z"),
      stoppedAt: null,
      breaks: [{ id: "b", startedAt: d("2026-10-25T01:10:04Z"), stoppedAt: d("2026-10-25T01:20:09Z") }],
    };
    expect(times(changedShift(recorded(open), { day: "2026-10-24", start: "23:55" }, { timeZone: TZ, now: d("2026-10-25T04:00:00Z") })).times).toEqual({
      ...open,
      startedAt: d("2026-10-24T21:55:00Z"),
    });

    // Closed by the system at seven in the morning. Half past two is when they went, not an hour nearer to its guess.
    const closed = { startedAt: d("2026-10-24T16:00:00Z"), stoppedAt: d("2026-10-25T06:00:00Z"), breaks: [], needsReview: true };
    expect(put(closed, { end: "02:30" }).times.stoppedAt).toEqual(d("2026-10-25T00:30:00Z"));
    expect(put({ ...closed, needsReview: false }, { end: "02:30" }).times.stoppedAt).toEqual(d("2026-10-25T01:30:00Z"));
    // So is the end it gave a break nobody ended; a break somebody did end that night says which hour it was.
    const onBreak = (stoppedAt: Date) => ({ ...closed, breaks: [{ id: "b", startedAt: d("2026-10-24T23:00:00Z"), stoppedAt }] });
    const corrected = { end: "05:00", breaks: [{ id: "b", end: "02:30" }] };
    expect(put(onBreak(closed.stoppedAt), corrected).times.breaks[0]!.stoppedAt).toEqual(d("2026-10-25T00:30:00Z"));
    expect(put(onBreak(d("2026-10-25T01:20:00Z")), corrected).times.breaks[0]!.stoppedAt).toEqual(d("2026-10-25T01:30:00Z"));
    // Its guess typed again is its guess: it is right.
    const guess = d("2026-10-25T01:30:17Z");
    expect(put({ ...closed, stoppedAt: guess }, { end: "02:30" }).times.stoppedAt).toEqual(guess);
  });

  it("reads a time the clocks skipped as the moment they went forward, on either side of the Atlantic", () => {
    // 28 March 2027: from 02:00 to 03:00 in one step, at 01:00 UTC.
    const spring = { timeZone: TZ, now: d("2027-04-01T12:00:00Z") };
    const friday: ShiftTimes = {
      startedAt: d("2027-03-26T21:00:00Z"),
      stoppedAt: d("2027-03-27T05:00:00Z"),
      breaks: [{ id: "b", startedAt: d("2027-03-27T01:30:00Z"), stoppedAt: d("2027-03-27T02:15:00Z") }],
    };
    const saturday = times(changedShift(recorded(friday), { day: "2027-03-27" }, spring));
    expect(saturday.times).toEqual({
      startedAt: d("2027-03-27T21:00:00Z"),
      stoppedAt: d("2027-03-28T04:00:00Z"),
      breaks: [{ id: "b", startedAt: d("2027-03-28T01:00:00Z"), stoppedAt: d("2027-03-28T01:15:00Z") }],
    });
    expect(times(typedShift({ day: "2027-03-28", start: "02:20", end: "07:00", breaks: [] }, spring)).times.startedAt).toEqual(d("2027-03-28T01:00:00Z"));

    // New York, 14 March 2027, at 07:00 UTC; and 1 November 2026, when half past one is at 05:30 UTC and an hour later again.
    const york = { timeZone: "America/New_York", now: d("2027-04-01T12:00:00Z") };
    const evening: ShiftTimes = { startedAt: d("2027-03-12T23:00:00Z"), stoppedAt: d("2027-03-13T07:30:00Z"), breaks: [] };
    const moved = times(changedShift(recorded(evening), { day: "2027-03-13" }, york));
    expect(moved.times.stoppedAt).toEqual(d("2027-03-14T07:00:00Z"));
    expect(moved.workedSeconds).toBe(8 * 3600);
    const autumn = times(typedShift({ day: "2026-10-31", start: "18:00", end: "01:30", breaks: [] }, york));
    expect(autumn.times.stoppedAt).toEqual(d("2026-11-01T05:30:00Z"));

    // Santiago skips midnight itself: 5 September 2026 ends at 24:00, and the clock shows one.
    const santiago = { timeZone: "America/Santiago", now: d("2027-04-01T12:00:00Z") };
    expect(times(typedShift({ day: "2026-09-06", start: "00:30", end: "06:00", breaks: [] }, santiago)).times.startedAt).toEqual(d("2026-09-06T04:00:00Z"));
  });

  it("is refused for a day to come, and with no length", () => {
    expect(code(typedShift({ day: "2026-12-24", start: "08:00", end: "16:00", breaks: [] }, at))).toBe("SHIFT_IN_FUTURE");
    expect(code(typedShift({ day: "2026-12-22", start: "08:00", end: "08:00", breaks: [] }, at))).toBe("SHIFT_SPAN_INVALID");
  });
});

it("a change that says nothing is how a shift is said to be right", () => {
  expect(changesNothing({})).toBe(true);
  expect(changesNothing({ breaks: [], removed: [] })).toBe(true);
  for (const c of [{ day: "2026-12-22" }, { start: "08:00" }, { end: "17:00" }, { breaks: [{ start: "12:00", end: "12:30" }] }, { removed: ["lunch"] }]) {
    expect(changesNothing(c)).toBe(false);
  }
});

it("over five hours without a break is worth a warning; a break of any length ends it", () => {
  expect(lacksBreak(5 * 3600, 0)).toBe(false);
  expect(lacksBreak(5 * 3600 + 1, 0)).toBe(true);
  expect(lacksBreak(9 * 3600, 60)).toBe(false);
});
