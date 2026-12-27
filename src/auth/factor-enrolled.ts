/* eslint-disable no-restricted-imports -- sanctioned auth-layer consumer
   of the raw client (TENANCY.md §6.3): Session and Verification are AUTH-class
   rows, and no principal is open inside the library's own request. */
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

import { absoluteUrl } from "@/config";
import { txOptions } from "@/db";
import { runtimeClient } from "@/db/client";
import { OTHERS_STILL_IN } from "@/lib/second-step";
import { send } from "@/mailer";

import { afterResponse } from "./after-response";
import { endSessions } from "./end-sessions";

/**
 * TURNING TWO-FACTOR ON ENDS EVERY OTHER SIGN-IN (slice 143), as replacing the
 * app, an owner's reset and a new password have done all along. Each of the
 * others was opened on the password alone and lasts for as long as it is used
 * (`./lasting-cookie`), so whoever had the password before would have kept
 * their way in after it.
 *
 * WHICH ANSWER IS AN ENROLMENT'S. The same endpoint also finishes a sign-in and
 * confirms a step-up. Only an enrolment makes the asking browser a NEW session
 * and answers with the token of the one it replaced. A finished sign-in answers
 * with its new session's own, and so does a step-up when the library renews the
 * session that asked (it calls that one `newSession` too).
 *
 * A SIGN-IN THAT WAS UNDER WAY MEANWHILE, its password already checked. The
 * library asks for a code by what it read of the account before that, so a
 * session written just after the others were ended would have stood on the
 * password alone. The account is read once more when such a session has been
 * made: every one the purge did not see finds two-factor on, and the library's
 * own hook, the next in line, takes it back and asks for the code.
 *
 * AND ITS OWNER IS TOLD, as when the app is replaced: whoever has the password
 * of an account without two-factor can turn it on for a phone of their own, and
 * the owner is then the one who is signed out everywhere.
 *
 * An after-hook's throw becomes the response, and two-factor IS on by now: a
 * failure to end the others is caught, logged by its name, and said in the
 * answer (`othersStillIn`), which both pages read before they say it was done.
 */
export const factorEnrolledPlugin = (): BetterAuthPlugin => ({
  id: "fortleva-factor-enrolled",
  hooks: {
    after: [
      {
        matcher: (ctx) => ctx.path === "/two-factor/verify-totp",
        handler: createAuthMiddleware(async (ctx) => {
          const made = ctx.context.newSession;
          const answer = ctx.context.returned as { token?: unknown } | null | undefined;
          if (!made || typeof answer?.token !== "string" || answer.token === made.session.token) return;
          let ended = true;
          try {
            await runtimeClient.$transaction((tx) => endSessions(tx, made.user.id, made.session.id), txOptions());
          } catch (e) {
            ended = false;
            console.error(
              "[auth] other sign-ins not ended after two-factor was turned on",
              e instanceof Error ? e.name : typeof e,
            );
          }
          const { id, email } = made.user;
          const operator = Boolean((made.user as { platformRole?: unknown }).platformRole);
          const at = new Date();
          afterResponse(`[auth] two-factor mail not sent for user ${id}`, () => mailTurnedOn(email, at, ended, operator));
          if (!ended) return ctx.json({ ...answer, [OTHERS_STILL_IN]: true });
        }),
      },
      {
        matcher: (ctx) => ctx.path === "/sign-in/email",
        handler: createAuthMiddleware(async (ctx) => {
          const made = ctx.context.newSession;
          if (!made || (made.user as { twoFactorEnabled?: unknown }).twoFactorEnabled === true) return;
          // Not caught: a session nobody could vouch for is not handed out.
          const now = await runtimeClient.user.findUnique({
            where: { id: made.user.id },
            select: { twoFactorEnabled: true },
          });
          if (now?.twoFactorEnabled !== true) return;
          ctx.context.setNewSession({ ...made, user: { ...made.user, twoFactorEnabled: true } });
        }),
      },
    ],
  },
});

/**
 * English, like every other mail about an account (`./account-security`). For
 * the console's operator the way back is the runbook's: their password is
 * never a mailbox's to reset, and no owner can reset their second factor.
 */
async function mailTurnedOn(to: string, at: Date, othersEnded: boolean, operator: boolean): Promise<void> {
  const when = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  await send({
    to,
    subject: "Two-factor authentication is on for your Fortleva account",
    text:
      `Hello,\n\n` +
      `Two-factor authentication was turned on for the Fortleva account at this address at ${when}. ` +
      `From now on, signing in takes a code from an authenticator app as well as the password.\n\n` +
      (othersEnded
        ? `Every other device was signed out.\n\n`
        : `Your other devices could not be signed out: do that under "Your devices" (${absoluteUrl("/account")}).\n\n`) +
      `If that was you, there is nothing more to do.\n\n` +
      `If it was not, somebody has your password. ` +
      (operator
        ? `Set a new one with the operator's script and reset the second factor at once (RUNBOOK §8).`
        : `Choose a new one now (${absoluteUrl("/reset-password")}) and tell an owner of your workspace, ` +
          `who can reset your two-factor authentication. If you are its only owner, tell Fortleva's support.`),
  });
}
