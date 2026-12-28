"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { assignMemberToProject, unassignMemberFromProject } from "@/clients/assignments";
import { field, has, runForm, strictDateField, tickOf, type FormResult } from "@/lib/server-actions";
import type { RoundingMode, RoundingRule, RoundingStep } from "@/modules/invoicing/hours-lines";
import { requireTenantContext } from "@/members/tenant-context";
import {
  createMilestone,
  reorderMilestone,
  setMilestoneStatus,
  updateMilestone,
  type ReorderTarget,
} from "@/projects/milestones";
import {
  archiveProject,
  changeProjectKey,
  changeProjectStatus,
  setHoursSharingMode,
  setPortalEnabled,
  setPortalSection,
  setProjectRounding,
  setSpeedShared,
  unarchiveProject,
  updateProject,
  type ProjectPatch,
} from "@/projects/service";
import { isPortalSection } from "@/projects/portal-sections";
import {
  createVersion,
  requestVersionSignoff,
  shipVersion,
  updateVersion,
  withdrawVersionSignoff,
  type VersionSeen,
} from "@/projects/versions";

/**
 * Server actions for /projects/[key]/*. Tenant + actor from the session;
 * the services authorize + scope + audit in one transaction. Forms
 * carry the project id (never trusted for scope — the service asserts
 * it) and the key only to build revalidation paths.
 */

const uuid = z.uuid();
const STATUSES = ["PLANNED", "ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"] as const;
const CADENCES = ["NONE", "WEEKLY", "BIWEEKLY", "MONTHLY"] as const;
const HOURS_MODES = ["NONE", "HOURS", "BILLABLE_AMOUNT"] as const;
const MILESTONE_STATUSES = ["PLANNED", "IN_PROGRESS", "PAUSED", "DONE", "CANCELLED"] as const;

const ctxOf = async () => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

const invalid = async (): Promise<FormResult> => ({
  ok: false,
  message: (await getTranslations("common"))("invalidInput"),
});

const oneOf = <T extends readonly string[]>(list: T, v: string | null): T[number] | null =>
  v !== null && list.includes(v) ? (v as T[number]) : null;

const projectPath = (key: string, sub = "") => `/projects/${key}${sub}`;

const revalidateProject = (key: string) => {
  revalidatePath(projectPath(key), "layout");
  revalidatePath("/projects");
};

// ── Overview: fields (AutoForm) ─────────────────────────────────────

export async function updateProjectAction(formData: FormData): Promise<FormResult> {
  const projectId = uuid.safeParse(formData.get("projectId"));
  const key = field(formData, "projectKey") ?? "";
  if (!projectId.success || !key) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const patch: ProjectPatch = {};
  for (const f of [
    "name",
    "type",
    "scopeSummary",
    "productionUrl",
    "stagingUrl",
    "repoUrl",
    "hostingNotes",
    "internalNotes",
    "billingCurrency",
  ] as const) {
    if (has(formData, f)) patch[f] = field(formData, f) ?? "";
  }
  for (const f of ["startDate", "launchDate"] as const) {
    if (!has(formData, f)) continue;
    const day = strictDateField(formData, f);
    if (day === undefined) return invalid();
    patch[f] = day;
  }
  if (has(formData, "leadMemberId")) patch.leadMemberId = field(formData, "leadMemberId") || null;
  if (has(formData, "updateCadence")) {
    patch.updateCadence = oneOf(CADENCES, field(formData, "updateCadence")) ?? "NONE";
  }
  // The day an update is due (slice 102, C70 (b)): a closed set the service
  // checks again — anything but 1–5 is refused there, never guessed here.
  if (has(formData, "updateWeekday")) patch.updateWeekday = Number(field(formData, "updateWeekday"));
  // The layout new updates start from (slice 105, C73 (c)): "" is the
  // workspace's default; any id is checked by the service to be one of this
  // workspace's layouts.
  if (has(formData, "updateTemplateId")) patch.updateTemplateId = field(formData, "updateTemplateId") || null;
  const defaultBillable = tickOf(formData, "defaultBillable");
  if (defaultBillable !== undefined) patch.defaultBillable = defaultBillable;
  const r = await runForm(projectPath(key), async () => {
    await updateProject(ctx, projectId.data, patch);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

/**
 * How the project's hours are rounded on invoices (Phase 4 slice 110; C75
 * (b), C80 (h)) — its own verb, `rate:manage_bill`, never a field of the
 * Overview's form (an admin sets rates but holds no `project:edit`). A null
 * step is off; the service checks the step, the direction and the minimum.
 */
export async function setProjectRoundingAction(projectId: unknown, key: unknown, rule: unknown): Promise<FormResult> {
  if (typeof projectId !== "string" || !uuid.safeParse(projectId).success || typeof key !== "string" || !key) return invalid();
  let parsed: RoundingRule | null = null;
  if (rule !== null) {
    if (typeof rule !== "object") return invalid();
    const r = rule as { stepMinutes?: unknown; mode?: unknown; minimumMinutes?: unknown };
    if (typeof r.stepMinutes !== "number" || typeof r.mode !== "string") return invalid();
    if (r.minimumMinutes !== null && typeof r.minimumMinutes !== "number") return invalid();
    parsed = { stepMinutes: r.stepMinutes as RoundingStep, mode: r.mode as RoundingMode, minimumMinutes: r.minimumMinutes as number | null };
  }
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key), async () => {
    await setProjectRounding(ctx, projectId, parsed);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function changeProjectStatusAction(
  projectId: string,
  key: string,
  status: string,
): Promise<FormResult> {
  const s = oneOf(STATUSES, status);
  if (!uuid.safeParse(projectId).success || !s) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key), async () => {
    await changeProjectStatus(ctx, projectId, s);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function changeProjectKeyAction(formData: FormData): Promise<FormResult> {
  const projectId = uuid.safeParse(formData.get("projectId"));
  const key = field(formData, "projectKey") ?? "";
  if (!projectId.success || !key) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key), async () => {
    const res = await changeProjectKey(ctx, projectId.data, field(formData, "key") ?? "");
    revalidatePath("/projects");
    revalidatePath(projectPath(key), "layout");
    revalidatePath(projectPath(res.key), "layout");
    return res.changed ? res.key : tCommon("saved");
  });
  return r;
}

export async function setProjectArchivedAction(
  projectId: string,
  key: string,
  archived: boolean,
): Promise<FormResult> {
  if (!uuid.safeParse(projectId).success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("projects.overview");
  const r = await runForm(projectPath(key), async () => {
    if (archived) {
      await archiveProject(ctx, projectId);
      return t("archivedToast");
    }
    await unarchiveProject(ctx, projectId);
    return t("restoredToast");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

// ── Portal switch + hours sharing (project:manage_portal since 2026-09-21) ──
// Both are driven from /projects/[key]/portal, so `returnTo` is that tab
// rather than Overview: a step-up redirect must land the member back on
// the control they pressed.

export async function setPortalEnabledAction(
  projectId: string,
  key: string,
  enabled: boolean,
): Promise<FormResult> {
  if (!uuid.safeParse(projectId).success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("projects.portal");
  const r = await runForm(projectPath(key, "/portal"), async () => {
    await setPortalEnabled(ctx, projectId, enabled);
    return enabled ? t("on") : t("off");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function setHoursSharingAction(
  projectId: string,
  key: string,
  mode: string,
): Promise<FormResult> {
  const m = oneOf(HOURS_MODES, mode);
  if (!uuid.safeParse(projectId).success || !m) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/portal"), async () => {
    await setHoursSharingMode(ctx, projectId, m);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

/**
 * Show or hide one section of the project on the client's portal (Phase 3
 * slice 80, C47). Every argument is checked for its TYPE before anything
 * reads it: a server action is a public endpoint, and `key` becomes a
 * path handed to `revalidatePath`.
 */
export async function setPortalSectionAction(
  projectId: string,
  key: string,
  section: string,
  shown: boolean,
): Promise<FormResult> {
  if (!uuid.safeParse(projectId).success || typeof key !== "string" || !isPortalSection(section)) return invalid();
  if (typeof shown !== "boolean") return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/portal"), async () => {
    await setPortalSection(ctx, projectId, section, shown);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

/**
 * Phase 6 slice 118 (C94 (a)): the Website speed card's "Show to the client"
 * switch. The same shape as the section switches: the id is validated, the
 * key only names the path revalidated.
 */
export async function setSpeedSharedAction(projectId: string, key: string, shown: boolean): Promise<FormResult> {
  if (!uuid.safeParse(projectId).success || typeof key !== "string" || typeof shown !== "boolean") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("projects.speed");
  const r = await runForm(projectPath(key), async () => {
    await setSpeedShared(ctx, projectId, shown);
    return shown ? t("shownToast") : t("hiddenToast");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

// ── Team ────────────────────────────────────────────────────────────

export async function assignProjectMemberAction(
  projectId: string,
  key: string,
  memberId: string,
  memberName: string,
): Promise<FormResult> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(memberId).success) return invalid();
  const { tenantId, actor } = await ctxOf();
  const t = await getTranslations("assignments");
  const r = await runForm(projectPath(key, "/team"), async () => {
    await assignMemberToProject({ tenantId, actor, memberId, projectId });
    return t("added", { name: memberName });
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function unassignProjectMemberAction(
  projectId: string,
  key: string,
  memberId: string,
  memberName: string,
): Promise<FormResult> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(memberId).success) return invalid();
  const { tenantId, actor } = await ctxOf();
  const t = await getTranslations("assignments");
  const r = await runForm(projectPath(key, "/team"), async () => {
    await unassignMemberFromProject({ tenantId, actor, memberId, projectId });
    return t("removed", { name: memberName });
  });
  if (r.ok) revalidateProject(key);
  return r;
}

// ── Timeline: milestones ────────────────────────────────────────────

export async function createMilestoneAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const projectId = uuid.safeParse(formData.get("projectId"));
  const key = field(formData, "projectKey") ?? "";
  const dueAt = strictDateField(formData, "dueAt");
  if (!projectId.success || !key || dueAt === undefined) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await createMilestone(ctx, {
      projectId: projectId.data,
      name: field(formData, "name") ?? "",
      dueAt,
      visibility: field(formData, "visibility") === "CLIENT_VISIBLE" ? "CLIENT_VISIBLE" : "INTERNAL",
    });
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function updateMilestoneAction(formData: FormData): Promise<FormResult> {
  const milestoneId = uuid.safeParse(formData.get("milestoneId"));
  const key = field(formData, "projectKey") ?? "";
  const dueAt = strictDateField(formData, "dueAt");
  if (!milestoneId.success || !key || dueAt === undefined) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    // Absent field = not edited, NEVER an erase (WORKLIST hazard H1): the
    // row posts the one that changed.
    await updateMilestone(ctx, milestoneId.data, {
      ...(has(formData, "name") ? { name: field(formData, "name") ?? "" } : {}),
      ...(has(formData, "dueAt") ? { dueAt } : {}),
      ...(has(formData, "visibility")
        ? {
            visibility:
              field(formData, "visibility") === "CLIENT_VISIBLE"
                ? ("CLIENT_VISIBLE" as const)
                : ("INTERNAL" as const),
          }
        : {}),
    });
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function setMilestoneStatusAction(
  milestoneId: string,
  key: string,
  status: string,
): Promise<FormResult> {
  const s = oneOf(MILESTONE_STATUSES, status);
  if (!uuid.safeParse(milestoneId).success || !s) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await setMilestoneStatus(ctx, milestoneId, s);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

/** Keyboard/menu twin of drag (UI.md §7.1): the client names a neighbour, never a rank. */
export async function reorderMilestoneAction(
  milestoneId: string,
  key: string,
  target: ReorderTarget,
): Promise<FormResult> {
  if (!uuid.safeParse(milestoneId).success) return invalid();
  const anchor = "afterId" in target ? target.afterId : "beforeId" in target ? target.beforeId : null;
  if (anchor !== null && !uuid.safeParse(anchor).success) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await reorderMilestone(ctx, milestoneId, target);
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

// ── Timeline: versions ──────────────────────────────────────────────

export async function createVersionAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const projectId = uuid.safeParse(formData.get("projectId"));
  const key = field(formData, "projectKey") ?? "";
  if (!projectId.success || !key) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await createVersion(ctx, {
      projectId: projectId.data,
      version: field(formData, "version") ?? "",
      title: field(formData, "title"),
      releaseNotes: field(formData, "releaseNotes"),
    });
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

export async function updateVersionAction(formData: FormData): Promise<FormResult> {
  const versionId = uuid.safeParse(formData.get("versionId"));
  const key = field(formData, "projectKey") ?? "";
  if (!versionId.success || !key) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    // Same H1 guard: title and release notes were unguarded, so a form
    // that posted only `version` wiped both.
    await updateVersion(ctx, versionId.data, {
      ...(has(formData, "version") ? { version: field(formData, "version") ?? "" } : {}),
      ...(has(formData, "title") ? { title: field(formData, "title") } : {}),
      ...(has(formData, "releaseNotes")
        ? { releaseNotes: field(formData, "releaseNotes") }
        : {}),
    });
    return tCommon("saved");
  });
  if (r.ok) revalidateProject(key);
  return r;
}

const versionSeen = z.object({
  version: z.string(),
  title: z.string().nullable(),
  releaseNotes: z.string().nullable(),
  answeredAt: z.date().nullable(),
});

/**
 * Ask the client to approve a version (Phase 3; before its launch too, and
 * with a page to look at, since slice 152). `seen` is what the member had in
 * front of them when they pressed: what the version said, and which answer of the
 * client's. The service refuses any other, a project whose portal is off, an open
 * ask, a standing approval and a link that is not one, each with its own sentence.
 */
export async function requestVersionSignoffAction(
  versionId: string,
  key: string,
  seen: VersionSeen,
  link: string,
): Promise<FormResult> {
  const read = versionSeen.safeParse(seen);
  if (!uuid.safeParse(versionId).success || !read.success || typeof link !== "string") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("projects.timeline");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await requestVersionSignoff(ctx, versionId, { seen: read.data, link });
    return t("signoffRequestedToast", { version: read.data.version });
  });
  // After a refusal too: what a colleague did meanwhile is what it was refused for.
  revalidateProject(key);
  return r;
}

/**
 * Take the question back, before the client has answered it (slice 152); or, with
 * the answer the member has read, hide a version they sent back.
 */
export async function withdrawVersionSignoffAction(
  versionId: string,
  key: string,
  versionLabel: string,
  answeredAt: Date | null,
): Promise<FormResult> {
  const answer = z.date().nullable().safeParse(answeredAt);
  if (!uuid.safeParse(versionId).success || !answer.success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("projects.timeline");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await withdrawVersionSignoff(ctx, versionId, answer.data);
    return t(answer.data === null ? "takenBackToast" : "hiddenToast", { version: versionLabel });
  });
  // After a refusal too: the client was quicker, and their answer is not on the page yet.
  revalidateProject(key);
  return r;
}

/** Mark a version as launched, as the member had it in front of them (`seen`): from here on the client reads it. */
export async function shipVersionAction(versionId: string, key: string, seen: VersionSeen): Promise<FormResult> {
  const read = versionSeen.safeParse(seen);
  if (!uuid.safeParse(versionId).success || !read.success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("projects.timeline");
  const r = await runForm(projectPath(key, "/timeline"), async () => {
    await shipVersion(ctx, versionId, { seen: read.data });
    return t("shippedToast", { version: read.data.version });
  });
  // After a refusal too, as the ask.
  revalidateProject(key);
  return r;
}
