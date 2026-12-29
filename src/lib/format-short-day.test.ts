import { describe, expect, it } from "vitest";

import { dayText, formatShortDay } from "./format";

describe("formatShortDay", () => {
  it("says the year only where it is another one than today's", () => {
    expect(formatShortDay("en", "2026-01-27", "2026-12-28")).toBe("Jan 27");
    expect(formatShortDay("en", "2027-01-27", "2026-12-28")).toBe("Jan 27, 2027");
    expect(formatShortDay("sv", "2026-01-27", "2026-12-28")).toBe("27 jan.");
    expect(formatShortDay("sv", "2025-12-31", "2026-01-01")).toBe("31 dec. 2025");
  });
});

describe("dayText", () => {
  it("reads a stored day out, and leaves what is no day as it is", () => {
    expect(dayText("en", "2026-12-26")).toBe("Dec 26, 2026");
    expect(dayText("sv", "2026-12-26")).toBe("26 dec. 2026");
    for (const odd of ["", "2026-02-30", "2026-12", "soon", "0001-01-01"]) expect(dayText("en", odd)).toBe(odd);
  });
});
