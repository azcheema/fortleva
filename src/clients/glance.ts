import { assertInScope, scopeWhere } from "@/authz/authorize";
import { withTenant } from "@/db";
import { accessibleCodes, moduleOpenForMember, requireAccess } from "@/entitlements/resolver";
import type { Prisma } from "@/generated/prisma/client";
import { isoDateOf } from "@/lib/duration";
import { todayIn } from "@/lib/due-date";
import { readClientContracts, type ClientContracts } from "@/modules/contracts";
import { readClientInvoices, type ClientInvoices } from "@/modules/invoicing";
import { openLoginAsks, sealedAsksToAnswer, type OpenLoginAsks } from "@/modules/vault";
import { triageWaitingWhere } from "@/modules/work/triage-lane";
import { readUpdateSchedules } from "@/modules/work/update-reminders";
import { readPreferences } from "@/preferences/service";
import {
  filesAskedAbout,
  nobodyLeads,
  openTasks,
  planGlance,
  readFilesSentBack,
  readFilesWaiting,
  tasksHandedBack,
  tasksPastTheirDay,
  tasksWithTheClient,
  versionGlance,
  type FilesWaiting,
} from "@/projects/glance";

import { inScope, type ClientCtx } from "./service";

/**
 * HOW IT STANDS WITH A CLIENT, for the client's first page (slice 158): the money, the
 * agreements, and in each of the client's projects what waits and for whom. The page
 * was a form with eleven fields. READ-ONLY: every number here can be counted on the
 * page its line leads to, and by the same rule (`projects/glance.ts`, the invoice
 * list's own terms, the requests' `triageWaitingWhere`, the updates' own schedule).
 * WHAT A PROJECT'S PAGE SAYS IS WAITING IS SAID HERE TOO: a new kind there is a new kind
 * here, or this page says that nothing waits when the next one lists it.
 *
 * EACH PART IS BEHIND THE CODE THAT GATES ITS OWN SOURCE, on all four gates, and null
 * without it: the page then leaves the part out, and never says "none" to somebody who
 * may not know. What belongs to the CLIENT (its invoices, agreements, contracts and own
 * files) is for somebody whose client it is; a member who reaches it through a project
 * reads of that project alone, as on every other page of the client.
 *
 * AN ARCHIVED PROJECT'S REQUESTS ARE STILL COUNTED: archiving does not answer what the
 * client asked (`triageWaitingWhere`). So are the logins asked for on one, as the Logins
 * tab lists them. Nothing else of one waits for anybody.
 *
 * NOTHING WAITS ON A CLIENT WHO CANNOT OPEN IT (`portalOpen`): with the workspace's portal
 * closed there is no task, file, version or contract of theirs to say so of. An invoice is
 * in their mail and waits all the same.
 *
 * ONE member transaction, every read in SEQUENCE (AGENTS.md's `Promise.all` trap).
 */

const CODES = [
  "project:view",
  "project:edit",
  "project_update:view",
  "work_item:view",
  "work_item:triage",
  "document:view",
  "service:view",
  "contract:view",
  "invoice:view",
] as const;

/** The codes of everything that can wait. Without one of them the page never says that nothing does. (`project:edit` is asked for only where nobody leads a project.) */
const WAITING_CODES = CODES.filter((code) => code !== "service:view" && code !== "project:edit");

/** What waits in one of the client's projects. A project where nothing does is not in the list. */
export type ProjectWaiting = {
  readonly key: string;
  readonly name: string;
  /** Put away: the requests are all that is counted of it, and its first page has no card that lists them. */
  readonly archived: boolean;
  readonly team: {
    readonly late: number;
    /** Its launch day has passed. */
    readonly launch: boolean;
    /** Milestones past their day. */
    readonly milestones: number;
    readonly requests: number;
    readonly handedBack: number;
    /** The client wants them changed. */
    readonly files: number;
    readonly versions: number;
    /** By its schedule an update is due today, or late. `toClient`: only one that they can see will do (C70 (g)). */
    readonly update: { readonly late: boolean; readonly toClient: boolean } | null;
    /** Nobody leads it, said to whoever can choose somebody. */
    readonly lead: boolean;
  };
  readonly client: {
    readonly tasks: number;
    /** The client has been asked about them, and has not answered. */
    readonly files: number;
    readonly versions: number;
  };
};

/** The agreements in two facts: how many run, and which day comes next. */
export type AgreementGlance = {
  readonly any: boolean;
  readonly active: number;
  readonly next: { readonly name: string; readonly what: "renews" | "ends"; readonly on: string } | null;
};

export type ClientGlance = {
  /** The client portal is open in the workspace: without it nobody signs in, and nothing is said about who can. */
  readonly portalOpen: boolean;
  readonly projects: readonly ProjectWaiting[];
  /** The reader may see everything that can wait: with nothing here, nothing does. */
  readonly seesAll: boolean;
  /** The Activity page has a project of this client to tell the reader about. */
  readonly activity: boolean;
  /** The client's own files, that belong to no project. */
  readonly files: FilesWaiting | null;
  /** The logins the client has been asked for, their projects' among them. */
  readonly logins: OpenLoginAsks | null;
  /** They ask to open their sealed logins, and somebody can still answer: for those who may. */
  readonly sealedAsks: readonly { readonly id: string; readonly askedAt: Date }[] | null;
  readonly agreements: AgreementGlance | null;
  readonly contracts: ClientContracts | null;
  readonly invoices: ClientInvoices | null;
};

/**
 * The agreements as the first page says them, off their rows. One runs while it is
 * active and its last day has not passed. The day that comes next is the nearest one of
 * theirs from today on; a renewal after the agreement's own end never comes. Pure.
 */
export function agreementGlance(
  agreements: readonly { readonly name: string; readonly status: string; readonly renewsAt: Date | null; readonly endsAt: Date | null }[],
  today: string,
): AgreementGlance {
  const day = (at: Date | null) => (at === null ? null : isoDateOf(at));
  const running = agreements.filter((a) => a.status === "ACTIVE" && (day(a.endsAt) ?? today) >= today);
  const days = running.flatMap((a) => {
    const renews = day(a.renewsAt);
    const ends = day(a.endsAt);
    return [
      ...(renews !== null && renews >= today && (ends === null || renews <= ends) ? [{ name: a.name, what: "renews" as const, on: renews }] : []),
      ...(ends !== null ? [{ name: a.name, what: "ends" as const, on: ends }] : []),
    ];
  });
  // A stable sort: two on one day stay in the agreements' own order.
  days.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  return { any: agreements.length > 0, active: running.length, next: days[0] ?? null };
}

export async function readClientGlance(
  ctx: ClientCtx,
  clientId: string,
  /** The reader's day (`resolveTimeZone`), as the Tasks page counts what is overdue. */
  today: string,
  now: Date = new Date(),
): Promise<ClientGlance> {
  const { tenantId } = ctx;
  return withTenant(tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    await requireAccess(tx, tenantId, ctx.actor, "client:view");
    await assertInScope(tx, ctx.actor, { clientId, lifted: true });
    const direct = await inScope(tx, ctx.actor, clientId);
    const may = await accessibleCodes(tx, tenantId, ctx.actor, CODES);
    const portalOpen = await moduleOpenForMember(tx, tenantId, "portal");
    // The client's money and agreements go by the workspace's own day, as the invoice list does.
    const businessDay = todayIn((await readPreferences(tx, tenantId)).timezone, now);

    const reached = may.has("project:view")
      ? await tx.project.findMany({
          where: { AND: [await scopeWhere(tx, ctx.actor, { clientField: "clientId", projectField: "id" }), { tenantId, clientId }] },
          orderBy: [{ name: "asc" }, { key: "asc" }],
          select: {
            id: true,
            key: true,
            name: true,
            status: true,
            archivedAt: true,
            portalEnabled: true,
            launchDate: true,
            leadMemberId: true,
            updateCadence: true,
            updateWeekday: true,
            updateScheduleSince: true,
            milestones: { orderBy: { rank: "asc" }, select: { name: true, status: true, dueAt: true } },
            versions: { select: { status: true, approvalStatus: true, approvalDecidedAt: true, createdAt: true } },
          },
        })
      : [];
    const live = reached.filter((p) => p.archivedAt === null).map((p) => p.id);

    /** How many tasks of each project these terms find. */
    const perProject = async (where: Prisma.WorkItemWhereInput): Promise<ReadonlyMap<string, number>> => {
      const rows = await tx.workItem.groupBy({ by: ["projectId"], where, _count: { _all: true } });
      return new Map(rows.map((r) => [r.projectId, r._count._all]));
    };
    const none: ReadonlyMap<string, number> = new Map();
    const open = { ...openTasks(tenantId), projectId: { in: live } };
    const tasks = may.has("work_item:view") && live.length > 0;
    const late = tasks ? await perProject({ ...open, ...tasksPastTheirDay(today) }) : none;
    const withClient = tasks && portalOpen ? await perProject({ ...open, ...tasksWithTheClient }) : none;
    const handedBack = tasks ? await perProject({ ...open, ...tasksHandedBack }) : none;
    // Under an AND, never a spread: the rule has a term of its own for what is put off (`triage-lane.ts`).
    const requests =
      may.has("work_item:triage") && reached.length > 0
        ? await perProject({ AND: [triageWaitingWhere(tenantId, now), { projectId: { in: reached.map((p) => p.id) } }] })
        : none;
    const deliverables = may.has("document:view") && live.length > 0;
    const filesAsked = deliverables && portalOpen
      ? await tx.document.groupBy({
          by: ["projectId"],
          where: { AND: [{ tenantId, projectId: { in: live } }, filesAskedAbout] },
          _count: { _all: true },
        })
      : [];
    const filesSentBack = deliverables ? await readFilesSentBack(tx, { tenantId, projectId: { in: live } }) : [];
    const updates = await readUpdateSchedules(tx, tenantId, may.has("project_update:view") ? reached : [], now);

    const projects = reached
      .map((p): ProjectWaiting => {
        const archived = p.archivedAt !== null;
        const versions = versionGlance(archived ? [] : p.versions, p.portalEnabled && portalOpen);
        const plan = archived ? null : planGlance(p, today);
        const update = updates.get(p.id);
        return {
          key: p.key,
          name: p.name,
          archived,
          team: {
            late: late.get(p.id) ?? 0,
            launch: plan !== null && plan.launch !== null,
            milestones: plan?.milestones.length ?? 0,
            requests: requests.get(p.id) ?? 0,
            handedBack: handedBack.get(p.id) ?? 0,
            files: filesSentBack.filter((file) => file.projectId === p.id).length,
            versions: versions.sentBack.length,
            update: update && update.state !== "scheduled" ? { late: update.state === "late", toClient: p.portalEnabled } : null,
            lead: !archived && nobodyLeads(p) && may.has("project:edit"),
          },
          client: {
            tasks: withClient.get(p.id) ?? 0,
            files: filesAsked.find((a) => a.projectId === p.id)?._count._all ?? 0,
            versions: versions.asked.length,
          },
        };
      })
      // Every kind of the two, whatever it is counted in: none, "no" and null are nothing.
      .filter((p) => [...Object.values(p.team), ...Object.values(p.client)].some(Boolean));

    const files =
      direct && may.has("document:view") ? await readFilesWaiting(tx, { tenantId, clientId, projectId: null }, portalOpen) : null;
    const logins = await openLoginAsks(tx, ctx, { clientId });
    const sealedAsks = await sealedAsksToAnswer(tx, ctx, clientId);
    const agreements =
      direct && may.has("service:view")
        ? agreementGlance(
            await tx.service.findMany({
              where: { tenantId, clientId },
              orderBy: [{ name: "asc" }, { id: "asc" }],
              select: { name: true, status: true, renewsAt: true, endsAt: true },
            }),
            businessDay,
          )
        : null;
    const contracts = direct && may.has("contract:view") ? await readClientContracts(tx, tenantId, clientId, portalOpen) : null;
    const invoices = direct && may.has("invoice:view") ? await readClientInvoices(tx, tenantId, clientId, businessDay) : null;

    const seesAll =
      direct &&
      WAITING_CODES.every((code) => may.has(code)) &&
      logins !== null &&
      sealedAsks !== null &&
      (may.has("project:edit") || !reached.some((p) => p.archivedAt === null && nobodyLeads(p)));
    return { portalOpen, projects, seesAll, activity: tasks, files, logins, sealedAsks, agreements, contracts, invoices };
  });
}
