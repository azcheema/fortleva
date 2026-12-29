import { assertInScope, type MemberActor } from "@/authz/authorize";
import { withTenant } from "@/db";
import { accessibleCodes, requireAccess } from "@/entitlements/resolver";
import { dateColumn, isoDateOf } from "@/lib/duration";
import { activeBudgetBurns } from "@/modules/time/budgets";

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
 * `getProjectByKey`'s; `milestoneGlance` and `versionGlance` say what of it waits.
 *
 * ONE member transaction, every read in SEQUENCE (AGENTS.md's `Promise.all` trap).
 */

/** An open task, as the Tasks page counts one (`listAllTasks`): the number leads there. */
const OPEN = ["BACKLOG", "TODO", "IN_PROGRESS"] as const;

/** Named at most, of each kind of thing the client did or was asked; the rest is a count. */
export const GLANCE_NAMED = 5;

const CODES = [
  "work_item:view",
  "document:view",
  "time:view_team",
  "budget:view",
  "project:manage_portal",
  "project_update:view",
  "project_update:create",
] as const;

export type GlanceFile = { readonly id: string; readonly name: string; readonly at: Date };

export type ProjectGlance = {
  readonly tasks: {
    readonly open: number;
    /** Of the open ones, those somebody is working on. */
    readonly doing: number;
    /** Finished, those put away since included. */
    readonly done: number;
    /** Open past their day. */
    readonly late: number;
    /** With somebody at the client, who has not said that their part is done. */
    readonly withClient: number;
    /** The client says their part is done, and it is still open here: the oldest first. */
    readonly handedBack: readonly {
      readonly number: number;
      readonly title: string;
      readonly by: string | null;
      readonly at: Date | null;
    }[];
  } | null;
  readonly files: {
    /** The client has been asked to approve it, and has not answered. */
    readonly asked: readonly GlanceFile[];
    /** The client asked for changes, and no new version has been put on it since. */
    readonly sentBack: readonly GlanceFile[];
  } | null;
  /** Finished hours of the month `today` is in. */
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

    let tasks: ProjectGlance["tasks"] = null;
    if (may.has("work_item:view")) {
      const here = { tenantId, projectId, deletedAt: null } as const;
      const open = { ...here, archivedAt: null, stateCategory: { in: [...OPEN] } };
      const byCategory = await tx.workItem.groupBy({
        by: ["stateCategory"],
        where: { OR: [open, { ...here, stateCategory: "DONE" }] },
        _count: { _all: true },
      });
      const of = (category: string) => byCategory.find((c) => c.stateCategory === category)?._count._all ?? 0;
      const late = await tx.workItem.count({ where: { ...open, targetDate: { lt: dateColumn(today) } } });
      const withClient = await tx.workItem.count({
        where: { ...open, assigneeContactId: { not: null }, contactCompletedAt: null },
      });
      const handedBack = await tx.workItem.findMany({
        where: { ...open, assigneeContactId: { not: null }, contactCompletedAt: { not: null } },
        orderBy: [{ contactCompletedAt: "asc" }, { id: "asc" }],
        take: GLANCE_NAMED,
        select: { number: true, title: true, contactCompletedAt: true, assigneeContact: { select: { name: true } } },
      });
      tasks = {
        open: OPEN.reduce((n, c) => n + of(c), 0),
        doing: of("IN_PROGRESS"),
        done: of("DONE"),
        late,
        withClient,
        handedBack: handedBack.map((t) => ({
          number: t.number,
          title: t.title,
          by: t.assigneeContact?.name ?? null,
          at: t.contactCompletedAt,
        })),
      };
    }

    let files: ProjectGlance["files"] = null;
    if (may.has("document:view")) {
      // A new version on a file takes the question back, or the client's no with
      // it (`addVersion`): what stands here is about the file as it is.
      const about = async (approvalStatus: "PENDING" | "CHANGES_REQUESTED") => {
        const rows = await tx.document.findMany({
          where: { tenantId, projectId, deletedAt: null, approvalStatus },
          orderBy: [{ approvalRequestedAt: "asc" }, { id: "asc" }],
          take: GLANCE_NAMED,
          select: { id: true, name: true, approvalRequestedAt: true, approvalDecidedAt: true, createdAt: true },
        });
        return rows.map((d) => ({ id: d.id, name: d.name, at: d.approvalDecidedAt ?? d.approvalRequestedAt ?? d.createdAt }));
      };
      const asked = await about("PENDING");
      const sentBack = await about("CHANGES_REQUESTED");
      files = { asked, sentBack };
    }

    let monthSeconds: number | null = null;
    if (may.has("time:view_team")) {
      const month = await tx.timeEntry.aggregate({
        where: {
          tenantId,
          projectId,
          deletedAt: null,
          stoppedAt: { not: null },
          localDate: { gte: dateColumn(`${today.slice(0, 7)}-01`), lte: dateColumn(today) },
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
    return { tasks, files, monthSeconds, budget, signIns, updates };
  });
}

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

/** What a version needs for the question whom it waits for. */
type Version = {
  readonly status: string;
  readonly approvalStatus: string;
  readonly approvalDecidedAt: Date | null;
  readonly createdAt: Date;
};

/**
 * The versions somebody has to do something about: `asked`, which wait for the
 * client's answer, and `sentBack`, which the client wants changed. The second is
 * over once the version is launched all the same, or a newer one has been made.
 */
export function versionGlance<V extends Version>(versions: readonly V[]): { readonly asked: readonly V[]; readonly sentBack: readonly V[] } {
  const newerThan = (at: Date | null) => at !== null && versions.some((v) => v.createdAt.getTime() > at.getTime());
  return {
    asked: versions.filter((v) => v.approvalStatus === "PENDING"),
    sentBack: versions.filter(
      (v) => v.approvalStatus === "CHANGES_REQUESTED" && v.status === "DRAFT" && !newerThan(v.approvalDecidedAt),
    ),
  };
}
