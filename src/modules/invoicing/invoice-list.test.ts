import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

import { LIST_COLUMNS, LIST_REMARKS, listColumns, listRow, type ListedEntry, type ListRemarkKind, type ListWords } from "./invoice-list";

const words: ListWords = {
  headers: Object.fromEntries(LIST_COLUMNS.map((c) => [c, c.toUpperCase()])) as ListWords["headers"],
  events: {
    ISSUE: "Issued",
    PAYMENT: "Payment",
    PAYMENT_UNDONE: "Payment undone",
    CREDIT_NOTED: "Credit note noted",
    YEAR_END: "Unpaid at year end",
    YEAR_END_REVERSED: "Year end reversed",
    YEAR_END_UNDONE: "Year end corrected",
    YEAR_END_REVERSAL_UNDONE: "Reversal corrected",
  },
  invoice: "Invoice",
  creditNote: "Credit note",
  treatments: { SE_DOMESTIC: "Swedish VAT", EU_REVERSE_CHARGE: "Reverse charge", OUTSIDE_SCOPE: "Outside the EU" },
  remark: (r) => [r.file === undefined ? r.kind : `${r.kind} ${r.day} #${r.file}`, ...(r.number === undefined ? [] : [r.number])].join(" of "),
};

const payment: ListedEntry = {
  event: "PAYMENT",
  bookedOn: "2026-10-20",
  kind: "INVOICE",
  displayNumber: "10002",
  relates: ["10004", "10006"],
  issueDate: "2026-10-09",
  dueDate: "2026-11-08",
  clientName: "Globex Inc",
  clientOrgNr: null,
  clientVatNumber: null,
  clientCountry: "US",
  vatProfile: "OUTSIDE_SCOPE",
  currency: "USD",
  bookRate: "10.007062",
  amounts: { net: "1234.56", vat: "0.00", total: "1234.56", netSek: "12354.32", vatSek: "0.00", totalSek: "12354.32" },
  remark: null,
};

const row = (e: ListedEntry) => Object.fromEntries(LIST_COLUMNS.map((c, i) => [c, listRow(e, words)[i]]));

describe("the bookkeeping list", () => {
  it("has one typed column per field", () => {
    const cols = listColumns(words);
    expect(cols.map((c) => c.header)).toEqual(LIST_COLUMNS.map((c) => c.toUpperCase()));
    expect(cols.find((c) => c.header === "NETSEK")?.kind).toBe("money");
    expect(cols.find((c) => c.header === "BOOKRATE")?.kind).toBe("rate");
    expect(cols.find((c) => c.header === "BOOKEDON")?.kind).toBe("date");
  });

  it("states what was booked, from which document, in its currency and in kronor", () => {
    expect(row(payment)).toMatchObject({
      entry: "Payment",
      bookedOn: "2026-10-20",
      number: "10002",
      type: "Invoice",
      relates: "10004, 10006",
      vatTreatment: "Outside the EU",
      currency: "USD",
      total: "1234.56",
      bookRate: "10.007062",
      totalSek: "12354.32",
      remark: null,
    });
  });

  it("says why a row books nothing", () => {
    const noted: ListedEntry = {
      ...payment,
      event: "CREDIT_NOTED",
      kind: "CREDIT_NOTE",
      displayNumber: "10007",
      relates: ["10002"],
      amounts: { net: "-100.00", vat: "0.00", total: "-100.00", netSek: "-1000.71", vatSek: "0.00", totalSek: "-1000.71" },
      remark: { kind: "deducted", day: "2026-10-20", file: 3 },
    };
    expect(row(noted)).toMatchObject({ entry: "Credit note noted", type: "Credit note", relates: "10002", total: "-100.00", remark: "deducted 2026-10-20 #3" });
    expect(row({ ...noted, remark: { kind: "afterPayment" } }).remark).toBe("afterPayment");
  });

  it("says whose payment a corrected copy is paid with, and what its original's credit note leaves to book (slice 140)", () => {
    const zero = { net: "0.00", vat: "0.00", total: "0.00", netSek: "0.00", vatSek: "0.00", totalSek: "0.00" };
    const copy: ListedEntry = { ...payment, displayNumber: "10007", relates: ["10005"], amounts: zero, remark: { kind: "paidWith", number: "10005", day: "2026-12-20", file: 3 } };
    expect(row(copy)).toMatchObject({ entry: "Payment", number: "10007", relates: "10005", total: "0.00", remark: "paidWith 2026-12-20 #3 of 10005" });
    expect(row({ ...copy, event: "CREDIT_NOTED", kind: "CREDIT_NOTE", remark: { kind: "countsFor", number: "10007", day: "2026-12-20", file: 3 } }).remark).toBe(
      "countsFor 2026-12-20 #3 of 10007",
    );
  });

  it("has a sentence for every remark in both languages, with the other invoice's number, the day and the file where it names them", () => {
    const naming: ReadonlySet<ListRemarkKind> = new Set(["paidWith", "paidWithDifference", "countsFor"]);
    const bare: ReadonlySet<ListRemarkKind> = new Set(["nothing", "unpaid", "creditedUnpaid"]);
    for (const [locale, messages] of [["en", en], ["sv", sv]] as const) {
      const t = createTranslator({ locale, messages, namespace: "invoices.bookkeeping.list.remarks", onError: (e) => { throw e; } });
      for (const kind of LIST_REMARKS) {
        const text = t(kind, { day: "THE-DAY", file: 73, number: "10005" });
        expect([locale, kind, text.includes("10005"), text.includes("THE-DAY"), text.includes("73")]).toEqual([
          locale,
          kind,
          naming.has(kind),
          !bare.has(kind),
          !bare.has(kind),
        ]);
      }
    }
  });

  it("names the year end's rows and what each negation undoes (slice 111b)", () => {
    const yearEnd: ListedEntry = { ...payment, event: "YEAR_END", bookedOn: "2026-12-31", relates: ["10004"], remark: null };
    expect(row(yearEnd)).toMatchObject({ entry: "Unpaid at year end", bookedOn: "2026-12-31", relates: "10004", remark: null });
    const back = (event: ListedEntry["event"], remark: ListedEntry["remark"]) => row({ ...yearEnd, event, relates: [], remark });
    expect(back("YEAR_END_REVERSED", { kind: "reversesYearEnd", day: "2026-12-31", file: 7 })).toMatchObject({
      entry: "Year end reversed",
      remark: "reversesYearEnd 2026-12-31 #7",
    });
    expect(back("YEAR_END_UNDONE", { kind: "paidByYearEnd", day: "2026-12-30", file: 7 }).remark).toBe("paidByYearEnd 2026-12-30 #7");
    expect(back("YEAR_END_REVERSAL_UNDONE", { kind: "undoesReversal", day: "2027-01-01", file: 8 }).entry).toBe("Reversal corrected");
  });
});
