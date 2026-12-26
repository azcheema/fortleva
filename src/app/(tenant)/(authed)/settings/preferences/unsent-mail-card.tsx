import { getFormatter, getTranslations } from "next-intl/server";

import { SectionCard } from "@/components/semantic";
import type { GivenUpList } from "@/notify/given-up";

import { SendAgain } from "./send-again";

/**
 * EMAILS THAT WERE NOT SENT (slice 146; `src/notify/given-up.ts`), drawn only
 * while there are any and first on the page, where the owners' notice leads
 * (`#unsent`). Each row says to whom, what about and when it was written, never
 * what the mail said, and the address it goes to now if that is another one. A
 * SERVER component: its dates are formatted here.
 */
export async function UnsentMailCard({ list }: { list: GivenUpList }) {
  const t = await getTranslations("settings.preferences.unsent");
  const format = await getFormatter();
  return (
    <SectionCard
      id="unsent"
      title={t("title")}
      description={t("description")}
      actions={list.mails.length > 1 ? <SendAgain which="all" /> : null}
      contentClassName="p-0"
    >
      <ul className="divide-y divide-border" data-testid="unsent-mail">
        {list.mails.map((m) => {
          const date = format.dateTime(m.writtenAt, { dateStyle: "medium" });
          return (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium break-words">{m.to}</span>
                <span className="text-xs text-muted-foreground">
                  {m.about === null ? t("factsUnknown", { date }) : t("facts", { about: m.about, date })}
                </span>
                {m.goesTo === null ? null : (
                  <span className="text-xs break-words text-muted-foreground">{t("goesTo", { email: m.goesTo })}</span>
                )}
              </div>
              <SendAgain which={[m.id]} to={m.goesTo ?? m.to} />
            </li>
          );
        })}
      </ul>
      {list.more > 0 ? (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">{t("more", { count: list.more })}</p>
      ) : null}
    </SectionCard>
  );
}
