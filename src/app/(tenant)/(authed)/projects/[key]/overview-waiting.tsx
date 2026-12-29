import {
  CalendarClockIcon,
  CheckIcon,
  FileClockIcon,
  FlagIcon,
  InboxIcon,
  KeyRoundIcon,
  MegaphoneIcon,
  PencilLineIcon,
  RocketIcon,
  UserRoundIcon,
  UserRoundXIcon,
} from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { WaitingList, type WaitingRow } from "@/components/semantic";
import { activityHref } from "@/lib/activity-plan";
import { isoDateOf, localDateString } from "@/lib/duration";
import { formatShortDay } from "@/lib/format";
import { linesOf, namedUpTo } from "@/lib/named-or-counted";
import { tasksHref } from "@/lib/task-list-plan";
import { itemReturnTo } from "@/lib/work-view";
import {
  nobodyLeads,
  planGlance,
  seesAllThatWaits,
  versionGlance,
  type GlanceFile,
  type HandedBack,
  type ProjectGlance,
} from "@/projects/glance";
import type { ProjectDetail } from "@/projects/service";

/**
 * WHAT IS WAITING IN THE PROJECT, AND FOR WHOM (slice 156; founder decision C120 (b)),
 * as rows of a `WaitingList`.
 *
 * Nearly every line can be found on another page as well (the tasks past their day, the
 * requests, the files the client sent back): this is where somebody who opens the
 * project sees them without looking. Which tasks the client says are done, no list of the
 * project marks: they are named here up to ten, and on Home.
 *
 * What the reader may not know is not here, by the permission of its own source
 * (`readProjectGlance`), and with something left out the card never says that nothing
 * waits. The client's own page says each of these kinds too (`clients/glance.ts`): a new
 * one here is a new one there.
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
  const since = (iso: string) => t("since", { date: formatShortDay(locale, iso, today) });
  const sinceMoment = (at: Date | null) => (at === null ? {} : { since: since(localDateString(at, timeZone)) });

  // Whether the client can open the project at all.
  const open = project.portalEnabled && glance.portalOpen;
  const versions = versionGlance(project.versions, open);
  const owed = planGlance(project, today);

  const team: WaitingRow[] = [];
  if (glance.tasks && glance.tasks.late > 0) {
    team.push({
      key: "late",
      icon: CalendarClockIcon,
      text: t("late", { count: glance.tasks.late }),
      href: tasksHref({ due: "overdue", person: null, project: project.key, group: null, item: null, view: null }),
      late: true,
    });
  }
  if (owed.launch !== null) {
    team.push({ key: "launch", icon: RocketIcon, text: t("launch"), href: "#about", since: since(owed.launch), late: true });
  }
  const plan = `${base}/timeline`;
  const files = `${base}/files`;
  team.push(
    ...linesOf<(typeof owed.milestones)[number], WaitingRow>(
      namedUpTo(owed.milestones),
      (m) => ({
        key: `milestone-${m.id}`,
        icon: FlagIcon,
        text: t("milestone", { name: m.name }),
        href: plan,
        ...(m.dueAt ? { since: since(isoDateOf(m.dueAt)) } : {}),
        late: true,
      }),
      (count) => ({ key: "milestones", icon: FlagIcon, text: t("milestones", { count }), href: plan, late: true }),
    ),
  );
  if (project.waitingRequests) {
    team.push({
      key: "requests",
      icon: InboxIcon,
      text: t("requests", { count: project.waitingRequests }),
      href: `${base}/triage`,
    });
  }
  if (glance.tasks) {
    team.push(
      ...linesOf<HandedBack, WaitingRow>(
        glance.tasks.handedBack,
        (task) => ({
          key: `task-${task.number}`,
          icon: CheckIcon,
          text: t("handedBack", { name: task.by ?? client, task: task.title }),
          href: itemReturnTo("backlog-peek", project.key, task.number),
          ...sinceMoment(task.at),
        }),
        (count) => ({
          key: "tasks-back",
          icon: CheckIcon,
          text: t("handedBackCount", { count }),
          href: `${base}/board?group=assignee`,
        }),
      ),
    );
  }
  if (glance.files) {
    team.push(
      ...linesOf<GlanceFile, WaitingRow>(
        glance.files.sentBack,
        (file) => ({
          key: `file-${file.id}`,
          icon: PencilLineIcon,
          text: t("sentBackFile", { name: file.name }),
          href: files,
          ...sinceMoment(file.at),
        }),
        (count) => ({ key: "files-back", icon: PencilLineIcon, text: t("sentBackFiles", { count }), href: files }),
      ),
    );
  }
  team.push(
    ...linesOf<(typeof versions.sentBack)[number], WaitingRow>(
      namedUpTo(versions.sentBack),
      (v) => ({
        key: `version-${v.id}`,
        icon: PencilLineIcon,
        text: t("sentBackVersion", { version: v.version }),
        href: plan,
        ...sinceMoment(v.approvalDecidedAt),
      }),
      (count) => ({ key: "versions-back", icon: PencilLineIcon, text: t("sentBackVersions", { count }), href: plan }),
    ),
  );
  const logins = `${base}/vault`;
  if (glance.logins && glance.logins.stuck > 0) {
    team.push({ key: "logins-stuck", icon: KeyRoundIcon, text: t("loginsStuck", { count: glance.logins.stuck }), href: logins });
  }
  // Null for a reader who may not open the updates, and while it is ahead there is nothing to do.
  // To the client while the PROJECT is open to them, whatever the workspace's switch says: only one they
  // can see counts for the schedule then (C70 (g)), and what is asked for here is what ends it.
  const update = project.updateSchedule;
  if (update && update.state !== "scheduled") {
    const late = update.state === "late";
    team.push({
      key: "update",
      icon: MegaphoneIcon,
      text: project.portalEnabled ? t(late ? "updateLate" : "updateDue") : t(late ? "teamUpdateLate" : "teamUpdateDue"),
      href: `${base}/updates`,
      ...(late ? { since: since(update.dueOn), late: true } : {}),
    });
  }
  if (nobodyLeads(project) && project.caps.edit) {
    team.push({ key: "lead", icon: UserRoundXIcon, text: t("lead"), href: "#about" });
  }

  const theirs: WaitingRow[] = [];
  if (glance.tasks && glance.tasks.withClient > 0) {
    theirs.push({
      key: "tasks",
      icon: UserRoundIcon,
      text: t("withClient", { count: glance.tasks.withClient }),
      href: `${base}/board?group=assignee`,
    });
  }
  if (glance.files) {
    theirs.push(
      ...linesOf<GlanceFile, WaitingRow>(
        glance.files.asked,
        (file) => ({
          key: `file-${file.id}`,
          icon: FileClockIcon,
          text: t("askedFile", { name: file.name }),
          href: files,
          ...sinceMoment(file.at),
        }),
        (count) => ({ key: "files-asked", icon: FileClockIcon, text: t("askedFiles", { count }), href: files }),
      ),
    );
  }
  theirs.push(
    ...linesOf<(typeof versions.asked)[number], WaitingRow>(
      namedUpTo(versions.asked),
      (v) => ({
        key: `version-${v.id}`,
        icon: FileClockIcon,
        text: t("askedVersion", { version: v.version }),
        href: plan,
        ...sinceMoment(v.approvalRequestedAt),
      }),
      (count) => ({ key: "versions-asked", icon: FileClockIcon, text: t("askedVersions", { count }), href: plan }),
    ),
  );
  if (glance.logins && glance.logins.waiting > 0) {
    theirs.push({ key: "logins", icon: KeyRoundIcon, text: t("logins", { count: glance.logins.waiting }), href: logins });
  }

  return (
    <WaitingList
      title={t("title")}
      groups={[
        { key: "team", heading: t("team"), rows: team },
        { key: "client", heading: t("client", { client }), rows: theirs },
      ]}
      nothing={seesAllThatWaits(project, glance) ? t("nothing", { client }) : t("nothingSeen")}
      testId="project-waiting"
    >
      {/* The Activity page asks for the tasks' own code (`activity-feed.ts`). */}
      {glance.tasks ? (
        <Link
          href={activityHref({ project: project.key, client: null, until: null, skip: 0 })}
          className="rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {t("activity")}
        </Link>
      ) : null}
    </WaitingList>
  );
}
