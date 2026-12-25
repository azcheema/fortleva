"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { getExportDownloadUrl } from "@/documents/service";
import { deleteExport, generateTenantExport } from "@/export/service";
import { downloadOrBounce } from "@/lib/bounce";
import { withBounce } from "@/lib/bounce-code";
import { DomainError } from "@/lib/domain-error";
import type { DownloadAnswer } from "@/lib/download";
import { runAction, runForm, type ActionResult, type FormResult } from "@/lib/server-actions";
import { requireTenantContext } from "@/members/tenant-context";

/**
 * Server actions for /settings/export — every one `tenant:export` (✦):
 * runForm (generate), downloadOrBounce and runAction (delete) turn MFA_REQUIRED
 * into step-up navigation back here.
 * Generate; DOWNLOAD (slice 136b: its own path, `getExportDownloadUrl` —
 * presigned, attachment-only, audited file.downloaded + export.downloaded —
 * no longer Files' `downloadAction`, which now never reaches an export); and
 * DELETE (slice 136b: Files, where an owner once deleted one, no longer can).
 */

const PATH = "/settings/export";

const ctxOf = async () => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

export async function generateExportAction(): Promise<FormResult> {
  const ctx = await ctxOf();
  const t = await getTranslations("settings.export");
  const r = await runForm(PATH, async () => {
    const result = await generateTenantExport(ctx);
    return t("generated", { name: result.name });
  });
  if (r.ok) revalidatePath(PATH);
  return r;
}

const uuid = z.uuid();

/**
 * The row's download. Refused before the page's script had run, it comes back
 * here with the refusal's CODE in `?error=`, never its sentence (slice 137).
 */
export async function downloadExportAction(formData: FormData): Promise<DownloadAnswer> {
  const id = uuid.safeParse(formData.get("documentId"));
  const ctx = await ctxOf();
  if (!id.success) redirect(withBounce(PATH, "domain.INVALID_INPUT"));
  return downloadOrBounce(PATH, () => getExportDownloadUrl(ctx, id.data));
}

/** The row menu's Delete, after its confirmation. Refused or not, the list is drawn again: the export may be gone. */
export async function deleteExportAction(formData: FormData): Promise<ActionResult<void>> {
  const id = uuid.safeParse(formData.get("documentId"));
  const ctx = await ctxOf();
  const r = await runAction(PATH, async () => {
    if (!id.success) throw new DomainError("INVALID_INPUT");
    await deleteExport(ctx, id.data);
  });
  revalidatePath(PATH);
  return r;
}
