import { describe, expect, it } from "vitest";

import { INVOICE_SHOWS, INVOICE_STANDINGS, invoiceStanding, isInvoiceShow, SHOW_OF, showTerms, storedDay } from "./invoice-state";

const today = storedDay("2026-12-28");
const DUE = { none: null, yesterday: storedDay("2026-12-27"), today, tomorrow: storedDay("2026-12-29") } as const;
const KINDS = ["INVOICE", "CREDIT_NOTE"] as const;
const STATUSES = ["DRAFT", "ISSUED", "SENT", "PAID", "CREDITED"] as const;

type Row = { kind: (typeof KINDS)[number]; status: (typeof STATUSES)[number]; dueDate: Date | null };
const ROWS: Row[] = KINDS.flatMap((kind) => STATUSES.flatMap((status) => Object.values(DUE).map((dueDate) => ({ kind, status, dueDate }))));

/** What the database makes of the terms: equality, `in`, `lt`, `gte`, `OR`, and AND between them. NULL is in no comparison. */
function matches(row: Row, terms: Record<string, unknown>): boolean {
  return Object.entries(terms).every(([key, want]) => {
    if (key === "OR") return (want as Record<string, unknown>[]).some((t) => matches(row, t));
    const has = row[key as keyof Row];
    if (want === null || typeof want === "string") return has === want;
    const { in: list, lt, gte } = want as { in?: unknown[]; lt?: Date; gte?: Date };
    if (list) return list.includes(has);
    if (lt) return has instanceof Date && has < lt;
    if (gte) return has instanceof Date && has >= gte;
    throw new Error(`terms this test does not know: ${key}`);
  });
}

describe("where an invoice stands (slice 154)", () => {
  it("is one word for each", () => {
    const at = (kind: Row["kind"], status: Row["status"], dueDate: Date | null) => invoiceStanding({ kind, status, dueDate }, today);
    expect(at("INVOICE", "DRAFT", null)).toBe("draft");
    expect(at("INVOICE", "ISSUED", DUE.tomorrow)).toBe("unsent");
    expect(at("INVOICE", "SENT", DUE.tomorrow)).toBe("waiting");
    // The day itself is still in time.
    expect(at("INVOICE", "SENT", DUE.today)).toBe("waiting");
    expect(at("INVOICE", "SENT", DUE.yesterday)).toBe("overdue");
    expect(at("INVOICE", "ISSUED", DUE.yesterday)).toBe("overdueUnsent");
    // Paid is paid, however late.
    expect(at("INVOICE", "PAID", DUE.yesterday)).toBe("paid");
    expect(at("INVOICE", "CREDITED", DUE.yesterday)).toBe("credited");
    // Nobody waits for a credit note.
    expect(at("CREDIT_NOTE", "ISSUED", DUE.yesterday)).toBe("unsent");
    expect(at("CREDIT_NOTE", "SENT", DUE.yesterday)).toBe("sent");
  });

  it("puts each in the tab its word says, and in no other: the list's terms and the words are one rule", () => {
    for (const row of ROWS) {
      // Neither can be: the database refuses a paid or a credited credit note.
      if (row.kind === "CREDIT_NOTE" && (row.status === "PAID" || row.status === "CREDITED")) continue;
      const standing = invoiceStanding(row, today);
      const tabs = INVOICE_SHOWS.filter((show) => matches(row, showTerms(show, today)));
      expect(tabs, `${row.kind} ${row.status} ${row.dueDate?.toISOString() ?? "no due date"}: ${standing}`).toEqual(
        SHOW_OF[standing] === null ? [] : [SHOW_OF[standing]],
      );
    }
  });

  it("knows every word it uses, and no other tab", () => {
    expect(Object.keys(SHOW_OF)).toEqual([...INVOICE_STANDINGS]);
    expect(INVOICE_SHOWS.every(isInvoiceShow)).toBe(true);
    for (const other of ["", "all", "Paid", undefined, null, ["paid"]]) expect(isInvoiceShow(other)).toBe(false);
  });
});
