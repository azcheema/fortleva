import { nextCookies } from "better-auth/next-js";

/**
 * Better Auth's `nextCookies()`, which writes an endpoint's cookies through
 * Next when our own server code calls it, WITHOUT THE SESSION CHECK: that moves
 * the session's row on and leaves the cookie alone.
 *
 * In a server action any cookie written makes Next draw the whole page again
 * and send it along with the answer, and the check wrote one twice over:
 *
 *  - WHEN IT FOUND NOBODY it cleared the dead cookie. For somebody whose session
 *    had ended elsewhere (a new password, a sign-out from another device) the
 *    page drawn again had no session either, so its guard threw, and the error
 *    screen took the place of the page and of the words they were sending. Now
 *    the action answers "signed out" (`./session.ts`) and nothing moves.
 *  - WHEN IT RENEWED THE SESSION, about once a day, it wrote the cookie again:
 *    the page was drawn again under whoever was typing, and on one from before a
 *    deploy it was loaded anew, over everything typed on it.
 *
 * Neither write is missed. The cookie is written at the sign-in, to last
 * (`./lasting-cookie.ts`), and the row decides. A dead one opens nothing:
 * signing in replaces it, and a request to the auth endpoints themselves still
 * clears it, since that answer is Better Auth's own and does not pass here.
 * (The console's does not last. Its browser drops it eight hours after the
 * sign-in, which is meant.)
 *
 * ITS OTHER HALF IS LEFT OUT: a hook that kept a session from being renewed
 * while a page was fetched by a click inside the app, because the cookie could
 * not have followed. There is nothing left to follow, so a sign-in lasts
 * however somebody moves about, not only for as long as they load whole pages.
 * The library's own warning, that this plugin is not the last in the list, went
 * with that hook; `lasting-cookie.dbtest.ts` holds the order.
 */
export function nextCookiesPlugin() {
  const plugin = nextCookies();
  return {
    ...plugin,
    hooks: {
      after: plugin.hooks.after.map((hook) => ({
        ...hook,
        matcher: (ctx: Parameters<typeof hook.matcher>[0]): boolean =>
          ctx.path !== "/get-session" && hook.matcher(ctx),
      })),
    },
  };
}
