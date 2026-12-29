import { describe, expect, it, vi } from "vitest";

// The read itself is held to the invoice list in `send.dbtest.ts`.
vi.mock("./drafts", () => ({ readOwed: vi.fn() }));

import { addOwed } from "./client-glance";

describe("addOwed", () => {
  it("adds money of one currency, and never two currencies", () => {
    expect(
      addOwed(
        [{ currency: "SEK", amount: 105_000n }],
        [{ currency: "EUR", amount: 2_000n }, { currency: "SEK", amount: 87_500n }],
      ),
    ).toEqual([{ currency: "EUR", amount: 2_000n }, { currency: "SEK", amount: 192_500n }]);
    expect(addOwed([], [])).toEqual([]);
  });
});
