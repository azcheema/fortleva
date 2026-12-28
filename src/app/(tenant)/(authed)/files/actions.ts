"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { AuthzError } from "@/authz/errors";
import { handleAuthzRedirect } from "@/authz/redirects";
import { UploadRejectedError } from "@/documents/allowlist";
import {
  addVersion,
  changeVisibility,
  commitUpload,
  createUpload,
  DocumentError,
  getDownloadUrl,
  requestDocumentSignoff,
  softDeleteDocument,
  withdrawDocumentSignoff,
  type CreateUploadResult,
} from "@/documents/service";
import { domainBounceOf, downloadOrBounce } from "@/lib/bounce";
import type { BounceCode } from "@/lib/bounce-code";
import { DomainError } from "@/lib/domain-error";
import type { DownloadAnswer } from "@/lib/download";
import type { RowActionAnswer } from "@/lib/row-actions";
import { safeNext } from "@/lib/safe-next";
import { domainMessageKey, messageForError } from "@/lib/server-actions";
import { requireTenantContext } from "@/members/tenant-context";

/**
 * Server actions for files — used by /files and by the client/project
 * Files tabs. Tenant + actor come from the session
 * (requireTenantContext) — never from the form. A refusal is a message, and
 * for a download pressed before the page's script had run a CODE in
 * `?error=` (`downloadOrBounce`); MFA denials become step-up navigation.
 */

export type ActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string };

/** The `files.errors.*` key a refusal reads as here — or null for the member plane's own mapping. */
const fileErrorKeyOf = (
  e: unknown,
):
  | "notEntitled"
  | "notFound"
  | "forbidden"
  | "typeNotAllowed"
  | "sizeInvalid"
  | "nameInvalid"
  | "clientRequired"
  | "uploadIncomplete"
  | "notPending"
  | "anchorInternal"
  | null => {
  if (e instanceof AuthzError) {
    switch (e.reason) {
      case "NOT_ENTITLED":
        // A storage without room for it says so (`domainErrors.STORAGE_FULL`).
        return domainMessageKey(e) === "STORAGE_FULL" ? null : "notEntitled";
      case "NOT_FOUND":
        return "notFound";
      case "FORBIDDEN":
        return "forbidden";
      // A switched-off module speaks the member plane's own words for it,
      // `domainErrors.*` (slice 137 — this was the error's own text,
      // `DISABLED_BY_TENANT: …`).
      case "FEATURE_DISABLED":
      case "DISABLED_BY_TENANT":
        return null;
      case "MFA_REQUIRED":
        return null; // never reached: step-up navigation first
    }
  }
  if (e instanceof UploadRejectedError) {
    switch (e.code) {
      case "TYPE_NOT_ALLOWED":
        return "typeNotAllowed";
      case "SIZE_INVALID":
        return "sizeInvalid";
      case "NAME_INVALID":
        return "nameInvalid";
    }
  }
  if (e instanceof DomainError && e.code === "CLIENT_MISMATCH") return "clientRequired";
  if (e instanceof DocumentError) {
    switch (e.code) {
      case "UPLOAD_MISSING":
      case "UPLOAD_SIZE_MISMATCH":
        return "uploadIncomplete";
      case "NOT_PENDING":
        return "notPending";
      case "CLIENT_REQUIRED":
        return "clientRequired";
      case "ANCHOR_INTERNAL":
        return "anchorInternal";
    }
  }
  // Any other domain refusal — the sign-off asks' own sentences, the
  // attachment flip's VISIBILITY_BUSY (slice 72), which reached the member
  // as a generic failure before this fallback — speaks the member plane's
  // one mapping (`domainErrors.*`).
  return null;
};

/** A refusal as the page it bounces back to reads it (`?error=`, `bounce-code.ts`). */
const fileBounceOf = (e: unknown): BounceCode | null => {
  const key = fileErrorKeyOf(e);
  return key !== null ? `files.${key}` : domainBounceOf(e);
};

async function guard<T>(path: string, fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    handleAuthzRedirect(e, path, true);
    const key = fileErrorKeyOf(e);
    const message = key !== null ? (await getTranslations("files.errors"))(key) : await messageForError(e);
    if (message) return { ok: false, message };
    throw e;
  }
}

/** Same-origin absolute path only (never an open redirect) — the sign-in surfaces' allowlist, `safeNext`. */
const isSafePath = (v: string): boolean => safeNext(v, "/files") === v;

/**
 * Where a document hangs (Phase 2): tenant-internal (nothing), a client
 * (client-level) or a project. Scope is asserted server-side by the
 * service; CLIENT_VISIBLE needs a client. `returnTo` is the page to
 * revalidate / bounce back to.
 */
const targetSchema = z
  .object({
    clientId: z.uuid().optional(),
    projectId: z.uuid().optional(),
    // No default: an ANCHORED upload with no explicit choice inherits
    // its work item's visibility in the service (DATA_MODEL §10); the
    // service defaults every un-anchored path to INTERNAL as before.
    visibility: z.enum(["INTERNAL", "CLIENT_VISIBLE"]).optional(),
    // Phase 3, the portal files slice: a member may mark an upload a
    // DELIVERABLE (grouped first on the client's files list, an event
    // on their timeline per version). The generated kinds are not a
    // choice — `UploadKind` in the service says why.
    kind: z.enum(["GENERAL", "DELIVERABLE"]).optional(),
    returnTo: z.string().refine(isSafePath).default("/files"),
    // 2W-A: anchor to a work item — the anchor implies client + project
    // (derived from the item; the service refuses a disagreement).
    attachedToType: z.literal("WORK_ITEM").optional(),
    attachedToId: z.uuid().optional(),
  })
  .refine((v) => (v.attachedToType === undefined) === (v.attachedToId === undefined), {
    message: "attachedToType and attachedToId come together",
  })
  .refine((v) => v.attachedToId === undefined || (v.clientId === undefined && v.projectId === undefined), {
    message: "an anchored upload derives client and project from the item",
  });
export type UploadTarget = z.input<typeof targetSchema>;

const presignSchema = z.object({
  name: z.string().min(1).max(255),
  contentType: z.string().max(255),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});

export async function presignUploadAction(
  raw: z.input<typeof presignSchema>,
  rawTarget: UploadTarget = {},
): Promise<ActionResult<CreateUploadResult>> {
  const { membership, actor } = await requireTenantContext();
  const parsed = presignSchema.safeParse(raw);
  const target = targetSchema.safeParse(rawTarget);
  if (!parsed.success || !target.success) {
    const t = await getTranslations("files.errors");
    return { ok: false, message: t("invalidRequest") };
  }
  const { clientId, projectId, visibility, returnTo, attachedToType, attachedToId } = target.data;
  return guard(returnTo, () =>
    createUpload(
      { tenantId: membership.tenantId, actor },
      { ...parsed.data, clientId, projectId, visibility, attachedToType, attachedToId },
    ),
  );
}

export async function commitUploadAction(
  fileObjectId: string,
  rawTarget: UploadTarget = {},
): Promise<ActionResult<{ documentId: string }>> {
  const { membership, actor } = await requireTenantContext();
  const target = targetSchema.safeParse(rawTarget);
  if (!target.success) {
    const t = await getTranslations("files.errors");
    return { ok: false, message: t("invalidRequest") };
  }
  const { clientId, projectId, visibility, kind, returnTo, attachedToType, attachedToId } = target.data;
  const result = await guard(returnTo, () =>
    commitUpload(
      { tenantId: membership.tenantId, actor },
      { fileObjectId, clientId, projectId, visibility, kind, attachedToType, attachedToId },
    ),
  );
  if (result.ok) revalidatePath(returnTo);
  return result;
}

const addVersionSchema = z.object({
  documentId: z.uuid(),
  fileObjectId: z.uuid(),
  /** The file as the member's page showed it. */
  seen: z.object({
    visibility: z.enum(["INTERNAL", "CLIENT_VISIBLE"]),
    version: z.number().int().nonnegative(),
    /** Which answer of the client's stood there: the question takes it away. */
    answeredAt: z.date().nullable(),
    /** Whether it said that the client is being asked: the new version takes that back. */
    asked: z.boolean(),
  }),
  /** Ask the client to approve it as well. */
  ask: z.boolean(),
  returnTo: z.string().refine(isSafePath).default("/files"),
});

/**
 * A new version of a file, whose bytes `presignUploadAction` opened the door for
 * (slice 153). The question to the client is asked after it, in a transaction of its
 * own: a version that is there stays when the question cannot be asked, and
 * `caution` says what became of it.
 */
export async function addVersionAction(
  raw: z.input<typeof addVersionSchema>,
): Promise<ActionResult<{ versionNumber: number; name: string; caution: string | null }>> {
  const { membership, actor } = await requireTenantContext();
  const parsed = addVersionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: (await getTranslations("files.errors"))("invalidRequest") };
  const { documentId, fileObjectId, seen, ask, returnTo } = parsed.data;
  const ctx = { tenantId: membership.tenantId, actor };
  const added = await guard(returnTo, () => addVersion(ctx, { documentId, fileObjectId, seen }));
  // After a refusal too: the file may be gone, or no longer what the page says.
  revalidatePath(returnTo);
  if (!added.ok) return added;
  const { versionNumber, name, askTakenBack } = added.value;
  const t = await getTranslations("files");
  if (!ask) {
    // A question a colleague had asked meanwhile: this page never said that it would go.
    const caution = askTakenBack && !seen.asked ? t("newVersion.tookBack") : null;
    return { ok: true, value: { versionNumber, name, caution } };
  }
  const asked = await guard(returnTo, async () => {
    try {
      return await requestDocumentSignoff(ctx, documentId, { version: versionNumber, answeredAt: seen.answeredAt });
    } catch (e) {
      // While the file went up they answered about the one before: nobody has read that yet.
      if (e instanceof DomainError && e.code === "SIGNOFF_ALREADY_ANSWERED") return null;
      throw e;
    }
  });
  const caution = !asked.ok
    ? t("newVersion.notAsked", { reason: asked.message })
    : asked.value === null
      ? t("newVersion.answered")
      : asked.value.approvers.length > 0
        ? null
        : t("nobodyCanApprove");
  return { ok: true, value: { versionNumber, name, caution } };
}

const returnToOf = (formData: FormData): string => {
  const v = formData.get("returnTo");
  return typeof v === "string" ? safeNext(v, "/files") : "/files";
};

// Refused before the page's script had run, it lands back on `returnTo` with the
// refusal's CODE in `?error=` — never the sentence, which a link anyone writes
// could otherwise put on the page (slice 137).
export async function downloadAction(formData: FormData): Promise<DownloadAnswer> {
  const documentId = String(formData.get("documentId") ?? "");
  const returnTo = returnToOf(formData);
  const { membership, actor } = await requireTenantContext();
  // Off-origin, short-lived, Content-Disposition: attachment (SECURITY.md §5).
  return downloadOrBounce(
    returnTo,
    () => getDownloadUrl({ tenantId: membership.tenantId, actor }, documentId),
    fileBounceOf,
  );
}

/**
 * A press in a row's menu, answered in place: the page it is on may hold a file
 * chosen for upload, or a line half typed. `caution` is what a yes has to say
 * that the row cannot.
 */
async function fromRowMenu<T>(
  returnTo: string,
  fn: () => Promise<T>,
  caution: (value: T) => Promise<string | null> = async () => null,
): Promise<RowActionAnswer> {
  const r = await guard(returnTo, fn);
  // After a refusal too: the file may be gone, or no longer the client's to
  // approve, and the row that offered it still says otherwise.
  revalidatePath(returnTo);
  if (!r.ok) return r;
  const said = await caution(r.value);
  return said === null ? { ok: true } : { ok: true, caution: said };
}

/** The file as the row showed it when "Ask for approval" was pressed. */
const askedInRowSchema = z.object({
  version: z.coerce.number().int().nonnegative(),
  /** When the answer that stood there was given; empty for none. */
  answeredAt: z.union([z.literal("").transform(() => null), z.iso.datetime().transform((at) => new Date(at))]),
});

/**
 * Ask the client to approve a deliverable (Phase 3), as the row showed it. The
 * service's own refusals — not a DELIVERABLE, not shared, no committed
 * file, an open ask, a standing approval of the newest version, a file that is no
 * longer what the row said — are `domainErrors.*` sentences, which `guard` falls back to.
 */
export async function requestDocumentSignoffAction(formData: FormData): Promise<RowActionAnswer> {
  const documentId = String(formData.get("documentId") ?? "");
  const returnTo = returnToOf(formData);
  const { membership, actor } = await requireTenantContext();
  const seen = askedInRowSchema.safeParse(Object.fromEntries(formData));
  if (!seen.success) return { ok: false, message: (await getTranslations("files.errors"))("invalidRequest") };
  return fromRowMenu(
    returnTo,
    () => requestDocumentSignoff({ tenantId: membership.tenantId, actor }, documentId, seen.data),
    async ({ approvers }) => (approvers.length > 0 ? null : (await getTranslations("files"))("nobodyCanApprove")),
  );
}

/** Take the question back, before the client has answered it (slice 152). */
export async function withdrawDocumentSignoffAction(formData: FormData): Promise<RowActionAnswer> {
  const documentId = String(formData.get("documentId") ?? "");
  const returnTo = returnToOf(formData);
  const { membership, actor } = await requireTenantContext();
  return fromRowMenu(returnTo, () => withdrawDocumentSignoff({ tenantId: membership.tenantId, actor }, documentId));
}

export async function deleteDocumentAction(formData: FormData): Promise<RowActionAnswer> {
  const documentId = String(formData.get("documentId") ?? "");
  const returnTo = returnToOf(formData);
  const { membership, actor } = await requireTenantContext();
  return fromRowMenu(returnTo, () => softDeleteDocument({ tenantId: membership.tenantId, actor }, documentId));
}

const visibilitySchema = z.object({
  documentId: z.uuid(),
  visibility: z.enum(["INTERNAL", "CLIENT_VISIBLE"]),
  /** The newest version on the member's page: what they are showing the client. */
  version: z.number().int().nonnegative(),
  returnTo: z.string().refine(isSafePath).default("/files"),
});

/**
 * Flip INTERNAL ⇄ CLIENT_VISIBLE (document:change_visibility, audited);
 * CLIENT_VISIBLE is refused server-side without a clientId.
 *
 * Deliberately NOT a <form action>: React resets a form after its
 * action runs, which restores the native <select> to the value the
 * server rendered — so a successful change looked like a silent revert
 * while the database held the new value (the worst possible lie for
 * this particular control). The caller invokes this directly inside a
 * transition and renders the result; a failure returns a message to
 * show, never a redirect the surface might swallow.
 */
export async function changeVisibilityAction(
  raw: z.input<typeof visibilitySchema>,
): Promise<ActionResult<void>> {
  const parsed = visibilitySchema.safeParse(raw);
  if (!parsed.success) {
    const t = await getTranslations("files.errors");
    return { ok: false, message: t("visibilityFailed") };
  }
  const { documentId, visibility, version, returnTo } = parsed.data;
  const { membership, actor } = await requireTenantContext();
  const result = await guard(returnTo, () =>
    changeVisibility({ tenantId: membership.tenantId, actor }, documentId, visibility, version),
  );
  // After a refusal too: the row that was pressed may say what is no longer so.
  revalidatePath(returnTo);
  return result;
}
