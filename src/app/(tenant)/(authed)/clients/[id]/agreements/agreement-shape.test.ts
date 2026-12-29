import { describe, expect, it } from "vitest";

import { renewalInvoicing } from "./agreement-shape";

describe("whether a renewal gets its invoice drafted", () => {
  const item = {
    invoiceRenewals: true, status: "ACTIVE", price: "500.00", currency: "SEK", renewsOn: "2027-02-01", endsOn: null, invoicedThrough: null,
    nextInvoiced: "2027-02-01",
  } as const;

  it("says the first thing that keeps the job from it, and that it does only when nothing is left", () => {
    expect(renewalInvoicing(item)).toBe("on");
    expect(renewalInvoicing({ ...item, invoiceRenewals: false, price: null })).toBe("off");
    expect(renewalInvoicing({ ...item, status: "PAUSED", price: null })).toBe("paused");
    for (const price of [null, "0.00"]) expect(renewalInvoicing({ ...item, price, currency: null })).toBe("noPrice");
    expect(renewalInvoicing({ ...item, currency: null, renewsOn: null })).toBe("noCurrency");
    expect(renewalInvoicing({ ...item, renewsOn: null, endsOn: "2027-01-31" })).toBe("noDate");
  });

  // "Set one to have its invoices drafted" was said to one that renews no more: the price was set and nothing came.
  it("asks for a price or a currency only where that brings an invoice", () => {
    for (const [lack, says] of [[{ price: null }, "noPrice"], [{ currency: null }, "noCurrency"]] as const) {
      expect(renewalInvoicing({ ...item, ...lack, endsOn: "2027-01-31" })).toBe("endsFirst");
      expect(renewalInvoicing({ ...item, ...lack, endsOn: "2027-02-01" })).toBe(says);
      expect(renewalInvoicing({ ...item, ...lack, endsOn: "2027-02-28", invoicedThrough: "2027-02-28" })).toBe("lastDrafted");
    }
  });

  // "None until it runs again" was said to one whose last invoice was drafted: run again, it had none.
  it("asks to let it run again only where that brings an invoice", () => {
    const paused = { ...item, status: "PAUSED" } as const;
    expect(renewalInvoicing({ ...paused, endsOn: "2027-01-31" })).toBe("endsFirst");
    expect(renewalInvoicing({ ...paused, endsOn: "2027-02-01" })).toBe("paused");
    expect(renewalInvoicing({ ...paused, endsOn: "2027-02-28", invoicedThrough: "2027-02-28" })).toBe("lastDrafted");
    expect(renewalInvoicing({ ...paused, endsOn: "2027-02-20", invoicedThrough: "2027-02-28" })).toBe("pastEnd");
  });

  // "Ends on" is the last day it runs: a part of the period is still invoiced.
  it("goes on to the last renewal before its end", () => {
    expect(renewalInvoicing({ ...item, endsOn: "2027-01-31" })).toBe("endsFirst");
    for (const endsOn of ["2027-02-01", "2027-02-10"]) expect(renewalInvoicing({ ...item, endsOn })).toBe("on");
  });

  // Written after its day had passed, it is invoiced from the next one: none comes if it ends before that.
  it("goes by the renewal its next invoice is for, not by one that has passed", () => {
    const passed = { ...item, nextInvoiced: "2027-03-01" };
    expect(renewalInvoicing({ ...passed, endsOn: "2027-02-28" })).toBe("endsFirst");
    expect(renewalInvoicing({ ...passed, endsOn: "2027-03-01" })).toBe("on");
    expect(renewalInvoicing(passed)).toBe("on");
  });

  it("promises no more once the last one is drafted, and says when that goes past the end", () => {
    const ends = { ...item, endsOn: "2027-02-28" };
    expect(renewalInvoicing({ ...ends, invoicedThrough: "2027-01-31" })).toBe("on");
    expect(renewalInvoicing({ ...ends, invoicedThrough: "2027-02-28" })).toBe("lastDrafted");
    expect(renewalInvoicing({ ...ends, invoicedThrough: "2027-03-01" })).toBe("pastEnd");
    // Its end moved to before the renewal, when the invoice for that had been drafted.
    expect(renewalInvoicing({ ...item, endsOn: "2027-01-20", invoicedThrough: "2027-02-28" })).toBe("pastEnd");
    // Without an end there is always a next one.
    expect(renewalInvoicing({ ...item, invoicedThrough: "2027-02-28" })).toBe("on");
  });
});
