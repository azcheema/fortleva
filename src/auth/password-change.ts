/* eslint-disable no-restricted-imports -- sanctioned auth-layer consumer
   of the raw client (TENANCY.md §6.3): Session is an AUTH-class row, and no
   principal is open inside the library's own request. */
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

import { runtimeClient } from "@/db/client";

import { resetLinksOf } from "./reset-identifier";

const nameOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/**
 * CHANGING A PASSWORD ENDS EVERY OTHER SIGN-IN — the ones opened while it was
 * being changed, and the ones still waiting for a code, too (slice 138).
 *
 * Since 1.7 Better Auth ends the sessions and THEN writes the new password
 * (api/routes/update-user.mjs), so a sign-in with the old one that lands in
 * between keeps its session for a week. And one already past the old password
 * needs only its code: it never asks for the password again. So both end after
 * the change, all but the session it has just given this browser. SO DOES EVERY
 * LINK TO A NEW PASSWORD that nobody has used: for the rest of its hour it would
 * set yet another one. A reset does the same (`afterMemberPasswordReset`,
 * `./member-recovery`).
 *
 * THE ANSWER SAYS WHETHER ANYTHING HAPPENED: it names that session only when
 * the password was changed and the other devices were to be signed out, which
 * our form always asks for. `newSession` alone does not: hooks run after a
 * refusal as well, and the library sets it whenever it renews a session that
 * was due, so a mistyped password would have signed its owner out everywhere
 * else. An after-hook's throw becomes the response (`./audit-hooks`, the
 * `guarded` note), and the password IS changed by now: each step is caught on
 * its own and logged by name.
 */
export const passwordChangePlugin = (): BetterAuthPlugin => ({
  id: "fortleva-password-change",
  hooks: {
    after: [
      {
        matcher: (ctx) => ctx.path === "/change-password",
        handler: createAuthMiddleware(async (ctx) => {
          const kept = ctx.context.newSession;
          const answer = ctx.context.returned as { token?: unknown } | null | undefined;
          if (!kept || answer?.token !== kept.session.token) return;
          const userId = kept.user.id;
          // The waiting ones first: one answered meanwhile has opened a session,
          // and the second step ends it.
          try {
            // Never their attempt counters, whose `value` is a count.
            await runtimeClient.verification.deleteMany({
              where: { value: userId, OR: [{ identifier: { startsWith: "2fa-" } }, ...resetLinksOf(userId).OR] },
            });
          } catch (e) {
            console.error("[auth] waiting sign-ins and reset links not ended after a password change", nameOf(e));
          }
          try {
            await runtimeClient.session.deleteMany({ where: { userId, id: { not: kept.session.id } } });
          } catch (e) {
            console.error("[auth] sessions not ended after a password change", nameOf(e));
          }
        }),
      },
    ],
  },
});
