import { FolderOpenIcon } from "lucide-react";
import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";

import { EmptyState, ProgressMeter, SectionCard, StatusIcon } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { UpdateView } from "@/components/updates/update-view";
import { formatDay } from "@/lib/format";
import { STATUS_MAP } from "@/lib/enum-map";
import {
  PORTAL_TASK_CATEGORIES,
  isWaitingOnYou,
  readUpdateBody,
  type PortalAgencyReply,
  type PortalProjectTasks,
  type PortalTask,
  type PortalTaskCategory,
  type PortalUpdate,
} from "@/modules/work";
import type { PortalSnapshot } from "@/modules/work/update-snapshot";
import type { PortalProjectSummary } from "@/projects/portal";
import { TONE_CHIP } from "@/lib/tones";

import { PortalTaskDone } from "./task-done";
import { cn } from "@/lib/utils";

/**
 * THE LATEST PUBLISHED UPDATE, at the top of the project's card (Phase
 * 3, DATA_MODEL §6.16 — "the client sees one page: how is it going,
 * what's next, what do you need from me"). Drawn by `UpdateView`, the
 * same component the member's composer previews with and the member's
 * Updates tab renders a published post with, so the three cannot drift.
 *
 * `body` and `metrics` arrive as the row's stored JSON: `readUpdateBody`
 * is total over what the writer stores and reads an unknown shape as an
 * empty body rather than throwing on a client's page. The metrics are
 * the frozen portal-safe aggregates and are typed as such here because
 * the projection (`listPortalUpdates`) hands them over as `unknown` —
 * the type is a reading of what `computePortalSnapshot` writes, and the
 * forbidden-keys walk in `update-metrics.test.ts` is what keeps it true.
 */
export function LatestUpdate({ update }: { update: PortalUpdate }) {
  const t = useTranslations("portal.updates");
  return (
    <section data-slot="portal-update" className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="eyebrow text-muted-foreground">{t("latest")}</span>
        <Link
          href={`/portal/projects/${update.projectKey}/updates`}
          prefetch={false}
          className="text-xs text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {t("all")}
        </Link>
      </div>
      <UpdateView
        update={{
          seq: update.seq,
          health: update.health,
          title: update.title,
          periodStart: update.periodStart,
          periodEnd: update.periodEnd,
          publishedAt: update.publishedAt,
          body: readUpdateBody(update.body),
          metrics: (update.metrics as PortalSnapshot | null) ?? null,
          editNote: update.editNote,
        }}
        headingLevel={4}
      />
    </section>
  );
}

/**
 * WHERE A PROJECT STANDS, in one line: the phase, the next milestone and its
 * day, how many are reached. It heads the project's page and, since slice 151,
 * its card on the front page. The rules are the projection's
 * (`readPortalProjectSummary`); this only words them.
 */
export function ProjectFacts({ summary }: { summary: PortalProjectSummary }) {
  const t = useTranslations("portal.project");
  const locale = useLocale();
  const { phase, nextMilestone: next, milestones } = summary;
  const facts: string[] = [];
  if (phase) facts.push(t("phase", { name: phase.name }));
  // `formatDay`, not `formatDate`: a milestone's due date is a day encoded
  // as UTC midnight, and the task list's `targetDate` takes the same
  // formatter for the same reason. The phase's own end is the next thing due
  // when they are the same row, and that reads as one fact, not two.
  if (next && phase && next.id === phase.id) facts.push(t("phaseDue", { date: formatDay(locale, next.dueAt) }));
  else if (next) facts.push(t("nextMilestone", { name: next.name, date: formatDay(locale, next.dueAt) }));
  return (
    <span data-slot="portal-project-facts" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
      {milestones.total > 0 ? (
        <ProgressMeter value={milestones.done} total={milestones.total} label={t("milestonesProgress", milestones)} />
      ) : null}
    </span>
  );
}

/** Whether a project has a plan the client may see: with no shared milestone there is no fact to state. */
export const hasFacts = (summary: PortalProjectSummary | null | undefined): summary is PortalProjectSummary =>
  (summary?.milestones.total ?? 0) > 0;

/**
 * TWO CONSUMERS SINCE 2026-09-21, AND THAT CONSTRAINS WHAT MAY GO IN
 * HERE. `/portal` renders this under a real contact session; the member
 * app's Project → Portal tab renders it under a MEMBER session, which is
 * the whole point of that tab ("what the client sees", drawn by the
 * client's own code). So nothing in this file may reach for the contact
 * plane's request context — `requirePortalContext()`, the contact
 * session, `Contact.locale` — because on the member plane there is none
 * and the tab would throw at render. Anything a portal page knows and a
 * member page does not comes in as a PROP. (The `completedAt` note below
 * invites exactly that mistake about a timezone: take it as a prop.)
 *
 * The shared task list, one card per project, grouped by the portal's
 * six categories (UI.md §11). What is NOT here is the point of the
 * file: no state name, no estimate, no label, no assignee, no ordering
 * weight, nothing a client would have to learn the agency's vocabulary
 * to read. The projection cannot supply any of it — see
 * `src/modules/work/portal.ts` — so this component could not render it
 * if it tried, which is the arrangement the pins ask for.
 *
 * Grouped by CATEGORY within the project, in the fixed order above, so
 * a client reads down the same few headings on every project rather
 * than a list whose shape changes with the data. `CANCELLED` and
 * `DECLINED` are last in that order on purpose (`PORTAL_TASK_CATEGORIES`):
 * a request the agency answered no to — after agreeing to it, or at the
 * door — belongs at the foot of the card, not among the work that is
 * still happening. A category with nothing in it is simply absent — an
 * empty "Done" heading on a project that has not finished anything yet
 * says nothing worth a row of space.
 */
export function ProjectTasks({
  project,
  update = null,
  summary = null,
  more = false,
  title,
  description,
}: {
  project: PortalProjectTasks;
  /** The project's newest published update, or null — drawn above the tasks (Phase 3). */
  update?: PortalUpdate | null;
  /** Where the project stands, for the front page's card (slice 151). */
  summary?: PortalProjectSummary | null;
  /** There is more of this project than this card shows (a row on the page's "Waiting on you", or tasks past the list's limit), so it must not say that there is nothing. */
  more?: boolean;
  /**
   * The card's heading. Left out, it is the project's name linking to
   * the one-screen project page — `/portal` and the Portal tab's panel.
   * The project page itself passes "Shared tasks", because its h1
   * already carries the name and a card linking to the page it is on
   * would be a link to nowhere.
   */
  title?: React.ReactNode;
  /**
   * The card's subline. Left out, it says where the project stands, or when
   * the newest update was, or "Shared tasks" — unless `title` was given, in
   * which case a heading that IS "Shared tasks" needs no subline saying it
   * again.
   */
  description?: React.ReactNode;
}) {
  const t = useTranslations("portal.tasks");
  const tUpdates = useTranslations("portal.updates");
  const tStates = useTranslations("states.portalTaskCategory");
  const format = useFormatter();

  const groups = PORTAL_TASK_CATEGORIES.map((category) => ({
    category,
    tasks: project.tasks.filter((task) => task.category === category),
  })).filter((group) => group.tasks.length > 0);

  // The home card's subline. A caller that names the card itself gets no
  // subline unless it asks. The post's day in the request's zone, as the
  // post's own "Published" line under it.
  const defaultDescription = hasFacts(summary) ? (
    <ProjectFacts summary={summary} />
  ) : update ? (
    tUpdates("updatedAgo", { date: format.dateTime(update.publishedAt, { year: "numeric", month: "short", day: "numeric" }) })
  ) : groups.length > 0 ? (
    t("heading")
  ) : undefined;

  return (
    <SectionCard
      title={
        title ?? (
          // The NAME is the link, so the card reads as it always did and
          // the whole heading is the target. Rendered on both planes
          // alike (the Portal tab's panel is `inert`, so there it is a
          // link that cannot be followed — which is what look-don't-touch
          // means), so the view-as byte comparison is unaffected.
          <Link
            href={`/portal/projects/${project.projectKey}`}
            // No prefetch: on the member plane (the Portal tab, View-as)
            // a prefetch of a portal-gated route carries a member cookie
            // and is refused.
            prefetch={false}
            className="underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {project.projectName}
          </Link>
        )
      }
      description={description ?? (title === undefined ? defaultDescription : undefined)}
      contentClassName="p-0"
    >
      <div className="divide-y divide-border">
        {update ? <LatestUpdate update={update} /> : null}
        {groups.map(({ category, tasks }) => (
          // `data-slot`/`data-category` name the GROUP, for a browser
          // test to scope an assertion to one category: `SectionCard`
          // renders a `<section>` of its own around all of these, so
          // "the section holding this chip" matched the whole card too
          // (both fresh reviews of slice 65). Rendered on both planes
          // alike, so the view-as byte comparison is unaffected.
          <section key={category} data-slot="portal-group" data-category={category} className="p-4">
            {/* The chip IS the heading — it carries its own size and
                tone from `TONE_CHIP`, so the h3 only positions it. */}
            <h3 className="mb-2 flex items-center">
              <CategoryChip category={category} label={tStates(category)} />
            </h3>
            <ul className="flex flex-col gap-2">
              {tasks.map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </ul>
          </section>
        ))}
        {/* A project of theirs in which nothing stands on this card yet: its
            name still leads to its page. One with a plan has said something,
            in the line under its name. The sentence speaks of what is SHOWN: the
            agency may have shared tasks and hidden the section (C47). */}
        {!update && groups.length === 0 && !hasFacts(summary) && !more ? (
          <p data-slot="portal-project-nothing" className="p-4 text-sm text-muted-foreground">
            {t("nothing")}
          </p>
        ) : null}
      </div>
    </SectionCard>
  );
}

/**
 * ONE SHARED TASK, as a list item — the row the category groups above
 * draw, and since the one-screen project page (Phase 3, the Timeline
 * slice) the row its "Waiting on you" card draws too. One component,
 * because UI.md §12 forbids a second implementation of any list, and
 * because the tick below is the only control on this plane: a second
 * copy of the row is a second place its offer-only-where-it-works rule
 * could drift.
 */
export function TaskRow({ task, repliedAt }: { task: PortalTask; /** The agency's newest answer on it, on the "Waiting on you" card: this row is that one's too. */ repliedAt?: Date }) {
  const t = useTranslations("portal.tasks");
  return (
    <li data-slot="portal-task" className="flex flex-col gap-0.5">
      {/* THE TITLE OPENS THE TASK'S OWN PAGE, where its conversation is
          (Phase 3 slice 75, founder decision C41). Rendered on both planes
          alike — on View-as and the Portal tab the surface is `inert`, so
          there it is a link that cannot be followed, which is what
          look-don't-touch means — so the byte comparison is unaffected.
          No prefetch: on the member plane a prefetch of a portal-gated
          route carries a member cookie and is refused. */}
      <Link
        href={`/portal/tasks/${task.id}`}
        prefetch={false}
        data-slot="portal-task-link"
        className="w-fit text-sm text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {task.title}
      </Link>
      {/* THE AGENCY'S ANSWER, on an answered request only —
          declined at the door, or cancelled after it was
          agreed (slice 6b; C31). It sits directly under the
          title rather than in the meta row below, because
          it is a sentence somebody wrote to this reader and
          not a date: the meta row's `text-xs` and its
          horizontal flex would set prose in a strip of
          chips. `reply` is non-null on exactly these rows
          (the projection gates it on the category), so no
          second condition is needed here — but it is
          written as one anyway, because a `null` rendered
          through `t()` would put the literal word "null" on
          a client's screen. */}
      {task.reply ? (
        <span className="text-xs text-muted-foreground">
          {t("reply", { reason: task.reply })}
        </span>
      ) : null}
      {repliedAt ? <Answered at={repliedAt} /> : null}
      {/* THE ONE CONTROL ON THIS PLANE, and only where it
          would work. `assignedToYou` is the projection's
          boolean about the READER (never an assignee), and
          the two live categories are exactly what
          `setPortalTaskDone` accepts: it refuses a tick on
          work the agency has finished or dropped — which
          would stamp a column nothing would ever clear —
          and on a REQUESTED row, which nobody has agreed to
          yet. Offering it there would be a button whose only
          outcome is a refusal. A ticked task STAYS in its
          live category (the tick moves nothing), so the
          untick is always reachable from here. */}
      {isWaitingOnYou(task) ? (
        <PortalTaskDone
          itemId={task.id}
          markedDoneAt={task.markedDoneAt?.toISOString() ?? null}
        />
      ) : null}
      <TaskMeta task={task} />
    </li>
  );
}

/**
 * A TASK'S FACTS LINE — its phase, its agreed day, when it was finished —
 * the row's, and since the task page (Phase 3 slice 75) the page header's
 * too, so the two cannot describe one task two ways. Nothing when there
 * is nothing to say.
 */
export function TaskMeta({ task }: { task: PortalTask }) {
  const t = useTranslations("portal.tasks");
  const locale = useLocale();
  const format = useFormatter();
  return (
    <>
      {task.phase || task.targetDate || task.completedAt ? (
        <span data-slot="portal-task-meta" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {task.phase ? <span>{t("phase", { name: task.phase })}</span> : null}
          {task.targetDate ? (
            <span>{t("due", { date: formatDay(locale, task.targetDate) })}</span>
          ) : null}
          {/* TWO DATES, TWO FORMATTERS, and the split is not
              fussiness. `targetDate` is a `@db.Date` — UTC
              midnight standing for a calendar day — so
              `formatDay` pins it to UTC or the day shifts
              west. `completedAt` is a real instant, so it
              takes next-intl's zone, which on this plane is
              the product default: a Contact has no timezone
              column and `tenant` carries `portal_deny`, so
              there is nothing better to read yet. The Portal
              tab slice, which earns a system-principal read
              for the agency's name, can pass its zone here
              too. */}
          {task.completedAt ? (
            <span>
              {t("completed", {
                date: format.dateTime(task.completedAt, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                }),
              })}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

/** "Naxdor replied 3 Dec 2026", on a row that waits for something else as well: two rows for one task would read as two things waiting. */
function Answered({ at }: { at: Date }) {
  const t = useTranslations("portal.actionItems");
  const format = useFormatter();
  return (
    <span data-slot="portal-answered" className="text-xs font-medium text-foreground">
      {t("alsoReplied", { date: format.dateTime(at, { year: "numeric", month: "short", day: "numeric" }) })}
    </span>
  );
}

/**
 * One row of "Waiting on you", on the front page and on a project's: what it is, and the
 * button that leads there. THE BUTTON STANDS BESIDE THE WORDS AT EVERY WIDTH. Where a long
 * line pushed it below on a phone, one card had its buttons now at the right, now at the left.
 */
export function WaitingRow({
  kind,
  action,
  children,
}: {
  kind: "contract" | "login-ask" | "version" | "deliverable" | "task" | "reply";
  action: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <li data-slot="portal-action-item" data-kind={kind} className="flex items-center justify-between gap-4">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">{children}</span>
      {action}
    </li>
  );
}

/**
 * A TASK THE READER WAS ASKED TO DO — one row of the front page's "Waiting on
 * you" (slice 151). A link to the task's page and not the tick itself, like
 * every row of that card: ticked here, the row would leave with the press that
 * ticked it. The project page's card keeps its ticks (`TaskRow`).
 */
export function TaskToDoItem({ task, projectName, repliedAt }: { task: PortalTask; projectName: string; repliedAt?: Date }) {
  const t = useTranslations("portal.actionItems");
  const locale = useLocale();
  return (
    <WaitingRow
      kind="task"
      action={
        <Button asChild variant="outline" size="sm">
          {/* No prefetch: rendered on the member plane too (View-as). */}
          <Link href={`/portal/tasks/${task.id}`} prefetch={false} aria-label={t("taskOpenLabel", { title: task.title })}>
            {t("taskOpen")}
          </Link>
        </Button>
      }
    >
      <span className="text-sm text-foreground">{t("task", { title: task.title })}</span>
      <span className="text-xs text-muted-foreground">
        {task.targetDate ? t("taskIn", { project: projectName, date: formatDay(locale, task.targetDate) }) : projectName}
      </span>
      {repliedAt ? <Answered at={repliedAt} /> : null}
    </WaitingRow>
  );
}

/**
 * "YOUR AGENCY REPLIED" — one row of a "Waiting on you" card (Phase 3
 * slice 76, founder decision C45): a task whose newest shared comment is
 * the agency's, with the day it was written and a link to the task's
 * page, where the reply is and where answering it clears the row. ONE
 * component for the home's card (across projects, so it names the
 * project) and the project page's (which does not), because UI.md §12
 * forbids a second implementation of a list row.
 *
 * The date is ABSOLUTE and the text ONE expression per span — the View-as
 * byte comparison's two rules (a relative time differs a minute later;
 * adjacent text children differ by a `<!-- -->` marker).
 */
export function AgencyReplyItem({ reply, showProject }: { reply: PortalAgencyReply; showProject: boolean }) {
  const t = useTranslations("portal.actionItems");
  const format = useFormatter();
  const date = format.dateTime(reply.repliedAt, { year: "numeric", month: "short", day: "numeric" });
  return (
    <WaitingRow
      kind="reply"
      action={
        <Button asChild variant="outline" size="sm">
          {/* No prefetch: rendered on the member plane too (View-as). */}
          {/* The accessible name carries the task — every row on the card
              says "Read" or "Review", and a list of identical names tells a
              screen reader nothing — and BEGINS with the visible word
              (WCAG 2.5.3, label in name). */}
          <Link href={`/portal/tasks/${reply.taskId}`} prefetch={false} aria-label={t("readLabel", { title: reply.title })}>
            {t("read")}
          </Link>
        </Button>
      }
    >
      <span className="text-sm text-foreground">{t("replied", { title: reply.title })}</span>
      <span className="text-xs text-muted-foreground">
        {showProject ? t("repliedIn", { project: reply.project.name, date }) : t("repliedOn", { date })}
      </span>
    </WaitingRow>
  );
}

/**
 * The category, drawn the way every other enum in the product is drawn —
 * `STATUS_MAP` tone + glyph, so the portal is recognisably the same
 * product and a greyscale screenshot still separates the six. It is not
 * `<StatusBadge>` because that component resolves its own label from
 * `states.<domain>.<value>` and the heading needs the label at heading
 * weight beside its glyph, not inside a chip. Exported for the task
 * page's header (slice 75), which names the one category its task is in.
 */
export function CategoryChip({ category, label }: { category: PortalTaskCategory; label: string }) {
  const spec = STATUS_MAP.portalTaskCategory[category];
  return (
    <span
      data-slot="portal-category"
      data-value={category}
      className={cn(
        "inline-flex h-5 w-fit items-center gap-1 rounded-full px-2 text-2xs whitespace-nowrap",
        TONE_CHIP[spec.tone],
      )}
    >
      <StatusIcon name={spec.icon} className="size-3 shrink-0" />
      <span>{label}</span>
    </span>
  );
}

/**
 * NOTHING SHARED — and it is a component rather than six lines in
 * `page.tsx` because it has a SECOND caller since 2026-09-21: the member
 * app's Portal tab, whose whole claim is that it shows what the client
 * sees. Two copies of this state would let the member's copy go on
 * saying one thing after the client's started saying another, and the
 * lie would be invisible from either side.
 *
 * `variant="forbidden"` is the honest one of the three and needs no
 * action, which matters here: §5.8 requires a nothing-yet state to offer
 * the verb that changes it, and on this plane there is no such verb — a
 * contact cannot share their own agency's work with themselves. "Things
 * exist, not for you" is also exactly what this state means when it is
 * standing in for a denial (`portalReadOrNull`). The glyph is overridden
 * because a shield says "you are blocked", which is the one thing this
 * page must never say.
 */
export function PortalTasksEmpty() {
  const t = useTranslations("portal");
  return (
    <EmptyState
      variant="forbidden"
      icon={FolderOpenIcon}
      title={t("empty.title")}
      body={t("empty.body")}
    />
  );
}
