import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { HealthChip } from "@/components/semantic";
import { dateColumn, isoDateOf, localDateString } from "@/lib/duration";
import { formatDurationSeconds, formatPercent, type DurationStyle } from "@/lib/format";
import { cn } from "@/lib/utils";
import { milestoneGlance, type ProjectGlance } from "@/projects/glance";
import type { ProjectDetail } from "@/projects/service";

type Fact = {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly value: React.ReactNode;
  readonly detail: string | null;
  /** Said by the words as well; the colour only carries it further. */
  readonly tone?: "caution" | "danger";
  /** Nothing is there yet, and the value is what to do about it. */
  readonly ghost?: boolean;
  /** 0–1: how much of it is done or used, as a thin line under the words that say so. In the fact's tone only where the share is what the tone is about. */
  readonly bar?: { readonly share: number; readonly toned?: boolean };
};

/**
 * The strip's columns, by how many facts this reader has and by the room the strip
 * stands in, never by the window: the menu takes a part of it. The last of an odd
 * number fills its row.
 */
const COLUMNS: Readonly<Record<number, string>> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-2 @2xl:grid-cols-3 [&>:last-child]:col-span-2 @2xl:[&>:last-child]:col-span-1",
  4: "grid-cols-2 @4xl:grid-cols-4",
  5: "grid-cols-2 [&>:last-child]:col-span-2 @2xl:grid-cols-3 @4xl:grid-cols-5 @4xl:[&>:last-child]:col-span-1",
};

const barTone = ({ bar, tone }: Fact): string =>
  bar?.toned
    ? tone === "danger"
      ? "bg-(--tone-danger-line)"
      : tone === "caution"
        ? "bg-(--tone-caution-line)"
        : "bg-(--tone-neutral-line)"
    : (bar?.share ?? 0) >= 1
      ? "bg-(--tone-success-line)"
      : "bg-(--tone-neutral-line)";

/**
 * HOW THE PROJECT IS GOING, IN AT MOST FIVE FACTS (slice 156; founder decision C120
 * (b)): its tasks, the next milestone, the last update, the client's portal and the
 * month's hours. Each is a link to the page that has the rest, so the strip is also
 * the shortest way in for somebody who does not know the tabs yet.
 *
 * What is not there yet is a dashed tile with the verb in it (Home's timer tile does
 * the same): a new project's page then says how to begin, and stops saying it when it
 * is done. A fact the reader may not know is left out, never "none".
 */
export async function OverviewFacts({
  project,
  glance,
  today,
  timeZone,
  durationStyle,
}: {
  project: ProjectDetail;
  glance: ProjectGlance;
  /** The reader's day. */
  today: string;
  timeZone: string;
  durationStyle: DurationStyle;
}) {
  const [t, locale] = await Promise.all([getTranslations("projects.overview.facts"), getLocale()]);
  const base = `/projects/${project.key}`;
  const archived = project.status === "ARCHIVED";
  const day = (iso: string) => {
    const thisYear = iso.slice(0, 4) === today.slice(0, 4);
    return new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      ...(thisYear ? {} : { year: "numeric" }),
      timeZone: "UTC",
    }).format(dateColumn(iso));
  };
  const facts: Fact[] = [];

  if (glance.tasks) {
    const { open, doing, done } = glance.tasks;
    const none = open + done === 0;
    const add = glance.tasks.mayAdd && !archived;
    facts.push({
      key: "tasks",
      label: t("tasks"),
      ...(none
        ? {
            href: add ? `${base}/backlog#new-task` : `${base}/board`,
            ghost: add,
            value: add ? t("tasksFirst") : t("none"),
            detail: null,
          }
        : {
            href: `${base}/board`,
            value: open === 0 ? t("tasksAllDone") : t("tasksOpen", { count: open }),
            detail: t("tasksMore", { doing, done }),
            bar: { share: done / (open + done) },
          }),
    });
  }

  const milestones = milestoneGlance(project.milestones, today);
  const next = milestones.next;
  const nextDay = next?.dueAt ? isoDateOf(next.dueAt) : null;
  const nextLate = next !== null && milestones.late.includes(next);
  facts.push({
    key: "milestone",
    label: next || milestones.total === 0 ? t("milestone") : t("milestones"),
    href: `${base}/timeline`,
    ...(milestones.total === 0
      ? {
          ghost: project.caps.manageVersions && !archived,
          value: project.caps.manageVersions && !archived ? t("milestoneFirst") : t("none"),
          detail: null,
        }
      : {
          value: next ? next.name : t("milestonesAll"),
          detail: [
            nextDay === null ? null : nextLate ? t("milestoneLate", { date: day(nextDay) }) : day(nextDay),
            t("milestonesReached", { reached: milestones.reached, total: milestones.total }),
          ]
            .filter((part): part is string => part !== null)
            .join(" · "),
          ...(nextLate ? { tone: "danger" as const } : {}),
          bar: { share: milestones.reached / milestones.total },
        }),
  });

  if (glance.updates) {
    const write = glance.updates.mayWrite && !archived;
    const schedule = project.updateSchedule;
    facts.push({
      key: "update",
      label: t("update"),
      href: `${base}/updates`,
      ...(project.health && project.latestUpdateAt
        ? {
            value: <HealthChip value={project.health} />,
            detail: [
              day(localDateString(project.latestUpdateAt, timeZone)),
              schedule === null
                ? null
                : schedule.state === "scheduled"
                  ? t("updateNext", { date: day(schedule.dueOn) })
                  : schedule.state === "due"
                    ? t("updateDue")
                    : t("updateLate", { date: day(schedule.dueOn) }),
            ]
              .filter((part): part is string => part !== null)
              .join(" · "),
            ...(schedule?.state === "late" ? { tone: "caution" as const } : {}),
          }
        : { ghost: write, value: write ? t("updateFirst") : t("none"), detail: null }),
    });
  }

  if (glance.signIns !== null) {
    const on = project.portalEnabled;
    facts.push({
      key: "portal",
      label: t("portal"),
      href: `${base}/portal`,
      value: on ? t("portalOn") : t("portalOff"),
      detail: on
        ? glance.signIns > 0
          ? t("portalPeople", { count: glance.signIns })
          : t("portalNobody")
        : t("portalOffHint"),
      ...(on && glance.signIns === 0 ? { tone: "caution" as const } : {}),
    });
  }

  if (glance.monthSeconds !== null) {
    const used = glance.budget;
    facts.push({
      key: "hours",
      label: t("hours"),
      href: `${base}/time`,
      value: formatDurationSeconds(locale, glance.monthSeconds, durationStyle),
      detail: used
        ? t(used.partial ? "budgetAtLeast" : "budgetUsed", { percent: formatPercent(locale, used.percent / 100) })
        : null,
      ...(used && used.percent >= 100 ? { tone: "danger" as const } : used && used.percent >= 80 ? { tone: "caution" as const } : {}),
      ...(used ? { bar: { share: used.percent / 100, toned: true } } : {}),
    });
  }

  return (
    <div className="@container">
      <ul aria-label={t("label")} className={cn("grid gap-3", COLUMNS[facts.length])} data-testid="project-facts">
        {facts.map((fact) => (
          <li key={fact.key} className="min-w-0">
            <Link
              href={fact.href}
              data-fact={fact.key}
              className={cn(
                "flex h-full flex-col gap-1 rounded-card border border-border bg-card p-3 transition-colors duration-(--dur-instant) ease-out hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-4",
                fact.ghost && "border-dashed bg-transparent",
              )}
            >
              <span className="eyebrow text-muted-foreground">{fact.label}</span>
              <span
                className={cn(
                  "min-w-0",
                  fact.ghost
                    ? "inline-flex items-start gap-1.5 text-sm font-medium text-muted-foreground"
                    : "num line-clamp-2 text-lg font-semibold wrap-break-word text-foreground",
                )}
              >
                {fact.ghost ? <PlusIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : null}
                {fact.value}
              </span>
              {fact.detail ? (
                <span
                  className={cn(
                    "text-xs text-muted-foreground",
                    fact.tone === "caution" && "text-(--tone-caution-fg)",
                    fact.tone === "danger" && "text-(--tone-danger-fg)",
                  )}
                >
                  {fact.detail}
                </span>
              ) : null}
              {fact.bar ? (
                <span aria-hidden="true" className="mt-auto block pt-2">
                  <span className="block h-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className={cn("block h-full rounded-full", barTone(fact))}
                      style={{ inlineSize: `${Math.round(Math.min(1, Math.max(0, fact.bar.share)) * 100)}%` }}
                    />
                  </span>
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
