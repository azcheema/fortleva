import { getLocale, getTranslations } from "next-intl/server";

import { FactTiles, HealthChip, type Fact } from "@/components/semantic";
import { isoDateOf, localDateString } from "@/lib/duration";
import { formatDurationSeconds, formatPercent, formatShortDay, type DurationStyle } from "@/lib/format";
import { milestoneGlance, type ProjectGlance } from "@/projects/glance";
import type { ProjectDetail } from "@/projects/service";

/**
 * HOW THE PROJECT IS GOING, IN AT MOST FIVE FACTS (slice 156; founder decision C120
 * (b)): its tasks, the next milestone, the last update, the client's portal and the
 * month's hours, in the strip a client's page has too (`FactTiles`).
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
  const day = (iso: string) => formatShortDay(locale, iso, today);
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

  return <FactTiles label={t("label")} facts={facts} testId="project-facts" />;
}
