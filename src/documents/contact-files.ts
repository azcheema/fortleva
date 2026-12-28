import { deny } from "@/authz/errors";
import type { TenantDb } from "@/db";
import { isUuid } from "@/db/context";
import { fail } from "@/lib/domain-error";
import { newId } from "@/lib/ids";
import type { PortalPrincipal } from "@/portal";
import { getStorage } from "@/storage";

import { FILES_AT_ONCE } from "./allowlist";
import { COMMITTED_WITHIN_MS } from "./upload-age";

/**
 * FILES FROM A CLIENT (slice 153; founder decision C119 (b)): the steps shared by
 * every broker that takes one — the Files page's (`./upload-portal-writes.ts`), a
 * request's and a reply's (`src/modules/work/portal-writes.ts`).
 *
 * A file comes in two moments. First its bytes go to the storage, under a row that
 * is nobody's yet but says who put it there (`startPortalUpload`). Then the person
 * presses Send, and what is here makes them a file of the client's: a document its
 * people can see, with its first version, on the project or the task it was sent
 * for. Between the two there is nothing the agency could find.
 *
 * NO FUNCTION HERE OPENS A TRANSACTION OR DECIDES WHO MAY. Each takes the broker's
 * own, which is a system one, so what identifies anything is the principal's or was
 * read by the broker, never sent: a contact names the ids of their OWN waiting
 * uploads and nothing else.
 */

/** What a form sends as its files: ids, each once, no more than go in one sending. */
export function parseFileIds(raw: unknown): readonly string[] {
  // Read as the strings they are said to be: Prisma would take an object for a filter.
  if (!Array.isArray(raw) || raw.length > FILES_AT_ONCE) return fail("INVALID_INPUT", "files");
  const ids = raw.filter((id): id is string => typeof id === "string" && isUuid(id));
  if (ids.length !== raw.length || new Set(ids).size !== ids.length) return fail("INVALID_INPUT", "files");
  return ids;
}

/** Where files are sent to: a task, a project, or the company itself. Read by the broker from rows, never sent. */
export type FilesTarget = { readonly projectId: string | null; readonly workItemId: string | null };

/** One file whose upload was started and that nobody has sent yet. */
export type WaitingUpload = {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly contentType: string;
};

/** What has become of the files a form names. */
export type Uploads = {
  /** In the order they were chosen. */
  readonly waiting: readonly WaitingUpload[];
  /** Where those that were sent already went, and when. */
  readonly sentTo: readonly (FilesTarget & { readonly at: Date })[];
};

/** The person's own, by the ids their browser sent. */
const theirs = (principal: PortalPrincipal, ids: readonly string[]) => ({
  tenantId: principal.tenantId,
  id: { in: [...ids] },
  kind: "GENERAL" as const,
  createdByContactId: principal.contactId,
});

/** Not sent, and young enough that the hourly run leaves its bytes alone: asked where they are read AND where they are taken. */
const stillWaiting = () => ({
  status: "PENDING" as const,
  createdAt: { gt: new Date(Date.now() - COMMITTED_WITHIN_MS) },
});

/**
 * Which of them still wait, and which were SENT ALREADY. That is no mistake of the
 * person's: they pressed Send, everything went, and the answer was lost on its way
 * back, so they press again. It is the same press, with the same ids, and each
 * broker answers it as one instead of sending everything twice.
 *
 * An id that is neither is refused (`FILES_GONE`): it waited too long, or is not
 * theirs. The form then takes its files up from the start.
 */
export async function readUploads(
  tx: TenantDb,
  principal: PortalPrincipal,
  ids: readonly string[],
): Promise<Uploads> {
  if (ids.length === 0) return { waiting: [], sentTo: [] };
  const rows = await tx.fileObject.findMany({
    where: { ...theirs(principal, ids), OR: [stillWaiting(), { status: "COMMITTED" }] },
    select: {
      id: true,
      status: true,
      r2Key: true,
      originalFilename: true,
      sizeBytes: true,
      contentType: true,
      versions: { select: { document: { select: { projectId: true, attachedToId: true, createdAt: true } } } },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const waiting: WaitingUpload[] = [];
  const sentTo: (FilesTarget & { readonly at: Date })[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    const file = row?.versions[0]?.document;
    if (row?.status === "COMMITTED" && file) {
      sentTo.push({ projectId: file.projectId, workItemId: file.attachedToId, at: file.createdAt });
    } else if (row?.status === "PENDING" && row.originalFilename) {
      waiting.push({
        id: row.id,
        key: row.r2Key,
        name: row.originalFilename,
        sizeBytes: Number(row.sizeBytes),
        contentType: row.contentType,
      });
    } else {
      return fail("FILES_GONE", "neither waiting nor sent");
    }
  }
  return { waiting, sentTo };
}

/** Asks the storage whether every byte came. Called OUTSIDE any transaction: the network never holds one open. */
export async function assertUploadsArrived(uploads: readonly WaitingUpload[]): Promise<void> {
  // Words alone need no storage, and must go through where there is none.
  if (uploads.length === 0) return;
  const storage = getStorage();
  const found = await Promise.all(uploads.map((u) => storage.head(u.key)));
  if (uploads.some((u, i) => found[i]?.sizeBytes !== u.sizeBytes)) fail("FILE_INCOMPLETE", "not all bytes there");
}

/**
 * Makes them files: the bytes counted, a document with its first version each,
 * CLIENT_VISIBLE and the principal's client's, whatever was sent. Answers with the
 * documents' ids, in the order the files were chosen, for the broker's audit row.
 *
 * All or none. Two sendings of the same files cannot both succeed: the first takes
 * the rows, the second finds none waiting and is told to try again, which finds them
 * sent (`readUploads`). For a project the caller has entered the
 * portal's gate first (`enterPortalGateShared`), so the switch the documents are
 * stamped from cannot move; what would be born hidden from its own sender anyway is
 * refused rather than kept.
 */
export async function fileUploads(
  tx: TenantDb,
  principal: PortalPrincipal,
  uploads: readonly WaitingUpload[],
  target: FilesTarget,
): Promise<readonly string[]> {
  const ids = uploads.map((u) => u.id);
  const taken = await tx.fileObject.updateMany({
    where: { ...theirs(principal, ids), ...stillWaiting() },
    data: { status: "COMMITTED", committedAt: new Date() },
  });
  if (taken.count !== uploads.length) fail("REQUEST_BUSY", "another press took them a moment ago");

  const files = uploads.map((upload) => ({ documentId: newId(), upload }));
  await tx.document.createMany({
    data: files.map(({ documentId, upload }) => ({
      id: documentId,
      tenantId: principal.tenantId,
      clientId: principal.clientId,
      projectId: target.projectId,
      name: upload.name,
      kind: "GENERAL" as const,
      visibility: "CLIENT_VISIBLE" as const,
      ...(target.workItemId === null
        ? {}
        : { attachedToType: "WORK_ITEM" as const, attachedToId: target.workItemId }),
      createdByContactId: principal.contactId,
    })),
  });
  await tx.fileVersion.createMany({
    data: files.map(({ documentId, upload }) => ({
      tenantId: principal.tenantId,
      documentId,
      versionNumber: 1,
      fileObjectId: upload.id,
      uploadedByContactId: principal.contactId,
    })),
  });
  const documentIds = files.map((f) => f.documentId);
  // A belt: every caller has asked behind the gate, which no switch can pass meanwhile.
  const shown = await tx.document.count({
    where: { tenantId: principal.tenantId, id: { in: documentIds }, portalEnabled: true },
  });
  if (shown !== files.length) return deny("NOT_FOUND", "the portal was switched off meanwhile");

  // Last: this row is one that every upload of the workspace wants.
  await tx.tenant.update({
    where: { id: principal.tenantId },
    data: { storageUsedBytes: { increment: uploads.reduce((sum, u) => sum + u.sizeBytes, 0) } },
    select: { id: true },
  });
  return documentIds;
}

/** What the audit row of a sending says of its files: how many, how much, which. Never a name (SECURITY.md §7). */
export const filesFacts = (uploads: readonly WaitingUpload[], documentIds: readonly string[]) => ({
  files: uploads.length,
  sizeBytes: uploads.reduce((sum, u) => sum + u.sizeBytes, 0),
  documentIds: [...documentIds],
});
