import { nextCookies } from "better-auth/next-js";

/**
 * Better Auth's `nextCookies()`, which writes an endpoint's cookies through
 * Next when our own server code calls it, with one write left out: A SESSION
 * CHECK THAT FINDS NOBODY LEAVES THE DEAD COOKIE WHERE IT IS.
 *
 * In a server action any cookie written makes Next draw the whole page again
 * and send it along with the answer. For somebody whose session has ended
 * elsewhere — a new password, a sign-out from another device — that page has
 * no session either, so its guard throws, and the error screen took the place
 * of the page and of the words they were sending. Without the write the action
 * answers "signed out" (`./session.ts`) and nothing on the page moves.
 *
 * The dead cookie opens nothing: every guard reads the row. A page could never
 * clear it (a render writes no cookies), signing in replaces it, and a request
 * to the auth endpoints themselves still clears it — that answer is Better
 * Auth's own and does not pass here.
 */
export function nextCookiesPlugin() {
  const plugin = nextCookies();
  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      after: plugin.hooks.after.map((hook) => ({
        ...hook,
        matcher: (ctx: Parameters<typeof hook.matcher>[0]): boolean =>
          !(ctx.path === "/get-session" && ctx.context.returned === null) && hook.matcher(ctx),
      })),
    },
  };
}
