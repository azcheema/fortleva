/**
 * A TYPED AMOUNT OF MONEY OR HOURS AS THE DATABASE'S TEXT — "25 000", "1 200,50"
 * and "1200.5" alike, in either language; null when it is not one. Every kind
 * of space groups thousands (`\s` holds the no-break and the narrow no-break
 * space Swedish text is formatted with, so an amount copied off a page is read
 * back). At most ten digits and two decimals, what `Decimal(12,2)` holds:
 * "1,000" and "1.500" are refused rather than read as one and as one and a
 * half. (An invoice LINE is read by `invoicing/money.ts`'s `parseFixed`, which
 * knows the member's language, thousandths and minus signs.)
 */
export function amountText(raw: string): string | null {
  const s = raw.replace(/\s/g, "").replace(",", ".");
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) ? s : null;
}

/** The same rule for a field's `pattern`: the browser refuses first, in place. */
export const AMOUNT_PATTERN = String.raw`[\d\s]{1,14}([.,]\d{1,2})?\s*`;
