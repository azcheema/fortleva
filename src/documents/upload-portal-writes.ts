import { record } from "@/audit/record";
import { deny } from "@/authz/errors";
import { withTenant, type TenantDb } from "@/db";
import { isUuid } from "@/db/context";
import { fail, isDeadlock, isLockTimeout } from "@/lib/domain-error";
import { newId } from "@/lib/ids";
import { retryOnContention } from "@/lib/retry";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";
import { authorizePortal, withPortalRead, type PortalPrincipal, type PortalScopeRef } from "@/portal";
import { enterPortalGateShared } from "@/projects/portal-gate";
import { allow } from "@/ratelimit";
import { getStorage } from "@/storage";

import { UploadRejectedError, validateUpload } from "./allowlist";
import {
  assertUploadsArrived,
  filesFacts,
  fileUploads,
  parseFileIds,
  readUploads,
} from "./contact-files";
import { enforceStorageQuota, PUT_EXPIRES_SEC, storageKeyFor } from "./service";
import { assertUploadBudget } from "./upload-budget";

/**
 * A CLIENT SENDS FILES — the file layer's second broker (slice 153; founder
 * decision C119 (b); AUTHZ.md §8's `portal.document.upload`, both profiles).
 *
 * `file_object` and `file_version` are closed to a contact in the database, and a
 * document admits no contact's INSERT, so both halves are brokered in the shape
 * `src/modules/work/portal-writes.ts` states: the contact's OWN transaction proves
 * the capability and the project, and only then a SYSTEM one writes, restating what
 * it relies on because no policy does it any more.
 *
 * WHAT A FILE OF THEIRS IS, whatever was sent: their own client's, shown to the
 * client (they sent it: a file that vanished on Send would be a form that ate it),
 * an ordinary file and never a deliverable, on the project they named or on none.
 * What was accepted is what the agency's own uploads accept (`./allowlist.ts`), and
 * it is only ever handed out as a download from the storage's own address.
 *
 * They cannot take one back: it is the agency's from the moment it is sent, as a
 * comment's words are, and the page says so before they press Send.
 */

/** How long one may wait on a lock: the brokers' figure, for the same reason (`src/modules/work/portal-writes.ts`). */
const LOCK_WAIT_MS = 3000;
/** The sending's own budget: the gate and the storage count, both waited out, and the work. */
const SEND_TX_MS = 2 * LOCK_WAIT_MS + 8000;

/** Tried again while a lock is held elsewhere; spent, the plane's one refusal: nothing was written, and pressing Send again may do it. */
async function orBusy<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await retryOnContention(write);
  } catch (e) {
    if (isLockTimeout(e) || isDeadlock(e)) return fail("REQUEST_BUSY", "lock waits spent");
    throw e;
  }
}

/** What the browser says of the file it is about to send. Checked again when it has come. */
export type PortalUploadInput = {
  readonly name: unknown;
  readonly contentType: unknown;
  readonly sizeBytes: unknown;
  readonly sha256: unknown;
};

/** Where one file's bytes go, and the headers they must be sent with. */
export type PortalUpload = {
  readonly id: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
};

/** The refusals of the allow-list that are about the file itself, in the words a client gets. */
const REFUSED = {
  TYPE_NOT_ALLOWED: "FILE_NOT_ACCEPTED",
  SIZE_INVALID: "FILE_SIZE_REFUSED",
  NAME_INVALID: "INVALID_INPUT",
} as const;

function parseUpload(input: PortalUploadInput) {
  const { name, contentType, sizeBytes, sha256 } = input;
  if (typeof name !== "string" || typeof contentType !== "string" || typeof sizeBytes !== "number") {
    return fail("INVALID_INPUT", "file");
  }
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) return fail("INVALID_INPUT", "sha256");
  try {
    const file = validateUpload({ name, contentType, sizeBytes });
    return { name: file.name, contentType: file.contentType, sizeBytes, sha256: sha256.toLowerCase() };
  } catch (e) {
    if (e instanceof UploadRejectedError) return fail(REFUSED[e.code], e.message);
    throw e;
  }
}

/**
 * OPENS THE DOOR FOR ONE FILE'S BYTES, for a quarter of an hour: a row that says
 * who put it there, and an address in the storage that takes those very bytes and
 * no others. It is nobody's file yet (`./contact-files.ts`); one that is
 * never sent is cleared a day later (`src/jobs/expire-pending-uploads.ts`).
 *
 * Refused for the person's own pace (`UPLOAD_RATE_LIMITED`) and for the file
 * (`FILE_NOT_ACCEPTED`, `FILE_SIZE_REFUSED`), which they are told; a workspace whose
 * storage is full is a fact about the agency, and is the plane's one refusal, as a
 * wait for the person's own lock that took too long is.
 */
export async function startPortalUpload(principal: PortalPrincipal, input: PortalUploadInput): Promise<PortalUpload> {
  const file = parseUpload(input);
  if (!(await allow("portal.document_upload", principal.contactId))) fail("UPLOAD_RATE_LIMITED", "front filter");
  await withPortalRead(principal, (tx) =>
    authorizePortal(tx, principal, "portal.document.upload", { kind: "client", clientId: principal.clientId }),
  );

  const id = newId();
  const key = storageKeyFor(principal.tenantId, id);
  await orBusy(() =>
    withTenant(
      principal.tenantId,
      { type: "system" },
      async (tx) => {
        await assertUploadBudget(tx, principal, file.sizeBytes);
        if (!(await standing(tx, principal, null))) return deny("NOT_FOUND", "the client is archived");
        await enforceStorageQuota(tx, principal.tenantId, file.sizeBytes);
        await tx.fileObject.create({
          data: {
            id,
            tenantId: principal.tenantId,
            r2Key: key,
            sha256: file.sha256,
            sizeBytes: BigInt(file.sizeBytes),
            contentType: file.contentType,
            originalFilename: file.name,
            status: "PENDING",
            createdByContactId: principal.contactId,
          },
          select: { id: true },
        });
        await record(tx, {
          action: "portal.upload_started",
          targetType: "FileObject",
          targetId: id,
          brokeredForContactId: principal.contactId,
          metadata: { clientId: principal.clientId, sizeBytes: file.sizeBytes, contentType: file.contentType },
        });
      },
      { lockTimeoutMs: LOCK_WAIT_MS },
    ),
  );

  // Outside the transaction: the network never holds one open.
  const put = await getStorage().presignPut(key, {
    contentType: file.contentType,
    contentLength: file.sizeBytes,
    sha256: file.sha256,
    expiresSec: PUT_EXPIRES_SEC,
  });
  return { id, url: put.url, headers: put.headers };
}

/** What the "Send files" page posts: which waiting uploads, and the project they are about, or null for none. */
export type PortalFilesInput = { readonly fileIds: unknown; readonly projectId: unknown };

/** No project is null and said so; anything else is a project's id, or a refusal. Never passed on unread: Prisma drops an `undefined` filter. */
function parseProjectId(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== "string" || !isUuid(raw)) return fail("INVALID_INPUT", "project");
  return raw;
}

/**
 * The company, and the project where one was named, as they stand NOW: written
 * out, because no policy answers a system read. The project's key is the agency's
 * own label, for the link in its mail.
 */
async function standing(
  tx: TenantDb,
  principal: PortalPrincipal,
  projectId: string | null,
): Promise<{ readonly projectKey: string | null } | null> {
  const client = await tx.client.findFirst({
    where: { tenantId: principal.tenantId, id: principal.clientId, status: { not: "ARCHIVED" } },
    select: { id: true },
  });
  if (!client) return null;
  if (projectId === null) return { projectKey: null };
  const project = await tx.project.findFirst({
    where: {
      tenantId: principal.tenantId,
      id: projectId,
      clientId: principal.clientId,
      portalEnabled: true,
      archivedAt: null,
    },
    select: { key: true },
  });
  return project ? { projectKey: project.key } : null;
}

/**
 * SENDS THEM, from the Files page: without a word, on a project or on the company
 * itself. All of them or none, and the nearest people at the agency who can open
 * the file are told (`whoHears`): in their inbox, and by mail as each has chosen.
 *
 * One row in the audit log for one sending, with the files' ids and size and never
 * a name; one unread notice a day per project (or company) until somebody has read
 * it, however many times they press Send. A day, because nothing may stay unsaid for
 * ever behind a notice nobody opened.
 *
 * PRESSED AGAIN after an answer that was lost, it finds the files sent, to the same
 * place, and says yes to them (`readUploads`); what still waits beside them goes now.
 */
export async function sendPortalFiles(
  principal: PortalPrincipal,
  input: PortalFilesInput,
): Promise<{ readonly sent: number }> {
  const ids = parseFileIds(input.fileIds);
  if (ids.length === 0) fail("INVALID_INPUT", "no files");
  const projectId = parseProjectId(input.projectId);
  if (!(await allow("portal.document_upload", principal.contactId))) fail("UPLOAD_RATE_LIMITED", "front filter");

  const ref: PortalScopeRef =
    projectId === null ? { kind: "client", clientId: principal.clientId } : { kind: "project", projectId };
  await withPortalRead(principal, (tx) => authorizePortal(tx, principal, "portal.document.upload", ref));

  const { waiting, sentTo } = await withTenant(principal.tenantId, { type: "system" }, (tx) =>
    readUploads(tx, principal, ids),
  );
  if (sentTo.some((at) => at.projectId !== projectId || at.workItemId !== null)) fail("FILES_GONE", "sent elsewhere");
  if (waiting.length === 0) return { sent: ids.length };
  await assertUploadsArrived(waiting);

  await orBusy(() =>
    withTenant(
      principal.tenantId,
      { type: "system" },
      async (tx) => {
        // The project's portal gate first, before any write or row lock: a switch
        // in flight is waited out, so the files are not born hidden from their
        // sender (`createPortalRequest` has the long form).
        if (projectId !== null) await enterPortalGateShared(tx, projectId);
        const at = await standing(tx, principal, projectId);
        if (!at) return deny("NOT_FOUND", "no longer open to them");
        const receivers = await whoHears(
          tx,
          principal.tenantId,
          { clientId: principal.clientId, projectId },
          [projectId === null ? "client:view" : "project:view", "document:view"],
        );
        const documentIds = await fileUploads(tx, principal, waiting, { projectId, workItemId: null });
        await record(tx, {
          action: "portal.files_sent",
          targetType: projectId === null ? "Client" : "Project",
          targetId: projectId ?? principal.clientId,
          brokeredForContactId: principal.contactId,
          metadata: { clientId: principal.clientId, projectId, ...filesFacts(waiting, documentIds) },
        });
        const day = new Date().toISOString().slice(0, 10);
        await emit(tx, principal.tenantId, {
          kind: "file.client_sent",
          entity: { type: "Document", id: documentIds[0]! },
          clientId: principal.clientId,
          ...(projectId === null ? {} : { projectId }),
          receivers,
          params: { clientId: principal.clientId, ...(at.projectKey === null ? {} : { projectKey: at.projectKey }) },
          dedupeKey: `client-files:${projectId === null ? `client:${principal.clientId}` : `project:${projectId}`}:${day}`,
        });
      },
      { lockTimeoutMs: LOCK_WAIT_MS, timeoutMs: SEND_TX_MS },
    ),
  );
  return { sent: ids.length };
}
