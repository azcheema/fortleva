import { NextIntlClientProvider } from "next-intl";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { normalizeNbsp } from "@/lib/format";
import messages from "@/messages/en.json";
import type { PortalSnapshot } from "@/modules/work/update-snapshot";

import { UpdateView } from "./update-view";

/**
 * WHAT A CLIENT READS OF A POST'S AMOUNTS (slice 141): each in the currency
 * its hours were priced in, none where they were priced in several, and a post
 * frozen before that slice in the one currency it wrote for the whole block.
 */

type Hours = NonNullable<PortalSnapshot["hours"]>;

const read = (hours: Hours): string =>
  normalizeNbsp(
    renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: "en", timeZone: "UTC", messages } as ComponentProps<typeof NextIntlClientProvider>,
        createElement(UpdateView, {
          update: {
            seq: 1,
            health: "ON_TRACK",
            title: null,
            periodStart: null,
            periodEnd: null,
            publishedAt: new Date("2026-08-31T12:00:00Z"),
            body: { sections: [] } as unknown as Parameters<typeof UpdateView>[0]["update"]["body"],
            metrics: {
              version: 1,
              computedAt: "2026-08-31T12:00:00.000Z",
              window: { from: "2026-08-01T00:00:00.000Z", to: "2026-08-31T00:00:00.000Z" },
              hours,
            },
            editNote: null,
          },
        }),
      ),
    ),
  );

const worked = { seconds: 7200, billableSeconds: 7200 };

describe("the amounts on a published update", () => {
  it("are each in the currency the hours were priced in, the budget in its own", () => {
    const out = read({
      mode: "BILLABLE_AMOUNT",
      inPeriod: { ...worked, amount: "1800.00", currency: "SEK" },
      toDate: { ...worked, amount: "2800.00", currency: "SEK" },
      budgetSeconds: null,
      budgetAmount: "5000.00",
      currency: "EUR",
    });
    expect(out).toContain("SEK 1,800.00");
    expect(out).toContain("SEK 2,800.00");
    expect(out).toContain("EUR 5,000.00");
    expect(out).not.toContain("EUR 1,800.00");
  });

  it("are left out where the hours were priced in several; the hours stay", () => {
    const out = read({
      mode: "BILLABLE_AMOUNT",
      inPeriod: { ...worked, amount: "1800.00", currency: "SEK" },
      toDate: { ...worked, amount: null, currency: null },
      budgetSeconds: null,
      budgetAmount: null,
      currency: "EUR",
    });
    expect(out).toContain("SEK 1,800.00");
    expect(out).not.toContain("EUR");
    expect(out).toContain("2h");
  });

  it("a budget says what it is for: 20 hours a month beside every hour ever logged is not an overrun (slice 154)", () => {
    const hours = { mode: "HOURS", inPeriod: { ...worked, amount: null }, toDate: { seconds: 864_000, billableSeconds: 864_000, amount: null }, budgetAmount: null, currency: null } as const;
    expect(read({ ...hours, budgetSeconds: 72_000, budgetPeriod: "MONTHLY" })).toContain("240h to date · Budget 20h a month");
    expect(read({ ...hours, budgetSeconds: 72_000, budgetPeriod: "NONE" })).toMatch(/Budget 20h(?! a)/);
    // A post from before that slice says the figure, as it did.
    expect(read({ ...hours, budgetSeconds: 72_000 })).toMatch(/Budget 20h(?! a)/);
  });

  it("of a post from before slice 141 are read in its one currency", () => {
    const out = read({
      mode: "BILLABLE_AMOUNT",
      inPeriod: { ...worked, amount: "160.00" },
      toDate: { ...worked, amount: "240.00" },
      budgetSeconds: null,
      budgetAmount: "5000.00",
      currency: "EUR",
    });
    for (const amount of ["EUR 160.00", "EUR 240.00", "EUR 5,000.00"]) expect(out).toContain(amount);
  });
});
