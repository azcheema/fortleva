/**
 * WHAT HOURS ARE WORTH, AND IN WHICH MONEY — the one fold over hours that
 * makes an amount (founder order 2026-12-25, C116 (b); slice 141).
 *
 * An hour keeps the rate it was written with AND that rate's currency, and
 * the two can differ from the project's: a project billed in EUR whose hours
 * fall back on the workspace's rate in SEK. Every total used to leave the
 * hour's currency out and print the project's, so 900 kronor was shown as
 * 900 euros — to the client too. The rule since: an amount is never handed
 * on without its currency, and two currencies are never added together.
 * Nothing is converted (plan §3.3: no FX in time money).
 *
 * So a total is one amount PER currency, and a place that has room for a
 * single figure — everything a client reads — shows it when there is one
 * currency and leaves it out when there are several (`oneAmount`).
 *
 * An hour with no rate, a rate of nothing, or a rate with no currency is
 * worth nothing here and so belongs to no currency.
 *
 * A LEAF with no database import: a client component and a plain unit test
 * can use it. The same rule is said twice more, in SQL:
 * `project_billed_amount()` (the client's monthly row, an update's frozen
 * hours) and `budgetBurns`. What waits to be invoiced is added up on its own,
 * per currency too, rounded as the invoice's lines are (`invoicing/hours.ts`).
 */

export type CurrencyAmount = { readonly currency: string; readonly amount: string };

/** One amount per currency, by code; empty when nothing is priced. */
export type Amounts = readonly CurrencyAmount[];

/** An hour as the fold reads it. */
export type PricedHour = {
  readonly billable: boolean;
  readonly billRate: { toString(): string } | null;
  readonly currency: string | null;
  readonly durationSeconds: number | null;
};

/**
 * The 2-dp formatter, and the only one (review 2026-08-21): the Money tab,
 * the rollups and a published report must agree to the cent. Amounts add up
 * as raw floats per row and are rounded ONCE, at the end.
 */
export const money = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);

/** One hour's worth, in the hour's own currency: billable, with a rate that says what it is in — else 0. */
export const billAmountOf = (r: PricedHour): number =>
  r.billable && r.billRate && r.currency !== null ? ((r.durationSeconds ?? 0) / 3600) * Number(r.billRate.toString()) : 0;

/** The unrounded sums, per currency. */
export function sumByCurrency(rows: Iterable<PricedHour>): ReadonlyMap<string, number> {
  const sums = new Map<string, number>();
  for (const r of rows) {
    const worth = billAmountOf(r);
    if (worth === 0 || r.currency === null) continue;
    sums.set(r.currency, (sums.get(r.currency) ?? 0) + worth);
  }
  return sums;
}

/** Sums as amounts: rounded here, once, and in one order everywhere. */
export const toAmounts = (sums: ReadonlyMap<string, number>): Amounts =>
  [...sums.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, amount]) => ({ currency, amount: money(amount) }));

export const amountsOf = (rows: Iterable<PricedHour>): Amounts => toAmounts(sumByCurrency(rows));

/** Several totals as one, still per currency (a member's projects, a project's months). */
export function mergeAmounts(lists: Iterable<Amounts>): Amounts {
  const sums = new Map<string, number>();
  for (const list of lists) {
    for (const { currency, amount } of list) sums.set(currency, (sums.get(currency) ?? 0) + Number(amount));
  }
  return toAmounts(sums);
}

/**
 * The single figure, for a place with room for one: nothing priced is a zero
 * in `zeroIn` (the project's currency); one currency is that amount; several
 * are NO figure — null, never a sum and never the largest.
 */
export function oneAmount(
  amounts: Amounts,
  zeroIn: string | null,
): { readonly amount: string | null; readonly currency: string | null } {
  if (amounts.length === 0) return { amount: money(0), currency: zeroIn };
  if (amounts.length === 1) return amounts[0]!;
  return { amount: null, currency: null };
}
