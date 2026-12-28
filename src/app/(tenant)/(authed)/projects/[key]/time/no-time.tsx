import { ClockIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { EmptyState, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";

/**
 * A period nobody logged an hour in, on the project's Time and Money pages
 * (slice 150). The breakdowns are five cards on one page and four on the
 * other; with no hours each of them said "No time in this range", one under
 * the next. One box says it, and what will stand there.
 */
export async function NoTimeInPeriod({
  myTime,
  page,
}: {
  /** The reader can log hours on this project (`time:track`, and it is not archived): then the box leads to where. */
  myTime: boolean;
  /** The two pages break the hours down differently. */
  page: "time" | "money";
}) {
  const t = await getTranslations("projects.time.noTime");
  const body = page === "money" ? t("moneyBody") : t("body");
  return (
    <SectionCard>
      {myTime ? (
        <EmptyState
          variant="empty"
          icon={ClockIcon}
          title={t("title")}
          body={body}
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/time">{t("action")}</Link>
            </Button>
          }
          className="py-8"
        />
      ) : (
        <EmptyState variant="filtered" icon={ClockIcon} title={t("title")} body={body} className="py-8" />
      )}
    </SectionCard>
  );
}
