import { describe, expect, it } from "vitest";

import {
  MAX_ESTIMATE_MINUTES,
  canSplitSeconds,
  dateColumn,
  floorToSecond,
  intervalsOverlap,
  isValidSplit,
  isZeroDurationText,
  isoDateOf,
  localDateString,
  localClock,
  localHourInstant,
  localTimeInstant,
  monthStartOf,
  parseDurationSeconds,
  parseEstimateMinutes,
  secondsBetween,
  startOfLocalDay,
  zoneOffsetMinutes,
} from "./duration";
import { durationInputText } from "./format";

describe("duration text → seconds (UI.md rule 9)", () => {
  it.each([
    ["1h 30m", 5400],
    ["1h30m", 5400],
    ["1 h 30 min", 5400],
    ["2h", 7200],
    ["90m", 5400],
    ["45 min", 2700],
    ["1:30", 5400],
    ["0:45", 2700],
    ["1,5", 5400],
    ["1.5", 5400],
    ["2", 7200],
    ["  8H  ", 28800],
    ["1,25", 4500],
  ])("%s → %d", (input, seconds) => {
    expect(parseDurationSeconds(input)).toBe(seconds);
  });

  it("rejects empty, zero, negative, over 24 h and garbage", () => {
    for (const bad of ["", "   ", "0", "0m", "25h", "24:01", "abc", "1h x", "-1", "1:60", "90s"]) {
      expect(parseDurationSeconds(bad), bad).toBeNull();
    }
  });

  it("accepts exactly 24 h and drops sub-minute remainders", () => {
    expect(parseDurationSeconds("24h")).toBe(86400);
    expect(parseDurationSeconds("1.001")).toBe(3600); // 3603.6 s → whole minutes → 3600
  });

  it("a split needs two whole-minute halves — the menu rule and the service's refusal through one helper", () => {
    expect(canSplitSeconds(null)).toBe(false);
    expect(canSplitSeconds(119)).toBe(false);
    expect(canSplitSeconds(120)).toBe(true);
    expect(isValidSplit(120, 60)).toBe(true);
    expect(isValidSplit(3600, 2700)).toBe(true);
    expect(isValidSplit(120, 61)).toBe(false); // 59 s left
    expect(isValidSplit(3600, 3600)).toBe(false); // nothing left
    expect(isValidSplit(3600, 59)).toBe(false); // first half under a minute
    expect(isValidSplit(3600, 90.5)).toBe(false); // not whole seconds
  });

  it("a typed zero is recognised apart (an anchored row may be emptied; a new entry of nothing may not)", () => {
    for (const z of ["0", "0m", "0 min", "0h", "0,0", "0.0", "0:00", "00:00", " 0 "]) {
      expect(parseDurationSeconds(z), z).toBeNull();
      expect(isZeroDurationText(z), z).toBe(true);
    }
    for (const nz of ["", "1m", "0h 5m", "0:01", "10", "nonsense", "-0"]) {
      expect(isZeroDurationText(nz), nz).toBe(false);
    }
  });
});

describe("whole-second arithmetic (the *_duration_exact CHECKs)", () => {
  it("floors to the second and never goes negative", () => {
    const a = new Date("2026-08-20T10:00:00.999Z");
    const b = new Date("2026-08-20T10:00:05.001Z");
    expect(floorToSecond(a).toISOString()).toBe("2026-08-20T10:00:00.000Z");
    expect(secondsBetween(a, b)).toBe(5);
    expect(secondsBetween(b, a)).toBe(0);
  });
});

describe("local dates (DST-safe, Intl-based)", () => {
  it("attributes a midnight-spanning start to its local start date", () => {
    // 23:30 Stockholm summer time = 21:30Z the same day
    const start = new Date("2026-08-20T21:30:00Z");
    expect(localDateString(start, "Europe/Stockholm")).toBe("2026-08-20");
    expect(localDateString(start, "UTC")).toBe("2026-08-20");
    // 00:30 Stockholm = 22:30Z the previous UTC day
    expect(localDateString(new Date("2026-08-20T22:30:00Z"), "Europe/Stockholm")).toBe("2026-08-21");
  });

  it("month start + date columns round-trip", () => {
    expect(monthStartOf("2026-08-20")).toBe("2026-08-01");
    expect(isoDateOf(dateColumn("2026-02-28"))).toBe("2026-02-28");
  });

  it("start of a local day crosses DST correctly", () => {
    // CEST (+2) in August, CET (+1) in January
    expect(startOfLocalDay("2026-08-20", "Europe/Stockholm").toISOString()).toBe("2026-08-19T22:00:00.000Z");
    expect(startOfLocalDay("2026-01-20", "Europe/Stockholm").toISOString()).toBe("2026-01-19T23:00:00.000Z");
    // The DST fall-back day (2026-10-25) still starts at 00:00 CEST
    expect(startOfLocalDay("2026-10-25", "Europe/Stockholm").toISOString()).toBe("2026-10-24T22:00:00.000Z");
    // Spring-forward gap AT local midnight (Santiago: 2026-09-06 00:00 → 01:00):
    // the day has no 00:00 and starts at 01:00 local — never on the day before.
    expect(startOfLocalDay("2026-09-06", "America/Santiago").toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(localDateString(startOfLocalDay("2026-09-06", "America/Santiago"), "America/Santiago")).toBe("2026-09-06");
    expect(localDateString(startOfLocalDay("2026-03-08", "America/Havana"), "America/Havana")).toBe("2026-03-08");
    expect(zoneOffsetMinutes(new Date("2026-08-20T12:00:00Z"), "Europe/Stockholm")).toBe(120);
    expect(zoneOffsetMinutes(new Date("2026-01-20T12:00:00Z"), "America/New_York")).toBe(-300);
  });
});

describe("interval overlap (D6 allow + flag)", () => {
  const t = (s: string) => new Date(`2026-08-20T${s}:00Z`);
  it("detects intersections, treats touching edges as disjoint, open end as infinite", () => {
    expect(intervalsOverlap(t("09:00"), t("10:00"), t("09:30"), t("11:00"))).toBe(true);
    expect(intervalsOverlap(t("09:00"), t("10:00"), t("10:00"), t("11:00"))).toBe(false);
    expect(intervalsOverlap(t("09:00"), null, t("12:00"), t("13:00"))).toBe(true);
    expect(intervalsOverlap(t("12:00"), t("13:00"), t("09:00"), null)).toBe(true);
    expect(intervalsOverlap(t("08:00"), t("09:00"), t("09:00"), null)).toBe(false);
  });
});

describe("parseEstimateMinutes (UI.md §5.2 — the shared grammar without the entry ceiling)", () => {
  it("accepts the pinned forms as minutes", () => {
    expect(parseEstimateMinutes("2h")).toBe(120);
    expect(parseEstimateMinutes("1,5")).toBe(90);
    expect(parseEstimateMinutes("1.5")).toBe(90);
    expect(parseEstimateMinutes("90m")).toBe(90);
    expect(parseEstimateMinutes("1h 30m")).toBe(90);
    expect(parseEstimateMinutes("2")).toBe(120);
    expect(parseEstimateMinutes("1:30")).toBe(90);
    expect(parseEstimateMinutes("45 min")).toBe(45);
    expect(parseEstimateMinutes("2 timmar")).toBe(120);
  });

  it("has no 24 h ceiling — an epic's 40h is legal, up to the shared max", () => {
    expect(parseEstimateMinutes("40h")).toBe(2400);
    expect(parseEstimateMinutes("10000h")).toBe(MAX_ESTIMATE_MINUTES);
  });

  it("empty and zero mean CLEAR (null); junk and out-of-range mean REFUSED (undefined)", () => {
    expect(parseEstimateMinutes("")).toBeNull();
    expect(parseEstimateMinutes("  ")).toBeNull();
    expect(parseEstimateMinutes("0")).toBeNull();
    expect(parseEstimateMinutes("0h")).toBeNull();
    expect(parseEstimateMinutes("0:00")).toBeNull();
    expect(parseEstimateMinutes("abc")).toBeUndefined();
    expect(parseEstimateMinutes("-1")).toBeUndefined();
    expect(parseEstimateMinutes("90s")).toBeUndefined();
    expect(parseEstimateMinutes("10001h")).toBeUndefined();
  });

  it("round-trips the edit seed the backlog shows (durationInputText is 'en', the grammar is locale-blind)", () => {
    expect(parseEstimateMinutes("1h 30m")).toBe(90);
    expect(parseEstimateMinutes("2h")).toBe(120);
  });

  // The seed is what the field SHOWS, so it must parse back to the value
  // it came from. A grouped "1,000h" reads as 1.000 h = 60 minutes: the
  // grammar takes the comma for a decimal comma, and one untouched
  // blur would have rewritten a 1000 h epic to an hour.
  it.each([59_940, 60_000, 90_090, MAX_ESTIMATE_MINUTES])(
    "durationInputText seeds %d minutes as text that parses back to the same minutes",
    (m) => {
      expect(parseEstimateMinutes(durationInputText(m * 60))).toBe(m);
    },
  );
});

describe("localHourInstant (Phase 5 slice 100)", () => {
  it("is the hour on the zone's wall clock on an ordinary day", () => {
    expect(localHourInstant("2026-10-07", 8, "Europe/Stockholm").toISOString()).toBe("2026-10-07T06:00:00.000Z");
    expect(localHourInstant("2026-01-20", 8, "Europe/Stockholm").toISOString()).toBe("2026-01-20T07:00:00.000Z");
    expect(localHourInstant("2026-10-07", 0, "UTC").toISOString()).toBe("2026-10-07T00:00:00.000Z");
  });

  it("stays on the wall clock across a clock change, where midnight + hours does not", () => {
    // 25 Oct 2026, CEST → CET at 03:00: a 25-hour day. 08:00 CET = 07:00 UTC.
    expect(localHourInstant("2026-10-25", 8, "Europe/Stockholm").toISOString()).toBe("2026-10-25T07:00:00.000Z");
    expect(startOfLocalDay("2026-10-25", "Europe/Stockholm").getTime() + 8 * 3_600_000).toBe(
      Date.parse("2026-10-25T06:00:00.000Z"),
    );
    // 29 Mar 2026, CET → CEST at 02:00: a 23-hour day. 08:00 CEST = 06:00 UTC.
    expect(localHourInstant("2026-03-29", 8, "Europe/Stockholm").toISOString()).toBe("2026-03-29T06:00:00.000Z");
  });

  it("resolves an hour inside a spring-forward gap to an hour later on the wall clock", () => {
    // 02:00 does not exist in Stockholm on 29 Mar 2026; 03:00 CEST = 01:00 UTC.
    expect(localHourInstant("2026-03-29", 2, "Europe/Stockholm").toISOString()).toBe("2026-03-29T01:00:00.000Z");
  });

  it("works west of UTC too", () => {
    // 1 Nov 2026, New York EDT → EST at 02:00. 08:00 EST = 13:00 UTC.
    expect(localHourInstant("2026-11-01", 8, "America/New_York").toISOString()).toBe("2026-11-01T13:00:00.000Z");
  });
});

describe("a clock time on a day (slice 145)", () => {
  it("goes to an instant and back, on the wall clock also on the two Sundays the clocks change", () => {
    for (const day of ["2026-10-07", "2026-10-25", "2026-03-29"]) {
      for (const clock of ["00:05", "08:05", "09:00", "17:30", "23:59"]) {
        expect(localClock(localTimeInstant(day, clock, "Europe/Stockholm"), "Europe/Stockholm"), `${day} ${clock}`).toBe(clock);
      }
    }
    expect(localTimeInstant("2026-10-25", "09:30", "Europe/Stockholm").toISOString()).toBe("2026-10-25T08:30:00.000Z");
  });

  it("writes midnight as 00, never 24", () => {
    expect(localClock(new Date("2026-10-07T22:00:00Z"), "Europe/Stockholm")).toBe("00:00");
  });
});
