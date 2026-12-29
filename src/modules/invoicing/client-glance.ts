import type { TenantDb } from "@/db";
import type { Prisma } from "@/generated/prisma/client";
import { isoDateOf } from "@/lib/duration";
import { readNamed, type NamedOrCounted } from "@/lib/named-or-counted";

import { readOwed, type Owed } from "./drafts";
import { showTerms, storedDay } from "./invoice-state";

export type LateInvoice = { readonly id: string; readonly number: string; readonly due: string };

export type ClientInvoices = {
  /** The client has one at all, a draft included. */
  readonly any: boolean;
  readonly drafts: number;
  /** They have a number, nobody has sent them, and their day has not passed. */
  readonly unsent: number;
  /** What the client has been sent and still has to pay. */
  readonly waiting: { readonly count: number; readonly owed: readonly Owed[] };
  readonly overdue: { readonly count: number; readonly owed: readonly Owed[] };
  /** The two above together. */
  readonly unpaid: readonly Owed[];
  /** The overdue ones apart, the oldest day first: the client's to pay, and those the client never got. */
  readonly late: { readonly theirs: NamedOrCounted<LateInvoice>; readonly ours: NamedOrCounted<LateInvoice> };
};

/** Sums of money, currency by currency. */
export function addOwed(...sums: readonly (readonly Owed[])[]): Owed[] {
  const by = new Map<string, bigint>();
  for (const { currency, amount } of sums.flat()) by.set(currency, (by.get(currency) ?? 0n) + amount);
  return [...by].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => (a.currency < b.currency ? -1 : 1));
}

/**
 * ONE CLIENT'S INVOICES, FOR THE CLIENT'S FIRST PAGE (slice 158), by the invoice list's
 * own rules (`showTerms`, `readOwed`): every number here is one of its tabs'.
 *
 * INSIDE THE CALLER'S MEMBER TRANSACTION (`clients/glance.ts`), which has asked for
 * `invoice:view` on all four gates AND that the client is the reader's own: money is
 * the client relationship, and somebody who only works on a project does not reach it.
 * `today` is the workspace's day, as the list's is. Reads in SEQUENCE.
 */
export async function readClientInvoices(tx: TenantDb, tenantId: string, clientId: string, today: string): Promise<ClientInvoices> {
  const day = storedDay(today);
  const theirs = (...terms: Prisma.InvoiceWhereInput[]): Prisma.InvoiceWhereInput => ({ AND: [{ tenantId, clientId }, ...terms] });
  const first = await tx.invoice.findFirst({ where: theirs(), select: { id: true } });
  const drafts = await tx.invoice.count({ where: theirs(showTerms("drafts", day)) });
  const unsent = await tx.invoice.count({ where: theirs(showTerms("unsent", day)) });
  const waiting = await readOwed(tx, theirs(showTerms("waiting", day)));
  const overdue = await readOwed(tx, theirs(showTerms("overdue", day)));
  const late = (status: "SENT" | "ISSUED"): Promise<NamedOrCounted<LateInvoice>> => {
    const where = theirs(showTerms("overdue", day), { status });
    return readNamed(
      async (take) => {
        const rows = await tx.invoice.findMany({
          where,
          orderBy: [{ dueDate: "asc" }, { id: "asc" }],
          take,
          select: { id: true, displayNumber: true, dueDate: true },
        });
        return rows.map((i) => ({ id: i.id, number: i.displayNumber ?? "", due: isoDateOf(i.dueDate!) }));
      },
      () => tx.invoice.count({ where }),
    );
  };
  const paidLate = await late("SENT");
  const neverSent = await late("ISSUED");
  return {
    any: first !== null,
    drafts,
    unsent,
    waiting,
    overdue,
    unpaid: addOwed(waiting.owed, overdue.owed),
    late: { theirs: paidLate, ours: neverSent },
  };
}
