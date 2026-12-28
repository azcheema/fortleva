import { useLocale, useTranslations } from "next-intl";

import { formatMoney } from "@/lib/format";
import { minorToNumber, type InvoiceList } from "@/modules/invoicing";

/**
 * WHAT IS STILL TO COME IN (slice 154), under the title of an invoice list: what is
 * overdue first, then what waits, each in the currencies it was billed in and less
 * what has been credited. `none`: what stands there while nobody owes anything.
 */
export function InvoiceOwed({ owed, none }: { owed: InvoiceList["owed"]; none: string }) {
  const t = useTranslations("invoices.list.owed");
  const locale = useLocale();
  const amounts = (of: InvoiceList["owed"]["waiting"]): string =>
    of.map((o) => formatMoney(locale, minorToNumber(o.amount), o.currency)).join(" + ");
  if (owed.waiting.length === 0 && owed.overdue.length === 0) return none;
  return (
    <span className="num flex flex-wrap gap-x-3" data-testid="invoice-owed">
      {owed.overdue.length > 0 ? (
        <span className="text-(--tone-caution-fg)">{t("overdue", { amounts: amounts(owed.overdue) })}</span>
      ) : null}
      {owed.waiting.length > 0 ? <span>{t("waiting", { amounts: amounts(owed.waiting) })}</span> : null}
    </span>
  );
}
