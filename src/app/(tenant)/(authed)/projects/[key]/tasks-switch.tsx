"use client";

import { InboxIcon, KanbanSquareIcon, ListIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

const VIEWS = [
  { page: "board", icon: KanbanSquareIcon },
  { page: "backlog", icon: ListIcon },
  { page: "triage", icon: InboxIcon },
] as const;

/**
 * THE TASKS TAB'S SWITCH (slice 156; founder decision C120 (b)): the same tasks as a
 * board or as a list, and the client's requests that wait for an answer. Three links,
 * the one shown marked current, with the looks of the projects page's List · Schedule.
 *
 * It stands in the project's frame, so it holds still while the page under it changes,
 * and is drawn on those three pages alone. Requests are for whoever may answer them
 * (`requests` is null for the others: the lane's page is closed to them too), and the
 * number is of those nobody has answered, said only when there are any.
 */
export function TasksSwitch({ base, requests }: { base: string; requests: number | null }) {
  const t = useTranslations("projects");
  const pathname = usePathname();
  if (!VIEWS.some((view) => pathname === `${base}/${view.page}`)) return null;
  return (
    <nav aria-label={t("tasksSwitch")} className="mb-4 flex flex-wrap items-center gap-1" data-testid="tasks-switch">
      {VIEWS.map(({ page, icon: Icon }) => {
        if (page === "triage" && requests === null) return null;
        const current = pathname === `${base}/${page}`;
        return (
          <Button key={page} asChild size="sm" variant={current ? "secondary" : "ghost"}>
            <Link href={`${base}/${page}`} aria-current={current ? "page" : undefined} data-testid={`tasks-switch-${page}`}>
              <Icon />
              {t(`tabs.${page}`)}
              {page === "triage" && requests ? <span className="num text-xs font-normal text-muted-foreground">{requests}</span> : null}
            </Link>
          </Button>
        );
      })}
    </nav>
  );
}
