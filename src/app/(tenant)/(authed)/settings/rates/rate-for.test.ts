import { describe, expect, it } from "vitest";

import type { RateCardView } from "@/modules/time";

import { daysOf, metOn, standingOn, type RateDays } from "./rate-for";

const everyone = { scope: "TENANT", memberId: null, projectId: null, serviceId: null } as const;
const anna = { scope: "MEMBER", memberId: "anna", projectId: null, serviceId: null } as const;
const from = (effectiveFrom: string, effectiveTo: string | null = null, what: typeof everyone | typeof anna = everyone): RateDays => ({
  ...what,
  effectiveFrom,
  effectiveTo,
});

describe("where a rate stands", () => {
  it("applies from its first day to its last, both counted", () => {
    const december = from("2026-12-01", "2027-01-01");
    expect(standingOn("2026-11-30", december)).toBe("later");
    expect(standingOn("2026-12-01", december)).toBe("now");
    expect(standingOn("2026-12-31", december)).toBe("now");
    expect(standingOn("2027-01-01", december)).toBe("past");
    expect(standingOn("2030-01-01", from("2026-12-01"))).toBe("now");
  });

  it("applies to no day when it ends on its first, whenever that is", () => {
    for (const today of ["2026-01-01", "2026-12-01", "2030-01-01"]) {
      expect(standingOn(today, from("2026-12-01", "2026-12-01"))).toBe("never");
    }
  });
});

describe("what a new rate meets", () => {
  const rates = [from("2026-07-01", "2026-12-29"), from("2026-12-29"), from("2026-08-01", null, anna)];

  it("takes over from the one that covers its first day, one with an end too, and lasts until the next", () => {
    const none = { takesOver: null, outlasts: null, next: null };
    expect(metOn("2026-06-01", everyone, rates)).toEqual({ ...none, next: "2026-07-01" });
    expect(metOn("2026-07-01", everyone, rates)).toEqual({ ...none, takesOver: "sameDay", next: "2026-12-29" });
    expect(metOn("2026-12-28", everyone, rates)).toEqual({ ...none, takesOver: "earlier", next: "2026-12-29" });
    expect(metOn("2026-12-29", everyone, rates)).toEqual({ ...none, takesOver: "sameDay" });
    expect(metOn("2027-01-01", everyone, rates)).toEqual({ ...none, takesOver: "earlier" });
  });

  // A project's own rate until New Year, raised in November, went on into January, and nobody said so.
  it("goes on after the day the one it takes over from was to end, and tells that day", () => {
    const ending = from("2026-07-01", "2026-11-01");
    expect(metOn("2026-09-01", everyone, [ending])).toEqual({ takesOver: "earlier", outlasts: "2026-10-31", next: null });
    expect(metOn("2026-07-01", everyone, [ending, from("2027-01-01")])).toEqual({ takesOver: "sameDay", outlasts: "2026-10-31", next: "2027-01-01" });
    // From the day after its last there is nothing it takes over from.
    expect(metOn("2026-11-01", everyone, [ending])).toEqual({ takesOver: null, outlasts: null, next: null });
  });

  it("goes by what it is for: another member's, or a project's, is not met", () => {
    const none = { takesOver: null, outlasts: null, next: null };
    expect(metOn("2026-09-01", anna, rates)).toEqual({ ...none, takesOver: "earlier" });
    expect(metOn("2026-09-01", { ...anna, memberId: "bo" }, rates)).toEqual(none);
    // Nobody picked yet.
    expect(metOn("2026-09-01", { ...anna, memberId: "" }, rates)).toEqual(none);
    expect(metOn("2026-09-01", { ...anna, scope: "PROJECT_MEMBER", projectId: "web" }, rates)).toEqual(none);
  });

  it("does not meet one that applies to no day", () => {
    const card = (effectiveFrom: string, effectiveTo: string | null) => ({ ...from(effectiveFrom, effectiveTo), id: "x", amount: "1" }) as RateCardView;
    expect(daysOf([card("2026-07-01", "2026-07-01"), card("2026-08-01", "2026-08-02")])).toEqual([from("2026-08-01", "2026-08-02")]);
  });
});
