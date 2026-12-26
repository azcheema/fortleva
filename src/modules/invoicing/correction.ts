import type { TenantDb } from "@/db";

import { formatFixed, readFixed, type Minor } from "./money";
import { orgDigitsOf } from "./org-digits";
import { isoDay } from "./print";

/**
 * A CORRECTED COPY AND THE PAYMENT OF THE INVOICE IT CORRECTS (slice 140;
 * founder decision C116). A paid invoice credited in full keeps its payment —
 * the money did arrive, on that day — and "Make a corrected copy" (C77 (c))
 * makes a new invoice for the same work. The client pays once. So the copy can
 * be marked paid WITH that payment (`invoice.paid_with_original`): offered as
 * it is issued, when the payment covers it, and in Mark as paid… — which asks
 * for the day the REST arrived when it does not. The cash method's bookkeeping
 * file then books only what differs (`paymentDifference`), never the money a
 * second time.
 *
 * WHAT CAN BE COUNTED, here once for the page and the verbs alike: the payment
 * of the invoice the copy corrects, while that invoice is credited in full and
 * still holds it, in the same currency and from the same company (the rule
 * that says whose books an entry goes into, `orgDigitsOf`). The database holds the
 * same rule at the write (`invoice_guard`, migration 20261225150000) — and the
 * other half: while a copy is paid with it, the payment cannot be taken off.
 *
 * WHAT CANNOT, AND IS SAID ALL THE SAME (`readEarlierPayments`): a payment in
 * another currency or to another company, and one further back, behind a copy
 * that was credited before anybody marked it paid. Marking this copy paid too
 * would record the same money twice, so its page names the invoice the payment
 * stands on — where it can be taken off — and so does the year end's card for
 * any copy it would book as unpaid beside such a payment.
 */

/** The copy's side of the question: a draft's lines and the company as they are now, or an issued copy's own record (`readIssuedCopy`). */
export type CorrectedCopy = {
  readonly correctsInvoiceId: string | null;
  readonly currency: string;
  /** What there is to pay of it. */
  readonly due: Minor;
  /** An issued copy: the day it came to that — its own date, or its newest credit note's. Null on a draft. */
  readonly dueSince: string | null;
  readonly sellerOrgNr: string | null;
};

export type CountablePayment = {
  /** The invoice the client paid. */
  readonly invoiceId: string;
  readonly displayNumber: string;
  /** The day the money arrived, `YYYY-MM-DD`. */
  readonly paidOn: string;
  /** What was paid — that invoice's total, in the copy's currency too. */
  readonly total: Minor;
  /** It pays all there is to pay of the copy; otherwise the rest is still to come. */
  readonly covers: boolean;
  /** What was paid beyond what there is to pay of the copy, to be paid back; 0 when nothing was. */
  readonly over: Minor;
  /** What is still to come of the copy; 0 when it covers it. */
  readonly left: Minor;
  /**
   * An issued copy it covers: the day the copy is then paid on. Nothing more
   * came in, so no day is asked for: it is the copy's own date, or its newest
   * credit note's when that is later (a payment deducts only the credit notes
   * dated by its day).
   */
  readonly coveredOn: string | null;
};

/**
 * What a page SAID of that payment, sent back with the mark (`markInvoicePaid`)
 * and refused when it no longer holds: a credit note issued on the copy
 * meanwhile changes the day, what is to be paid back, or what is left to pay.
 * Amounts as text, two decimals.
 */
export type ShownPayment = { readonly coveredOn: string | null; readonly over: string; readonly left: string };

export const shownPayment = (p: CountablePayment): ShownPayment => ({
  coveredOn: p.coveredOn,
  over: formatFixed(p.over, 2),
  left: formatFixed(p.left, 2),
});

/** The same as a request carried it; undefined when it is not that at all. */
export function readShownPayment(raw: unknown): ShownPayment | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const { coveredOn, over, left } = raw as { coveredOn?: unknown; over?: unknown; left?: unknown };
  if (coveredOn !== null && typeof coveredOn !== "string") return undefined;
  return typeof over === "string" && typeof left === "string" ? { coveredOn, over, left } : undefined;
}

/** Whether a page's words still hold. */
export const stillShown = (p: CountablePayment, shown: ShownPayment): boolean => {
  const now = shownPayment(p);
  return now.coveredOn === shown.coveredOn && now.over === shown.over && now.left === shown.left;
};

/**
 * The payment nearest behind a copy, whatever may be done with it. An unpaid
 * copy's page names it where the copy can NOT be paid with it; the year end's
 * card names every one beside an invoice it would book as unpaid.
 */
export type EarlierPayment = {
  readonly invoiceId: string;
  readonly displayNumber: string;
  /** Its mark still says so. False: taken off since, and only the books hold it (`inBooksOn`) — no page names it then. */
  readonly marked: boolean;
  /** The day the money arrived, `YYYY-MM-DD`. */
  readonly paidOn: string;
  readonly total: Minor;
  /** That invoice's own — another currency than the copy's may be the reason. */
  readonly currency: string;
};

/**
 * That payment beside what there is to pay of the copy, which is then marked
 * paid by itself: what was paid beyond it, to be paid back, or what is still to
 * come. Both 0 when they are equal, and in another currency, where the two
 * can't be compared.
 */
export function earlierAgainst(paid: EarlierPayment, copy: Pick<CorrectedCopy, "currency" | "due">): { readonly over: Minor; readonly left: Minor } {
  if (paid.currency !== copy.currency) return { over: 0n, left: 0n };
  const rest = paid.total - copy.due;
  return { over: rest > 0n ? rest : 0n, left: rest < 0n ? -rest : 0n };
}

/** `orgNr` in a frozen seller snapshot. */
const orgNrIn = (snapshot: unknown): string | null => {
  const v = snapshot !== null && typeof snapshot === "object" ? (snapshot as { orgNr?: unknown }).orgNr : null;
  return typeof v === "string" ? v : null;
};

/** The payment a corrected copy can be paid with, or null when there is none to count. */
export async function readCountablePayment(tx: TenantDb, copy: CorrectedCopy): Promise<CountablePayment | null> {
  if (copy.correctsInvoiceId === null) return null;
  const o = await tx.invoice.findFirst({
    where: { id: copy.correctsInvoiceId },
    select: { id: true, status: true, displayNumber: true, paidOn: true, total: true, currency: true, sellerSnapshot: true },
  });
  if (!o || o.status !== "CREDITED" || o.paidOn === null || o.total === null || o.displayNumber === null) return null;
  // Two companies whose number cannot be read are never the same one (`orgDigitsOf`).
  const company = orgDigitsOf(orgNrIn(o.sellerSnapshot));
  if (o.currency !== copy.currency || company === null || company !== orgDigitsOf(copy.sellerOrgNr)) return null;
  const total = readFixed(o.total, 2);
  const covers = total >= copy.due;
  return {
    invoiceId: o.id,
    displayNumber: o.displayNumber,
    paidOn: isoDay(o.paidOn),
    total,
    covers,
    over: covers ? total - copy.due : 0n,
    left: covers ? 0n : copy.due - total,
    coveredOn: covers ? copy.dueSince : null,
  };
}

/**
 * For each corrected copy, the payment standing nearest back in the line of
 * invoices it corrects — by the copy's id; one with no payment behind it is not
 * in the map, nor is an invoice that corrects none. Only the nearest: what
 * stands behind an invoice that was paid is that payment's business. ONE
 * statement.
 *
 * `inBooksOn` (a year end's day) asks the BOOKS as well as the marks, and for
 * payments on or before that day: one taken off since stands all the same while
 * the files hold it on the day — booked by then, and not reversed by then. Once
 * its own year end is booked it is reversed on the day of the file
 * (`paymentUndoDay`), so the year between has it still. The nearest a MARK says
 * comes before a nearer one only the books hold: it is the one the copy's own
 * page names, and says what to do with.
 */
export async function readEarlierPayments(
  tx: TenantDb,
  copyIds: readonly string[],
  opts: { readonly inBooksOn?: string } = {},
): Promise<Map<string, EarlierPayment>> {
  if (copyIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    { copy_id: string; id: string; display_number: string; marked: boolean; paid_on: Date; total: string; currency: string }[]
  >`
    WITH RECURSIVE line AS (
      SELECT c.id AS copy_id, c.tenant_id, c.corrects_invoice_id AS id, 1 AS back
        FROM invoice c
       WHERE c.id = ANY(${[...copyIds]}::text[]) AND c.corrects_invoice_id IS NOT NULL
      UNION ALL
      SELECT l.copy_id, l.tenant_id, o.corrects_invoice_id, l.back + 1
        FROM line l
        JOIN invoice o ON o.tenant_id = l.tenant_id AND o.id = l.id
       WHERE o.corrects_invoice_id IS NOT NULL
    )
    SELECT DISTINCT ON (l.copy_id) l.copy_id, o.id, o.display_number, m.marked,
           CASE WHEN m.marked THEN o.paid_on ELSE b.booked_on END AS paid_on, o.total::text AS total, o.currency
      FROM line l
      JOIN invoice o ON o.tenant_id = l.tenant_id AND o.id = l.id
     CROSS JOIN (SELECT ${opts.inBooksOn ?? null}::date AS day) y
     CROSS JOIN LATERAL (SELECT o.paid_on IS NOT NULL AND (y.day IS NULL OR o.paid_on <= y.day) AS marked) m
      -- An invoice's payments and their reversals take turns in the files: each payment stands until the next entry.
      LEFT JOIN LATERAL (
        SELECT t.booked_on
          FROM (SELECT x.event, x.booked_on, e.number, x.position,
                       lead(x.booked_on) OVER (ORDER BY e.number, x.position) AS reversed_on
                  FROM invoice_export_entry x
                  JOIN invoice_export e ON e.tenant_id = x.tenant_id AND e.id = x.export_id
                 WHERE x.tenant_id = o.tenant_id AND x.invoice_id = o.id AND x.event IN ('PAYMENT', 'PAYMENT_UNDONE')) t
         WHERE t.event = 'PAYMENT' AND t.booked_on <= y.day AND (t.reversed_on IS NULL OR t.reversed_on > y.day)
         ORDER BY t.number DESC, t.position DESC
         LIMIT 1
      ) b ON NOT m.marked
     WHERE m.marked OR b.booked_on IS NOT NULL
     ORDER BY l.copy_id, m.marked DESC, l.back`;
  return new Map(
    rows.map((r) => [
      r.copy_id,
      {
        invoiceId: r.id,
        displayNumber: r.display_number,
        marked: r.marked,
        paidOn: isoDay(r.paid_on),
        total: readFixed(r.total, 2),
        currency: r.currency,
      },
    ]),
  );
}

/** A corrected copy that is a draft or unpaid. */
export type OpenCopy = {
  readonly invoiceId: string;
  /** Null on a draft. */
  readonly displayNumber: string | null;
};

/**
 * Of these CREDITED invoices, the ones with an unpaid copy still open in front
 * of them, however far on — with that copy, by the credited one's id: a copy
 * credited before anybody marked it paid passes the question to its own copy.
 * The other way round from `readEarlierPayments`: whether an invoice's payment
 * may still be used, and whose page says so. One at most: an invoice has one
 * copy. ONE statement.
 */
export async function readStillOpen(tx: TenantDb, creditedIds: readonly string[]): Promise<Map<string, OpenCopy>> {
  if (creditedIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ credited_id: string; id: string; display_number: string | null }[]>`
    WITH RECURSIVE line AS (
      SELECT c.corrects_invoice_id AS credited_id, c.id, c.tenant_id, c.status, c.paid_on, c.display_number
        FROM invoice c
       WHERE c.corrects_invoice_id = ANY(${[...creditedIds]}::text[])
      UNION ALL
      SELECT l.credited_id, c.id, c.tenant_id, c.status, c.paid_on, c.display_number
        FROM line l
        JOIN invoice c ON c.tenant_id = l.tenant_id AND c.corrects_invoice_id = l.id
       WHERE l.status = 'CREDITED' AND l.paid_on IS NULL
    )
    SELECT credited_id, id, display_number FROM line WHERE status IN ('DRAFT', 'ISSUED', 'SENT')`;
  return new Map(rows.map((r) => [r.credited_id, { invoiceId: r.id, displayNumber: r.display_number }]));
}

/** An ISSUED copy's side: its total less the credit notes issued on it since, from their own totals. Null for a draft or an id that is not there. */
export async function readIssuedCopy(tx: TenantDb, invoiceId: string): Promise<CorrectedCopy | null> {
  const rows = await tx.$queryRaw<
    { corrects_invoice_id: string | null; currency: string; due: string; due_since: Date; org_nr: string | null }[]
  >`
    SELECT i.corrects_invoice_id, i.currency, i.seller_snapshot ->> 'orgNr' AS org_nr,
           (i.total - coalesce(sum(cn.total), 0))::text AS due,
           greatest(i.issue_date, max(cn.issue_date)) AS due_since
      FROM invoice i
      LEFT JOIN invoice cn
             ON cn.tenant_id = i.tenant_id AND cn.credits_invoice_id = i.id
            AND cn.kind = 'CREDIT_NOTE' AND cn.status <> 'DRAFT'
     WHERE i.id = ${invoiceId} AND i.kind = 'INVOICE' AND i.status <> 'DRAFT'
     GROUP BY i.id`;
  const row = rows[0];
  if (!row) return null;
  return {
    correctsInvoiceId: row.corrects_invoice_id,
    currency: row.currency,
    due: readFixed(row.due, 2),
    dueSince: isoDay(row.due_since),
    sellerOrgNr: row.org_nr,
  };
}

/**
 * Hold the invoice a copy corrects, BEFORE the copy itself is locked: one lock
 * order everywhere, the older invoice first — the order a bookkeeping file
 * takes them in, by id. `FOR SHARE`: its payment is taken off only after this
 * commits (the guard then refuses it), or was taken off before it.
 */
export async function holdOriginal(tx: TenantDb, copyId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 FROM invoice
     WHERE id = (SELECT c.corrects_invoice_id FROM invoice c WHERE c.id = ${copyId})
       FOR SHARE`;
}
