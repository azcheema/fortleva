import type { InlineEditOption } from "@/lib/inline-edit";

/**
 * THE COUNTRIES A COMPANY CAN BE IN (slice 158). What is stored is the code, which the
 * invoices and their VAT go by; what people read and choose is the name, in their own
 * language. Until then a form asked for "Country (ISO)" and took whatever was typed.
 *
 * The 249 codes of ISO 3166-1, and XK, which the EU and the banks write for Kosovo. The
 * runtime can name a code, and has no list of them.
 */
export const COUNTRY_CODES: readonly string[] = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT " +
  "MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
  "UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
).split(" ");

const namesIn = (locale: string) => new Intl.DisplayNames([locale], { type: "region" });

/** "Sweden" for SE. What is no code at all (the field was free text) is shown as it was written. */
export function countryName(code: string, locale: string): string {
  try {
    return namesIn(locale).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The list to choose from, in the reader's own alphabet.
 *
 * `stored` is the one that is saved now, under the name the SERVER gave it: a browser may
 * name a country otherwise than Node does ("Turkey", "Türkiye"), and what stands on the
 * page must not change when React takes it over. Something else than a code is kept as a
 * choice, or the list would open on a country nobody chose.
 */
export function countryOptions(locale: string, stored: { readonly code: string; readonly name: string } | null): InlineEditOption[] {
  const names = namesIn(locale);
  const options = COUNTRY_CODES.map((code) => ({ value: code, label: code === stored?.code ? stored.name : (names.of(code) ?? code) }));
  if (stored && !COUNTRY_CODES.includes(stored.code)) options.push({ value: stored.code, label: stored.name });
  const { compare } = new Intl.Collator(locale);
  return options.sort((a, b) => compare(a.label, b.label));
}
