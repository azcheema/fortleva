import type { InvoiceKind, InvoiceStatus } from "./drafts";

/**
 * WHERE AN INVOICE STANDS, IN ONE WORD (slice 154; founder decision C119, "what my
 * first client needs"). The list showed which invoices there are, and not which of
 * them somebody still has to pay.
 *
 * Derived from what the row holds and the workspace's own day, never stored. ONE
 * rule for the list, its tabs, their counts, a client's Invoices tab and the
 * invoice's own page, so that no two of them can call one invoice two things.
 *
 * AN INVOICE STANDS IN ONE TAB. Past its due date it is overdue, sent or not: one
 * that nobody has sent says so in words of its own. A credit note is never waited
 * for, and one that has been sent, like an invoice credited in full, is under All
 * alone: there is nothing left to do with it.
 */

/** The list's tabs, beside All: what `?show=` may say. */
export const INVOICE_SHOWS = ["drafts", "unsent", "waiting", "overdue", "paid"] as const;
export type InvoiceShow = (typeof INVOICE_SHOWS)[number];

export const isInvoiceShow = (value: unknown): value is InvoiceShow => (INVOICE_SHOWS as readonly unknown[]).includes(value);

export const INVOICE_STANDINGS = ["draft", "unsent", "waiting", "overdue", "overdueUnsent", "paid", "credited", "sent"] as const;
export type InvoiceStanding = (typeof INVOICE_STANDINGS)[number];

/** The tab each of them stands in; null: under All alone. */
export const SHOW_OF: Readonly<Record<InvoiceStanding, InvoiceShow | null>> = {
  draft: "drafts",
  unsent: "unsent",
  waiting: "waiting",
  overdue: "overdue",
  overdueUnsent: "overdue",
  paid: "paid",
  credited: null,
  sent: null,
};

/** A day (`YYYY-MM-DD`) as the database keeps one: midnight, UTC. */
export const storedDay = (day: string): Date => new Date(`${day}T00:00:00Z`);

/** `today`: the workspace's, as `storedDay` gives it. */
export function invoiceStanding(
  invoice: { readonly kind: InvoiceKind; readonly status: InvoiceStatus; readonly dueDate: Date | null },
  today: Date,
): InvoiceStanding {
  const { kind, status, dueDate } = invoice;
  if (status === "DRAFT") return "draft";
  if (status === "PAID") return "paid";
  if (status === "CREDITED") return "credited";
  const sent = status === "SENT";
  if (kind === "CREDIT_NOTE") return sent ? "sent" : "unsent";
  if (dueDate !== null && dueDate < today) return sent ? "overdue" : "overdueUnsent";
  return sent ? "waiting" : "unsent";
}

/** The same rule as a query's terms: what a tab lists, counts and adds up. `invoice-state.test.ts` holds the two to each other. */
export function showTerms(show: InvoiceShow, today: Date) {
  const notDueYet = [{ dueDate: null }, { dueDate: { gte: today } }];
  switch (show) {
    case "drafts":
      return { status: "DRAFT" as const };
    case "unsent":
      return { status: "ISSUED" as const, OR: [{ kind: "CREDIT_NOTE" as const }, ...notDueYet] };
    case "waiting":
      return { kind: "INVOICE" as const, status: "SENT" as const, OR: notDueYet };
    case "overdue":
      return { kind: "INVOICE" as const, status: { in: ["ISSUED" as const, "SENT" as const] }, dueDate: { lt: today } };
    case "paid":
      return { kind: "INVOICE" as const, status: "PAID" as const };
  }
}
