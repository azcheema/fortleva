import { record } from "@/audit/record";
import { assertInScope, type MemberActor } from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { readApprovers, type Approver } from "@/clients/approvers";
import { clean } from "@/clients/service";
import { withTenant, type TenantDb } from "@/db";
import { requireAccess } from "@/entitlements/resolver";
import { fail, isUniqueViolation } from "@/lib/domain-error";
import { newId } from "@/lib/ids";
import { webAddress } from "@/lib/web-address";
import { readPreferences } from "@/preferences/service";

import type { ProjectCtx } from "./service";

/**
 * ProjectVersion — what is launched when (DATA_MODEL.md §6.5). Structural-
 * status gate: no visibility column; the client sees a version once it is
 * SHIPPED, or once they have been asked to approve it (slice 152), while the
 * project's portal is on. project:manage_versions for every write on this
 * plane — including the ASK (below). The client's answer is written under the
 * contact's own principal in `./portal-signoff.ts`, on the four columns the
 * census opens.
 */

const principalOf = (ctx: ProjectCtx) =>
  ({ type: "member", id: ctx.actor.memberId }) as const;

const PERMISSION = "project:manage_versions";

async function loadVersion(tx: TenantDb, actor: MemberActor, versionId: string) {
  const v = await tx.projectVersion.findFirst({ where: { id: versionId } });
  if (!v) deny("NOT_FOUND");
  await assertInScope(tx, actor, { projectId: v!.projectId });
  return v!;
}

export type VersionInput = {
  projectId: string;
  version: string;
  title?: string | null;
  releaseNotes?: string | null;
};

/** A DRAFT version row. `version` is free text ("1.4", "2026-W33"), unique per project. */
export async function createVersion(ctx: ProjectCtx, input: VersionInput): Promise<{ id: string }> {
  const version = clean(input.version);
  if (!version || version.length > 64) fail("INVALID_INPUT", "version");
  const id = newId();
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, PERMISSION);
    await assertInScope(tx, ctx.actor, { projectId: input.projectId });
    const project = await tx.project.findFirst({
      where: { id: input.projectId },
      select: { clientId: true, status: true },
    });
    if (!project) deny("NOT_FOUND");
    if (project!.status === "ARCHIVED") fail("ARCHIVED");
    try {
      await tx.projectVersion.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          clientId: project!.clientId,
          projectId: input.projectId,
          version: version!,
          title: clean(input.title),
          releaseNotes: clean(input.releaseNotes),
          createdByMemberId: ctx.actor.memberId,
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) fail("VERSION_TAKEN", version!);
      throw e;
    }
    await record(tx, {
      action: "project_version.created",
      targetType: "ProjectVersion",
      targetId: id,
      metadata: { projectId: input.projectId, version },
    });
  });
  return { id };
}

export type VersionPatch = Partial<{
  version: string;
  title: string | null;
  releaseNotes: string | null;
}>;

/**
 * Title/notes stay editable after shipping (release notes get corrected); the
 * version label only while DRAFT. NOTHING IN IT WHILE THE CLIENT IS BEING ASKED,
 * NOR ONCE THEY HAVE APPROVED (slice 152): they are reading these words, or
 * approved them. SENT BACK, it is the team's to rewrite, all but its name, which
 * the client goes on reading beside their own words. The status is a term of the
 * UPDATE, so an ask that went out since the row was read refuses this too; the
 * trigger `project_version_words_stand` holds it for every other writer.
 */
export async function updateVersion(
  ctx: ProjectCtx,
  versionId: string,
  patch: VersionPatch,
): Promise<{ changed: string[] }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, PERMISSION);
    const v = await loadVersion(tx, ctx.actor, versionId);
    const data: Record<string, unknown> = {};
    const changed: string[] = [];
    if ("version" in patch) {
      const version = clean(patch.version);
      if (!version || version.length > 64) fail("INVALID_INPUT", "version");
      if (version !== v.version) {
        if (v.status === "SHIPPED") fail("ALREADY_SHIPPED");
        data.version = version;
        changed.push("version");
      }
    }
    if ("title" in patch && clean(patch.title) !== v.title) {
      data.title = clean(patch.title);
      changed.push("title");
    }
    if ("releaseNotes" in patch && clean(patch.releaseNotes) !== v.releaseNotes) {
      data.releaseNotes = clean(patch.releaseNotes);
      changed.push("releaseNotes");
    }
    if (changed.length === 0) return { changed };
    try {
      const { count } = await tx.projectVersion.updateMany({
        where: {
          id: versionId,
          approvalStatus: { notIn: ["PENDING", "APPROVED", ...(changed.includes("version") ? (["CHANGES_REQUESTED"] as const) : [])] },
        },
        data,
      });
      if (count === 0) {
        const now = await tx.projectVersion.findFirst({ where: { id: versionId }, select: { approvalStatus: true } });
        if (now?.approvalStatus === "APPROVED") fail("VERSION_APPROVED");
        if (now?.approvalStatus === "CHANGES_REQUESTED") fail("VERSION_NAME_STANDS");
        fail("VERSION_ASKED");
      }
    } catch (e) {
      if (isUniqueViolation(e)) fail("VERSION_TAKEN");
      throw e;
    }
    await record(tx, {
      action: "project_version.updated",
      targetType: "ProjectVersion",
      targetId: versionId,
      metadata: { projectId: v.projectId, fields: changed },
    });
    return { changed };
  });
}

/** As `project_version_approval_url_shape` has it. */
const APPROVAL_URL_MAX = 500;

/**
 * WHO WOULD ANSWER, for the dialog that asks: said before the question goes
 * out, because a question put to a client with nobody to answer it waits for
 * ever, and looks like a client who does not reply. `mailed`: whether this
 * workspace mails its clients about what waits for them.
 */
export async function readProjectAsk(
  ctx: ProjectCtx,
  projectId: string,
): Promise<{ approvers: Approver[]; mailed: boolean }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, PERMISSION);
    await assertInScope(tx, ctx.actor, { projectId });
    const project = await tx.project.findFirst({ where: { id: projectId }, select: { clientId: true } });
    if (!project) deny("NOT_FOUND");
    const approvers = await readApprovers(tx, ctx.tenantId, project!.clientId);
    const { mail } = await readPreferences(tx, ctx.tenantId);
    return { approvers, mailed: mail.clientNews };
  });
}

/** What a version says to whoever reads it. */
export type VersionWords = { readonly version: string; readonly title: string | null; readonly releaseNotes: string | null };

/**
 * WHAT THE MEMBER HAD IN FRONT OF THEM when they pressed: its words, and when the
 * client's answer was given, null where there was none to read. Asking and
 * launching both put a version before the client, and asking again takes an answer
 * away, so both are held to it, as terms of the UPDATE: no edit and no answer can
 * come in between.
 */
export type VersionSeen = VersionWords & { readonly answeredAt: Date | null };

const asSeen = (seen: VersionSeen) => ({
  version: seen.version,
  title: seen.title,
  releaseNotes: seen.releaseNotes,
  approvalDecidedAt: seen.answeredAt,
});

/** Why a version was not as the member had seen it. */
async function changedMeanwhile(tx: TenantDb, versionId: string, seen: VersionSeen, forWhat: "ask" | "launch"): Promise<never> {
  const now = await tx.projectVersion.findFirst({
    where: { id: versionId },
    select: { status: true, approvalStatus: true, approvalDecidedAt: true },
  });
  if (forWhat === "launch" && now?.status === "SHIPPED") fail("ALREADY_SHIPPED");
  if (forWhat === "ask" && now?.approvalStatus === "PENDING") fail("SIGNOFF_ALREADY_REQUESTED");
  if (forWhat === "ask" && now?.approvalStatus === "APPROVED") fail("SIGNOFF_ALREADY_APPROVED");
  const answered = now?.approvalDecidedAt ?? null;
  if (answered !== null && answered.getTime() !== seen.answeredAt?.getTime()) fail("SIGNOFF_ALREADY_ANSWERED");
  return fail("VERSION_CHANGED");
}

/**
 * ASK THE CLIENT TO APPROVE a version, before it is launched or after
 * (decision #7, v1-lite; the draft since slice 152, C119): NOT_REQUESTED or
 * CHANGES_REQUESTED → PENDING, stamped `approvalRequestedAt`, the previous
 * decision cleared — the client answers the ask as it stands, and
 * `project_version_approval_decision_shape` will not let a PENDING row keep an
 * old decision anyway. A note the client left with "changes requested" goes
 * with it: the ask is the agency saying it has acted on those words. Audited
 * `project_version.approval_requested`.
 *
 * THIS IS WHAT MAKES A DRAFT THE CLIENT'S TO SEE (`portal_gate`): its label,
 * its title and its notes, and `link`, the page to look at. The dialog shows the
 * member all of it first, and `seen` is what it showed: words a colleague has
 * changed since were written for the team, and nobody has read them for the
 * client. Nor is an answer thrown away that the member has not read: a colleague
 * asked again meanwhile, and the client has sent it back once more.
 *
 * Refused where the client could not see the row: a project whose portal is
 * off, an archived project. Refused as already open on PENDING, and as
 * nothing-to-ask on APPROVED — a version does not gain new bytes, so an
 * approval stands.
 */
export async function requestVersionSignoff(
  ctx: ProjectCtx,
  versionId: string,
  ask: { readonly seen: VersionSeen; readonly link?: string | null },
): Promise<{ requestedAt: Date }> {
  const written = clean(ask.link);
  const link = written === null ? null : webAddress(written, { max: APPROVAL_URL_MAX, http: true });
  if (written !== null && link === null) fail("APPROVAL_LINK_INVALID");
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, PERMISSION);
    const v = await loadVersion(tx, ctx.actor, versionId);
    const project = await tx.project.findFirst({
      where: { id: v.projectId },
      select: { portalEnabled: true, archivedAt: true },
    });
    if (!project) deny("NOT_FOUND");
    // `archivedAt`, the term every portal projection and the writers use
    // — one spelling of one predicate (code review).
    if (project!.archivedAt !== null) fail("ARCHIVED");
    if (!project!.portalEnabled) fail("SIGNOFF_NOT_SHAREABLE", "portal off");
    if (v.approvalStatus === "PENDING") fail("SIGNOFF_ALREADY_REQUESTED");
    if (v.approvalStatus === "APPROVED") fail("SIGNOFF_ALREADY_APPROVED");
    const requestedAt = new Date();
    const [asked] = await tx.projectVersion.updateManyAndReturn({
      where: { id: versionId, approvalStatus: { in: ["NOT_REQUESTED", "CHANGES_REQUESTED"] }, ...asSeen(ask.seen) },
      data: {
        approvalStatus: "PENDING",
        approvalRequestedAt: requestedAt,
        approvalDecidedAt: null,
        approvalByContactId: null,
        approvalNote: null,
        approvalUrl: link,
      },
      select: { version: true, status: true },
    });
    if (!asked) return changedMeanwhile(tx, versionId, ask.seen, "ask");
    await record(tx, {
      action: "project_version.approval_requested",
      targetType: "ProjectVersion",
      targetId: versionId,
      metadata: {
        projectId: v.projectId,
        version: asked.version,
        // A row that was sent back, and no other, carries the moment it was (`project_version_approval_decision_shape`).
        previous: ask.seen.answeredAt === null ? "NOT_REQUESTED" : "CHANGES_REQUESTED",
        // Whether they were asked before the launch, and whether they were given a page to look at — never the page itself.
        launched: asked.status === "SHIPPED",
        link: link !== null,
      },
    });
    return { requestedAt };
  });
}

/**
 * TAKE THE QUESTION BACK (slice 152): PENDING → NOT_REQUESTED, and its link with
 * it. A draft is out of the client's sight again; a launched version stays in
 * it, with nothing to answer. Audited `project_version.approval_withdrawn`.
 *
 * A DRAFT THEY SENT BACK may be taken out of their sight too, when the idea is
 * dropped or is to have another name: `answeredAt` says which answer the member
 * had before them, and the client's words go with it. An approval stands.
 *
 * The status is a term of the UPDATE, so it cannot undo an answer nobody has
 * read: a client who was quicker has answered, and the member is told so. Taken
 * back already, by a colleague or by a second press, is `withdrawn: false` and no
 * refusal.
 */
export async function withdrawVersionSignoff(
  ctx: ProjectCtx,
  versionId: string,
  answeredAt: Date | null = null,
): Promise<{ withdrawn: boolean }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, PERMISSION);
    const v = await loadVersion(tx, ctx.actor, versionId);
    const { count } = await tx.projectVersion.updateMany({
      where:
        answeredAt === null
          ? { id: versionId, approvalStatus: "PENDING" }
          : { id: versionId, approvalStatus: "CHANGES_REQUESTED", approvalDecidedAt: answeredAt, status: "DRAFT" },
      data: {
        approvalStatus: "NOT_REQUESTED",
        approvalRequestedAt: null,
        approvalDecidedAt: null,
        approvalByContactId: null,
        approvalNote: null,
        approvalUrl: null,
      },
    });
    if (count === 0) {
      const now = await tx.projectVersion.findFirst({ where: { id: versionId }, select: { status: true, approvalStatus: true } });
      if (!now || now.approvalStatus === "NOT_REQUESTED") return { withdrawn: false };
      // They had sent it back when the member looked: launched since, it is theirs to see; or they have been asked again.
      if (answeredAt !== null && now.status === "SHIPPED") fail("ALREADY_SHIPPED");
      if (answeredAt !== null && now.approvalStatus === "PENDING") fail("SIGNOFF_ALREADY_REQUESTED");
      return fail("SIGNOFF_ALREADY_ANSWERED");
    }
    await record(tx, {
      action: "project_version.approval_withdrawn",
      targetType: "ProjectVersion",
      targetId: versionId,
      metadata: { projectId: v.projectId, version: v.version, previous: answeredAt === null ? "PENDING" : "CHANGES_REQUESTED" },
    });
    return { withdrawn: true };
  });
}

/**
 * DRAFT → SHIPPED with shippedAt (default now). Idempotent on an already shipped
 * row: ALREADY_SHIPPED. The client's answer is not waited for — the agency
 * decides when it launches, and the page says before it does where the answer
 * stands — and an open question stays open.
 *
 * LAUNCHED, IT IS THE CLIENT'S TO READ, whatever they said of it: so it is
 * launched as the member read it (`seen`), and not with what a colleague has
 * typed since, nor over an answer that came in meanwhile.
 */
export async function shipVersion(
  ctx: ProjectCtx,
  versionId: string,
  launch: { readonly seen: VersionSeen; readonly shippedAt?: Date },
): Promise<{ shippedAt: Date }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, PERMISSION);
    const v = await loadVersion(tx, ctx.actor, versionId);
    const shippedAt = launch.shippedAt ?? new Date();
    const [launched] = await tx.projectVersion.updateManyAndReturn({
      where: { id: versionId, status: "DRAFT", ...asSeen(launch.seen) },
      data: { status: "SHIPPED", shippedAt },
      select: { version: true, approvalStatus: true },
    });
    if (!launched) return changedMeanwhile(tx, versionId, launch.seen, "launch");
    await record(tx, {
      action: "project_version.shipped",
      targetType: "ProjectVersion",
      targetId: versionId,
      metadata: {
        projectId: v.projectId,
        version: launched.version,
        shippedAt: shippedAt.toISOString(),
        approval: launched.approvalStatus,
      },
    });
    return { shippedAt };
  });
}
