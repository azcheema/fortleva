import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

/** 400 days: the longest a browser agrees to keep any cookie. */
export const COOKIE_KEPT_SECONDS = 400 * 24 * 60 * 60;

/**
 * THE BROWSER KEEPS THE SESSION COOKIE, AND THE SESSION'S ROW DECIDES WHEN THE
 * SIGN-IN IS OVER (the whole-project review's item 14).
 *
 * A sign-in lasts for as long as it is used: the library moves its row's end on
 * whenever somebody comes back. It wrote the cookie for the same time, and that
 * half moved on only when the visit happened to begin with a server action, for
 * Next writes no cookie while it draws a page. So the browser mostly threw it
 * away a week after the sign-in on the staff side, and after two days on the
 * client's (the time a client had then), however often its owner had been
 * there, with a row behind it that was still good.
 *
 * So the cookie is written to last as long as a browser allows, whenever the
 * library writes it: at a sign-in, and when a new password or two-factor turned
 * on gives the browser a new session. It opens nothing by itself: every guard
 * reads the row (`./session.ts`), which still ends without use, after a week
 * for a member and thirty days for a client, and at once on a sign-out, a new
 * password or an ended access. A
 * cookie whose row is gone leads to the sign-in page, and back from there to
 * the page that was asked for (`src/proxy.ts`).
 *
 * WHAT IT COSTS. The browser used to put an end of its own to a sign-in, and
 * now nothing does while it is used: one left open on a shared computer, or a
 * cookie somebody has copied, stays good for as long as anybody, its owner
 * included, uses that sign-in. What ends it is a person: "Sign out", on the
 * client's side too, "Your devices" on `/account`, an owner's "Sign out
 * everywhere", a new password (SECURITY.md §3.6 has the list).
 *
 * THE CONSOLE DOES NOT HAVE THIS, on purpose: it reaches every workspace, and
 * its cookie goes eight hours after the sign-in, used or not.
 *
 * It stands AFTER every plugin that writes or clears a session cookie and
 * BEFORE `nextCookiesPlugin`, which hands Next what is in the answer by then;
 * `lasting-cookie.dbtest.ts` pins the order.
 */
export const lastingCookiePlugin = (): BetterAuthPlugin => ({
  id: "fortleva-lasting-cookie",
  hooks: {
    after: [
      {
        matcher: () => true,
        handler: createAuthMiddleware(async (ctx) => {
          const headers = ctx.context.responseHeaders;
          if (headers) keepCookie(headers, ctx.context.authCookies.sessionToken.name);
        }),
      },
    ],
  },
});

/**
 * Write every `Set-Cookie` of this name that sets an age to last. One that ends
 * the cookie (`Max-Age=0`) stays as it is, and so does one that names no age,
 * which the browser drops when it closes. Changed in place: the library goes on
 * adding to, and sends, this same object.
 */
export function keepCookie(headers: Headers, name: string): void {
  const before = headers.getSetCookie();
  const after = before.map((entry) =>
    entry.startsWith(`${name}=`)
      ? entry.replace(/;\s*Max-Age=[1-9]\d*(?=;|$)/i, () => `; Max-Age=${COOKIE_KEPT_SECONDS}`)
      : entry,
  );
  if (after.every((entry, i) => entry === before[i])) return;
  headers.delete("set-cookie");
  for (const entry of after) headers.append("set-cookie", entry);
}
