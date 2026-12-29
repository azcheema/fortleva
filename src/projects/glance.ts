import { assertInScope, type MemberActor } from "@/authz/authorize";
import { withTenant, type TenantDb } from "@/db";
import { accessibleCodes, moduleOpenForMember, requireAccess } from "@/entitlements/resolver";
import type { Prisma } from "@/generated/prisma/client";
import { dateColumn, isoDateOf } from "@/lib/duration";
import { namedUpTo, readNamed, type NamedOrCounted } from "@/lib/named-or-counted";
import { monthContaining } from "@/lib/week";
import { activeBudgetBurns } from "@/modules/time/budgets";
import { openLoginAsks, type OpenLoginAsks } from "@/modules/vault";

/**
 * HOW A PROJECT IS GOING, for its first page (slice 156; founder decision C120
 * (b): "the Overview shows how the project is going instead of a form").
 * READ-ONLY: every number here can be counted on another page of the project.
 *
 * EACH PART IS BEHIND THE CODE THAT GATES ITS OWN SOURCE, on all four gates, as
 * the project health table's columns are (`modules/reports/portfolio.ts`), and is
 * null without it: the page then leaves the part out, and never says "none" to
 * somebody who may not know. What stands beside these on the page (milestones,
 * versions, the last update's health, its schedule, the requests waiting) is
 * `getProjectByKey`'s; `milestoneGlance`, `versionGlance` and `planGlance` say what of it waits.
 *
 * ONE member transaction, every read in SEQUENCE (AGENTS.md's `Promise.all` trap).
 */

const OPEN = ["BACKLOG", "TODO", "IN_PROGRESS"] as const;

/*
 * WHAT OF THE WORK WAITS, AND FOR WHOM: one rule for a project's own page and for its
 * client's (`clients/glance.ts`, slice 158), so that the line there and the page it
 * leads to never give two numbers. Each is a query's terms, with keys of its own. What waits
 * for the CLIENT waits only while the workspace's portal is open as well, which no term can
 * ask: whoever uses those two asks it (`moduleOpenForMember`).
 */

/** An open task, as the Tasks page counts one (`listAllTasks`): the line about those past their day leads there. */
export const openTasks = (tenantId: string) =>
  ({ tenantId, deletedAt: null, archivedAt: null, stateCategory: { in: [...OPEN] } }) satisfies Prisma.WorkItemWhereInput;
/** …past its day, on the reader's own. */
export const tasksPastTheirDay = (today: string) => ({ targetDate: { lt: dateColumn(today) } }) satisfies Prisma.WorkItemWhereInput;
/** …with somebody at the client, who has not said that their part is done. With the project's portal off they can neither see it nor say so. */
export const tasksWithTheClient = {
  assigneeContactId: { not: null },
  contactCompletedAt: null,
  portalEnabled: true,
} satisfies Prisma.WorkItemWhereInput;
/** …and one the client says is done, still open here. */
export const tasksHandedBack = { assigneeContactId: { not: null }, contactCompletedAt: { not: null } } satisfies Prisma.WorkItemWhereInput;
/**
 * A file the client has been asked about and has not answered, while they can see it and
 * answer. One made private since keeps its question, and with the project's portal off they
 * see neither; then nothing waits for them (Home's card, `waiting-on-client.ts`, has the same
 * rule; on a file of no project the column is true). A new version takes the question back
 * (`addVersion`), so it is always about the file as it is.
 */
export const filesAskedAbout = {
  deletedAt: null,
  approvalStatus: "PENDING",
  visibility: "CLIENT_VISIBLE",
  portalEnabled: true,
} satisfies Prisma.DocumentWhereInput;

const CODES = [
  "work_item:view",
  "work_item:create",
  "document:view",
  "time:view_team",
  "budget:view",
  "project:manage_portal",
  "project_update:view",
  "project_update:create",
] as const;

export type GlanceFile = { readonly id: string; readonly name: string; readonly at: Date };

export type FilesWaiting = {
  /** The client has been asked to approve it, and has not answered. */
  readonly asked: NamedOrCounted<GlanceFile>;
  /** The client asked for changes, and no new version has been put on it since. */
  readonly sentBack: NamedOrCounted<GlanceFile>;
};

/**
 * The files somebody has to do something about, the one that has waited longest first;
 * `whose` says of what. `portalOpen`: the workspace's own; closed, nobody at a client signs
 * in, and nothing waits for them.
 */
export async function readFilesWaiting(
  tx: TenantDb,
  whose: Prisma.DocumentWhereInput,
  portalOpen: boolean,
): Promise<FilesWaiting> {
  const open: Prisma.DocumentWhereInput = { AND: [whose, filesAskedAbout] };
  const asked = portalOpen
    ? await readNamed(
        async (take): Promise<GlanceFile[]> => {
          const rows = await tx.document.findMany({
            where: open,
            orderBy: [{ approvalRequestedAt: "asc" }, { id: "asc" }],
            take,
            select: { id: true, name: true, approvalRequestedAt: true, createdAt: true },
          });
          return rows.map((d) => ({ id: d.id, name: d.name, at: d.approvalRequestedAt ?? d.createdAt }));
        },
        () => tx.document.count({ where: open }),
      )
    : namedUpTo<GlanceFile>([]);
  return { asked, sentBack: namedUpTo(await readFilesSentBack(tx, whose)) };
}

/**
 * The files the client wants changed, until there is a newer version than their answer is
 * about. The answer itself stays on the file, as what they said of the one they saw; the two
 * numbers are compared here, for a query's term cannot hold a column against another table's.
 */
export async function readFilesSentBack(
  tx: TenantDb,
  whose: Prisma.DocumentWhereInput,
): Promise<(GlanceFile & { readonly projectId: string | null })[]> {
  const rows = await tx.document.findMany({
    where: { AND: [whose, { deletedAt: null, approvalStatus: "CHANGES_REQUESTED" }] },
    orderBy: [{ approvalDecidedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      projectId: true,
      approvalVersionNumber: true,
      approvalDecidedAt: true,
      createdAt: true,
      versions: { orderBy: { versionNumber: "desc" }, take: 1, select: { versionNumber: true } },
    },
  });
  return rows
    .filter((d) => (d.versions[0]?.versionNumber ?? 0) <= (d.approvalVersionNumber ?? 0))
    .map((d) => ({ id: d.id, name: d.name, projectId: d.projectId, at: d.approvalDecidedAt ?? d.createdAt }));
}

export type HandedBack = {
  readonly number: number;
  readonly title: string;
  readonly by: string | null;
  readonly at: Date | null;
};

/**
 * What the client has given back is named up to ten, not three. No list marks those
 * tasks, so a line with their number alone would lead to a board where one cannot tell
 * which they are.
 */
const HANDED_BACK_NAMED = 10;

export type ProjectGlance = {
  /** The workspace has the client portal open. Closed, nobody at a client signs in, and nothing waits for them. */
  readonly portalOpen: boolean;
  readonly tasks: {
    readonly open: number;
    /** Of the open ones, those somebody is working on. */
    readonly doing: number;
    /** Finished, those put away since included. */
    readonly done: number;
    /** Open past their day. */
    readonly late: number;
    /** With somebody at the client, in a portal that is open, who has not said that their part is done. */
    readonly withClient: number;
    /** The client says their part is done, and it is still open here: the oldest first. */
    readonly handedBack: NamedOrCounted<HandedBack>;
    /** The reader may add one. */
    readonly mayAdd: boolean;
  } | null;
  readonly files: FilesWaiting | null;
  /** The logins its client has been asked for and has not sent: numbers, never a name. */
  readonly logins: OpenLoginAsks | null;
  /** Finished hours of the month `today` is in, the days ahead of it too: they can be filled in, and the Time tab counts them. */
  readonly monthSeconds: number | null;
  /** A percent alone, so no amount and no rate is needed or shown. `partial`: it is at least this much (slice 141). */
  readonly budget: { readonly percent: number; readonly partial: boolean } | null;
  /** How many people at the client can sign in to the portal. */
  readonly signIns: number | null;
  /** Null when the reader may not open the project's updates; else whether they may write one. */
  readonly updates: { readonly mayWrite: boolean } | null;
};

export async function readProjectGlance(
  ctx: { readonly tenantId: string; /** From requireTenantContext(), never from the form. */ readonly actor: MemberActor },
  projectId: string,
  /** The reader's day (`resolveTimeZone`), as the Tasks page counts what is overdue. */
  today: string,
): Promise<ProjectGlance> {
  const { tenantId } = ctx;
  return withTenant(tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    await requireAccess(tx, tenantId, ctx.actor, "project:view");
    await assertInScope(tx, ctx.actor, { projectId });
    const may = await accessibleCodes(tx, tenantId, ctx.actor, CODES);
    const portalOpen = await moduleOpenForMember(tx, tenantId, "portal");

    let tasks: ProjectGlance["tasks"] = null;
    if (may.has("work_item:view")) {
      const open = { ...openTasks(tenantId), projectId };
      const byCategory = await tx.workItem.groupBy({
        by: ["stateCategory"],
        where: { OR: [open, { tenantId, projectId, deletedAt: null, stateCategory: "DONE" }] },
        _count: { _all: true },
      });
      const of = (category: string) => byCategory.find((c) => c.stateCategory === category)?._count._all ?? 0;
      const late = await tx.workItem.count({ where: { ...open, ...tasksPastTheirDay(today) } });
      const withClient = portalOpen ? await tx.workItem.count({ where: { ...open, ...tasksWithTheClient } }) : 0;
      const handedBack = await readNamed(
        async (take): Promise<HandedBack[]> => {
          const rows = await tx.workItem.findMany({
            where: { ...open, ...tasksHandedBack },
            orderBy: [{ contactCompletedAt: "asc" }, { id: "asc" }],
            take,
            select: { number: true, title: true, contactCompletedAt: true, assigneeContact: { select: { name: true } } },
          });
          return rows.map((t) => ({ number: t.number, title: t.title, by: t.assigneeContact?.name ?? null, at: t.contactCompletedAt }));
        },
        () => tx.workItem.count({ where: { ...open, ...tasksHandedBack } }),
        HANDED_BACK_NAMED,
      );
      tasks = {
        open: OPEN.reduce((n, c) => n + of(c), 0),
        doing: of("IN_PROGRESS"),
        done: of("DONE"),
        late,
        withClient,
        handedBack,
        mayAdd: may.has("work_item:create"),
      };
    }

    const files = may.has("document:view") ? await readFilesWaiting(tx, { tenantId, projectId }, portalOpen) : null;
    const logins = await openLoginAsks(tx, ctx, { projectId });

    let monthSeconds: number | null = null;
    if (may.has("time:view_team")) {
      const { from, to } = monthContaining(today);
      const month = await tx.timeEntry.aggregate({
        where: {
          tenantId,
          projectId,
          deletedAt: null,
          stoppedAt: { not: null },
          localDate: { gte: dateColumn(from), lte: dateColumn(to) },
        },
        _sum: { durationSeconds: true },
      });
      monthSeconds = month._sum.durationSeconds ?? 0;
    }

    let budget: ProjectGlance["budget"] = null;
    if (may.has("budget:view")) {
      const found = (await activeBudgetBurns(tx, tenantId, [projectId], today, { money: false })).get(projectId);
      if (found) budget = { percent: found.burn.percent, partial: found.burn.otherCurrencySeconds > 0 };
    }

    let signIns: number | null = null;
    if (may.has("project:manage_portal")) {
      const project = await tx.project.findFirstOrThrow({ where: { tenantId, id: projectId }, select: { clientId: true } });
      signIns = await tx.contact.count({ where: { tenantId, clientId: project.clientId, portalStatus: "ACTIVE" } });
    }

    const updates = may.has("project_update:view") ? { mayWrite: may.has("project_update:create") } : null;
    return { portalOpen, tasks, files, logins, monthSeconds, budget, signIns, updates };
  });
}

/**
 * Whether the reader is told of everything that can wait here: only then may the page say
 * that nothing does. That nobody leads a project under way is told to whoever can choose
 * who does (`caps.edit`); to the others the page keeps quiet, and claims nothing.
 */
export const seesAllThatWaits = (
  project: {
    readonly status: string;
    readonly waitingRequests: number | null;
    readonly leadMemberId: string | null;
    readonly caps: { readonly edit: boolean };
  },
  glance: Pick<ProjectGlance, "tasks" | "files" | "logins" | "updates">,
): boolean =>
  glance.tasks !== null &&
  glance.files !== null &&
  glance.logins !== null &&
  glance.updates !== null &&
  project.waitingRequests !== null &&
  (!nobodyLeads(project) || project.caps.edit);

/** Planned or under way. A project that is over, or not begun again, owes nobody a launch, a milestone or somebody who leads it. */
const isRunning = (project: { readonly status: string }): boolean => project.status === "PLANNED" || project.status === "ACTIVE";

/** Such a project, and nobody is chosen to lead it. */
export const nobodyLeads = (project: { readonly status: string; readonly leadMemberId: string | null }): boolean =>
  isRunning(project) && project.leadMemberId === null;

/** What a milestone needs to be placed in time. */
type Milestone = { readonly name: string; readonly status: string; readonly dueAt: Date | null };

/**
 * The milestones as the first page says them: the next one, how many are reached
 * of those that still stand, and the ones past their day. Pure, off the rows the
 * project's own read already has, in the project's order.
 *
 * The NEXT one is the nearest day ahead, today's included, whatever its status:
 * the rule of the client's own page (`projects/portal.ts`), so that the two sides
 * never name two. Where the client's page then says nothing, the team is shown the
 * first one still open (it has no day, or its day has passed). One on hold is not
 * late: somebody has said that it waits.
 */
export function milestoneGlance<M extends Milestone>(
  milestones: readonly M[],
  today: string,
): { readonly next: M | null; readonly reached: number; readonly total: number; readonly late: readonly M[] } {
  const standing = milestones.filter((m) => m.status !== "CANCELLED");
  const open = standing.filter((m) => m.status !== "DONE");
  const day = (m: Milestone) => (m.dueAt ? isoDateOf(m.dueAt) : null);
  const ahead = open
    .filter((m) => (day(m) ?? "") >= today)
    // A stable sort: two on one day stay in the project's order.
    .sort((a, b) => day(a)!.localeCompare(day(b)!));
  return {
    next: ahead[0] ?? open[0] ?? null,
    reached: standing.length - open.length,
    total: standing.length,
    late: open.filter((m) => m.status !== "PAUSED" && day(m) !== null && day(m)! < today),
  };
}

/**
 * What a project that is planned or under way owes by its own plan on `today`: the launch
 * day, once it has passed, and the milestones past theirs. One rule for the project's page
 * and its client's. Pure.
 */
export function planGlance<M extends Milestone>(
  project: { readonly status: string; readonly launchDate: Date | null; readonly milestones: readonly M[] },
  today: string,
): { readonly launch: string | null; readonly milestones: readonly M[] } {
  if (!isRunning(project)) return { launch: null, milestones: [] };
  const launch = project.launchDate ? isoDateOf(project.launchDate) : null;
  return { launch: launch !== null && launch < today ? launch : null, milestones: milestoneGlance(project.milestones, today).late };
}

/** What a version needs for the question whom it waits for. */
type Version = {
  readonly status: string;
  readonly approvalStatus: string;
  readonly approvalDecidedAt: Date | null;
  readonly createdAt: Date;
};

/**
 * The versions somebody has to do something about: `asked`, which wait for the
 * client's answer, and `sentBack`, which the client wants changed. With the portal off,
 * the project's or the workspace's, the client sees no question, so none waits for them.
 * A version sent back is over once it is launched all the same, or a newer one has been
 * made.
 */
export function versionGlance<V extends Version>(
  versions: readonly V[],
  portalOn: boolean,
): { readonly asked: readonly V[]; readonly sentBack: readonly V[] } {
  const newerThan = (at: Date | null) => at !== null && versions.some((v) => v.createdAt.getTime() > at.getTime());
  return {
    asked: portalOn ? versions.filter((v) => v.approvalStatus === "PENDING") : [],
    sentBack: versions.filter(
      (v) => v.approvalStatus === "CHANGES_REQUESTED" && v.status === "DRAFT" && !newerThan(v.approvalDecidedAt),
    ),
  };
}
