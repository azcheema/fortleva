import {
  CalendarClockIcon,
  CheckIcon,
  FileClockIcon,
  FlagIcon,
  InboxIcon,
  MegaphoneIcon,
  PencilLineIcon,
  RocketIcon,
  UserRoundIcon,
  UserRoundXIcon,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { SectionCard } from "@/components/semantic";
import { activityHref } from "@/lib/activity-plan";
import { dateColumn, isoDateOf, localDateString } from "@/lib/duration";
import { tasksHref } from "@/lib/task-list-plan";
import { cn } from "@/lib/utils";
import { itemReturnTo } from "@/lib/work-view";
import { milestoneGlance, versionGlance, type ProjectGlance } from "@/projects/glance";
import type { ProjectDetail } from "@/projects/service";

type Row = {
  readonly key: string;
  readonly icon: LucideIcon;
  readonly text: string;
  readonly href: string;
  /** The day it has waited since, "2026-12-12". */
  readonly since?: string;
  readonly late?: boolean;
};

/** More milestones than this past their day are one line with their number. */
const MILESTONES_NAMED = 3;

/**
 * WHAT IS WAITING IN THE PROJECT, AND FOR WHOM (slice 156; founder decision C120 (b)):
 * first what waits for the agency's own team, then what waits for the client. Only
 * what is true is a line, each line is one link to the place where it is dealt with,
 * and with nothing at all the card says so in one sentence. No counts of what is in
 * order: the facts above say how it goes, this says what to do.
 *
 * Every line can be found on another page as well (the tasks past their day, the
 * requests, the files the client sent back): this is where somebody who opens the
 * project sees them without looking.
 *
 * What the reader may not know is not here, by the permission of its own source
 * (`readProjectGlance`). A project that is over, or not begun again, owes nobody a
 * launch or a milestone: those lines are for one that is planned or under way.
 */
export async function OverviewWaiting({
  project,
  glance,
  today,
  timeZone,
}: {
  project: ProjectDetail;
  glance: ProjectGlance;
  /** The reader's day. */
  today: string;
  timeZone: string;
}) {
  const [t, locale] = await Promise.all([getTranslations("projects.overview.waiting"), getLocale()]);
  const base = `/projects/${project.key}`;
  const client = project.client.name;
  const running = project.status === "PLANNED" || project.status === "ACTIVE";
  const dayOf = (at: Date | null) => (at === null ? undefined : localDateString(at, timeZone));
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      ...(iso.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
      timeZone: "UTC",
    }).format(dateColumn(iso));

  const versions = versionGlance(project.versions);
  const lateMilestones = running ? milestoneGlance(project.milestones, today).late : [];

  const team: Row[] = [];
  if (glance.tasks && glance.tasks.late > 0) {
    team.push({
      key: "late",
      icon: CalendarClockIcon,
      text: t("late", { count: glance.tasks.late }),
      href: tasksHref({ due: "overdue", person: null, project: project.key, group: null, item: null, view: null }),
      late: true,
    });
  }
  const launch = project.launchDate ? isoDateOf(project.launchDate) : null;
  if (running && launch !== null && launch < today) {
    team.push({ key: "launch", icon: RocketIcon, text: t("launch"), href: "#about", since: launch, late: true });
  }
  if (lateMilestones.length > MILESTONES_NAMED) {
    team.push({
      key: "milestones",
      icon: FlagIcon,
      text: t("milestones", { count: lateMilestones.length }),
      href: `${base}/timeline`,
      late: true,
    });
  } else {
    for (const m of lateMilestones) {
      team.push({
        key: `milestone-${m.id}`,
        icon: FlagIcon,
        text: t("milestone", { name: m.name }),
        href: `${base}/timeline`,
        ...(m.dueAt ? { since: isoDateOf(m.dueAt) } : {}),
        late: true,
      });
    }
  }
  if (project.waitingRequests) {
    team.push({
      key: "requests",
      icon: InboxIcon,
      text: t("requests", { count: project.waitingRequests }),
      href: `${base}/triage`,
    });
  }
  for (const task of glance.tasks?.handedBack ?? []) {
    team.push({
      key: `task-${task.number}`,
      icon: CheckIcon,
      text: t("handedBack", { name: task.by ?? client, task: task.title }),
      href: itemReturnTo("backlog-peek", project.key, task.number),
      since: dayOf(task.at),
    });
  }
  for (const file of glance.files?.sentBack ?? []) {
    team.push({
      key: `file-${file.id}`,
      icon: PencilLineIcon,
      text: t("sentBackFile", { name: file.name }),
      href: `${base}/files`,
      since: dayOf(file.at),
    });
  }
  for (const v of versions.sentBack) {
    team.push({
      key: `version-${v.id}`,
      icon: PencilLineIcon,
      text: t("sentBackVersion", { version: v.version }),
      href: `${base}/timeline`,
      since: dayOf(v.approvalDecidedAt),
    });
  }
  // Null for a reader who may not open the updates, and while it is ahead there is nothing to do.
  const update = project.updateSchedule;
  if (update && update.state !== "scheduled") {
    team.push({
      key: "update",
      icon: MegaphoneIcon,
      text: update.state === "late" ? t("updateLate") : t("updateDue"),
      href: `${base}/updates`,
      ...(update.state === "late" ? { since: update.dueOn, late: true } : {}),
    });
  }
  if (running && project.leadMemberId === null && project.caps.edit) {
    team.push({ key: "lead", icon: UserRoundXIcon, text: t("lead"), href: "#about" });
  }

  const theirs: Row[] = [];
  if (glance.tasks && glance.tasks.withClient > 0) {
    theirs.push({
      key: "tasks",
      icon: UserRoundIcon,
      text: t("withClient", { count: glance.tasks.withClient }),
      href: `${base}/board?group=assignee`,
    });
  }
  for (const file of glance.files?.asked ?? []) {
    theirs.push({
      key: `file-${file.id}`,
      icon: FileClockIcon,
      text: t("askedFile", { name: file.name }),
      href: `${base}/files`,
      since: dayOf(file.at),
    });
  }
  for (const v of versions.asked) {
    theirs.push({
      key: `version-${v.id}`,
      icon: FileClockIcon,
      text: t("askedVersion", { version: v.version }),
      href: `${base}/timeline`,
      since: dayOf(v.approvalRequestedAt),
    });
  }

  const groups = [
    { key: "team", heading: t("team"), rows: team },
    { key: "client", heading: t("client", { client }), rows: theirs },
  ].filter((group) => group.rows.length > 0);

  return (
    <SectionCard title={t("title")} contentClassName="p-0">
      <div data-testid="project-waiting">
        {groups.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">{t("nothing", { client })}</p>
        ) : (
          groups.map((group) => (
            <section key={group.key} data-testid={`project-waiting-${group.key}`} className="border-t border-border first:border-t-0">
              {/* An h3, not a landmark: a screen reader walks one card (Home's waiting card). */}
              <h3 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{group.heading}</h3>
              <ul>
                {group.rows.map((row) => (
                  <li key={row.key} className="border-t border-border first:border-t-0">
                    <Link
                      href={row.href}
                      data-waiting={row.key}
                      className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <row.icon
                        aria-hidden="true"
                        className={cn("size-4 shrink-0", row.late ? "text-(--tone-danger-fg)" : "text-muted-foreground")}
                      />
                      <span className="min-w-0 flex-1 text-sm font-medium wrap-break-word">{row.text}</span>
                      {row.since ? (
                        <span className={cn("num shrink-0 text-xs", row.late ? "text-(--tone-danger-fg)" : "text-muted-foreground")}>
                          {t("since", { date: day(row.since) })}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        {/* The Activity page asks for the tasks' own code (`activity-feed.ts`). */}
        {glance.tasks ? (
          <p className="border-t border-border px-4 py-2.5 text-sm">
            <Link
              href={activityHref({ project: project.key, client: null, until: null, skip: 0 })}
              className="rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t("activity")}
            </Link>
          </p>
        ) : null}
      </div>
    </SectionCard>
  );
}
