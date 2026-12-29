import type { ServiceRow } from "@/services/service";

/**
 * One agreement as its read-first row draws it (slice 113). Directive-free
 * (AGENTS.md: a `"use client"` module's constant in a server component's
 * markup becomes a client reference), so the server page builds it with
 * every label already formatted — money and dates go through the server's
 * formatters, the text the row shows is the text the server rendered.
 */
export type AgreementItem = {
  readonly id: string;
  readonly name: string;
  readonly kind: ServiceRow["kind"];
  readonly billingInterval: ServiceRow["billingInterval"];
  readonly status: ServiceRow["status"];
  readonly project: { readonly key: string } | null;
  /** The stored price as typed back into its field ("1200.00"), or null. */
  readonly price: string | null;
  /** The price's AMOUNT ("1 200,00"), or null — the row draws its currency beside it. */
  readonly priceLabel: string | null;
  /** The agreement's own currency, or null (then the workspace's default is shown). */
  readonly currency: string | null;
  /** `YYYY-MM-DD` (the stored date's UTC day), and its label. */
  readonly renewsOn: string | null;
  readonly renewsLabel: string | null;
  readonly endsOn: string | null;
  readonly endsLabel: string | null;
  /** The open bill rate, formatted; undefined = the reader lacks `rate:view_bill` (the field does not exist, UI.md rule 14). */
  readonly rate?: string | null;
  /** This month's hours on it, formatted, or null for none. */
  readonly thisMonth: string | null;
  /** Slice 113b (C88 (e)): "Invoice each renewal". */
  readonly invoiceRenewals: boolean;
  /** The last day its invoices have been drafted for, its label, and whether that lies ahead (never while invoicing is off). */
  readonly invoicedThrough: string | null;
  readonly invoicedThroughLabel: string | null;
  readonly invoicedAhead: boolean;
  /** The renewal day its next invoice is for, or would be with a price, by the job's own rule (`nextInvoiced`), or null. */
  readonly nextInvoiced: string | null;
};

/** Whether the agreement's renewals get their invoice drafted, and if not, the first thing that keeps them from it. */
export type RenewalInvoicing = "off" | "paused" | "noPrice" | "noCurrency" | "noDate" | "pastEnd" | "lastDrafted" | "endsFirst" | "on";

/**
 * `draftRenewalInvoices`' own conditions, one by one: the row promised an invoice 14 days
 * before each renewal to one that has no renewal date, and to one that is paused, and
 * whoever read it waited for invoices that nobody would draft (slice 158).
 */
export function renewalInvoicing(
  item: Pick<AgreementItem, "invoiceRenewals" | "status" | "price" | "currency" | "renewsOn" | "endsOn" | "invoicedThrough" | "nextInvoiced">,
): RenewalInvoicing {
  if (!item.invoiceRenewals) return "off";
  // Its end first: one that renews no more was told to set a price "to have its invoices drafted", or to run again.
  if (item.renewsOn !== null && item.endsOn !== null) {
    if (item.invoicedThrough !== null && item.invoicedThrough >= item.endsOn) {
      return item.invoicedThrough > item.endsOn ? "pastEnd" : "lastDrafted";
    }
    // A date that has passed and is owed nothing is not the one the next invoice is for.
    if (item.endsOn < (item.nextInvoiced ?? item.renewsOn)) return "endsFirst";
  }
  if (item.status === "PAUSED") return "paused";
  if (item.price === null || !(Number(item.price) > 0)) return "noPrice";
  if (item.currency === null) return "noCurrency";
  return item.renewsOn === null ? "noDate" : "on";
}

/**
 * How often they pay for it, which is the one question the form asks (slice 158): the
 * table keeps two answers, a kind and an interval, and a form that asked both could
 * send two that disagreed.
 */
export const HOW_OFTEN = ["MONTHLY", "QUARTERLY", "YEARLY", "ONCE"] as const;
export type HowOften = (typeof HOW_OFTEN)[number];

/** The earliest and latest day a date field offers — the service's own range (2000–2199). */
export const DAY_MIN = "2000-01-01";
export const DAY_MAX = "2199-12-31";

/** The UTC day of a stored date — every form writes UTC midnight. */
export const utcDayOf = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
