"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { sendPortalFiles } from "@/documents/upload-portal-writes";
import { field, type FormResult } from "@/lib/server-actions";
import { runPortalAction } from "@/portal/action";
import { requirePortalContext } from "@/portal/context";

import { NO_PROJECT } from "./which-project";

/**
 * SEND THE FILES (slice 153; founder decision C119 (b)) — the "Send files" form's
 * action, once their bytes are in the storage (`startUploadAction`).
 *
 * THE PRINCIPAL COMES FROM `requirePortalContext()` AND FROM NOWHERE ELSE, the
 * portal's standing rule (`requests/new/actions.ts` has the long form). The form
 * carries which waiting uploads, and the project they are for: the broker finds
 * only this person's own uploads by the first, and proves the second. A form that
 * says nothing of the second is refused, never taken for "no particular project".
 *
 * SUCCESS REDIRECTS FROM THE SERVER to the files page, where they now stand, with
 * `?sent=1` for the line that says so. Outside the runner, because `redirect()`
 * works by throwing.
 */
export async function sendFilesAction(_prev: FormResult | null, formData: FormData): Promise<FormResult> {
  const { principal } = await requirePortalContext();
  const fileIds = formData.getAll("fileIds");
  if (fileIds.length === 0) return { ok: false, message: (await getTranslations("portal.files.send"))("none") };

  const about = field(formData, "projectId") ?? "";
  const result = await runPortalAction("sendFiles", () =>
    sendPortalFiles(principal, { fileIds, projectId: about === NO_PROJECT ? null : about }),
  );
  if (result.ok) redirect("/portal/files?sent=1");
  return result;
}
