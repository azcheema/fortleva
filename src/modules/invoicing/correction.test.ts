import { describe, expect, it } from "vitest";

import { earlierAgainst, readShownPayment, shownPayment, stillShown, type CountablePayment, type EarlierPayment } from "./correction";

/**
 * The parts of slice 140 (C116) that need no database: what a page said of a
 * payment, as it comes back with the mark, and a payment set against the copy
 * it can't be used for. The rest is `correction.dbtest.ts`'s.
 */

const payment = (sums: Partial<CountablePayment> = {}): CountablePayment => ({
  invoiceId: "a",
  displayNumber: "1001",
  paidOn: "2026-12-01",
  total: 125_000n,
  covers: true,
  over: 12_500n,
  left: 0n,
  coveredOn: "2026-12-10",
  ...sums,
});

describe("what a page said of the payment, sent back", () => {
  it("is read as it was written", () => {
    expect(shownPayment(payment())).toEqual({ coveredOn: "2026-12-10", over: "125.00", left: "0.00" });
    expect(readShownPayment(shownPayment(payment()))).toEqual({ coveredOn: "2026-12-10", over: "125.00", left: "0.00" });
    expect(readShownPayment({ coveredOn: null, over: "0.00", left: "250.00", more: 1 })).toEqual({ coveredOn: null, over: "0.00", left: "250.00" });
  });

  it.each([
    ["nothing", null],
    ["a yes, as an older page may have sent", true],
    ["a day alone", "2026-12-10"],
    ["a list", ["2026-12-10", "0.00", "0.00"]],
    ["no day", { over: "0.00", left: "0.00" }],
    ["a day that is no text", { coveredOn: 20261210, over: "0.00", left: "0.00" }],
    ["no amount to pay back", { coveredOn: null, left: "0.00" }],
    ["an amount that is a number", { coveredOn: null, over: 0, left: "0.00" }],
    ["no amount left", { coveredOn: null, over: "0.00" }],
  ])("is refused when it is something else: %s", (_what, raw) => {
    expect(readShownPayment(raw)).toBeUndefined();
  });

  it("holds until the day, the part to pay back or the part left changes", () => {
    const shown = shownPayment(payment());
    expect(stillShown(payment(), shown)).toBe(true);
    expect(stillShown(payment({ coveredOn: "2026-12-11" }), shown)).toBe(false);
    expect(stillShown(payment({ over: 25_000n }), shown)).toBe(false);
    expect(stillShown(payment({ covers: false, coveredOn: null, over: 0n, left: 100n }), shown)).toBe(false);
  });
});

describe("a payment the copy can't be paid with", () => {
  const paid: EarlierPayment = { invoiceId: "a", displayNumber: "1001", marked: true, paidOn: "2026-12-01", total: 125_000n, currency: "SEK" };

  it("comes to more than the copy, less, or the same", () => {
    expect(earlierAgainst(paid, { currency: "SEK", due: 100_000n })).toEqual({ over: 25_000n, left: 0n });
    expect(earlierAgainst(paid, { currency: "SEK", due: 150_000n })).toEqual({ over: 0n, left: 25_000n });
    expect(earlierAgainst(paid, { currency: "SEK", due: 125_000n })).toEqual({ over: 0n, left: 0n });
  });

  it("is never set against an amount in another currency", () => {
    expect(earlierAgainst(paid, { currency: "EUR", due: 10_000n })).toEqual({ over: 0n, left: 0n });
  });
});
