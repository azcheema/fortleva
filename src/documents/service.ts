import { record, recordMany } from "@/audit/record";
import {
  softDeleteCommentsOn,
  type CascadeReason,
  type CascadeSubject,
  type WorkItemDeletedReason,
} from "@/comments/cascade";
import { accessibleCodes, parseEntitlements, requireAccess } from "@/entitlements/resolver";
import { assertInScope, scopeWhere, type MemberActor } from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { readApprovers, type Approver } from "@/clients/approvers";
import { fail, isDeadlock } from "@/lib/domain-error";
import { withTenant, type TenantDb } from "@/db";
import { attachmentDisposition } from "@/lib/http-download";
import { newId } from "@/lib/ids";
import { retryOnDeadlock } from "@/lib/retry";
import { getStorage } from "@/storage";

import { nameForVersion, validateUpload } from "./allowlist";
import { COMMITTED_WITHIN_MS } from "./upload-age";

/**
 * Documents & files (DATA_MODEL.md §6.8, SECURITY.md §5). Three layers:
 * FileObject (immutable blob, quota unit) → FileVersion → Document
 * (visibility-carrying). Upload = presign (PENDING, quota reserved) →
 * browser PUTs to the bucket → commit (HEAD-verify, COMMITTED +
 * storageUsedBytes + Document/FileVersion in ONE transaction). The
 * portal_gate policy on document is the data-layer guard; this module
 * adds the permission gates and the audit trail.
 */

export type Visibility = "INTERNAL" | "CLIENT_VISIBLE";

export type DocumentCtx = {
  readonly tenantId: string;
  /** From requireTenantContext() — never from form params. */
  readonly actor: MemberActor;
};

export class DocumentError extends Error {
  constructor(
    readonly code:
      | "CLIENT_REQUIRED" // CLIENT_VISIBLE without a client — the schema CHECK's twin
      | "ANCHOR_INTERNAL" // CLIENT_VISIBLE attachment on an item the client cannot see (2W-A; the trigger's twin)
      | "UPLOAD_MISSING" // commit: no bytes at the key
      | "UPLOAD_SIZE_MISMATCH" // commit: HEAD size ≠ presigned size
      | "NOT_PENDING", // commit: object already committed or deleted, or presigned too long ago
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "DocumentError";
  }
}

/** The one anchor type shipped so far (2W-A); the enum has more, each
 * arriving with its own slice. */
export type AttachAnchor = { type: "WORK_ITEM"; id: string };

/** Both-or-neither, refused loudly at the seam (zod refines the action
 * layer; a half-anchor reaching here is a programmer error). */
const anchorOf = (input: {
  attachedToType?: "WORK_ITEM";
  attachedToId?: string;
}): AttachAnchor | null => {
  if (!input.attachedToType && !input.attachedToId) return null;
  if (!input.attachedToType || !input.attachedToId) {
    throw new Error("attachedToType and attachedToId come together");
  }
  return { type: input.attachedToType, id: input.attachedToId };
};

/** How long an address in the storage takes one file's bytes (SECURITY.md §5). */
export const PUT_EXPIRES_SEC = 15 * 60;
const GET_EXPIRES_SEC = 60;

const memberPrincipal = (ctx: DocumentCtx) =>
  ({ type: "member", id: ctx.actor.memberId }) as const;

/** Where a file's bytes lie. The workspace first: a key says whose they are. */
export const storageKeyFor = (tenantId: string, fileObjectId: string): string =>
  `${tenantId}/${fileObjectId}`;

// ── Quota ────────────────────────────────────────────────────────────

/**
 * How many bytes this workspace may still store: `limits.maxStorageBytes`, less
 * the COMMITTED ones and what uploads on their way have reserved (PENDING). Null
 * where there is no limit.
 */
export async function storageRoom(tx: TenantDb, tenantId: string): Promise<number | null> {
  const tenant = await tx.tenant.findFirst({
    where: { id: tenantId },
    select: { entitlements: true, storageUsedBytes: true },
  });
  const max = parseEntitlements(tenant?.entitlements).limits.maxStorageBytes;
  if (max === null) return null;
  const pending = await tx.fileObject.aggregate({
    where: { status: "PENDING" },
    _sum: { sizeBytes: true },
  });
  return max - Number(tenant?.storageUsedBytes ?? 0n) - Number(pending._sum.sizeBytes ?? 0n);
}

/** Creation-time storage limit (AUTHZ.md §5 read-only grandfathering): these bytes must fit into what is left. */
export async function enforceStorageQuota(
  tx: TenantDb,
  tenantId: string,
  incomingBytes: number,
): Promise<void> {
  const room = await storageRoom(tx, tenantId);
  if (room !== null && incomingBytes > room) {
    deny("NOT_ENTITLED", `maxStorageBytes reached (${incomingBytes} bytes, room for ${Math.max(room, 0)})`);
  }
}

// ── Upload: presign → commit ─────────────────────────────────────────

export type CreateUploadInput = {
  name: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  clientId?: string | null;
  projectId?: string | null;
  visibility?: Visibility;
  /** 2W-A: anchor the document to a work item. clientId/projectId are
   * then DERIVED from the item — passing different ones is refused. */
  attachedToType?: "WORK_ITEM";
  attachedToId?: string;
};

export type CreateUploadResult = {
  fileObjectId: string;
  uploadUrl: string;
  /** Signed with the address: sent verbatim, or the storage refuses the bytes. */
  headers: Readonly<Record<string, string>>;
};

/**
 * Attachment target (Phase 2): a project document must sit in the
 * actor's project scope (and clientId, if given, must be the project's
 * client — else derived from it); a client-level document needs DIRECT
 * client scope. An ANCHORED document (2W-A) derives BOTH columns from
 * its work item — the anchor never authorizes anything (§10), but the
 * authorization columns must agree with it, so a caller passing
 * different ones is refused rather than silently corrected (the
 * `document_anchor_guard` trigger is the belt). Resolved inside the
 * transaction, before any row/presign.
 */
async function resolveTarget(
  tx: TenantDb,
  actor: MemberActor,
  clientId: string | null | undefined,
  projectId: string | null | undefined,
  anchor?: AttachAnchor | null,
): Promise<{ clientId: string | null; projectId: string | null; parentVisibility: Visibility | null }> {
  if (anchor) {
    const item = await tx.workItem.findFirst({
      where: { id: anchor.id, deletedAt: null },
      select: { clientId: true, projectId: true, visibility: true },
    });
    if (!item) deny("NOT_FOUND");
    await assertInScope(tx, actor, { projectId: item!.projectId });
    if (clientId && clientId !== item!.clientId) fail("CLIENT_MISMATCH");
    if (projectId && projectId !== item!.projectId) fail("CLIENT_MISMATCH");
    return { clientId: item!.clientId, projectId: item!.projectId, parentVisibility: item!.visibility };
  }
  if (projectId) {
    await assertInScope(tx, actor, { projectId });
    const p = await tx.project.findFirst({ where: { id: projectId }, select: { clientId: true } });
    if (!p) deny("NOT_FOUND");
    if (clientId && clientId !== p!.clientId) fail("CLIENT_MISMATCH");
    return { clientId: p!.clientId, projectId, parentVisibility: null };
  }
  if (clientId) {
    await assertInScope(tx, actor, { clientId });
    return { clientId, projectId: null, parentVisibility: null };
  }
  return { clientId: null, projectId: null, parentVisibility: null };
}

/** The child ≤ parent rule at the seam (2W-A): a CLIENT_VISIBLE
 * attachment needs a CLIENT_VISIBLE item; the trigger is the belt. */
const assertAnchorVisibility = (
  visibility: Visibility,
  parentVisibility: Visibility | null,
): void => {
  if (visibility === "CLIENT_VISIBLE" && parentVisibility === "INTERNAL") {
    throw new DocumentError("ANCHOR_INTERNAL", "the item is not client-visible");
  }
};

/**
 * Kinds of document that are NOT files of the Files pages, and so are never
 * listed, versioned, renamed, shared, signed off or deleted through this
 * service: a client REPORT is the client's Reports tab's (slice 115, C91 (b),
 * `./reports.ts`); a workspace EXPORT is Settings → Export's (slice 136b) —
 * the whole workspace's data, which only a holder of `tenant:export` may see
 * or download. Until slice 136b an EXPORT, having no client and no project,
 * was listed in Files to every holder of `document:view` and downloadable
 * there (the slice 136 security review's finding).
 */
const NOT_A_FILE = ["REPORT", "EXPORT"] as const;

/** Member-plane scope gate for an existing document row (NOT_FOUND outside scope). */
async function assertDocumentInScope(
  tx: TenantDb,
  actor: MemberActor,
  doc: { clientId: string | null; projectId: string | null },
): Promise<void> {
  if (doc.projectId) await assertInScope(tx, actor, { projectId: doc.projectId });
  else if (doc.clientId) await assertInScope(tx, actor, { clientId: doc.clientId });
}

/** What `isArchived` reads of what a file belongs to. */
const ARCHIVE_OF = {
  client: { select: { status: true } },
  project: { select: { archivedAt: true } },
} as const;

/** The client or the project is archived: nothing new is put on it, and nobody there is asked anything. */
const isArchived = (doc: {
  client: { status: string } | null;
  project: { archivedAt: Date | null } | null;
}): boolean => doc.client?.status === "ARCHIVED" || Boolean(doc.project?.archivedAt);

const assertVisibilityTarget = (
  visibility: Visibility,
  clientId: string | null | undefined,
): void => {
  if (visibility === "CLIENT_VISIBLE" && !clientId) {
    throw new DocumentError("CLIENT_REQUIRED", "a client-visible document needs a client");
  }
};

/**
 * Step 1: allowlist + quota + PENDING FileObject + presigned PUT.
 * The Document itself is NOT created yet — no row, no file (§5).
 */
export async function createUpload(
  ctx: DocumentCtx,
  input: CreateUploadInput,
): Promise<CreateUploadResult> {
  const { name, contentType } = validateUpload(input);
  const anchor = anchorOf(input);
  // Anchored: the client comes from the item, checked inside the tx.
  if (!anchor) assertVisibilityTarget(input.visibility ?? "INTERNAL", input.clientId ?? input.projectId);
  if (!/^[0-9a-f]{64}$/i.test(input.sha256)) {
    throw new Error("createUpload: sha256 must be 64 hex chars");
  }

  const fileObjectId = newId();
  const key = storageKeyFor(ctx.tenantId, fileObjectId);

  await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:upload");
    const target = await resolveTarget(tx, ctx.actor, input.clientId, input.projectId, anchor);
    if (anchor && input.visibility) assertAnchorVisibility(input.visibility, target.parentVisibility);
    await enforceStorageQuota(tx, ctx.tenantId, input.sizeBytes);
    await tx.fileObject.create({
      data: {
        id: fileObjectId,
        tenantId: ctx.tenantId,
        r2Key: key,
        sha256: input.sha256.toLowerCase(),
        sizeBytes: BigInt(input.sizeBytes),
        contentType,
        originalFilename: name,
        status: "PENDING",
        createdByMemberId: ctx.actor.memberId,
      },
    });
  });

  const presigned = await getStorage().presignPut(key, {
    contentType,
    contentLength: input.sizeBytes,
    sha256: input.sha256,
    expiresSec: PUT_EXPIRES_SEC,
  });
  return { fileObjectId, uploadUrl: presigned.url, headers: presigned.headers };
}

type CommittedObject = {
  id: string;
  sizeBytes: number;
  originalFilename: string | null;
  contentType: string;
};

/**
 * HEAD-verify then flip PENDING → COMMITTED inside `tx`, incrementing
 * Tenant.storageUsedBytes and recording file.uploaded. Size mismatch or
 * missing bytes ⇒ refused — the presigned size is what quota was checked with.
 *
 * A REFUSED COMMIT TOUCHES NOTHING (slice 146): the upload stays PENDING, keeps
 * its share of the storage and can be committed after all, once its bytes are
 * there. Its presigned URL works for a while yet, so a row given up here would let
 * bytes in afterwards that nobody counts and nobody clears; and a commit asked a
 * second time could delete what the first had just recorded. The hourly run clears
 * what is left of it a day later (`src/jobs/expire-pending-uploads.ts`).
 *
 * Exported for `./reports.ts` (slice 115), whose report commit is this same
 * HEAD-verify with its own row — never a second copy of it.
 */
export async function commitFileObject<T>(
  ctx: DocumentCtx,
  fileObjectId: string,
  work: (tx: TenantDb, obj: CommittedObject) => Promise<T>,
): Promise<T> {
  const storage = getStorage();

  // Pass 1: authorize + find the pending object (permission before existence).
  const pending = await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:upload");
    // The member's OWN upload, a plain file (slice 112c's security review): a
    // placeholder is presigned for one member, and a contract's is not a
    // document to be committed by someone who learned its id.
    const obj = await tx.fileObject.findFirst({ where: { id: fileObjectId, kind: "GENERAL", createdByMemberId: ctx.actor.memberId } });
    if (!obj) deny("NOT_FOUND");
    if (obj!.status !== "PENDING") throw new DocumentError("NOT_PENDING", obj!.status);
    return { key: obj!.r2Key, sizeBytes: Number(obj!.sizeBytes) };
  });

  // HEAD outside any transaction: network I/O never holds a tx open.
  const head = await storage.head(pending.key);
  if (!head) throw new DocumentError("UPLOAD_MISSING", "no bytes at the presigned key");
  if (head.sizeBytes !== pending.sizeBytes) {
    throw new DocumentError("UPLOAD_SIZE_MISMATCH", `expected ${pending.sizeBytes}, found ${head.sizeBytes}`);
  }

  // Pass 2: commit + caller's rows + audit — ONE transaction.
  return withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:upload");
    const flipped = await tx.fileObject.updateMany({
      where: {
        id: fileObjectId,
        status: "PENDING",
        kind: "GENERAL",
        createdByMemberId: ctx.actor.memberId,
        // The hourly run deletes the bytes of one that has waited an hour longer.
        createdAt: { gt: new Date(Date.now() - COMMITTED_WITHIN_MS) },
      },
      data: { status: "COMMITTED", committedAt: new Date() },
    });
    if (flipped.count !== 1) throw new DocumentError("NOT_PENDING", "raced, or too late");
    const obj = await tx.fileObject.findFirstOrThrow({ where: { id: fileObjectId } });
    await tx.tenant.update({
      where: { id: ctx.tenantId },
      data: { storageUsedBytes: { increment: obj.sizeBytes } },
    });
    await record(tx, {
      action: "file.uploaded",
      targetType: "FileObject",
      targetId: obj.id,
      metadata: { sizeBytes: Number(obj.sizeBytes), contentType: obj.contentType },
    });
    return work(tx, {
      id: obj.id,
      sizeBytes: Number(obj.sizeBytes),
      originalFilename: obj.originalFilename,
      contentType: obj.contentType,
    });
  });
}

/**
 * What kind of file a member may SAY a document is (DATA_MODEL §6.8
 * `DocumentKind`): a deliverable — client-approvable output, grouped
 * first on the portal's "Files & deliverables" and an event on the
 * Client Timeline for every version — or just a file. REPORT and EXPORT
 * have writers of their own and are not a choice the upload form offers:
 * EXPORT is `src/export`'s, and REPORT — since Phase 6 slice 115 the
 * client's monthly report file — is `./reports.ts`'s, which the paths in
 * this file refuse for a REPORT row.
 */
export type UploadKind = "GENERAL" | "DELIVERABLE";

export type CommitUploadInput = {
  fileObjectId: string;
  /** Defaults to the original filename recorded at presign. */
  name?: string;
  clientId?: string | null;
  projectId?: string | null;
  /** INTERNAL is the default everywhere (§5); CLIENT_VISIBLE needs
   * clientId. An ANCHORED document with no explicit choice inherits its
   * work item's visibility (DATA_MODEL §10). */
  visibility?: Visibility;
  /** GENERAL unless the member marks it a deliverable (Phase 3, the portal files slice). */
  kind?: UploadKind;
  /** 2W-A: see CreateUploadInput. */
  attachedToType?: "WORK_ITEM";
  attachedToId?: string;
};

/** Step 2 (new document): COMMITTED + Document + FileVersion 1. */
export async function commitUpload(
  ctx: DocumentCtx,
  input: CommitUploadInput,
): Promise<{ documentId: string }> {
  const anchor = anchorOf(input);
  if (!anchor) assertVisibilityTarget(input.visibility ?? "INTERNAL", input.clientId ?? input.projectId);
  const documentId = newId();

  await commitFileObject(ctx, input.fileObjectId, async (tx, obj) => {
    const target = await resolveTarget(tx, ctx.actor, input.clientId, input.projectId, anchor);
    // Defaulted from the parent AT CREATION (§10); its own column after.
    const visibility = input.visibility ?? target.parentVisibility ?? "INTERNAL";
    if (anchor) assertAnchorVisibility(visibility, target.parentVisibility);
    const name = (input.name ?? obj.originalFilename ?? "untitled").trim() || "untitled";
    const kind: UploadKind = input.kind ?? "GENERAL";
    await tx.document.create({
      data: {
        id: documentId,
        tenantId: ctx.tenantId,
        clientId: target.clientId,
        projectId: target.projectId,
        name,
        kind,
        visibility,
        attachedToType: anchor?.type ?? null,
        attachedToId: anchor?.id ?? null,
        createdByMemberId: ctx.actor.memberId,
        versions: {
          create: {
            versionNumber: 1,
            fileObjectId: obj.id,
            uploadedByMemberId: ctx.actor.memberId,
          },
        },
      },
    });
    await record(tx, {
      action: "document.created",
      targetType: "Document",
      targetId: documentId,
      metadata: {
        name,
        kind,
        visibility,
        fileObjectId: obj.id,
        clientId: target.clientId,
        projectId: target.projectId,
        ...(anchor ? { attachedToType: anchor.type, attachedToId: anchor.id } : {}),
      },
    });
  });

  return { documentId };
}

/**
 * Step 2 (existing document): COMMITTED + FileVersion N+1.
 *
 * A NEW VERSION VOIDS AN OPEN ASK (DATA_MODEL §6.8): a PENDING sign-off
 * goes back to NOT_REQUESTED, because the client must not approve bytes
 * they never saw — the ask named `approvalVersionNumber`, and that
 * number is no longer the newest. A DECISION stands: it is pinned to the
 * number it was about, which is what that column exists to answer, and
 * staff ask again for the new version when they want it signed off.
 *
 * THE VOID IS DECIDED BY THE DATABASE, NOT BY A PRE-READ: the reset is
 * `updateMany … WHERE approval_status = 'PENDING'`, so a contact whose
 * decision commits between this transaction's read and its write does
 * not leave the row NOT_REQUESTED with a decision on it (the CHECK would
 * have refused the whole upload — a security review traced the race).
 * Zero rows means the ask was answered first and the decision stands.
 * When it DOES void, it is audited (`document.approval_voided`): an ask
 * vanishing from the client's card is a change a person can see, and an
 * operator asked why must find it in the log.
 *
 * `seen` IS THE FILE AS THE MEMBER HAD IT BEFORE THEM (slice 153). Shared meanwhile,
 * the new version would be in front of the client the moment it is there; with a
 * newer version meanwhile, it would put a colleague's work out of sight unread, or
 * be the same file twice after an answer that was lost on the way. Both are refused.
 * THE ROW IS TAKEN FIRST, by the write that asks this: of two versions at once the
 * second waits and is told, and `changeVisibility`, which counts the versions after
 * its own write, waits for this one or is waited for.
 *
 * Answers with the name it has now (`nameForVersion`), and whether a question to the
 * client was taken back with it, for the page that did not show one.
 */
export async function addVersion(
  ctx: DocumentCtx,
  input: { documentId: string; fileObjectId: string; seen: SeenFile; note?: string },
): Promise<{ versionNumber: number; name: string; askTakenBack: boolean }> {
  const versionNumber = input.seen.version + 1;
  return commitFileObject(ctx, input.fileObjectId, async (tx, obj) => {
    const doc = await tx.document.findFirst({
      // Never a workspace EXPORT (slice 136b, NOT_A_FILE), nor a client REPORT (slice 115): a report has no new versions — it
      // is hidden or deleted and uploaded again (`./reports.ts`).
      where: { id: input.documentId, deletedAt: null, kind: { notIn: [...NOT_A_FILE] } },
      select: { id: true, clientId: true, projectId: true, ...ARCHIVE_OF },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    if (isArchived(doc!)) fail("ARCHIVED");
    const [taken] = await tx.document.updateManyAndReturn({
      where: { id: doc!.id, deletedAt: null, visibility: input.seen.visibility },
      data: { updatedAt: new Date() },
      select: { name: true },
    });
    if (!taken || (await newestVersionNumber(tx, doc!.id)) !== input.seen.version) fail("FILE_CHANGED");
    await tx.fileVersion.create({
      data: {
        tenantId: ctx.tenantId,
        documentId: doc!.id,
        versionNumber,
        fileObjectId: obj.id,
        note: input.note?.trim() || null,
        uploadedByMemberId: ctx.actor.memberId,
      },
    });
    // Always asked of the database, never gated on the read above: an
    // ask that opened between that read and this statement is voided
    // too, so no ask can be pinned to a version older than the newest.
    const voided = await tx.document.updateMany({
      where: { id: doc!.id, approvalStatus: "PENDING" },
      data: { approvalStatus: "NOT_REQUESTED", approvalRequestedAt: null, approvalVersionNumber: null },
    });
    if (voided.count === 1) {
      await record(tx, {
        action: "document.approval_voided",
        targetType: "Document",
        targetId: doc!.id,
        metadata: { clientId: doc!.clientId, projectId: doc!.projectId, newVersionNumber: versionNumber },
      });
    }
    await record(tx, {
      action: "document.version_added",
      targetType: "Document",
      targetId: doc!.id,
      metadata: {
        versionNumber,
        fileObjectId: obj.id,
        visibility: input.seen.visibility,
        clientId: doc!.clientId,
        projectId: doc!.projectId,
      },
    });
    const name = nameForVersion(taken!.name, obj.originalFilename ?? "");
    if (name !== taken!.name) {
      await tx.document.update({ where: { id: doc!.id }, data: { name }, select: { id: true } });
      await record(tx, {
        action: "document.renamed",
        targetType: "Document",
        targetId: doc!.id,
        metadata: { from: taken!.name, to: name, versionNumber },
      });
    }
    return { versionNumber, name, askTakenBack: voided.count === 1 };
  });
}

/** A file as a page showed it: who could open it, and its newest version. */
export type SeenFile = { readonly visibility: Visibility; readonly version: number };

/**
 * What a member had read when they asked the client about a file: which version was
 * the newest, and which answer stood there (when it was given; null for none).
 */
export type AskedAsSeen = { readonly version: number; readonly answeredAt: Date | null };

/** 0 before the first. Read by whoever already holds the document's row. */
async function newestVersionNumber(tx: TenantDb, documentId: string): Promise<number> {
  const newest = await tx.fileVersion.findFirst({
    where: { documentId },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true },
  });
  return newest?.versionNumber ?? 0;
}

/**
 * ASK THE CLIENT TO APPROVE A DELIVERABLE (Phase 3, DATA_MODEL §6.8,
 * mirroring `requestVersionSignoff`): NOT_REQUESTED or CHANGES_REQUESTED
 * — or APPROVED at an OLDER version than the newest — → PENDING, with
 * `approvalVersionNumber` stamped to the newest COMMITTED version, so
 * "what exactly was the client asked about" is a column and not a
 * guess. The previous decision and its note are cleared with the ask.
 * `document:edit` — the code that uploads the next version is the code
 * that asks about it. Audited `document.approval_requested`.
 *
 * Refused where the client could not see or fetch the row: not a
 * DELIVERABLE, not CLIENT_VISIBLE, a project whose portal is off or
 * that is archived (or its client is), or a file with no committed bytes yet. Refused as
 * already open on PENDING, and as nothing-to-ask when the newest version
 * is the one the client already approved.
 *
 * AND REFUSED WHEN IT IS NOT WHAT THE MEMBER HAD BEFORE THEM (slice 153; `VersionSeen`
 * of `@/projects/versions` is the same rule for a version). The client would be asked
 * about a colleague's file nobody here has looked at; and asking again takes their last
 * answer away, words and all, which must have been read. THE ROW IS TAKEN FIRST, by the
 * write itself, and the versions counted after it, as `addVersion` does: of the two at
 * once the second waits, and is told.
 *
 * `approvers` is who can answer (slice 152): a client with nobody who may is
 * asked all the same, and the member is told that nobody can.
 */
export async function requestDocumentSignoff(
  ctx: DocumentCtx,
  documentId: string,
  seen: AskedAsSeen,
): Promise<{ requestedAt: Date; versionNumber: number; approvers: Approver[] }> {
  return withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:edit");
    const doc = await tx.document.findFirst({
      // Never a workspace EXPORT (slice 136b, NOT_A_FILE), nor a client REPORT (slice 115; the security review's NIT-2): the
      // answer for one is NOT_FOUND, as on every other Files path — not "not a
      // deliverable", which would say it exists to a member without `report:view`.
      where: { id: documentId, deletedAt: null, kind: { notIn: [...NOT_A_FILE] } },
      select: {
        id: true,
        clientId: true,
        projectId: true,
        kind: true,
        visibility: true,
        portalEnabled: true,
        approvalStatus: true,
        approvalVersionNumber: true,
        ...ARCHIVE_OF,
        versions: {
          where: { fileObject: { status: "COMMITTED" } },
          orderBy: { versionNumber: "desc" },
          take: 1,
          select: { versionNumber: true },
        },
      },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    if (doc!.kind !== "DELIVERABLE") fail("SIGNOFF_NOT_SHAREABLE", "not a deliverable");
    if (doc!.visibility !== "CLIENT_VISIBLE" || !doc!.portalEnabled) fail("SIGNOFF_NOT_SHAREABLE", "not shared");
    if (isArchived(doc!)) fail("ARCHIVED");
    const newest = doc!.versions[0]?.versionNumber;
    if (newest === undefined) fail("SIGNOFF_NOT_SHAREABLE", "no committed version");
    if (doc!.approvalStatus === "PENDING") fail("SIGNOFF_ALREADY_REQUESTED");
    if (doc!.approvalStatus === "APPROVED" && doc!.approvalVersionNumber === newest) {
      fail("SIGNOFF_ALREADY_APPROVED");
    }
    const requestedAt = new Date();
    const { count } = await tx.document.updateMany({
      where: {
        id: doc!.id,
        deletedAt: null,
        visibility: "CLIENT_VISIBLE",
        approvalStatus: { not: "PENDING" },
        approvalDecidedAt: seen.answeredAt,
      },
      data: {
        approvalStatus: "PENDING",
        approvalRequestedAt: requestedAt,
        approvalDecidedAt: null,
        approvalByContactId: null,
        approvalNote: null,
        approvalVersionNumber: seen.version,
      },
    });
    if (count === 0) await refuseAsChanged(tx, doc!.id, seen);
    if ((await newestVersionNumber(tx, doc!.id)) !== seen.version) fail("FILE_CHANGED");
    await record(tx, {
      action: "document.approval_requested",
      targetType: "Document",
      targetId: doc!.id,
      metadata: {
        clientId: doc!.clientId,
        projectId: doc!.projectId,
        versionNumber: seen.version,
        // An answer goes by its moment, so this is the one the write took away; without one it was not asked.
        previous: seen.answeredAt === null ? "NOT_REQUESTED" : doc!.approvalStatus,
      },
    });
    // A shared file has a client (`changeVisibility`, and the row's own CHECK).
    const approvers = doc!.clientId === null ? [] : await readApprovers(tx, ctx.tenantId, doc!.clientId);
    return { requestedAt, versionNumber: seen.version, approvers };
  });
}

/** Why a file was not as the member had seen it. */
async function refuseAsChanged(tx: TenantDb, documentId: string, seen: AskedAsSeen): Promise<never> {
  const now = await tx.document.findFirst({
    where: { id: documentId, deletedAt: null },
    select: { approvalStatus: true, approvalDecidedAt: true },
  });
  if (now?.approvalStatus === "PENDING") fail("SIGNOFF_ALREADY_REQUESTED");
  const answered = now?.approvalDecidedAt ?? null;
  if (answered !== null && answered.getTime() !== seen.answeredAt?.getTime()) fail("SIGNOFF_ALREADY_ANSWERED");
  return fail("FILE_CHANGED");
}

/**
 * TAKE THE QUESTION BACK (slice 152): PENDING → NOT_REQUESTED. The file stays
 * where the client sees it; there is nothing to answer about it any more. The
 * twin of `withdrawVersionSignoff`, whose header says what a client who was
 * quicker means. Audited `document.approval_withdrawn` — a word of its own,
 * beside the `document.approval_voided` of a new version uploaded meanwhile.
 */
export async function withdrawDocumentSignoff(ctx: DocumentCtx, documentId: string): Promise<{ withdrawn: boolean }> {
  return withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:edit");
    const doc = await tx.document.findFirst({
      where: { id: documentId, deletedAt: null, kind: { notIn: [...NOT_A_FILE] } },
      select: { id: true, clientId: true, projectId: true, approvalVersionNumber: true },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    const { count } = await tx.document.updateMany({
      where: { id: doc!.id, approvalStatus: "PENDING" },
      data: { approvalStatus: "NOT_REQUESTED", approvalRequestedAt: null, approvalVersionNumber: null },
    });
    if (count === 0) {
      const now = await tx.document.findFirst({ where: { id: doc!.id }, select: { approvalStatus: true } });
      if (now && now.approvalStatus !== "NOT_REQUESTED") fail("SIGNOFF_ALREADY_ANSWERED");
      return { withdrawn: false };
    }
    await record(tx, {
      action: "document.approval_withdrawn",
      targetType: "Document",
      targetId: doc!.id,
      metadata: {
        clientId: doc!.clientId,
        projectId: doc!.projectId,
        versionNumber: doc!.approvalVersionNumber,
      },
    });
    return { withdrawn: true };
  });
}

// ── Read side ────────────────────────────────────────────────────────

export type DocumentListItem = {
  id: string;
  name: string;
  /** GENERAL or DELIVERABLE in practice — `listDocuments` never lists a REPORT or an EXPORT (`NOT_A_FILE`); the table marks a deliverable. */
  kind: "GENERAL" | "DELIVERABLE" | "REPORT" | "EXPORT";
  visibility: Visibility;
  clientId: string | null;
  projectId: string | null;
  /** The project or the client it belongs to is archived: nothing new is put on it. */
  archived: boolean;
  /** Whose it is, in the list that spans them all: null for one of the workspace's own. */
  place: DocumentPlace | null;
  /** Set when somebody at the client sent the newest version (slice 153): their name, or null once they are deleted. */
  sentBy: { name: string | null } | null;
  versionCount: number;
  latestVersion: number;
  sizeBytes: number;
  contentType: string;
  updatedAt: Date;
  /** Sign-off (Phase 3, DELIVERABLE only): where the ask stands and the client's answer, with the version it was about. */
  approvalStatus: "NOT_REQUESTED" | "PENDING" | "APPROVED" | "CHANGES_REQUESTED";
  approvalVersionNumber: number | null;
  approvalDecidedAt: Date | null;
  /** The contact who decided, by NAME — resolved on the member plane. */
  approvalByName: string | null;
  approvalNote: string | null;
};

/** By name, as far as the member may open the pages those names stand on (`client:view`, `project:view`). */
export type DocumentPlace = {
  client: string | null;
  /** Null for a file of the client's own as well, on no project. */
  project: { key: string; name: string } | null;
};

export type DocumentFilter = {
  /** Client-level documents of one client (projectId null). */
  clientId?: string;
  /** Documents of one project. */
  projectId?: string;
  /** Documents anchored to one work item (2W-A). The anchor never
   * authorizes — the row's own clientId/projectId compose the scope. */
  attachedToWorkItemId?: string;
};

/**
 * document:view. Tenant-internal documents (no client) are visible to
 * every holder; client/project documents compose the actor's scope
 * (AUTHZ.md §4): direct client assignment for client-level rows, the
 * project axis for project rows. Zero assignments ⇒ only tenant-internal.
 */
export async function listDocuments(
  ctx: DocumentCtx,
  filter: DocumentFilter = {},
): Promise<DocumentListItem[]> {
  return withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:view");
    const scope = await scopeWhere(tx, ctx.actor, {
      clientField: "clientId",
      projectField: "projectId",
    });
    const where = filter.attachedToWorkItemId
      ? { attachedToType: "WORK_ITEM" as const, attachedToId: filter.attachedToWorkItemId, ...scope }
      : filter.projectId
        ? { projectId: filter.projectId, ...scope }
        : filter.clientId
          ? { clientId: filter.clientId, projectId: null, ...scope }
          : { OR: [{ clientId: null }, { clientId: { not: null }, ...scope }] };
    const rows = await tx.document.findMany({
      // Never a workspace EXPORT (slice 136b, NOT_A_FILE), nor a client REPORT (slice 115, C91 (b)): reports are listed only
      // on the client's Reports tab (`./reports.ts`), so no file appears in
      // two places with two sets of controls.
      where: { deletedAt: null, kind: { notIn: [...NOT_A_FILE] }, ...where },
      orderBy: { updatedAt: "desc" },
      include: {
        client: { select: { name: true, status: true } },
        project: { select: { key: true, name: true, archivedAt: true } },
        _count: { select: { versions: true } },
        versions: {
          orderBy: { versionNumber: "desc" },
          take: 1,
          include: { fileObject: { select: { sizeBytes: true, contentType: true } } },
        },
      },
    });
    // The NAMES of the client's people here, who decided and who sent, in one
    // sequential statement for the whole page (both columns are attribution
    // with no FK).
    const contactIds = [
      ...new Set(
        rows
          .flatMap((d) => [d.approvalByContactId, d.versions[0]?.uploadedByContactId ?? null])
          .filter((v): v is string => v !== null),
      ),
    ];
    const contacts = contactIds.length
      ? await tx.contact.findMany({ where: { id: { in: contactIds } }, select: { id: true, name: true } })
      : [];
    const contactName = new Map(contacts.map((c) => [c.id, c.name]));
    // Asked only where the list spans them all: every other one stands on that very page.
    const spansAll = !filter.attachedToWorkItemId && !filter.projectId && !filter.clientId;
    const named = spansAll
      ? await accessibleCodes(tx, ctx.tenantId, ctx.actor, ["client:view", "project:view"])
      : new Set<string>();
    return rows.map((d) => {
      const latest = d.versions[0];
      return {
        id: d.id,
        name: d.name,
        kind: d.kind,
        visibility: d.visibility,
        clientId: d.clientId,
        projectId: d.projectId,
        archived: isArchived(d),
        place:
          spansAll && d.client
            ? {
                client: named.has("client:view") ? d.client.name : null,
                project: d.project && named.has("project:view") ? { key: d.project.key, name: d.project.name } : null,
              }
            : null,
        sentBy: latest?.uploadedByContactId ? { name: contactName.get(latest.uploadedByContactId) ?? null } : null,
        versionCount: d._count.versions,
        latestVersion: latest?.versionNumber ?? 0,
        sizeBytes: Number(latest?.fileObject.sizeBytes ?? 0n),
        contentType: latest?.fileObject.contentType ?? "application/octet-stream",
        updatedAt: d.updatedAt,
        approvalStatus: d.approvalStatus,
        approvalVersionNumber: d.approvalVersionNumber,
        approvalDecidedAt: d.approvalDecidedAt,
        approvalByName: d.approvalByContactId ? (contactName.get(d.approvalByContactId) ?? null) : null,
        approvalNote: d.approvalNote,
      };
    });
  });
}

/**
 * Resolve the latest version of a document for download UNDER THE
 * CURRENT PRINCIPAL and record file.downloaded in the same tx. Runs on
 * whatever principal `tx` was opened with — for a contact the
 * portal_gate policy hides INTERNAL rows, so an INTERNAL document
 * resolves to NOT_FOUND (existence must not leak, AUTHZ.md §4).
 */
export async function resolveDownload(
  tx: TenantDb,
  documentId: string,
): Promise<{ key: string; filename: string; contentType: string; versionNumber: number }> {
  const doc = await tx.document.findFirst({
    where: { id: documentId, deletedAt: null },
    select: {
      id: true,
      name: true,
      kind: true,
      versions: {
        orderBy: { versionNumber: "desc" },
        take: 1,
        select: {
          versionNumber: true,
          fileObject: { select: { r2Key: true, status: true, contentType: true } },
        },
      },
    },
  });
  const latest = doc?.versions[0];
  if (!doc || !latest || latest.fileObject.status !== "COMMITTED") deny("NOT_FOUND");
  await record(tx, {
    action: "file.downloaded",
    targetType: "Document",
    targetId: doc!.id,
    metadata: { versionNumber: latest!.versionNumber },
  });
  // A tenant export leaving the building is a data-egress event of its
  // own (SECURITY.md §7 "export.*"), on top of the ordinary file row.
  if (doc!.kind === "EXPORT") {
    await record(tx, {
      action: "export.downloaded",
      targetType: "Document",
      targetId: doc!.id,
      metadata: { versionNumber: latest!.versionNumber },
    });
  }
  return {
    key: latest!.fileObject.r2Key,
    filename: doc!.name,
    contentType: latest!.fileObject.contentType,
    versionNumber: latest!.versionNumber,
  };
}

/** Short-lived, attachment-only, off-origin download link (§5). */
export async function getDownloadUrl(
  ctx: DocumentCtx,
  documentId: string,
): Promise<{ url: string; filename: string }> {
  const target = await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:view");
    const doc = await tx.document.findFirst({
      // Never a workspace EXPORT (slice 136b): its download is Settings →
      // Export's (`getExportDownloadUrl`), under `tenant:export`. Not found
      // here, exactly as a missing id — so nothing tells a member without the
      // code that an export exists. Before, `document:view` and the (empty)
      // scope below were all it asked.
      where: { id: documentId, deletedAt: null, kind: { not: "EXPORT" } },
      select: { clientId: true, projectId: true, kind: true },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    // A client REPORT is a document AND a report (slice 115): its download
    // asks `report:view` too, so the reports module switched off closes it.
    if (doc!.kind === "REPORT") await requireAccess(tx, ctx.tenantId, ctx.actor, "report:view");
    return resolveDownload(tx, documentId);
  });
  return presignDownload(target);
}

/**
 * A workspace EXPORT's download (slice 136b) — Settings → Export's, never
 * Files': `tenant:export` and NOTHING ELSE. ✦, so a stale second factor steps
 * up and never lets it through; and `core`, so no module switched off — the
 * documents module included — can stand between an owner and the continuity
 * export (the 136b review's L3). Asked before the row is read, so a member
 * without the code learns nothing of which ids are exports.
 */
export async function getExportDownloadUrl(
  ctx: DocumentCtx,
  documentId: string,
): Promise<{ url: string; filename: string }> {
  const target = await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "tenant:export");
    const doc = await tx.document.findFirst({
      where: { id: documentId, kind: "EXPORT", deletedAt: null },
      select: { id: true },
    });
    if (!doc) deny("NOT_FOUND");
    return resolveDownload(tx, documentId);
  });
  return presignDownload(target);
}

/** Short-lived, attachment-only, off-origin (§5) — both downloads' last step. */
async function presignDownload(target: { key: string; filename: string; contentType: string }): Promise<{ url: string; filename: string }> {
  const url = await getStorage().presignGet(target.key, {
    expiresSec: GET_EXPIRES_SEC,
    responseContentDisposition: attachmentDisposition(target.filename),
    responseContentType: target.contentType,
  });
  return { url, filename: target.filename };
}

// ── Mutations on Document ────────────────────────────────────────────

export async function renameDocument(
  ctx: DocumentCtx,
  documentId: string,
  name: string,
): Promise<void> {
  const next = name.trim();
  if (!next || next.length > 255) throw new Error("renameDocument: invalid name");
  await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:edit");
    const doc = await tx.document.findFirst({
      // Never a client REPORT (slice 115: its name is `editReport`'s) nor a
      // workspace EXPORT (slice 136b) — `NOT_A_FILE`.
      where: { id: documentId, deletedAt: null, kind: { notIn: [...NOT_A_FILE] } },
      select: { id: true, name: true, clientId: true, projectId: true },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    await tx.document.update({ where: { id: doc!.id }, data: { name: next } });
    await record(tx, {
      action: "document.renamed",
      targetType: "Document",
      targetId: doc!.id,
      metadata: { from: doc!.name, to: next },
    });
  });
}

/**
 * Flip INTERNAL ⇄ CLIENT_VISIBLE — the audited worst-bug lever (§5).
 *
 * To SHARE one, the member names the version they had before them (slice 153): the
 * client opens the newest, and a colleague may have put a draft there since the
 * page was drawn. To HIDE one, nothing is asked.
 */
export function changeVisibility(ctx: DocumentCtx, documentId: string, visibility: "INTERNAL"): Promise<void>;
export function changeVisibility(
  ctx: DocumentCtx,
  documentId: string,
  visibility: Visibility,
  seenVersion: number,
): Promise<void>;
export async function changeVisibility(
  ctx: DocumentCtx,
  documentId: string,
  visibility: Visibility,
  seenVersion?: number,
): Promise<void> {
  // RETRIED ON A DEADLOCK, and told when every attempt is spent (Phase 3
  // slice 72). An attachment's flip locks the document and then its task
  // (`document_anchor_guard`'s FOR SHARE); the sharing UI's cascade
  // (`src/modules/work/visibility.ts`) and `deleteItem` lock the task and
  // then its documents, so the two orders can cycle and Postgres aborts
  // one side. The cascade retries; before this, a flip chosen as the
  // victim reached the member as an unmapped error — a 500 on the very
  // control that makes a file private (rank-lock.ts has the list).
  try {
    await retryOnDeadlock(() => changeVisibilityOnce(ctx, documentId, visibility, seenVersion));
  } catch (e) {
    if (isDeadlock(e)) fail("VISIBILITY_BUSY", "deadlock");
    throw e;
  }
}

async function changeVisibilityOnce(
  ctx: DocumentCtx,
  documentId: string,
  visibility: Visibility,
  seenVersion: number | undefined,
): Promise<void> {
  await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:change_visibility");
    const doc = await tx.document.findFirst({
      // Never a workspace EXPORT (slice 136b, NOT_A_FILE), nor a client REPORT (slice 115): a report is published and hidden
      // only by `./reports.ts`, the one writer that stamps
      // `report_published_at` and tells the client's people.
      where: { id: documentId, deletedAt: null, kind: { notIn: [...NOT_A_FILE] } },
      select: {
        id: true,
        clientId: true,
        projectId: true,
        visibility: true,
        attachedToType: true,
        attachedToId: true,
      },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    assertVisibilityTarget(visibility, doc!.clientId);
    if (doc!.visibility === visibility) return;
    // 2W-A: flipping an ATTACHMENT visible needs a visible parent — the
    // typed refusal here, the trigger as the belt (a raw P0001 would
    // rethrow past the action's message mapping).
    if (visibility === "CLIENT_VISIBLE" && doc!.attachedToType === "WORK_ITEM" && doc!.attachedToId) {
      const item = await tx.workItem.findFirst({
        where: { id: doc!.attachedToId, deletedAt: null },
        select: { visibility: true },
      });
      assertAnchorVisibility(visibility, item?.visibility ?? "INTERNAL");
    }
    await tx.document.update({ where: { id: doc!.id }, data: { visibility } });
    // After the write, which holds the row: `addVersion` takes it first as well, so
    // no version can come between this and the client.
    if (visibility === "CLIENT_VISIBLE" && (await newestVersionNumber(tx, doc!.id)) !== seenVersion) fail("FILE_CHANGED");
    await record(tx, {
      action: "document.visibility_changed",
      targetType: "Document",
      targetId: doc!.id,
      metadata: { from: doc!.visibility, to: visibility },
    });
  });
}

/** Soft delete: the row and its versions stay (export; a file a TASK's
 * deletion took comes back with the task from its project's bin, slice
 * 126 — a file deleted on its own has no way back yet); bytes stay metered
 * until a hard-delete job reclaims them. */
export async function softDeleteDocument(ctx: DocumentCtx, documentId: string): Promise<void> {
  await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "document:delete");
    const doc = await tx.document.findFirst({
      // Never a workspace EXPORT (slice 136b, NOT_A_FILE), nor a client REPORT (slice 115): deleting one asks `report:delete`
      // as well — `deleteReport` in `./reports.ts`.
      where: { id: documentId, deletedAt: null, kind: { notIn: [...NOT_A_FILE] } },
      select: { id: true, clientId: true, projectId: true },
    });
    if (!doc) deny("NOT_FOUND");
    await assertDocumentInScope(tx, ctx.actor, doc!);
    const taken = await softDeleteDocumentsInTx(tx, ctx.tenantId, [doc!.id], new Date());
    // Another transaction deleted it between the read above and here:
    // their cascade owns it. NOT_FOUND, the same answer `deleteItem`
    // gives for the same race — a delete that reports success while
    // writing no audit row would be the odd one out.
    if (taken.length === 0) deny("NOT_FOUND");
  });
}

/**
 * Why a job-drafted monthly report was removed: the member MADE the same
 * month again, with their words (Phase 7 slice 120, founder decision C96
 * (d)); `replacedBy` is the new report. On the `document.deleted` row, so a
 * log reader sees why a member without `document:delete` removed one.
 */
export type ReplacedDraftReason = { readonly reason: "replaced_draft"; readonly replacedBy: string };

/**
 * The transaction-level soft delete both deleters share: the member's
 * own `softDeleteDocument` above, and `deleteItem`'s attachment cascade
 * in the work module (attachments live the life of their parent,
 * DATA_MODEL §10). The caller has already gated and scoped; this only
 * mutates and records.
 *
 * The row and its versions stay. Its COMMENTS go with it — on the
 * document and on each of its versions (`comments/cascade.ts`) — because
 * a comment's index row carries its body and nothing else would remove
 * it. One `document.deleted` per document, ids only; `why` is the
 * cascade reason when a work item's delete brought us here.
 *
 * The caller stamps ONE `deletedAt` for its whole cascade set, so the
 * whole deletion reads as one event to an export and to the retention
 * sweep's cutoff. It is NOT an undo key: a timestamp cannot tell this
 * cascade's comments from another delete in the same millisecond, and
 * the per-comment audit row is the record that can (comments/cascade.ts).
 *
 * Returns the ids it actually stamped — empty when another transaction
 * got there first, which is the caller's to interpret.
 */
export async function softDeleteDocumentsInTx(
  tx: TenantDb,
  tenantId: string,
  documentIds: readonly string[],
  deletedAt: Date,
  why?: WorkItemDeletedReason | ReplacedDraftReason,
  /**
   * Extra terms the UPDATE must still find true — the replace's "still
   * INTERNAL, never published" (slice 120): the compare-and-set then refuses a
   * row a concurrent publish changed, not only one deleted since the read.
   */
  only?: { readonly visibility?: "INTERNAL"; readonly reportPublishedAt?: null },
): Promise<string[]> {
  if (documentIds.length === 0) return [];
  // THE UPDATE IS THE SELECT, for the same reason the comment cascade
  // uses one: a `document.deleted` row must name a document THIS
  // transaction actually stamped. A concurrent delete of the same
  // attachment takes its row and its comments; auditing it here as well
  // would put two actors on one deletion, and a later undo would trust
  // whichever it read.
  const taken = await tx.document.updateManyAndReturn({
    where: { tenantId, id: { in: [...documentIds] }, deletedAt: null, ...(only ?? {}) },
    data: { deletedAt },
    select: { id: true },
  });
  if (taken.length === 0) return [];
  const ids = taken.map((d) => d.id);
  const versions = await tx.fileVersion.findMany({
    where: { tenantId, documentId: { in: ids } },
    select: { id: true, documentId: true },
  });
  await recordMany(
    tx,
    ids.map((id) => ({
      action: "document.deleted" as const,
      targetType: "Document",
      targetId: id,
      ...(why ? { metadata: why } : {}),
    })),
  );
  // ONE cascade call for every document and every version, each subject
  // carrying the document it belongs to, so the per-document metadata
  // survives without a statement per document.
  const reasonFor = (documentId: string): CascadeReason => ({
    reason: "document_deleted",
    documentId,
    ...(why?.reason === "work_item_deleted" ? { workItemId: why.workItemId } : {}),
  });
  const subjects: CascadeSubject[] = [
    ...ids.map((id) => ({ type: "DOCUMENT" as const, id, why: reasonFor(id) })),
    ...versions.map((v) => ({ type: "FILE_VERSION" as const, id: v.id, why: reasonFor(v.documentId) })),
  ];
  await softDeleteCommentsOn(tx, tenantId, subjects, deletedAt);
  return ids;
}
