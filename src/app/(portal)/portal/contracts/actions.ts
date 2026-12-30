"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";

import { checkContactPassword } from "@/auth/portal-password";
import { noDownload, toDownload, type DownloadAnswer } from "@/lib/download";
import { field } from "@/lib/server-actions";
import { decidePortalContract } from "@/modules/contracts/portal-sign";
import { resolvePortalContractPdf } from "@/modules/contracts/portal-writes";
import { parseContractDecision } from "@/modules/contracts/sign-input";
import { runPortalAction } from "@/portal/action";
import { requirePortalContext } from "@/portal/context";

/**
 * THE CLIENT'S CONTRACT ACTIONS (Phase 4 slice 112b2; founder decisions C84,
 * C85). The principal from the SESSION and nowhere else; the contract id an
 * argument that names a row and never widens what is reachable — the census
 * write (`decidePortalContract`) and the broker (`resolvePortalContractPdf`)
 * prove it under the contact. Every refusal is the plane's (`runPortalAction`):
 * the reader's own input or budget said as such, everything else one generic
 * sentence — a reason is a fact about the agency.
 */

export type ContractDecisionAnswer =
  | { readonly ok: true; readonly status: "SIGNED" | "DECLINED"; readonly decidedAt: string; readonly changed: boolean }
  | {
      readonly ok: false;
      readonly message: string;
      /** It is about the password: the contract still waits as it stood. */
      readonly password?: true;
    };

/**
 * SIGN or DECLINE. The IP address and browser the evidence keeps are the
 * REQUEST's, read by the service — never a field here. A signature takes the
 * signer's portal password too (slice 159; C121 (c)), checked against the
 * session this request rides on and kept nowhere. Revalidates the whole
 * portal: the nav, the home's card and the list all say what waits.
 */
export async function decideContractAction(
  contractId: string,
  input: {
    readonly decision: unknown;
    readonly accepted?: unknown;
    readonly typedName?: unknown;
    readonly password?: unknown;
    readonly reason?: unknown;
  },
): Promise<ContractDecisionAnswer> {
  const { principal } = await requirePortalContext();
  const password = typeof input.password === "string" ? input.password : "";
  if (input.decision === "SIGNED" && password === "") {
    // Nothing typed is no wrong password: nothing is counted.
    return { ok: false, message: (await getTranslations("portal.contracts.sign"))("passwordMissing"), password: true };
  }
  const requestHeaders = await headers();
  const result = await runPortalAction("decideContract", async () =>
    decidePortalContract(principal, contractId, parseContractDecision(input), () => checkContactPassword(requestHeaders, password)),
  );
  if (!result.ok) {
    const aboutPassword = result.code === "PASSWORD_WRONG" || result.code === "PASSWORD_LIMITED";
    return { ok: false, message: result.message, ...(aboutPassword ? { password: true as const } : {}) };
  }
  revalidatePath("/portal", "layout");
  const v = result.value;
  return { ok: true, status: v.status, decidedAt: v.decidedAt.toISOString(), changed: v.changed };
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * DOWNLOAD the PDF as sent or the signed copy — the invoice download's shape
 * (`../invoices/actions.ts`): success goes off-origin to a short-lived
 * attachment-only link (`toDownload`); a refusal is one of two — `rate` (the
 * reader's own budget) or `download` — said under the button (`noDownload`).
 */
export async function downloadContractAction(formData: FormData): Promise<DownloadAnswer> {
  const raw = field(formData, "contractId") ?? "";
  // Only an id shapes the landing path — never an open redirect.
  const contractId = ID.test(raw) ? raw : "";
  const kind = field(formData, "kind") === "signed" ? "signed" : "sent";
  const returnTo = contractId ? `/portal/contracts/${contractId}` : "/portal/contracts";
  const { principal } = await requirePortalContext();
  const result = await runPortalAction("downloadContract", () => resolvePortalContractPdf(principal, contractId, kind));
  if (!result.ok) {
    const rate = result.code === "DOWNLOAD_RATE_LIMITED";
    const message = rate ? result.message : (await getTranslations("portal.contracts"))("errors.download");
    return noDownload(message, `${returnTo}?error=${rate ? "rate" : "download"}`);
  }
  return toDownload(result.value.url);
}
