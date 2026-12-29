import { getLocale, getTranslations } from "next-intl/server";

import { dayText, formatMoney } from "@/lib/format";
import type { RateCardView } from "@/modules/time";

import type { RateCardRow } from "./rate-cards";
import { STANDINGS, standingOn } from "./rate-for";

/** "1 200,00 kr/h". */
export const rateText = (locale: string, perHour: string, amount: string, currency: string): string =>
  `${formatMoney(locale, Number(amount), currency)}${perHour}`;

/**
 * The rates as their table draws them, every word of it made here: the rates page and a
 * client's Agreements tab list them alike. Those that apply today come first, then those
 * that begin later, then history. (The one with no end used to stand for "applies", so
 * with next year's price in, today's was drawn as past.)
 */
export async function rateRows(
  cards: readonly RateCardView[],
  today: string,
  appliesTo: (card: RateCardView) => string,
  /** What it comes to; null for a cost nobody has asked to see. */
  amountOf: (card: RateCardView) => string | null = (card) => card.amount,
): Promise<RateCardRow[]> {
  const t = await getTranslations("settings.rates");
  const locale = await getLocale();
  const perHour = t("perHour");
  const rows = cards.map((c): RateCardRow => {
    const standing = standingOn(today, c);
    const amount = amountOf(c);
    const from = dayText(locale, c.effectiveFrom);
    const last = standing === "never" ? t("noDay") : c.lastDay === null ? null : dayText(locale, c.lastDay);
    return {
      id: c.id,
      kind: c.kind,
      scope: c.scope,
      appliesTo: appliesTo(c),
      rateLabel: amount === null ? null : rateText(locale, perHour, amount, c.currency),
      fromLabel: from,
      lastDayLabel: last,
      daysLabel: last === null ? t("since", { from }) : standing === "never" || last === from ? last : `${from} – ${last}`,
      effectiveFrom: c.effectiveFrom,
      lastDay: c.lastDay,
      standing,
    };
  });
  return STANDINGS.flatMap((s) => rows.filter((r) => r.standing === s));
}
