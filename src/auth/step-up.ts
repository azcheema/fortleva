/* eslint-disable no-restricted-imports -- sanctioned auth-layer consumer
   of the raw client (TENANCY.md §6.3): Session is an AUTH-class row. */
import { APIError } from "better-auth/api";
import { TWO_FACTOR_ERROR_CODES } from "better-auth/plugins";

import { runtimeClient } from "@/db/client";
import { asBackupCode } from "@/lib/backup-code";
import { allowStrict } from "@/ratelimit";

import { onMfaVerificationFailed } from "./audit-hooks";
import { auth } from "./index";
import { runWithStepUpIntent } from "./step-up-intent";

/**
 * Step-up ("sudo") verification (SECURITY.md §3.5/§3.6, AUTHZ.md §7.5):
 * re-verify the CURRENT signed-in member's second factor and stamp
 * Session.mfaVerifiedAt = now. Delegates the actual check to the
 * twoFactor plugin's own endpoints called server-side with the request
 * headers — the plugin resolves the signed-in session from the cookie,
 * decrypts the stored secret and verifies (TOTP) or consumes (backup
 * code) exactly as at sign-in, so we never re-implement crypto here.
 * A 6-digit code is tried as TOTP; anything else as a backup code.
 *
 * THE ONLY DOOR TO A SESSION-MODE CODE CHECK ON AN ENROLLED ACCOUNT
 * (slice 83). The two verify calls run inside the step-up marker
 * (./step-up-intent), and ./factor-guard refuses the same check to
 * anything without it — a request with a stolen session included, which
 * could otherwise guess codes with nothing counting. So the per-member
 * budget is spent HERE, before either call, not left to each caller; and
 * this is the marker's only opener (./factor-intent.test.ts pins it), so
 * every marked check has been budgeted.
 *
 * AND TOO MANY WRONG CODES IN A DAY END THE SIGN-IN THEY CAME FROM
 * (`auth.step_up_wrong` says why that one and not the member): nobody signed in
 * is what the caller is then told, its member signs in again, and the wrong
 * code's own audit row says that it did (`sessionEnded`).
 */

export type StepUpResult =
  | { ok: true; verifiedAt: Date; method: "totp" | "backup_code" }
  | { ok: false; reason: "no_session" | "not_enrolled" | "invalid_code" | "rate_limited" };

const isTotpShape = (code: string): boolean => /^\d{6}$/.test(code);

/** The library's two answers to a wrong code; its others say nothing about who typed it. */
const WRONG_CODE: ReadonlySet<string> = new Set([
  TWO_FACTOR_ERROR_CODES.INVALID_CODE.code,
  TWO_FACTOR_ERROR_CODES.INVALID_BACKUP_CODE.code,
]);

/** Whether it is over now. One that could not be ended is a wrong code like the others, and the next one tries again. */
const endSignIn = (id: string): Promise<boolean> =>
  runtimeClient.session.deleteMany({ where: { id } }).then(
    () => true,
    (e: unknown) => {
      console.error("[step-up] a sign-in with too many wrong codes could not be ended:", e instanceof Error ? e.name : e);
      return false;
    },
  );

export async function verifyStepUpWithHeaders(
  code: string,
  headers: Headers,
): Promise<StepUpResult> {
  const session = await auth.api.getSession({ headers });
  if (!session) return { ok: false, reason: "no_session" };
  const enrolled = (session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled === true;
  if (!enrolled) return { ok: false, reason: "not_enrolled" };

  // Per-member attempt budget (SECURITY.md §3.5). Moved here from the two
  // actions that called this, so no future caller can open the marker below
  // unbudgeted. STRICT since slice 84 (the security review's medium): with a
  // live session Better Auth counts no attempts, and Better Auth's own
  // limiter never sees an in-process `auth.api` call — so while Upstash is
  // unset or down (`allow` fails open) nothing else bounded a stolen
  // session guessing codes here, and the factor replacement made a right
  // guess a permanent takeover. The in-process floor holds regardless.
  if (!(await allowStrict("auth.step_up", session.user.id))) return { ok: false, reason: "rate_limited" };

  const trimmed = code.replace(/\s+/g, "");
  const method = isTotpShape(trimmed) ? "totp" : "backup_code";
  try {
    await runWithStepUpIntent(async () => {
      if (method === "totp") {
        await auth.api.verifyTOTP({ body: { code: trimmed }, headers });
      } else {
        await auth.api.verifyBackupCode({ body: { code: asBackupCode(code) }, headers });
      }
    });
  } catch (e) {
    if (e instanceof APIError) {
      // A 429 from the per-IP limiter in front of the verify endpoints is
      // NOT a wrong code, and reporting it as one is actively harmful:
      // the caller is told to "try the next code your app shows", so they
      // retry, burn their per-user budget too, and end up locked out of
      // the remedy they came for.
      const status = (e as { status?: number | string }).status;
      if (status === 429 || status === "TOO_MANY_REQUESTS") {
        return { ok: false, reason: "rate_limited" };
      }
      // The STEP-UP half of the failure trail. It is emitted here rather
      // than in the plugin's after-hook because only this layer knows who
      // it was: verifyTwoFactor resolves the session into a local and
      // never puts it on the request context, so the hook cannot name the
      // member. Never allowed to change the outcome — a failed audit must
      // not turn a wrong code into a thrown request.
      //
      // The REASON comes off the error, not from the branch. Not every
      // APIError here is a wrong code: TOTP_NOT_ENABLED and
      // BACKUP_CODES_NOT_ENABLED (400) are the half-applied
      // database-recovery state src/auth/factor-guard.ts documents — a
      // two_factor row deleted without clearing user.two_factor_enabled.
      // Filing that as code guessing sends a reader hunting an attacker
      // when the fact is a broken enrolment.
      const code = (e as { body?: { code?: string } }).body?.code;
      const { id } = session.session;
      const ended =
        WRONG_CODE.has(code ?? "") && !(await allowStrict("auth.step_up_wrong", id)) && (await endSignIn(id));
      try {
        await onMfaVerificationFailed(session.user.id, {
          method,
          reason: (code ?? "invalid_code").toLowerCase(),
          stage: "step_up",
          ...(ended ? { sessionEnded: true } : {}),
        });
      } catch (auditError) {
        console.error("[auth-audit] step_up_failed failed", auditError);
      }
      return { ok: false, reason: ended ? "no_session" : "invalid_code" };
    }
    throw e;
  }

  const verifiedAt = new Date();
  await runtimeClient.session.update({
    where: { id: session.session.id },
    data: { mfaVerifiedAt: verifiedAt },
  });
  return { ok: true, verifiedAt, method };
}
