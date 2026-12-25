/* eslint-disable no-restricted-imports -- sanctioned auth-layer consumer
   of the raw client (TENANCY.md §6.3): User and TwoFactor are AUTH-class
   rows, read after a failed replacement. */
import { APIError } from "better-auth/api";

import { runtimeClient } from "@/db/client";

import { mailFactorReplaced, signOutOtherDevices } from "./account-security";
import { onFactorReplaced } from "./audit-hooks";
import { auth } from "./index";
import { runWithReplaceIntent } from "./replace-intent";
import { verifyStepUpWithHeaders } from "./step-up";

export type ReplaceOutcome =
  | {
      readonly ok: true;
      readonly totpUri: string;
      readonly backupCodes: readonly string[];
      readonly method: "totp" | "backup_code";
      readonly sessionsEnded: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "no_session"
        | "not_enrolled"
        | "wrong_password"
        | "invalid_code"
        | "rate_limited"
        | "failed"
        /** The old factor is gone and the new one never reached the caller. */
        | "factor_lost";
    };

/**
 * REPLACE THE CALLER'S OWN AUTHENTICATOR (slice 84, founder decision C50)
 * — "I lost my phone", or "I am moving to a new one". `/account`'s
 * replacement action is its one caller; this module is the replacement
 * marker's one opener (`./factor-intent.test.ts`).
 *
 * WHAT IT DEMANDS, IN THIS ORDER, and the order is the point:
 *
 *   1. **the password**, checked on its own first (`verifyPassword` —
 *      a wrong one spends nothing but the per-IP sign-in budget the
 *      endpoint is already on). The step-up below CONSUMES a backup code,
 *      so a password checked after it would burn one of the codes this
 *      member is down to on every typo — the trap
 *      `backup-codes-actions.ts` describes, which is why that form takes
 *      only live codes. Checked first, a typo costs nothing.
 *   2. **proof of the CURRENT factor** — a live code from the app, or an
 *      unused backup code when the phone is gone — through the one step-up
 *      helper (its budget, its audit of a wrong code, the stamp it writes).
 *   3. **the replacement**: Better Auth's `enable` inside the replacement
 *      marker (./replace-intent). The factor guard refuses `enable` over an
 *      enrolled factor to everything else, and lets this through only with
 *      the marker AND the stamp step 2 just wrote — so a password alone, or
 *      a session alone, opens nothing. `enable` checks the password again
 *      itself, which is why a refusal there is unexpected.
 *
 * WHAT HAPPENS (`renewFactor` below): the old secret and backup codes are
 * gone the moment `enable` returns, and the new ones are live. So the new URI
 * and codes go back to the caller whatever else fails — shown once — and only then do
 * every OTHER session, trusted-device mark and sign-in waiting for a code
 * end (`signOutOtherDevices`), an audit row get written and the account's
 * address get mailed, each caught on its own. The calling session stays:
 * it is the one that just proved both factors, and its holder still has
 * to scan the new code.
 */
export async function replaceOwnFactor(input: {
  readonly headers: Headers;
  readonly code: string;
  readonly password: string;
}): Promise<ReplaceOutcome> {
  const session = await auth.api.getSession({ headers: input.headers });
  if (!session) return { ok: false, reason: "no_session" };

  // 1. The password, before anything can be spent.
  try {
    await auth.api.verifyPassword({ body: { password: input.password }, headers: input.headers });
  } catch (error) {
    if (error instanceof APIError && error.status === "TOO_MANY_REQUESTS") return { ok: false, reason: "rate_limited" };
    return { ok: false, reason: "wrong_password" };
  }

  // 2. Proof of the current factor (a backup code is spent here).
  const verified = await verifyStepUpWithHeaders(input.code, input.headers);
  if (!verified.ok) return { ok: false, reason: verified.reason };

  // 3. The replacement, inside the marker — opened here, after the proof. A
  // backup code given in step 2 is already spent, and the screen says so.
  const userId = session.user.id;
  const renewed = await renewFactor(userId, input);
  if (!renewed.ok) return renewed;
  const { totpUri, backupCodes } = renewed;

  // PAST THIS LINE THE NEW FACTOR IS LIVE AND THE OLD ONE IS DEAD, so
  // nothing may stop the URI and codes reaching the caller — the reissue
  // action's rule. Each step below is caught on its own, loudly: a session
  // left alive is a real cost; a member locked out of their own account is
  // a worse one.
  let sessionsEnded = 0;
  try {
    sessionsEnded = await signOutOtherDevices(userId, session.session.id);
  } catch (error) {
    console.error(`[auth] other sessions not ended after a factor replacement for user ${userId}`, error);
  }
  try {
    await onFactorReplaced(userId, verified.method, sessionsEnded, (session.user as { platformRole?: unknown }).platformRole);
  } catch (error) {
    console.error("[auth-audit] factor_replaced failed", error);
  }
  try {
    await mailFactorReplaced(session.user.email, new Date(), verified.method);
  } catch (error) {
    console.error(`[auth] factor-replaced mail not sent for user ${userId}`, error);
  }
  return { ok: true, totpUri, backupCodes, method: verified.method, sessionsEnded };
}

/**
 * THE NEW SECRET AND CODES IN PLACE OF THE OLD ONES. Better Auth (1.7) refuses
 * to enrol over an authenticator in use, and renews one still waiting for its
 * first code — so ours is put back to waiting, renewed, and marked in use
 * again, its proof being the step-up just before this. No request can use the
 * moment in between: ./factor-guard counts an account as enrolled from its
 * flag, which never moves. After a server that dies before the new codes are
 * written, a code from the old app, given in a session that is still open,
 * marks it in use again; somebody signed out by then, and anybody when it dies
 * after them (1.6 had the same moment), needs a reset: an owner's, or RUNBOOK
 * §8's for an account no owner can reset.
 */
async function renewFactor(
  userId: string,
  input: { readonly headers: Headers; readonly password: string },
): Promise<
  | { readonly ok: true; readonly totpUri: string; readonly backupCodes: readonly string[] }
  | { readonly ok: false; readonly reason: "failed" | "factor_lost" }
> {
  const secretNow = async (): Promise<string | undefined> =>
    (await runtimeClient.twoFactor.findUnique({ where: { userId }, select: { secret: true } }))?.secret;
  const before = await secretNow();

  let renewed;
  try {
    renewed = await runWithReplaceIntent(async () => {
      await runtimeClient.twoFactor.updateMany({ where: { userId }, data: { verified: false } });
      return auth.api.enableTwoFactor({ body: { password: input.password, method: "totp" }, headers: input.headers });
    });
    if (renewed.method !== "totp") throw new Error(`enrolment answered ${renewed.method}`);
  } catch (error) {
    // Not a rate limit: the limiter spares this call (./rate-limit-hook). What
    // is left is a password changed in between, or a database failure, and the
    // row says how far it got. The old secret still there: nothing was
    // replaced, and the old authenticator goes back to being in use. Anything
    // else: it is gone, and the codes of whatever took its place were never
    // shown — so say "ask an owner", whose reset is the way out, rather than
    // "try another code", which would only fail.
    if (before === undefined || (await secretNow()) !== before) {
      console.error(`[auth] factor replacement left user ${userId} without a factor they can use`, error);
      return { ok: false, reason: "factor_lost" };
    }
    await runtimeClient.twoFactor.updateMany({ where: { userId }, data: { verified: true } });
    return { ok: false, reason: "failed" };
  }

  try {
    // The old one's wrong codes are not the new one's (an enrolment keeps them).
    await runtimeClient.twoFactor.updateMany({
      where: { userId },
      data: { verified: true, failedVerificationCount: 0, lockedUntil: null },
    });
  } catch (error) {
    // The URI and codes must reach the caller all the same: the first code the
    // screen asks for marks it in use too.
    console.error(`[auth] renewed factor not marked in use for user ${userId}`, error);
  }
  return { ok: true, totpUri: renewed.totpURI, backupCodes: renewed.backupCodes };
}
