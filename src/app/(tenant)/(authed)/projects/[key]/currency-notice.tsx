import { getTranslations } from "next-intl/server";

import { Callout } from "@/components/semantic";
import type { Amounts } from "@/modules/time";

/**
 * WHAT THESE HOURS ARE PRICED IN IS NOT WHAT THE PROJECT IS BILLED IN — said
 * once, in words, on the project's Time and Money tabs (slice 141, C116 (b)).
 * An hour takes the currency of the rate it falls under, and a project billed
 * in EUR with no rate of its own falls under the workspace's in SEK. The
 * amounts beside this are right either way — each carries its own currency —
 * but somebody has to know that the two differ, and what to do about it.
 */
export async function CurrencyNotice({
  amounts,
  billingCurrency,
  clientSeesAmounts,
  archived,
}: {
  /** The range's total; null for a member who may not see amounts. */
  amounts: Amounts | null;
  billingCurrency: string | null;
  /** The project shares billable amounts: hours in several currencies then reach the client without one. */
  clientSeesAmounts: boolean;
  /** Put away: neither its currency nor a rate of its own can be chosen, so nothing is recommended. */
  archived: boolean;
}) {
  const priced = (amounts ?? []).map((a) => a.currency);
  const several = priced.length > 1;
  if (!several && (priced.length === 0 || billingCurrency === null || priced[0] === billingCurrency)) return null;
  const t = await getTranslations("projects.time.currency");
  const also = (await getTranslations("settings.rates.form"))("alsoLogged");
  const other = { priced: priced[0] ?? "", billing: billingCurrency ?? "" };
  return (
    <div data-testid="currency-notice">
      <Callout tone="caution" role="status">
        <p>
          {several ? t("several", { priced: priced.join(", ") }) : t("other", other)}
          {several && clientSeesAmounts ? ` ${t("client")}` : null}
        </p>
        {archived ? null : (
          <p className="mt-1">
            {several ? t("severalFix", { also }) : t("otherFix", { ...other, also })} {t("closer")}
          </p>
        )}
      </Callout>
    </div>
  );
}
