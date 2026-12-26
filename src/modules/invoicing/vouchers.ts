import { salesAccountFor, vatAccountFor, type BookkeepingSettings } from "./bookkeeping-accounts";
import { vatInSek } from "./fx";
import { divRoundHalfAway, vatOn, type Minor } from "./money";
import { sieText, type SieRow, type SieVoucher } from "./sie";
import type { VatProfile } from "./vat";

/**
 * WHAT THE BOOKKEEPING FILE BOOKS (Phase 4 slice 111; founder decision C82).
 *
 * THE INVOICE METHOD — each invoice and credit note ON ITS ISSUE DATE:
 *
 *   receivables (1510)      debit   what the client owes, in kronor
 *   sales (3001…/3308/3305) credit  each VAT rate's net, by treatment and rate
 *   output VAT (2611…)      credit  each rate's VAT
 *
 * THE CASH METHOD (C82 (e)) — each PAYMENT on the day it arrived, the same
 * voucher with the BANK (1930) debited, for the invoice LESS every credit note
 * of it issued on or before that day (document by document, each with its own
 * VAT and kronor); a payment undone is its booked voucher negated. A CORRECTED
 * COPY paid with its original's payment books only what differs from it — most
 * often nothing (`paymentDifference`; slice 140).
 *
 * A credit note's voucher (invoice method) is its invoice's with every sign
 * reversed. In kronor:
 *
 *  - a SEK invoice books its own amounts;
 *  - another currency books each rate's NET at the invoice's BOOKING rate —
 *    the ECB's on the invoice date (C82 (d)), or its VAT's rate when it
 *    carries Swedish VAT (C82 (f)); a credit note carries its original's —
 *    and each rate's VAT as the invoice STATES it in kronor (its VAT × the
 *    VAT rate, `vatInSek` — the figure printed and reported);
 *  - the debit is the sum of the credits, so every voucher balances by
 *    construction.
 *
 * Rows to the same account are merged; rows of 0,00 are left out; a voucher
 * of nothing is `null` (an invoice of 0,00 — the event is still recorded and
 * listed). A voucher's text is at most 50 characters as CP437 spells it —
 * Fortnox refuses longer (the design review's H1) — with no double quote in it.
 */

export type BookableInvoice = {
  readonly kind: "INVOICE" | "CREDIT_NOTE";
  readonly displayNumber: string;
  /** `YYYY-MM-DD`. */
  readonly issueDate: string;
  /** The buyer as the invoice names them (its frozen snapshot). */
  readonly clientName: string;
  readonly currency: string;
  readonly vatProfile: VatProfile;
  /** Each VAT rate's net (hundredths of a percent; öre/cents), from the frozen lines. */
  readonly groups: readonly { readonly rate: bigint; readonly net: Minor }[];
  /** SEK per unit in millionths — the booking rate (C82 (d), (f)); null on SEK. */
  readonly bookRate: bigint | null;
  /** SEK per unit in millionths — the VAT's rate (C78 (a)); null without VAT in another currency. */
  readonly vatRate: bigint | null;
};

export type BookedGroup = {
  readonly rate: bigint;
  readonly net: Minor;
  readonly vat: Minor;
  readonly netSek: Minor;
  readonly vatSek: Minor;
};

/** Amounts per rate and in total, in the invoice's currency and in kronor. */
export type BookedAmounts = {
  readonly groups: readonly BookedGroup[];
  readonly net: Minor;
  readonly vat: Minor;
  readonly netSek: Minor;
  readonly vatSek: Minor;
};

const total = (groups: readonly BookedGroup[]): BookedAmounts => ({
  groups,
  net: groups.reduce((s, g) => s + g.net, 0n),
  vat: groups.reduce((s, g) => s + g.vat, 0n),
  netSek: groups.reduce((s, g) => s + g.netSek, 0n),
  vatSek: groups.reduce((s, g) => s + g.vatSek, 0n),
});

const byRateDesc = (a: { rate: bigint }, b: { rate: bigint }) => (a.rate === b.rate ? 0 : a.rate > b.rate ? -1 : 1);

/** One document's amounts — POSITIVE for both kinds (a voucher signs them). Throws — a bug — without the rates it needs. */
export function bookedAmounts(inv: BookableInvoice): BookedAmounts {
  const sek = inv.currency === "SEK";
  if (!sek && inv.bookRate === null) throw new Error("vouchers: an invoice in another currency without its booking rate");
  const groups = [...inv.groups].sort(byRateDesc).map((g) => {
    const vat = vatOn(g.net, g.rate);
    // The VAT's own rate — or, on an invoice whose VAT rows sum to nothing
    // (no VAT in kronor was stated, so none was fetched), its booking rate
    // (the re-check's NIT 9: C82 (f) books VAT and net at one rate anyway).
    const vatSek = sek || vat === 0n ? vat : vatInSek(vat, inv.vatRate ?? inv.bookRate!);
    const netSek = sek ? g.net : divRoundHalfAway(g.net * inv.bookRate!, 1_000_000n);
    return { rate: g.rate, net: g.net, vat, netSek, vatSek };
  });
  return total(groups);
}

/** An invoice less its credit notes, rate by rate, each document's own figures (the cash method's payment) — or a corrected copy less its original. */
export function lessCredits(invoice: BookedAmounts, credits: readonly BookedAmounts[]): BookedAmounts {
  const map = new Map<bigint, { net: Minor; vat: Minor; netSek: Minor; vatSek: Minor }>();
  for (const g of invoice.groups) map.set(g.rate, { net: g.net, vat: g.vat, netSek: g.netSek, vatSek: g.vatSek });
  for (const c of credits) {
    for (const g of c.groups) {
      const left = map.get(g.rate) ?? { net: 0n, vat: 0n, netSek: 0n, vatSek: 0n };
      map.set(g.rate, { net: left.net - g.net, vat: left.vat - g.vat, netSek: left.netSek - g.netSek, vatSek: left.vatSek - g.vatSek });
    }
  }
  return total([...map.entries()].map(([rate, a]) => ({ rate, ...a })).sort(byRateDesc));
}

export const VOUCHER_TEXT_MAX = 50;

/**
 * A voucher's text: `<what> <number> <client>`, Swedish always (the books),
 * spelled as CP437 carries it, double quotes as `'`, at most 50 characters —
 * the client's name is what gets cut.
 */
export function voucherText(what: string, displayNumber: string, clientName: string): string {
  const head = sieText(`${what} ${displayNumber}`);
  const name = sieText(clientName).replace(/"/g, "'");
  const room = VOUCHER_TEXT_MAX - Array.from(head).length - 1;
  if (room <= 0) return Array.from(head).slice(0, VOUCHER_TEXT_MAX).join("");
  const cut = Array.from(name).slice(0, room).join("").trimEnd();
  return cut === "" ? head : `${head} ${cut}`;
}

/** Rows for a debit account against an amount's sales and VAT; sign −1 reverses every row. */
function rowsFor(debit: string, amounts: BookedAmounts, profile: VatProfile, s: BookkeepingSettings, sign: bigint): SieRow[] {
  // Insertion order is the row order: the debit, sales (highest rate first), VAT.
  const byAccount = new Map<string, Minor>();
  const add = (account: string, amount: Minor) => byAccount.set(account, (byAccount.get(account) ?? 0n) + amount);
  add(debit, sign * (amounts.netSek + amounts.vatSek));
  for (const g of amounts.groups) add(salesAccountFor(s, profile, g.rate), -sign * g.netSek);
  for (const g of amounts.groups) {
    const account = vatAccountFor(s, g.rate);
    if (account !== null) add(account, -sign * g.vatSek);
    else if (g.vatSek !== 0n) throw new Error("vouchers: VAT at a rate of 0");
  }
  return [...byAccount.entries()].filter(([, amount]) => amount !== 0n).map(([account, amount]) => ({ account, amount }));
}

const voucherOf = (date: string, text: string, rows: SieRow[]): SieVoucher | null => (rows.length === 0 ? null : { date, text, rows });

/** THE INVOICE METHOD: an invoice or credit note on its issue date, to receivables. */
export function issueVoucher(inv: BookableInvoice, s: BookkeepingSettings): SieVoucher | null {
  const credit = inv.kind === "CREDIT_NOTE";
  const rows = rowsFor(s.receivables, bookedAmounts(inv), inv.vatProfile, s, credit ? -1n : 1n);
  return voucherOf(inv.issueDate, voucherText(credit ? "Kreditfaktura" : "Faktura", inv.displayNumber, inv.clientName), rows);
}

/** THE CASH METHOD: a payment of an invoice (less the credit notes before it) on the day it arrived, to the bank. */
export function paymentVoucher(
  inv: BookableInvoice,
  amounts: BookedAmounts,
  paidOn: string,
  s: BookkeepingSettings,
): SieVoucher | null {
  if (inv.kind !== "INVOICE") throw new Error("vouchers: only an invoice is paid");
  const rows = rowsFor(s.bank, amounts, inv.vatProfile, s, 1n);
  return voucherOf(paidOn, voucherText("Inbetalning faktura", inv.displayNumber, inv.clientName), rows);
}

/**
 * A CORRECTED COPY PAID WITH ITS ORIGINAL'S PAYMENT (slice 140; C116). The
 * client's money is in the books already, as the original's payment, so this
 * books only WHAT DIFFERS: the copy (less the credit notes its own mark
 * deducts) minus the original, each side by its own VAT treatment, rows to one
 * account merged. The same amounts book nothing (null); a lower copy takes the
 * rest back out of the bank, for what is paid back; a higher one brings in what
 * was paid on top.
 *
 * BOTH sides in kronor at the rates that payment was booked at (`at`: the
 * original's — or, when it was itself paid with an earlier one's, that one's).
 * It is one sum of money, and it came in once: a copy issued on a day with
 * another rate changes nothing in the bank, and VAT taken off again leaves
 * nothing behind.
 */
export function paymentDifference(
  copy: BookableInvoice,
  credits: readonly BookableInvoice[],
  original: BookableInvoice,
  at: BookableInvoice,
  paidOn: string,
  s: BookkeepingSettings,
): { readonly amounts: BookedAmounts; readonly voucher: SieVoucher | null } {
  if (copy.kind !== "INVOICE" || original.kind !== "INVOICE") throw new Error("vouchers: only an invoice is paid");
  if (copy.currency !== original.currency || copy.currency !== at.currency) throw new Error("vouchers: a payment counted in another currency");
  const amountsOf = (inv: BookableInvoice) => bookedAmounts({ ...inv, bookRate: at.bookRate, vatRate: at.vatRate });
  const now = lessCredits(amountsOf(copy), credits.map(amountsOf));
  const before = amountsOf(original);
  const byAccount = new Map<string, Minor>();
  for (const r of [...rowsFor(s.bank, now, copy.vatProfile, s, 1n), ...rowsFor(s.bank, before, original.vatProfile, s, -1n)]) {
    byAccount.set(r.account, (byAccount.get(r.account) ?? 0n) + r.amount);
  }
  const rows = [...byAccount.entries()].filter(([, amount]) => amount !== 0n).map(([account, amount]) => ({ account, amount }));
  return {
    amounts: lessCredits(now, [before]),
    voucher: voucherOf(paidOn, voucherText("Rättelse betald faktura", copy.displayNumber, copy.clientName), rows),
  };
}

/**
 * THE CASH METHOD'S YEAR END (slice 111b; C83): an invoice still unpaid on
 * the financial year's last day, less the credit notes dated by then, to
 * receivables — the invoice method's voucher on that day, reversed the next.
 */
export function yearEndVoucher(
  inv: BookableInvoice,
  amounts: BookedAmounts,
  yearEnd: string,
  s: BookkeepingSettings,
): SieVoucher | null {
  if (inv.kind !== "INVOICE") throw new Error("vouchers: only an invoice is unpaid at year end");
  const rows = rowsFor(s.receivables, amounts, inv.vatProfile, s, 1n);
  return voucherOf(yearEnd, voucherText("Bokslut obetald faktura", inv.displayNumber, inv.clientName), rows);
}

/** What a negated voucher undoes — its text's first words. */
export const REVERSAL_WORDS = {
  /** A payment marked as unpaid after its file. */
  PAYMENT_UNDONE: "Återförd inbetalning",
  /** A year end, the day after it. */
  YEAR_END_REVERSED: "Återföring bokslut faktura",
  /** A year end, withdrawn: the invoice was paid by then after all. */
  YEAR_END_UNDONE: "Rättelse bokslut faktura",
  /** That year end's reversal, withdrawn with it. */
  YEAR_END_REVERSAL_UNDONE: "Rättelse återföring faktura",
} as const;
export type ReversalEvent = keyof typeof REVERSAL_WORDS;

/** A booked voucher negated on a day — every row's sign reversed. */
export function reversalOf(booked: SieVoucher, on: string, event: ReversalEvent, displayNumber: string, clientName: string): SieVoucher {
  return {
    date: on,
    text: voucherText(REVERSAL_WORDS[event], displayNumber, clientName),
    rows: booked.rows.map((r) => ({ account: r.account, amount: -r.amount })),
  };
}
