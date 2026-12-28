import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { signedOut } from "@/auth/session";
import { verifyStepUpWithHeaders } from "@/auth/step-up";
import type { MemberActor } from "@/authz/authorize";
import { enrolUrl } from "@/authz/redirects";
import { messageForError } from "@/lib/server-actions";
import { requireTenantContext } from "@/members/tenant-context";

import type { ProtectedResult } from "./protected-card";

/**
 * THE CODE TYPED IN A FORM, for the actions behind a `ProtectedCard` and a
 * Fortnox dialog (founder decisions C75 (h)–(j), "their authenticator code at
 * that moment"; C89 (d); C119 (a) as built in slice 151). Verified here,
 * through the one step-up path that spends the member's budget of attempts, and
 * the service is handed a factor seconds old, which its one-minute window
 * accepts. A member with no authenticator is sent to set one up (the page offers
 * them no form); a wrong code is a sentence, and the form keeps what was typed.
 *
 * Not a file of actions: nothing here can be called from a browser.
 */

export type Verified = { readonly ok: true; readonly ctx: { readonly tenantId: string; readonly actor: MemberActor } };

/** Verify the code typed in the form; a refusal the card can show, or the context with a fresh factor. `path`: the page to come back to. */
export async function withCode(path: string, rawCode: unknown): Promise<Verified | ProtectedResult> {
  const code = typeof rawCode === "string" ? rawCode.trim() : "";
  // Too short or too long to be a code: not checked, so the card keeps what was typed.
  if (code.length < 6 || code.length > 32) {
    const t = await getTranslations("settings.protected");
    return { ok: false, message: t("enterCode"), codeChecked: false };
  }
  const { membership, actor } = await requireTenantContext();
  const verified = await verifyStepUpWithHeaders(code, await headers());
  if (!verified.ok) {
    if (verified.reason === "no_session") return signedOut("/login");
    if (verified.reason === "not_enrolled") redirect(enrolUrl(path));
    const tStep = await getTranslations("account.stepUp");
    return { ok: false, message: verified.reason === "rate_limited" ? tStep("tooManyAttempts") : tStep("mismatch") };
  }
  return {
    ok: true,
    ctx: { tenantId: membership.tenantId, actor: { ...actor, mfa: { enrolled: true, verifiedAt: verified.verifiedAt } } },
  };
}

/**
 * A typo in the fields (a check digit, a length) is answered BEFORE the code
 * is checked: a mistyped account number must not spend one of the member's
 * code attempts (six per ten minutes, `auth.step_up`). The service checks the
 * same rules again under its own transaction.
 */
export async function refusalOf(check: () => unknown): Promise<ProtectedResult | null> {
  try {
    check();
    return null;
  } catch (e) {
    const message = await messageForError(e);
    if (message) return { ok: false, message, codeChecked: false };
    throw e;
  }
}

/** Only the known keys of a posted object, each a string, a boolean or null; null for anything else. */
export function pick(raw: unknown, keys: readonly string[]): Record<string, string | boolean | null> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const input = raw as Record<string, unknown>;
  const out: Record<string, string | boolean | null> = {};
  for (const key of keys) {
    if (!(key in input)) continue;
    const v = input[key];
    if (v !== null && typeof v !== "string" && typeof v !== "boolean") return null;
    out[key] = v;
  }
  return out;
}
