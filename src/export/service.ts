import { createHash } from "node:crypto";

import { strToU8, zipSync, type Zippable } from "fflate";

import { record } from "@/audit/record";
import { resolvePermissions, type MemberActor } from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { withTenant, type TenantDb } from "@/db";
import { requireAccess } from "@/entitlements/resolver";
import { fail } from "@/lib/domain-error";
import { newId } from "@/lib/ids";
import { getStorage } from "@/storage";
import { softDeleteDocumentsInTx } from "@/documents/service";
import { isRecordedAfterAll } from "@/documents/unrecorded";

import {
  buildManifest,
  dataPathFor,
  EXPORT_MODELS,
  filePathFor,
  MAX_BUNDLED_FILE_BYTES,
  serializeRow,
  type ExportManifest,
  type ManifestFile,
  type ManifestModel,
} from "./manifest";

/**
 * Tenant export v0 (PLAN.md Phase 2; CONTINUITY_BOX.md — the export
 * path IS the continuity commitment). One JSONL file per model + a
 * schema-versioned manifest, packaged as a zip that lands through the
 * StorageTransport as a FileObject(kind=EXPORT) + Document(kind=EXPORT,
 * INTERNAL). It is listed, downloaded and deleted ONLY on Settings → Export,
 * under `tenant:export` (slice 136b) — never in Files, which once listed it
 * to every holder of `document:view` and let them download it.
 *
 * Gate: `tenant:export` (✦ — the caller's action turns MFA_REQUIRED
 * into step-up navigation). The dump itself runs under the requesting
 * MEMBER principal inside one tenant transaction, so RLS decides what
 * leaves: exactly what that tenant can read, nothing from any other.
 *
 * Deliberately not quota-gated: an export must never be refused for
 * lack of headroom (the bytes still count in storageUsedBytes so the
 * meter stays honest). Two in 24 hours is the one limit (slice 144).
 */

export type ExportCtx = {
  readonly tenantId: string;
  /** From requireTenantContext() — never from form params. */
  readonly actor: MemberActor;
};

export type ExportSummary = {
  documentId: string;
  fileObjectId: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  manifest: ExportManifest;
};

const memberPrincipal = (ctx: ExportCtx) => ({ type: "member", id: ctx.actor.memberId }) as const;

/** SECURITY.md §4: each one is everything the workspace has, and a heavy piece of work. */
export const EXPORTS_PER_DAY = 2;

/**
 * COUNTED IN THE AUDIT LOG, where nobody can take a row back: an export may be
 * deleted, and that must not make room for the next. One that failed was never
 * made, so it is not counted — nobody is kept from their own data by an outage.
 */
async function assertExportBudget(tx: TenantDb, tenantId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ since: Date }[]>`SELECT now() - interval '24 hours' AS since`;
  const made = await tx.auditEvent.count({
    where: { tenantId, action: "export.generated", createdAt: { gte: rows[0]!.since } },
  });
  if (made >= EXPORTS_PER_DAY) fail("EXPORT_LIMITED");
}

const sha256Hex = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** Prisma delegate access by model name (registry-driven, DMMF-free). */
type Delegate = { findMany: (args?: unknown) => Promise<Record<string, unknown>[]> };
const delegate = (tx: TenantDb, model: string): Delegate => {
  const d = (tx as unknown as Record<string, Delegate | undefined>)[model];
  if (!d) throw new Error(`export: no Prisma delegate for model "${model}"`);
  return d;
};

type DumpedModel = ManifestModel & { bytes: Uint8Array };

type CommittedFile = {
  id: string;
  r2Key: string;
  sha256: string;
  sizeBytes: number;
  originalFilename: string | null;
  kind: string;
};

/**
 * Pass 1 (one tx): authorize, audit the request, dump every model in
 * EXPORT_MODELS as JSONL, list the committed files. RLS + where-
 * injection scope every read to this tenant.
 */
async function dumpTenant(
  ctx: ExportCtx,
): Promise<{ models: DumpedModel[]; files: CommittedFile[]; requestedAt: Date }> {
  return withTenant(
    ctx.tenantId,
    memberPrincipal(ctx),
    async (tx) => {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "tenant:export");
      await assertExportBudget(tx, ctx.tenantId);
      const requestedAt = new Date();
      await record(tx, {
        action: "export.requested",
        targetType: "Tenant",
        targetId: ctx.tenantId,
      });

      const models: DumpedModel[] = [];
      for (const spec of EXPORT_MODELS) {
        const rows = await delegate(tx, spec.model).findMany({});
        const jsonl = rows.map((r) => serializeRow(r, spec.exclude)).join("\n");
        const bytes = strToU8(jsonl.length ? `${jsonl}\n` : "");
        models.push({
          name: spec.model,
          table: spec.table,
          rowCount: rows.length,
          sha256: sha256Hex(bytes),
          path: dataPathFor(spec.table),
          excludedColumns: [...spec.exclude],
          bytes,
        });
      }

      const fileRows = await tx.fileObject.findMany({
        where: { status: "COMMITTED" },
        select: {
          id: true,
          r2Key: true,
          sha256: true,
          sizeBytes: true,
          originalFilename: true,
          kind: true,
        },
        orderBy: { createdAt: "asc" },
      });
      const files = fileRows.map((f) => ({ ...f, sizeBytes: Number(f.sizeBytes) }));
      return { models, files, requestedAt };
    },
    // A full dump is not a 5-second unit of work.
    { timeoutMs: 120_000 },
  );
}

/**
 * Generate, package and store a tenant export. Returns the Document that
 * downloads it. Three phases: dump (tx) → package + putObject (I/O, no
 * tx held) → register FileObject/Document/FileVersion + audit (tx).
 */
export async function generateTenantExport(ctx: ExportCtx): Promise<ExportSummary> {
  const storage = getStorage();
  const { models, files, requestedAt } = await dumpTenant(ctx);

  // Bundle bytes when the total fits; previous exports are pointers
  // only (an export never nests exports). An issued invoice's PDF is
  // bundled WHATEVER the total (Phase 4 slice 108, the design review's
  // medium): it is the bookkeeping record the tenant must keep for seven
  // years (BFL), and the only place the export carries its bank details
  // (`invoice.paymentSnapshot` is ciphertext and excluded). They are a few
  // dozen kilobytes each, and never counted against the cap.
  const bundleable = files.filter((f) => f.kind !== "EXPORT" && f.kind !== "INVOICE_PDF");
  const totalFileBytes = bundleable.reduce((n, f) => n + f.sizeBytes, 0);
  // The manifest's `includesFileBytes` speaks for the OTHER files; an
  // INVOICE_PDF entry carries its `path` (it is in the zip) either way.
  // OWED (the security review's low): every invoice PDF is held in memory with
  // the rest of the zip; at seven years of invoices that wants a streamed zip.
  const includesFileBytes = totalFileBytes <= MAX_BUNDLED_FILE_BYTES;

  const zipEntries: Zippable = {};
  for (const m of models) zipEntries[m.path] = m.bytes;

  const manifestFiles: ManifestFile[] = [];
  for (const f of files) {
    const entry: ManifestFile = {
      fileObjectId: f.id,
      r2Key: f.r2Key,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
    };
    if ((includesFileBytes && f.kind !== "EXPORT") || f.kind === "INVOICE_PDF") {
      const bytes = await storage.getObject(f.r2Key);
      if (bytes) {
        entry.path = filePathFor(f.id, f.originalFilename);
        // Already-compressed uploads gain nothing from deflate.
        zipEntries[entry.path] = [bytes, { level: 0 }];
      }
    }
    manifestFiles.push(entry);
  }

  const generatedAt = new Date();
  const manifest = buildManifest({
    tenantId: ctx.tenantId,
    generatedAt,
    models: models.map((m) => ({
      name: m.name,
      table: m.table,
      rowCount: m.rowCount,
      sha256: m.sha256,
      path: m.path,
      excludedColumns: m.excludedColumns,
    })),
    files: manifestFiles,
    includesFileBytes,
  });
  zipEntries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));

  const zip = zipSync(zipEntries, { level: 6, mtime: generatedAt });
  const sha256 = sha256Hex(zip);
  const fileObjectId = newId();
  const documentId = newId();
  const key = `${ctx.tenantId}/${fileObjectId}`;
  const name = `export-${generatedAt.toISOString().slice(0, 10)}.zip`;

  await storage.putObject(key, zip, "application/zip");

  try {
    await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "tenant:export");
      // The workspace's row FIRST: two made at once meet on it, and the one
      // that comes second counts the one that came first.
      await tx.tenant.update({
        where: { id: ctx.tenantId },
        data: { storageUsedBytes: { increment: BigInt(zip.byteLength) } },
      });
      await assertExportBudget(tx, ctx.tenantId);
      await tx.fileObject.create({
        data: {
          id: fileObjectId,
          tenantId: ctx.tenantId,
          r2Key: key,
          kind: "EXPORT",
          sha256,
          sizeBytes: BigInt(zip.byteLength),
          contentType: "application/zip",
          originalFilename: name,
          status: "COMMITTED",
          committedAt: generatedAt,
          createdByMemberId: ctx.actor.memberId,
        },
      });
      await tx.document.create({
        data: {
          id: documentId,
          tenantId: ctx.tenantId,
          name,
          kind: "EXPORT",
          visibility: "INTERNAL",
          createdByMemberId: ctx.actor.memberId,
          versions: {
            create: {
              versionNumber: 1,
              fileObjectId,
              uploadedByMemberId: ctx.actor.memberId,
            },
          },
        },
      });
      await record(tx, {
        action: "export.generated",
        targetType: "Document",
        targetId: documentId,
        metadata: {
          fileObjectId,
          sizeBytes: zip.byteLength,
          sha256,
          schemaVersion: manifest.schemaVersion,
          models: manifest.models.length,
          rows: manifest.models.reduce((n, m) => n + m.rowCount, 0),
          files: manifest.files.length,
          includesFileBytes,
          requestedAt: requestedAt.toISOString(),
        },
      });
    });
  } catch (e) {
    if (!(await isRecordedAfterAll(ctx.tenantId, memberPrincipal(ctx), { id: fileObjectId, r2Key: key }))) throw e;
  }

  return { documentId, fileObjectId, name, sizeBytes: zip.byteLength, sha256, manifest };
}

export type ExportListItem = {
  documentId: string;
  name: string;
  sizeBytes: number;
  createdAt: Date;
  createdByMemberId: string | null;
};

/**
 * Previous exports: EXPORT documents, newest first — `settings:view` AND
 * holding `tenant:export` (slice 136b: only whoever may make an export sees
 * the ones made; before, every `settings:view` holder did, and downloaded
 * them through Files). Held is enough here, its second factor stale or not —
 * the list is the way TO the step-up, which the download and the delete ask
 * (`getExportDownloadUrl`, `deleteExport`); an impersonating operator holds no
 * `export` verb.
 */
export async function listExports(ctx: ExportCtx): Promise<ExportListItem[]> {
  return withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "settings:view");
    const answers = await resolvePermissions(tx, ctx.actor, ["tenant:export"]);
    if (!answers.allowed.has("tenant:export") && !answers.afterStepUp.has("tenant:export")) deny("FORBIDDEN");
    const rows = await tx.document.findMany({
      where: { kind: "EXPORT", deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        name: true,
        createdAt: true,
        createdByMemberId: true,
        versions: {
          orderBy: { versionNumber: "desc" },
          take: 1,
          select: { fileObject: { select: { sizeBytes: true } } },
        },
      },
    });
    return rows.map((d) => ({
      documentId: d.id,
      name: d.name,
      sizeBytes: Number(d.versions[0]?.fileObject.sizeBytes ?? 0n),
      createdAt: d.createdAt,
      createdByMemberId: d.createdByMemberId,
    }));
  });
}

/**
 * Delete an export (slice 136b; the 136b review's M1 — Files, where an owner
 * once deleted one, no longer reaches it): `tenant:export` (✦, so a stale
 * factor steps up), asked before the row is read. The document's ordinary
 * soft delete, audited `document.deleted` in the same transaction, as Files'
 * delete was. RECORDED (pre-existing, Files' delete the same): a soft-deleted
 * document's bytes stay in storage and in `storageUsedBytes` — nothing
 * reclaims them yet; the confirmation promises only that it leaves the list.
 */
export async function deleteExport(ctx: ExportCtx, documentId: string): Promise<void> {
  await withTenant(ctx.tenantId, memberPrincipal(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "tenant:export");
    const doc = await tx.document.findFirst({
      where: { id: documentId, kind: "EXPORT", deletedAt: null },
      select: { id: true },
    });
    if (!doc) deny("NOT_FOUND");
    // The UPDATE decides (it is the select): a concurrent delete that took the
    // row first leaves nothing for this one — NOT_FOUND, never a "deleted"
    // with no audit row (`softDeleteDocument`'s rule; the re-check's L-a).
    const taken = await softDeleteDocumentsInTx(tx, ctx.tenantId, [documentId], new Date());
    if (taken.length === 0) deny("NOT_FOUND");
  });
}
