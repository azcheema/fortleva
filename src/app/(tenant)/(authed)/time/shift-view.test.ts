import { describe, expect, it } from "vitest";

import type { ShiftRow } from "@/modules/time";

import { shiftView, timesOf, withOpenShift } from "./shift-view";

const d = (iso: string) => new Date(iso);

/** Tuesday 22 December in Stockholm: in at 08:03:27, a break from noon, closed by the system at 22:03:27. */
const closed = {
  id: "s1",
  startedAt: d("2026-12-22T07:03:27Z"),
  stoppedAt: d("2026-12-22T21:03:27Z"),
  workedSeconds: 48_590,
  timezone: "Europe/Stockholm",
  localDate: d("2026-12-22T00:00:00Z"),
  needsReview: true,
  breaks: [{ id: "b1", startedAt: d("2026-12-22T11:00:10Z"), stoppedAt: d("2026-12-22T11:30:20Z") }],
} as unknown as ShiftRow;
const at = { locale: "en", today: "2026-12-26", now: d("2026-12-26T12:00:00Z") };

describe("a shift as /time shows it", () => {
  it("goes to the browser in the words and clock times of its own zone, and comes back as the instants it was", () => {
    const view = shiftView(closed, at);
    expect(view).toMatchObject({ day: "2026-12-22", start: "08:03", end: "22:03", timeLabel: "08:03–22:03", unconfirmed: true, lacksBreak: false });
    expect(view.dayLabel).toBe("Tue, Dec 22");
    // That its end is a guess goes with it: the rules for a typed end ask.
    expect(timesOf(JSON.parse(JSON.stringify(view)) as typeof view)).toEqual({
      startedAt: closed.startedAt,
      stoppedAt: closed.stoppedAt,
      needsReview: true,
      breaks: closed.breaks,
    });
  });

  it("the open one stands in this week also when it began in the last, and only once", () => {
    const monday = { id: "monday" };
    const sunday = { id: "sunday" };
    expect(withOpenShift([monday], sunday)).toEqual([sunday, monday]);
    expect(withOpenShift([monday], monday)).toEqual([monday]);
    expect(withOpenShift([monday], null)).toEqual([monday]);
    expect(withOpenShift([], sunday)).toEqual([sunday]);
  });
});
