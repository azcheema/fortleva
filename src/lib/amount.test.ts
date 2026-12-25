import { describe, expect, it } from "vitest";

import { AMOUNT_PATTERN, amountText } from "./amount";

const NBSP = String.fromCodePoint(0xa0);
const NNBSP = String.fromCodePoint(0x202f);

describe("amountText", () => {
  it("reads an amount as people write one, in either language", () => {
    for (const [typed, stored] of [
      ["950", "950"],
      ["25 000", "25000"],
      ["1 200,50", "1200.50"],
      ["1200.5", "1200.5"],
      [" 95 ", "95"],
      ["1200,50 ", "1200.50"],
      ["0", "0"],
      // What Intl writes in Swedish: a no-break space, or a narrow one.
      [`25${NBSP}000,00`, "25000.00"],
      [`25${NNBSP}000`, "25000"],
    ] as const) {
      expect(amountText(typed), typed).toBe(stored);
      expect(new RegExp(`^(?:${AMOUNT_PATTERN})$`, "v").test(typed), typed).toBe(true);
    }
  });

  it("refuses what could be read two ways, and what is not an amount", () => {
    for (const typed of ["1,000", "1.500", "1,000.50", "1.000,50", "-5", "abc", "", " ", "12345678901", "1,2,3", "1e3"]) {
      expect(amountText(typed), typed).toBeNull();
    }
  });
});
