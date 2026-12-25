import { redirect } from "next/navigation";

import { safeNext } from "@/lib/safe-next";

import { AuthzError } from "./errors";

/**
 * MFA_REQUIRED is a *deferred* denial (AUTHZ.md §7.5): the principal is
 * authorised, only the factor is missing. Pages and server actions
 * translate it into navigation — the step-up page for a stale factor,
 * the account page (with a notice) for a missing enrolment — instead of
 * a generic error. Everything else stays with the caller.
 */

export const STEP_UP_PATH = "/account/step-up";
export const ENROL_PATH = "/account";

/**
 * Only same-origin, absolute-path targets survive — never an open redirect.
 * The sign-in surfaces' one allowlist (`safeNext`): it was a denylist of `//`
 * and `/\` here, and `/%09/evil.example` — a TAB, which every URL parser drops
 * — passed it as `//evil.example`, so the step-up page sent a member who had
 * just typed their code to another site (slice 137's security review).
 */
export const safeNextPath = (next: string | null | undefined, fallback: `/${string}` = "/dashboard"): string =>
  safeNext(next, fallback);

/**
 * `tried`: somebody pressed a button for it, and it was not done. The page that
 * asks for the code says so — whoever saved a role came back to a card that
 * looked saved.
 */
export const stepUpUrl = (nextPath: string, tried = false): string =>
  `${STEP_UP_PATH}?next=${encodeURIComponent(safeNextPath(nextPath))}${tried ? "&tried=1" : ""}`;

export const enrolUrl = (nextPath: string): string =>
  `${ENROL_PATH}?notice=mfa_required&next=${encodeURIComponent(safeNextPath(nextPath))}`;

/**
 * Pure part: the redirect target for an MFA_REQUIRED AuthzError, or
 * null when the error is not one we translate into navigation.
 */
export function mfaRedirectTarget(e: unknown, nextPath: string, tried = false): string | null {
  if (!(e instanceof AuthzError) || e.reason !== "MFA_REQUIRED") return null;
  return e.mfaRemedy === "enrol" ? enrolUrl(nextPath) : stepUpUrl(nextPath, tried);
}

/**
 * Call from a `catch` in a page or server action. Redirects (throws
 * NEXT_REDIRECT) for MFA_REQUIRED; returns normally for any other
 * error so the caller can render/return its own denial. Never swallows.
 * An ACTION passes `tried` (`stepUpUrl`); a page has lost nobody's press.
 */
export function handleAuthzRedirect(e: unknown, nextPath: string, tried = false): void {
  const target = mfaRedirectTarget(e, nextPath, tried);
  if (target) redirect(target);
}
