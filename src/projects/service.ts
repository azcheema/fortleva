import { record } from "@/audit/record";
import {
  assertInScope,
  effectivePermissions,
  scopeWhere,
  type MemberActor,
} from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { clean } from "@/clients/service";
import { PORTAL_ENABLED_FANOUT_TARGETS, withTenant, type TenantDb } from "@/db";
import { accessibleCodes, requireAccess } from "@/entitlements/resolver";
import type {
  ApprovalStatus,
  HoursSharingMode,
  MilestoneStatus,
  ProjectHealth,
  ProjectStatus,
  ProjectVersionStatus,
  UpdateCadence,
  Visibility,
} from "@/generated/prisma/enums";
import { fail, isDeadlock, isLockTimeout, isUniqueViolation } from "@/lib/domain-error";
import { newId } from "@/lib/ids";
import { freeKey, KEY_MAX, keyFromName } from "@/lib/project-key";
import {
  isRoundingMode,
  isRoundingStep,
  ROUNDING_MINIMUM_MAX,
  roundingRuleOf,
  type RoundingRule,
} from "@/modules/invoicing/hours-lines";
import { guarded as guardLayoutKey } from "@/modules/work/db-errors";
import { readUpdateSchedule } from "@/modules/work/update-reminders";
import { isUpdateWeekday, type UpdateScheduleStatus } from "@/modules/work/update-schedule";
import { triageWaitingWhere } from "@/modules/work/triage-lane";
import { latestPublishedHealth } from "@/modules/work/updates";
import { originOf } from "@/modules/reports/speed-shapes";
import { retryOnContention, retryOnDeadlock } from "@/lib/retry";
import { beginPortalSwitch, reconcilePortalStamps } from "@/projects/portal-gate";
import type { PortalSection, PortalSections } from "@/projects/portal-sections";
import { relabelTasks } from "@/search/rebuild";

/**
 * Projects (DATA_MODEL.md §6.5, PLAN.md Phase 2). Every list composes
 * scopeWhere({clientId, projectId}); every mutation runs the recipe
 * withTenant → requireAccess → assertInScope → mutate → record.
 * INTERNAL-ONLY fields (repoUrl, hostingNotes, internalNotes,
 * leadMemberId) are returned to members only — the forbidden-columns
 * grep (src/authz/portal-projections.test.ts) keeps them out of every
 * portal projection. Project.portalEnabled is the ONLY portal switch
 * the app writes; children's portal_enabled is trigger-derived.
 */

export type ProjectCtx = {
  readonly tenantId: string;
  /** From requireTenantContext() — never from form params. */
  readonly actor: MemberActor;
};

const principalOf = (ctx: ProjectCtx) =>
  ({ type: "member", id: ctx.actor.memberId }) as const;

export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{0,7}$/;

/** Uppercase + trim; throws KEY_INVALID unless it matches the schema CHECK. */
export const normalizeProjectKey = (raw: string): string => {
  const key = raw.trim().toUpperCase();
  if (!PROJECT_KEY_RE.test(key)) fail("KEY_INVALID", raw);
  return key;
};

/** The Project table's own project column is "id" (its children use "projectId"). */
const PROJECT_SCOPE = { clientField: "clientId", projectField: "id" } as const;

// ── Reads ────────────────────────────────────────────────────────────

export type ProjectListRow = {
  id: string;
  key: string;
  name: string;
  status: ProjectStatus;
  clientId: string;
  clientName: string;
  leadMemberId: string | null;
  leadName: string | null;
  milestoneTotal: number;
  milestoneDone: number;
  portalEnabled: boolean;
  /** What it is billed in; null: the workspace's currency (the rate form starts on it). */
  billingCurrency: string | null;
  updatedAt: Date;
};

export type ProjectGroup = {
  clientId: string;
  clientName: string;
  projects: ProjectListRow[];
};

/** project:view; scoped; grouped by client (UI.md §3.1). */
export async function listProjects(
  ctx: ProjectCtx,
  opts: { includeArchived?: boolean } = {},
): Promise<ProjectGroup[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:view");
    const scope = await scopeWhere(tx, ctx.actor, PROJECT_SCOPE);
    const rows = await tx.project.findMany({
      where: { ...scope, ...(opts.includeArchived ? {} : { status: { not: "ARCHIVED" } }) },
      orderBy: [{ client: { name: "asc" } }, { name: "asc" }],
      select: {
        id: true,
        key: true,
        name: true,
        status: true,
        clientId: true,
        leadMemberId: true,
        portalEnabled: true,
        billingCurrency: true,
        updatedAt: true,
        client: { select: { name: true } },
        milestones: { select: { status: true } },
      },
    });
    const leadIds = [...new Set(rows.map((r) => r.leadMemberId).filter((x): x is string => !!x))];
    const leads = leadIds.length
      ? await tx.member.findMany({
          where: { id: { in: leadIds } },
          select: { id: true, user: { select: { name: true } } },
        })
      : [];
    const leadName = new Map(leads.map((m) => [m.id, m.user.name]));
    const groups = new Map<string, ProjectGroup>();
    for (const r of rows) {
      const g = groups.get(r.clientId) ?? {
        clientId: r.clientId,
        clientName: r.client.name,
        projects: [],
      };
      g.projects.push({
        id: r.id,
        key: r.key,
        name: r.name,
        status: r.status,
        clientId: r.clientId,
        clientName: r.client.name,
        leadMemberId: r.leadMemberId,
        leadName: r.leadMemberId ? (leadName.get(r.leadMemberId) ?? null) : null,
        milestoneTotal: r.milestones.filter((m) => m.status !== "CANCELLED").length,
        milestoneDone: r.milestones.filter((m) => m.status === "DONE").length,
        portalEnabled: r.portalEnabled,
        billingCurrency: r.billingCurrency,
        updatedAt: r.updatedAt,
      });
      groups.set(r.clientId, g);
    }
    return [...groups.values()];
  });
}

export type MilestoneRow = {
  id: string;
  name: string;
  description: string | null;
  status: MilestoneStatus;
  dueAt: Date | null;
  completedAt: Date | null;
  visibility: Visibility;
  /** Ordering key — for neighbour arithmetic on the server only; never rendered (UI.md rule 4). */
  rank: string;
};

export type VersionRow = {
  id: string;
  version: string;
  title: string | null;
  releaseNotes: string | null;
  status: ProjectVersionStatus;
  shippedAt: Date | null;
  createdAt: Date;
  /** Sign-off (Phase 3): where the ask stands, and the client's answer when there is one. */
  approvalStatus: ApprovalStatus;
  approvalRequestedAt: Date | null;
  approvalDecidedAt: Date | null;
  /** The contact who decided, by NAME — resolved on the member plane, where a contact's name is readable. */
  approvalByName: string | null;
  approvalNote: string | null;
  /** The page the client was given to look at, while they are being asked and after they answered (slice 152). */
  approvalUrl: string | null;
};

export type ProjectDetail = {
  id: string;
  key: string;
  name: string;
  type: string | null;
  scopeSummary: string | null;
  status: ProjectStatus;
  startDate: Date | null;
  launchDate: Date | null;
  productionUrl: string | null;
  stagingUrl: string | null;
  // INTERNAL-ONLY (member plane only; the portal projection never selects these)
  repoUrl: string | null;
  hostingNotes: string | null;
  internalNotes: string | null;
  leadMemberId: string | null;
  leadName: string | null;
  portalEnabled: boolean;
  hoursSharingMode: HoursSharingMode;
  /** Which parts of the project the client's portal draws (C47) — layout, not a gate. */
  portalSections: PortalSections;
  /** Phase 6 slice 118 (C94 (a)): the website speed charts shown to the client — a GATE (the rows' visibility derives from it). */
  portalShowSpeed: boolean;
  billingCurrency: string | null;
  defaultBillable: boolean;
  /** Phase 4 slice 110 (C75 (b)): how its hours are rounded on invoices, entry by entry — null = off. INTERNAL-ONLY. */
  invoiceRounding: RoundingRule | null;
  updateCadence: UpdateCadence;
  /** Phase 5 slice 102: the day an update is due, ISO 1 = Monday … 5 = Friday. */
  updateWeekday: number;
  /**
   * Where the update schedule stands (slice 102, C70): the next due day and
   * whether it is ahead, today or past — null with no cadence, for a project
   * that is not ACTIVE, or for a reader without `project_update:view` on all
   * four gates (the Updates tab's own code: with Work off there are no
   * updates to be late with). Staff only; never on a portal projection.
   */
  updateSchedule: UpdateScheduleStatus | null;
  /**
   * Slice 105 (C73 (c)): the progress-update LAYOUT this project picked (null =
   * the workspace's default), and the workspace's layouts to pick from — names
   * only, read here under `project:view` so whoever may change the project can
   * see the choice (the design review's M2: the layouts' own page is
   * `settings:view`, which an Employee does not hold).
   */
  updateTemplateId: string | null;
  updateLayouts: {
    readonly choices: readonly { readonly id: string; readonly name: string }[];
    /** The workspace's default layout's name, or null for Fortleva standard. */
    readonly defaultName: string | null;
  };
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * The health of the newest PUBLISHED progress update, whatever its
   * visibility, or null before the first one — the header chip (Phase
   * 3, DATA_MODEL §6.16). Human-chosen on the post, never computed here.
   */
  health: ProjectHealth | null;
  /** The day of that update, beside its health on the Overview (slice 156). */
  latestUpdateAt: Date | null;
  /**
   * The client's requests nobody has answered (slice 156): the number on the
   * tasks pages' switch and a line of the Overview. Counted by the lane's own
   * rule, and null for a reader without `work_item:triage`.
   */
  waitingRequests: number | null;
  client: { id: string; name: string };
  milestones: MilestoneRow[];
  versions: VersionRow[];
  assignments: { memberId: string; name: string; email: string; createdAt: Date }[];
  caps: {
    edit: boolean;
    delete: boolean;
    /** `rate:manage_bill` — the project's rounding on invoices (slice 110, C80 (h)). */
    manageRounding: boolean;
    manageVersions: boolean;
    manageAssignments: boolean;
    /** project:manage_portal — the Client portal tab and everything on it. */
    managePortal: boolean;
    viewDocuments: boolean;
    uploadDocuments: boolean;
    /** `document:edit` — asking the client to sign a deliverable off rides on it (Phase 3). */
    editDocuments: boolean;
    deleteDocuments: boolean;
    changeDocumentVisibility: boolean;
    /**
     * `credential:view` on all four gates — whether there is a Logins tab
     * at all (Phase 3V slice 86). What the tab then shows is the vault
     * module's own answer, behind its door (C52).
     */
    viewCredentials: boolean;
    /** `report:view` on all four gates — the Overview's Website speed card (Phase 6 slice 118). */
    viewSpeed: boolean;
    /** Slice 124: "Save as template" — `project_template:manage` on all four gates. */
    saveTemplate: boolean;
    /** `workflow:manage` — this project's stages have a line on its Settings page (slice 156); their page has the gate. */
    manageStages: boolean;
  };
};

/**
 * The project's MODULE caps, answered on all four gates in one read: the
 * five `documentation` codes, the `vault`'s view, the Updates tab's
 * (`work`; slice 102 — whether the update schedule's state is read) and
 * whether the client's waiting requests are counted — none of them ✦,
 * which is what lets `accessibleCodes` answer them.
 */
const PROJECT_MODULE_CODES = [
  "document:view",
  "document:upload",
  "document:edit",
  "document:delete",
  "document:change_visibility",
  "credential:view",
  // Slice 102: whether the update schedule's state is read at all.
  "project_update:view",
  // Slice 156: how many requests wait for an answer — a number that closes with
  // the work module, as the page it leads to does.
  "work_item:triage",
  // Slice 110 (C80 (h)): the project's rounding on invoices — a `time`-module
  // code, so the control closes with time tracking switched off.
  "rate:manage_bill",
  // Slice 118: the Website speed card — a `reports`-module code, so the card
  // closes with the reports module switched off.
  "report:view",
  // Slice 124: the Template card on the project's Settings page — a `work`-module
  // code, so the card closes with the work module switched off.
  "project_template:manage",
  // …and the way to its stages, on the same page and by the same module.
  "workflow:manage",
] as const;

/** project:view; assertInScope({projectId}) ⇒ NOT_FOUND outside scope. */
export async function getProjectByKey(ctx: ProjectCtx, key: string): Promise<ProjectDetail> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:view");
    const head = await tx.project.findFirst({
      where: { key: key.toUpperCase() },
      select: { id: true },
    });
    if (!head) deny("NOT_FOUND");
    await assertInScope(tx, ctx.actor, { projectId: head!.id });
    const held = await effectivePermissions(tx, ctx.actor.memberId);
    // THE MODULE CAPS ANSWER ALL FOUR GATES (slice 78, 2026-09-29; the
    // vault's view joined in slice 86): the five document codes are
    // `documentation`-module codes, and on the permission alone a tenant
    // with documentation switched off got a Files tab — and every task
    // page, and a board or backlog with a task open, called
    // `listDocuments` and fell into the error page on its refusal; the
    // Logins tab closes with the `vault` module the same way. In
    // sequence, never a `Promise.all` leg. The other caps stay on `held`
    // on purpose: they are the project's own codes, of no module that can be
    // switched off, and `managePortal` is only the layout's short-circuit
    // before its own `hasAccess`.
    const modules = await accessibleCodes(tx, ctx.tenantId, ctx.actor, PROJECT_MODULE_CODES);
    const p = await tx.project.findFirstOrThrow({
      where: { id: head!.id },
      include: {
        client: { select: { id: true, name: true } },
        milestones: { orderBy: { rank: "asc" } },
        versions: { orderBy: [{ shippedAt: "desc" }, { createdAt: "desc" }] },
        memberProjects: {
          orderBy: { createdAt: "asc" },
          include: { member: { select: { user: { select: { name: true, email: true } } } } },
        },
      },
    });
    // In sequence after the row (AGENTS.md's `Promise.all` trap): the
    // newest published post's health, through the one helper that
    // knows which post that is.
    const latestUpdate = await latestPublishedHealth(tx, ctx.tenantId, head!.id);
    // …and where its update schedule stands (slice 102), from the rule the
    // reminder job sends by — only for a reader the Updates tab would admit.
    const updateSchedule = modules.has("project_update:view") ? await readUpdateSchedule(tx, ctx.tenantId, p) : null;
    // …and the requests that wait for an answer, only for who gives one.
    const waitingRequests = modules.has("work_item:triage")
      ? await tx.workItem.count({ where: { AND: [triageWaitingWhere(ctx.tenantId, new Date()), { projectId: head!.id }] } })
      : null;
    // …and the names of the contacts who signed a version off (Phase 3):
    // `approvalByContactId` is attribution with no FK, so a name is a
    // second, sequential read — one statement for every decided version.
    const deciderIds = [...new Set(p.versions.map((v) => v.approvalByContactId).filter((v): v is string => v !== null))];
    const deciders = deciderIds.length
      ? await tx.contact.findMany({ where: { id: { in: deciderIds } }, select: { id: true, name: true } })
      : [];
    const deciderName = new Map(deciders.map((c) => [c.id, c.name]));
    const lead = p.leadMemberId
      ? await tx.member.findFirst({
          where: { id: p.leadMemberId },
          select: { user: { select: { name: true } } },
        })
      : null;
    // The layouts to pick from (slice 105) — a handful of names, in sequence.
    const layouts = await tx.projectUpdateTemplate.findMany({
      select: { id: true, name: true, isDefault: true },
      orderBy: { name: "asc" },
    });
    return {
      id: p.id,
      key: p.key,
      name: p.name,
      type: p.type,
      scopeSummary: p.scopeSummary,
      status: p.status,
      startDate: p.startDate,
      launchDate: p.launchDate,
      productionUrl: p.productionUrl,
      stagingUrl: p.stagingUrl,
      repoUrl: p.repoUrl,
      hostingNotes: p.hostingNotes,
      internalNotes: p.internalNotes,
      leadMemberId: p.leadMemberId,
      leadName: lead?.user.name ?? null,
      portalEnabled: p.portalEnabled,
      hoursSharingMode: p.hoursSharingMode,
      portalSections: {
        tasks: p.portalShowTasks,
        updates: p.portalShowUpdates,
        milestones: p.portalShowMilestones,
        files: p.portalShowFiles,
      },
      portalShowSpeed: p.portalShowSpeed,
      billingCurrency: p.billingCurrency,
      defaultBillable: p.defaultBillable,
      invoiceRounding: roundingRuleOf(p),
      updateCadence: p.updateCadence,
      updateWeekday: p.updateWeekday,
      updateSchedule,
      updateTemplateId: p.updateTemplateId,
      updateLayouts: {
        choices: layouts.map((l) => ({ id: l.id, name: l.name })),
        defaultName: layouts.find((l) => l.isDefault)?.name ?? null,
      },
      archivedAt: p.archivedAt,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      health: latestUpdate?.health ?? null,
      // The health is everybody's who opens the project (the header's chip). WHEN it was
      // said is the Updates tab's: a private post has a day too.
      latestUpdateAt: modules.has("project_update:view") ? (latestUpdate?.publishedAt ?? null) : null,
      waitingRequests,
      client: p.client,
      milestones: p.milestones.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        status: m.status,
        dueAt: m.dueAt,
        completedAt: m.completedAt,
        visibility: m.visibility,
        rank: m.rank,
      })),
      versions: p.versions.map((v) => ({
        id: v.id,
        version: v.version,
        title: v.title,
        releaseNotes: v.releaseNotes,
        status: v.status,
        shippedAt: v.shippedAt,
        createdAt: v.createdAt,
        approvalStatus: v.approvalStatus,
        approvalRequestedAt: v.approvalRequestedAt,
        approvalDecidedAt: v.approvalDecidedAt,
        approvalByName: v.approvalByContactId ? (deciderName.get(v.approvalByContactId) ?? null) : null,
        approvalNote: v.approvalNote,
        approvalUrl: v.approvalUrl,
      })),
      assignments: p.memberProjects.map((mp) => ({
        memberId: mp.memberId,
        name: mp.member.user.name,
        email: mp.member.user.email,
        createdAt: mp.createdAt,
      })),
      caps: {
        edit: held.has("project:edit"),
        delete: held.has("project:delete"),
        manageRounding: modules.has("rate:manage_bill"),
        manageVersions: held.has("project:manage_versions"),
        manageAssignments: held.has("project:manage_assignments"),
        managePortal: held.has("project:manage_portal"),
        viewDocuments: modules.has("document:view"),
        uploadDocuments: modules.has("document:upload"),
        // Asking the client to sign a deliverable off is `document:edit`'s
        // (Phase 3): the same code that uploads a new version of it.
        editDocuments: modules.has("document:edit"),
        deleteDocuments: modules.has("document:delete"),
        changeDocumentVisibility: modules.has("document:change_visibility"),
        // Slice 86: the project's Vault tab, off the same read — so the tab
        // closes with the vault module as Files does with documentation.
        viewCredentials: modules.has("credential:view"),
        viewSpeed: modules.has("report:view"),
        saveTemplate: modules.has("project_template:manage"),
        manageStages: modules.has("workflow:manage"),
      },
    };
  });
}

/** Loads a project row and asserts scope — the head of every mutation below. */
async function loadInScope(tx: TenantDb, actor: MemberActor, projectId: string) {
  const p = await tx.project.findFirst({ where: { id: projectId } });
  if (!p) deny("NOT_FOUND");
  await assertInScope(tx, actor, { projectId });
  return p!;
}

// ── Mutations ────────────────────────────────────────────────────────

export type ProjectCreateInput = {
  clientId: string;
  /** Left out, it is made from the name: ACME, or ACME2 where another project has that (slice 158). */
  key?: string | null;
  name: string;
  type?: string | null;
  scopeSummary?: string | null;
  status?: ProjectStatus;
  /** A day at UTC midnight (a date column's shape) — slice 124 sets it from a template's "Start date". */
  startDate?: Date | null;
};

/**
 * project:create — the clients a member may make a project for: the active
 * ones DIRECTLY in their scope, `insertProject`'s own rule. The clients' page
 * lists more, those they see only through a project (`listClients`): such a
 * one could be chosen in the form, and was refused (slice 150).
 */
export async function listProjectClients(ctx: ProjectCtx): Promise<{ id: string; name: string }[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:create");
    const scope = await scopeWhere(tx, ctx.actor, { clientField: "id" });
    return tx.client.findMany({
      where: { AND: [{ tenantId: ctx.tenantId, status: "ACTIVE" }, scope] },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  });
}

/**
 * project:create; the client must be DIRECTLY in scope (a project-only
 * member does not spawn siblings). Whoever makes it LEADS it (slice 142,
 * C117), so a new project has a name on it and what its client does reaches
 * them from the first day; the lead is changed on the Overview. Assignments
 * stay explicit: leading puts nobody on the project's team. Key is uppercased
 * and validated here; the DB CHECK + unique are the backstop.
 */
export async function createProject(
  ctx: ProjectCtx,
  input: ProjectCreateInput,
): Promise<{ id: string; key: string }> {
  return withTenant(ctx.tenantId, principalOf(ctx), (tx) => insertProject(tx, ctx, input));
}

/**
 * `createProject`'s whole body, inside the CALLER's transaction — the
 * gates, the row and its audit. Exported for the one caller that must make
 * more in the same transaction: a project from a template (slice 124,
 * `modules/work/templates`), whose tasks and milestones commit with the
 * project or not at all. The work module calls core, never the reverse
 * (ARC-16's direction).
 *
 * A key somebody typed is a key they meant: taken, it is refused. One that is
 * made here is the first that is free. Either way, a key the unique index
 * refuses (two in one moment) aborts the caller's transaction: it is mapped
 * to KEY_TAKEN, never retried here.
 */
export async function insertProject(
  tx: TenantDb,
  ctx: ProjectCtx,
  input: ProjectCreateInput,
): Promise<{ id: string; key: string }> {
  const name = clean(input.name);
  if (!name) fail("NAME_REQUIRED");
  const typed = clean(input.key);
  const wanted = typed ? normalizeProjectKey(typed) : keyFromName(name!);
  const id = newId();
  await requireAccess(tx, ctx.tenantId, ctx.actor, "project:create");
  await assertInScope(tx, ctx.actor, { clientId: input.clientId });
  const client = await tx.client.findFirst({
    where: { id: input.clientId },
    select: { status: true },
  });
  if (!client) deny("NOT_FOUND");
  if (client!.status === "ARCHIVED") fail("ARCHIVED");
  // Everything that begins as the wanted one does, as far as a number at its end could shorten it.
  const near = await tx.project.findMany({ where: { key: { startsWith: wanted.slice(0, KEY_MAX - 3) } }, select: { key: true } });
  const taken = new Set(near.map((p) => p.key));
  if (typed && taken.has(wanted)) fail("KEY_TAKEN", wanted);
  const key = freeKey(wanted, taken);
  try {
    await tx.project.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        clientId: input.clientId,
        key,
        name: name!,
        type: clean(input.type),
        scopeSummary: clean(input.scopeSummary),
        status: input.status ?? "PLANNED",
        startDate: input.startDate ?? null,
        leadMemberId: ctx.actor.memberId,
      },
      select: { id: true },
    });
  } catch (e) {
    if (isUniqueViolation(e)) fail("KEY_TAKEN", key);
    throw e;
  }
  await record(tx, {
    action: "project.created",
    targetType: "Project",
    targetId: id,
    metadata: { key, name, clientId: input.clientId },
  });
  return { id, key };
}

export const PROJECT_FIELDS = [
  "name",
  "type",
  "scopeSummary",
  "startDate",
  "launchDate",
  "productionUrl",
  "stagingUrl",
  "repoUrl",
  "hostingNotes",
  "internalNotes",
  "leadMemberId",
  "billingCurrency",
  "defaultBillable",
  "updateCadence",
  "updateWeekday",
  "updateTemplateId",
] as const;
export type ProjectField = (typeof PROJECT_FIELDS)[number];

/** INTERNAL-ONLY project fields — never in a portal projection, never in audit metadata values. */
export const PROJECT_INTERNAL_FIELDS: readonly ProjectField[] = [
  "repoUrl",
  "hostingNotes",
  "internalNotes",
  "leadMemberId",
  "updateCadence",
  "updateWeekday",
  "updateTemplateId",
];

export type ProjectPatch = Partial<{
  name: string;
  type: string | null;
  scopeSummary: string | null;
  startDate: Date | null;
  launchDate: Date | null;
  productionUrl: string | null;
  stagingUrl: string | null;
  repoUrl: string | null;
  hostingNotes: string | null;
  internalNotes: string | null;
  leadMemberId: string | null;
  billingCurrency: string | null;
  defaultBillable: boolean;
  updateCadence: UpdateCadence;
  /** Phase 5 slice 102 (C70 (b)): the day an update is due, ISO 1 = Monday … 5 = Friday. */
  updateWeekday: number;
  /** Phase 5 slice 105 (C73 (c)): the layout new updates start from; null = the workspace's default. */
  updateTemplateId: string | null;
}>;

const sameDate = (a: Date | null, b: Date | null): boolean =>
  (a === null && b === null) || (!!a && !!b && a.getTime() === b.getTime());

/** project:edit — fields incl. the INTERNAL-only ones; only changed names go to the audit row. */
export async function updateProject(
  ctx: ProjectCtx,
  projectId: string,
  patch: ProjectPatch,
): Promise<{ changed: ProjectField[] }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:edit");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.status === "ARCHIVED") fail("ARCHIVED");
    const data: Record<string, unknown> = {};
    const changed: ProjectField[] = [];
    for (const f of PROJECT_FIELDS) {
      if (!(f in patch)) continue;
      let next: unknown;
      switch (f) {
        case "name":
          next = clean(patch.name);
          if (!next) fail("NAME_REQUIRED");
          break;
        case "startDate":
        case "launchDate": {
          const v = patch[f] ?? null;
          if (!sameDate(v, p[f])) {
            data[f] = v;
            changed.push(f);
          }
          continue;
        }
        case "defaultBillable":
          next = patch.defaultBillable === true;
          break;
        case "updateCadence":
          next = patch.updateCadence ?? "NONE";
          break;
        case "updateWeekday":
          // Monday to Friday only (C70 (b)); the column's CHECK says the same.
          if (!isUpdateWeekday(patch.updateWeekday)) fail("INVALID_INPUT", "update weekday");
          next = patch.updateWeekday;
          break;
        case "billingCurrency":
          next = clean(patch.billingCurrency)?.toUpperCase() ?? null;
          if (next !== null && !/^[A-Z]{3}$/.test(next as string)) fail("INVALID_INPUT", "currency");
          break;
        case "updateTemplateId": {
          // A layout of THIS workspace (the composite key says so too, and a
          // layout deleted meanwhile is the key's refusal, mapped below).
          next = clean(patch.updateTemplateId);
          if (next) {
            const layout = await tx.projectUpdateTemplate.findFirst({ where: { id: next as string }, select: { id: true } });
            if (!layout) fail("INVALID_INPUT", "update layout");
          }
          break;
        }
        case "leadMemberId": {
          next = clean(patch.leadMemberId);
          if (next) {
            const m = await tx.member.findFirst({
              where: { id: next as string, status: "ACTIVE" },
              select: { id: true },
            });
            if (!m) fail("INVALID_INPUT", "lead member");
          }
          break;
        }
        default:
          next = clean(patch[f]);
      }
      if (next !== p[f]) {
        data[f] = next;
        changed.push(f);
      }
    }
    if (changed.length === 0) return { changed };
    // A layout deleted between the check above and this write is the
    // project's RESTRICT key refusing it — LAYOUT_BUSY, a sentence (slice 105).
    await guardLayoutKey(() => tx.project.update({ where: { id: projectId }, data, select: { id: true } }));
    // Slice 118: a Production URL moved to ANOTHER SITE is a site never asked
    // about — the check row of the old one goes, so the weekly fetch asks on
    // its next run rather than six days on (the rows' visibility the database
    // re-derives itself, `project_speed_sharing_fanout`). A URL edited within
    // the same site (a page, a slash) changes nothing Google would be asked.
    if (changed.includes("productionUrl") && originOf(patch.productionUrl ?? null) !== originOf(p.productionUrl)) {
      await tx.websiteSpeedCheck.deleteMany({ where: { projectId } });
    }
    await record(tx, {
      action: "project.updated",
      targetType: "Project",
      targetId: projectId,
      metadata: { fields: changed },
    });
    return { changed };
  });
}

/** A rule as the audit row says it: "15:UP:30" (step, direction, minimum), or null for off. */
const ruleText = (step: number | null, mode: string | null, minimum: number | null): string | null =>
  step === null ? null : `${step}:${mode ?? ""}:${minimum ?? 0}`;

/**
 * `rate:manage_bill` — HOW THE PROJECT'S HOURS ARE ROUNDED ON INVOICES
 * (Phase 4 slice 110; C75 (b), C80 (c)): a step of 1/6/10/15/30/60 minutes, a
 * direction, an optional minimum (1–480) — or off. What clients pay, like an
 * hourly rate, so it is changed only by those who set rates: owners and
 * admins (founder decision C80 (h); the security review's medium —
 * `project:edit` reaches employees, and an admin holds no `project:edit`, so
 * it is its own verb, never a field of `updateProject`). The CHECK
 * `project_invoice_rounding` holds the shape. Audited with the rule it was and
 * the rule it became. Returns whether it changed.
 */
export async function setProjectRounding(ctx: ProjectCtx, projectId: string, rule: RoundingRule | null): Promise<boolean> {
  if (
    rule !== null &&
    (!isRoundingStep(rule.stepMinutes) ||
      !isRoundingMode(rule.mode) ||
      (rule.minimumMinutes !== null &&
        (!Number.isInteger(rule.minimumMinutes) || rule.minimumMinutes < 1 || rule.minimumMinutes > ROUNDING_MINIMUM_MAX)))
  ) {
    return fail("INVALID_INPUT", "rounding");
  }
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "rate:manage_bill");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.status === "ARCHIVED") fail("ARCHIVED");
    const next = {
      invoiceRoundingStep: rule?.stepMinutes ?? null,
      invoiceRoundingMode: rule?.mode ?? null,
      invoiceRoundingMinimum: rule?.minimumMinutes ?? null,
    };
    if (
      next.invoiceRoundingStep === p.invoiceRoundingStep &&
      next.invoiceRoundingMode === p.invoiceRoundingMode &&
      next.invoiceRoundingMinimum === p.invoiceRoundingMinimum
    ) {
      return false;
    }
    await tx.project.update({ where: { id: projectId }, data: next, select: { id: true } });
    await record(tx, {
      action: "project.updated",
      targetType: "Project",
      targetId: projectId,
      metadata: {
        fields: ["invoiceRounding"],
        invoiceRounding: {
          from: ruleText(p.invoiceRoundingStep, p.invoiceRoundingMode, p.invoiceRoundingMinimum),
          to: ruleText(next.invoiceRoundingStep, next.invoiceRoundingMode, next.invoiceRoundingMinimum),
        },
      },
    });
    return true;
  });
}

/** project:edit — PLANNED/ACTIVE/PAUSED/COMPLETED/CANCELLED; ARCHIVED goes through archiveProject. */
export async function changeProjectStatus(
  ctx: ProjectCtx,
  projectId: string,
  status: Exclude<ProjectStatus, "ARCHIVED">,
): Promise<{ changed: boolean }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:edit");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.status === "ARCHIVED") fail("ARCHIVED");
    if (p.status === status) return { changed: false };
    await tx.project.update({ where: { id: projectId }, data: { status } });
    await record(tx, {
      action: "project.status_changed",
      targetType: "Project",
      targetId: projectId,
      metadata: { from: p.status, to: status },
    });
    return { changed: true };
  });
}

/** project:delete — archive; children stay, portal switch untouched. */
export async function archiveProject(ctx: ProjectCtx, projectId: string): Promise<void> {
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:delete");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.status === "ARCHIVED") return;
    await tx.project.update({
      where: { id: projectId },
      data: { status: "ARCHIVED", archivedAt: new Date() },
    });
    await record(tx, {
      action: "project.archived",
      targetType: "Project",
      targetId: projectId,
      metadata: { from: p.status },
    });
  });
}

/** project:delete — restore to PAUSED (explicit; the team picks the real status). */
export async function unarchiveProject(ctx: ProjectCtx, projectId: string): Promise<void> {
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:delete");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.status !== "ARCHIVED") return;
    await tx.project.update({
      where: { id: projectId },
      data: { status: "PAUSED", archivedAt: null },
    });
    await record(tx, {
      action: "project.status_changed",
      targetType: "Project",
      targetId: projectId,
      metadata: { from: "ARCHIVED", to: "PAUSED" },
    });
  });
}

/**
 * The portal switch's two budgets. The transaction budget is SIZED
 * AGAINST the lock bound so the two cannot drift apart silently — but
 * read the next paragraph before treating it as a guarantee.
 *
 * WHAT IT IS NOT: a worst case. `lock_timeout` applies "separately to
 * each lock acquisition attempt" (Postgres's own wording), and an
 * acquisition attempt is per contended ROW, not per statement — so a
 * single leg can wait its full bound many times over, once per row a
 * different transaction is holding, without ever tripping it. The
 * product of legs and bound below is therefore the cost of ONE holder
 * per leg, which is the shape this was built for (a bulk edit, the
 * motivating case, is exactly one holder). Several distinct concurrent
 * holders on one project can exceed it, and `lock_timeout` is
 * structurally incapable of bounding that — only `statement_timeout`
 * (57014) cancels a statement on its total time. WHAT HAPPENS THEN is
 * a P2028, untranslated, which the member meets as a 500 on a control
 * that nonetheless rolled back cleanly: worse than the toast, far
 * better than the unbounded hang this replaced, and deliberately left
 * visible rather than dressed up as contention, because a fan-out that
 * genuinely takes 25 s is a bug someone should see. Reach for
 * `statement_timeout` if that case ever stops being hypothetical.
 *
 * SO THE HEADROOM IS PICKED, NOT DERIVED — 10 s, a round number over a
 * fan-out whose own work is milliseconds now that all ten legs are
 * indexed. Only the LEGS × BOUND part is derived.
 *
 * PORTAL_FANOUT_LEGS IS DERIVED FROM THE REGISTRY, not counted by
 * hand: `PORTAL_ENABLED_FANOUT_TARGETS` is the list
 * `isolation.dbtest.ts` already checks the trigger body against, so a
 * new projectScoped model widens this budget in the same commit that
 * gives it a leg. The `+ 1` is `search_index`, which the trigger
 * updates but the registry cannot name — it is deliberately not a
 * Prisma model (generated tsvector columns are hand-written DDL), so
 * it is the one leg no list in TypeScript knows about.
 *
 * AND ONE MORE WAIT BEFORE THE LEGS, SINCE SLICE 74: the switch GATE
 * (`beginPortalSwitch`, C40), where the switch waits for writes already
 * in flight that stamped this project's rows. That is the `+ 1` in
 * PORTAL_GATED_WAITS. Those writers are now a second kind of holder —
 * an insert-only transaction used never to delay the fan-out, because
 * its uncommitted row is invisible to the legs; now it holds the gate
 * shared until it commits. Most are short; some are not (the bulk
 * verbs and the make-private cascade stamp early and run to 60 s), and
 * the gate wait is bounded like every other one — PORTAL_LOCK_WAIT_MS
 * per attempt, and a writer that outlasts every attempt makes the switch
 * PORTAL_SWITCH_BUSY. New writers never queue behind a waiting switch
 * (they fail closed instead), so only writes already running are waited
 * for.
 */
const PORTAL_FANOUT_LEGS = PORTAL_ENABLED_FANOUT_TARGETS.length + 1;
const PORTAL_GATED_WAITS = PORTAL_FANOUT_LEGS + 1;
export const PORTAL_LOCK_WAIT_MS = 1_500;
export const PORTAL_TX_MS = PORTAL_GATED_WAITS * PORTAL_LOCK_WAIT_MS + 10_000;

/**
 * THE project-level portal gate (TENANCY.md §7.2). Writes ONLY
 * Project.portalEnabled — the trigger fans out to every projectScoped
 * child. Permission: `project:manage_portal` (C M) since Phase 3 slice
 * 4, 2026-09-21 — it was `project:edit` (C M E) while the code was
 * missing from the catalogue, so this NARROWS the control to a delivery
 * lead. An employee can still edit every other field of the project.
 */
export async function setPortalEnabled(
  ctx: ProjectCtx,
  projectId: string,
  enabled: boolean,
): Promise<{ changed: boolean }> {
  // RETRIED ON CONTENTION — a deadlock OR a bounded lock wait — and the
  // choice of cure over prevention is the whole story of this function.
  //
  // It writes ONE `project` row, and `project_portal_enabled_fanout`
  // turns that into ELEVEN mass UPDATEs — milestone, project_version,
  // service, document, work_item, work_item_activity, comment,
  // search_index, project_time_summary, time_report and, since
  // 20260925200000, project_update — each `WHERE project_id = …` in scan
  // order, sharing an order with nobody. ("Ten" below is the count when
  // this was written; the eleventh changes none of the argument.)
  // `modules/work/rank-lock.ts` has listed it since slice 7 as a KNOWN
  // LOCKER OUTSIDE THE QUEUE, able to deadlock WITH a queued writer.
  //
  // JOINING THAT QUEUE WAS TRIED ON 2026-09-20 AND REJECTED. It covers
  // ONE of the ten legs — milestones queue on a different key
  // (`milestone_rank:`) and the other eight tables have no queue at all
  // — while converting a targeted wait on the rows that actually
  // conflict into a project-wide wait on anything queued. It would also
  // have made `rank-lock.ts`'s own invariant false, since no queued
  // writer had ever locked a document or comment row and this one would
  // lock both. (Slice 72's make-private cascade now does — it is the one
  // queued writer that locks both, and `rank-lock.ts` records it.)
  //
  // THE OTHER SHAPE, which slice 40 named and left open and slice 43
  // closes. Contention here is not always a cycle. A bulk edit holds
  // `FOR NO KEY UPDATE` on every selected `work_item` row to commit,
  // and the fan-out's own UPDATE wants the same conflicting mode — so
  // it simply BLOCKS. No cycle, no 40P01, nothing for `isDeadlock` to
  // match.
  //
  // AND IT IS WORSE THAN THIS FUNCTION USED TO CLAIM, which is the
  // finding slice 43 did not expect. The comment here, `rank-lock.ts`
  // and PLAN §0 all said an unbounded wait "dies as P2028 at
  // `withTenant`'s 5 s budget". It does not. MEASURED, by removing the
  // bound and shrinking the transaction budget to 3 s with a row lock
  // held against it: the call was still waiting past 30 s. Prisma's
  // interactive-transaction timeout is enforced around the queries it
  // issues, not inside one the DATABASE has parked. Nor did anything
  // else bound it, checked in `pg_settings` on the real datasource
  // rather than assumed: `lock_timeout` 0 and `statement_timeout` 0,
  // both from `source = 'default'` with nothing set on the database or
  // on `app_runtime`, and the one bound that IS configured —
  // `idle_in_transaction_session_timeout`, 5 min — catches a
  // transaction sitting IDLE, never one actively waiting on a lock. So
  // the real pre-slice behaviour of this control was
  // not a 5 s failure: it was a request that hung until whatever sits
  // above it gave up, holding every lock the fan-out had already taken
  // for all of it. A starved portal switch was a blocker for everyone
  // else, for as long as the starving lasted.
  //
  // So it now asks for a bound. `lockTimeoutMs` makes a wait end at a
  // known point in an error `retryOnContention` can tell apart, and
  // when the attempts are spent against ONE holder per leg — the shape
  // this was built for — the member is TOLD (PORTAL_SWITCH_BUSY)
  // rather than shown a 500. Nothing was written, the whole transaction
  // rolled back, so "try again" is the truth and the whole remedy. See
  // PORTAL_LOCK_WAIT_MS for the case that bound cannot cover.
  //
  // WHY NOT SIMPLY WAIT IT OUT with a budget long enough to outlast any
  // bulk edit: this is the emergency "stop showing this client our
  // data" control. A switch that hangs indefinitely and then either
  // works or does not is worse than one that comes back and says which
  // — typically in about three lock waits (~4.5 s), and bounded by
  // attempts × the transaction budget, not by "seconds", which the
  // first draft of this claimed (review). Since slice 74 the call also
  // waits, after the last attempt, for the reconcile (`portal-gate.ts`):
  // up to about a second of polling for writers still in doubt (skipped
  // when the switch ended OFF), then up to three short passes, each
  // retried on a lock timeout or deadlock and bounded at the reconcile's
  // lock wait — normally one short transaction. The member can press it
  // again, and while it waits it
  // holds locks that make everything else on the project slower, which
  // is the opposite of what an emergency control should do. The OFF
  // direction gets no longer allowance than ON for the same reason.
  //
  // THE BUDGET IS DERIVED, NOT PICKED — see PORTAL_LOCK_WAIT_MS above
  // for why the two numbers are related rather than chosen separately.
  //
  // AND THE FAN-OUT ITSELF GOT FASTER in the same slice (migration
  // 20260920190000): two of its ten legs — work_item_activity, the
  // fastest-growing table in the product, and service — had NO index
  // the `project_id` predicate could use, so each scanned the tenant's
  // whole history of that table. A leg that scans is a leg that holds
  // its locks longer, so the widest window for this contention was one
  // this function was opening itself.
  //
  // Safe to re-run on either shape because Postgres has already rolled
  // the attempt back — the re-run redoes the permission check, the
  // scope check and the `changed` read from scratch, so the audit row
  // can never describe a transition that did not happen.
  //
  // THE GATE, SINCE SLICE 74 (C40; `portal-gate.ts` and migration
  // 20260928180000). Before it, a row written by a transaction still
  // open while a DISABLE fanned out kept `portal_enabled = true` after
  // the portal was off. Now this transaction takes the project's gate
  // EXCLUSIVE before it reads the switch it decides on: it waits for the
  // writes already in flight, while every new write fails closed rather
  // than queue behind it, and the database refuses a flip whose
  // transaction cannot TAKE the gate (the fan-out tries it; a raw flip
  // with no writer in flight takes it there and is accepted).
  //
  // IT IS TAKEN IN BOTH DIRECTIONS AND BEFORE THE `changed` READ, not
  // only when the unlocked read says there is work to do. The read after
  // the gate is the authoritative one: an OFF pressed while another
  // member's ON is mid-flight is ordered AFTER it and switches the
  // portal off, instead of reading the old OFF, answering "no change"
  // and letting the ON land (the design review); and two presses in the
  // same direction are one transition and one audit row, not two.
  //
  // THE RECONCILE RUNS AFTERWARDS, WHATEVER THE OUTCOME, once any
  // attempt asked for the gate. A write that failed closed while this
  // held the gate heals itself at its own commit if the gate is free by
  // then; one whose commit-time heal ran while this still held it is left
  // `false` in a project that may be ON — after an ENABLE, a no-op, or a
  // DISABLE that was refused — and the reconcile finds it. ONCE PER CALL,
  // after the last attempt, in its own transactions, as the SYSTEM;
  // awaited, never throws. A routine correction writes no audit row —
  // like the fan-out it re-derives a trigger-maintained copy and changes
  // nothing anyone decided — and the one exception is the ALARM
  // (`project.portal_stamp_alarm`), when a pass finds rows of a
  // switched-off project disagreeing with it.
  let gateRequested = false;
  let committedOff = false;
  try {
    const result = await retryOnContention(() => withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "project:manage_portal");
      await loadInScope(tx, ctx.actor, projectId);
      gateRequested = true;
      await beginPortalSwitch(tx, projectId);
      const now = await tx.project.findFirst({
        where: { id: projectId },
        select: { portalEnabled: true },
      });
      if (!now) deny("NOT_FOUND", "project");
      if (now!.portalEnabled === enabled) return { changed: false };
      await tx.project.update({
        where: { id: projectId },
        data: { portalEnabled: enabled },
        select: { id: true },
      });
      await record(tx, {
        action: enabled ? "project.portal_enabled" : "project.portal_disabled",
        targetType: "Project",
        targetId: projectId,
      });
      return { changed: true };
    }, { timeoutMs: PORTAL_TX_MS, lockTimeoutMs: PORTAL_LOCK_WAIT_MS }));
    // Returned, so the project is now `enabled` — switched to it, or found
    // already there under the gate.
    committedOff = !enabled;
    return result;
  } catch (e) {
    // BOTH shapes `retryOnContention` retried, not just the new one
    // (review): a deadlock that survives three attempts means exactly
    // what a spent lock timeout means — nothing was written, try again
    // — and letting it through raw put a 500 on the emergency control.
    // The detail never reaches the member (`messageForError` renders
    // `t(e.code)`); it is the breadcrumb that says WHICH shape spent
    // its attempts, for whoever reads the server log.
    if (isLockTimeout(e)) fail("PORTAL_SWITCH_BUSY", "lock timeout");
    if (isDeadlock(e)) fail("PORTAL_SWITCH_BUSY", "deadlock");
    throw e;
  } finally {
    if (gateRequested) {
      await reconcilePortalStamps(ctx.tenantId, projectId, { endedOff: committedOff });
    }
  }
}

/**
 * project:manage_portal (was project:edit until 2026-09-21) — CONTACT_PRIMARY hours widget mode.
 *
 * NOT GATED LIKE THE PORTAL SWITCH, and recorded rather than fixed (slice
 * 74's design review, option B): `project_time_summary_stamp_visibility`
 * reads the mode with the same plain SELECT, so a NEW month's summary row
 * inserted while a change to NONE is in flight keeps CLIENT_VISIBLE. No
 * screen shows it — `readPortalHours` re-reads the mode and shows nothing
 * for NONE and no amount outside BILLABLE_AMOUNT (keep that re-read; it
 * is the belt) — and the next recompute of that month re-derives it. This
 * also has no lock bound or retry, unlike `setPortalEnabled`.
 */
export async function setHoursSharingMode(
  ctx: ProjectCtx,
  projectId: string,
  mode: HoursSharingMode,
): Promise<{ changed: boolean }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:manage_portal");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.hoursSharingMode === mode) return { changed: false };
    await tx.project.update({ where: { id: projectId }, data: { hoursSharingMode: mode } });
    await record(tx, {
      action: "project.hours_sharing_changed",
      targetType: "Project",
      targetId: projectId,
      metadata: { from: p.hoursSharingMode, to: mode },
    });
    return { changed: true };
  });
}

/** Each section's column on `project` — the one place the name maps to the schema. */
const PORTAL_SECTION_COLUMN = {
  tasks: "portalShowTasks",
  updates: "portalShowUpdates",
  milestones: "portalShowMilestones",
  files: "portalShowFiles",
} as const satisfies Record<PortalSection, string>;

/**
 * project:manage_portal — show or hide one section of the project on the
 * client's portal (Phase 3 slice 80, founder decision C47), audited
 * `project.portal_section_changed` with `{ section, shown }`.
 *
 * LAYOUT, NOT A GATE, and so none of `setPortalEnabled`'s machinery: no
 * advisory gate, no fan-out, no reconcile, no lock bound. Nothing reads
 * these columns but the portal's projections, off the PROJECT row, so a
 * press is one small UPDATE and one audit row in one transaction. No
 * archived guard either, which is `setHoursSharingMode`'s shape: an
 * archived project publishes nothing whatever these say, and the Portal
 * tab disables the switches there rather than the service fighting them.
 */
export async function setPortalSection(
  ctx: ProjectCtx,
  projectId: string,
  section: PortalSection,
  shown: boolean,
): Promise<{ changed: boolean }> {
  const column = PORTAL_SECTION_COLUMN[section];
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:manage_portal");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p[column] === shown) return { changed: false };
    // `select` so the UPDATE returns one column, not the row (AGENTS.md).
    await tx.project.update({ where: { id: projectId }, data: { [column]: shown }, select: { id: true } });
    await record(tx, {
      action: "project.portal_section_changed",
      targetType: "Project",
      targetId: projectId,
      metadata: { section, shown },
    });
    return { changed: true };
  });
}

/** How long the speed switch's one UPDATE may wait on the weekly job's `FOR SHARE` of the project row (design §2.3). */
const SPEED_SWITCH_LOCK_WAIT_MS = 3_000;

/**
 * project:manage_portal — show or hide the project's website speed charts
 * on the client's portal (Phase 6 slice 118, founder decision C94 (a)),
 * audited `project.speed_sharing_changed` with `{ shown }`.
 *
 * A GATE, unlike the section switches: the trigger
 * `project_speed_sharing_fanout` derives every `website_speed_week` row's
 * `visibility` from this column, and the portal gate reads that. Still none
 * of `setPortalEnabled`'s machinery — the rows' `portal_enabled` is the
 * project switch's business, untouched here — but the UPDATE can wait on
 * the weekly job's `FOR SHARE` of the project row (milliseconds: the job
 * holds it for one insert), so the wait is bounded and a spent bound is
 * told to the member as PORTAL_SWITCH_BUSY (the pre-apply review's 6).
 * Turning it ON is refused on an ARCHIVED project (the security review's 2:
 * the portal's projections hide an archived project's rows, the gate does
 * not); turning it OFF is never the unsafe direction and is always allowed.
 */
export async function setSpeedShared(ctx: ProjectCtx, projectId: string, shown: boolean): Promise<{ changed: boolean }> {
  try {
    return await withTenant(
      ctx.tenantId,
      principalOf(ctx),
      async (tx) => {
        await requireAccess(tx, ctx.tenantId, ctx.actor, "project:manage_portal");
        const p = await loadInScope(tx, ctx.actor, projectId);
        if (p.portalShowSpeed === shown) return { changed: false };
        if (shown && (p.archivedAt !== null || p.status === "ARCHIVED")) fail("ARCHIVED");
        // `select` so the UPDATE returns one column, not the row (AGENTS.md).
        await tx.project.update({ where: { id: projectId }, data: { portalShowSpeed: shown }, select: { id: true } });
        await record(tx, {
          action: "project.speed_sharing_changed",
          targetType: "Project",
          targetId: projectId,
          metadata: { shown },
        });
        return { changed: true };
      },
      { lockTimeoutMs: SPEED_SWITCH_LOCK_WAIT_MS },
    );
  } catch (e) {
    if (isLockTimeout(e)) fail("PORTAL_SWITCH_BUSY", "lock timeout");
    if (isDeadlock(e)) fail("PORTAL_SWITCH_BUSY", "deadlock");
    throw e;
  }
}

/** project:edit — audited project.key_changed; old keys are NOT redirected in v1. */
export async function changeProjectKey(
  ctx: ProjectCtx,
  projectId: string,
  rawKey: string,
): Promise<{ key: string; changed: boolean }> {
  const key = normalizeProjectKey(rawKey);
  // Tried again when it collides with somebody at work on one of the project's tasks:
  // their search rows change with the key (`relabelTasks`), in no order of theirs.
  return retryOnDeadlock(() => withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "project:edit");
    const p = await loadInScope(tx, ctx.actor, projectId);
    if (p.key === key) return { key, changed: false };
    const taken = await tx.project.findFirst({ where: { key }, select: { id: true } });
    if (taken) fail("KEY_TAKEN", key);
    try {
      await tx.project.update({ where: { id: projectId }, data: { key } });
    } catch (e) {
      if (isUniqueViolation(e)) fail("KEY_TAKEN", key);
      throw e;
    }
    await relabelTasks(tx, { tenantId: ctx.tenantId, projectId, key });
    await record(tx, {
      action: "project.key_changed",
      targetType: "Project",
      targetId: projectId,
      metadata: { from: p.key, to: key },
    });
    return { key, changed: true };
  }));
}
