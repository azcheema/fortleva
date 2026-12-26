import { describe, expect, it } from "vitest";

import { formatAmounts, normalizeNbsp } from "@/lib/format";

import { amountsOf, mergeAmounts, oneAmount, sumByCurrency, type PricedHour } from "./amounts";

const hour = (rate: string | null, currency: string | null, over: Partial<PricedHour> = {}): PricedHour => ({
  billable: true,
  billRate: rate,
  currency,
  durationSeconds: 3600,
  ...over,
});

describe("what hours are worth, per currency (slice 141)", () => {
  it("never adds two currencies together, and lists them by code", () => {
    expect(amountsOf([hour("900", "SEK"), hour("80", "EUR"), hour("900", "SEK", { durationSeconds: 1800 })])).toEqual([
      { currency: "EUR", amount: "80.00" },
      { currency: "SEK", amount: "1350.00" },
    ]);
  });

  it("counts an hour that is worth nothing in no currency at all: not billable, no rate, a rate of nothing, a rate with no currency", () => {
    const worthless = [
      hour("900", "EUR", { billable: false }),
      hour(null, null),
      hour("0", "EUR"),
      hour("900", null),
      hour("900", "EUR", { durationSeconds: null }),
    ];
    expect(amountsOf(worthless)).toEqual([]);
    // …so beside kronor hours they do not make a second currency.
    expect(amountsOf([...worthless, hour("900", "SEK")])).toEqual([{ currency: "SEK", amount: "900.00" }]);
  });

  it("rounds once, at the end", () => {
    // Three times a third of a krona and a bit: 0.335 + 0.335 + 0.335 is 1.005, not 0.34 × 3.
    const third = hour("0.335", "SEK");
    expect(sumByCurrency([third, third, third]).get("SEK")).toBeCloseTo(1.005, 10);
    expect(amountsOf([third, third])).toEqual([{ currency: "SEK", amount: "0.67" }]);
  });

  it("merges totals per currency", () => {
    expect(
      mergeAmounts([
        [{ currency: "SEK", amount: "100.10" }],
        [],
        [
          { currency: "EUR", amount: "5.00" },
          { currency: "SEK", amount: "0.90" },
        ],
      ]),
    ).toEqual([
      { currency: "EUR", amount: "5.00" },
      { currency: "SEK", amount: "101.00" },
    ]);
  });

  it("gives a single figure only when there is one: a zero in the project's currency, the one amount, or nothing", () => {
    expect(oneAmount([], "EUR")).toEqual({ amount: "0.00", currency: "EUR" });
    expect(oneAmount([], null)).toEqual({ amount: "0.00", currency: null });
    // The currency is the hours', never the project's.
    expect(oneAmount([{ currency: "SEK", amount: "900.00" }], "EUR")).toEqual({ amount: "900.00", currency: "SEK" });
    expect(
      oneAmount(
        [
          { currency: "EUR", amount: "80.00" },
          { currency: "SEK", amount: "900.00" },
        ],
        "EUR",
      ),
    ).toEqual({ amount: null, currency: null });
  });
});

describe("formatAmounts", () => {
  const en = (...args: [Parameters<typeof formatAmounts>[1], string | null]) => normalizeNbsp(formatAmounts("en", ...args));

  it("writes each amount with its own currency", () => {
    expect(
      en(
        [
          { currency: "EUR", amount: "80.00" },
          { currency: "SEK", amount: "1350.00" },
        ],
        "EUR",
      ),
    ).toBe("EUR 80.00 · SEK 1,350.00");
  });

  it("writes nothing priced as a zero, or as a dash where there is no currency to write it in", () => {
    expect(en([], "SEK")).toBe("SEK 0.00");
    expect(en([], null)).toBe("—");
  });
});
