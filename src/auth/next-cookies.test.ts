import { nextCookies } from "better-auth/next-js";
import { describe, expect, it } from "vitest";

import { nextCookiesPlugin } from "./next-cookies";

/** Would the cookies of this answer be written through Next? */
const writes = (path: string, returned: unknown): boolean =>
  nextCookiesPlugin().hooks.after.some((hook) =>
    hook.matcher({ path, context: { returned } } as unknown as Parameters<typeof hook.matcher>[0]),
  );

describe("which answers write their cookies through Next", () => {
  it("never a session check: any cookie written would redraw the page a server action was sent from", () => {
    // Nobody found: the library clears the cookie. Somebody found, once a day: it writes it again.
    expect(writes("/get-session", null)).toBe(false);
    expect(writes("/get-session", { session: {}, user: {} })).toBe(false);
  });

  it("everything else, the sign-ins and the sign-out first of all", () => {
    expect(writes("/sign-in/email", { token: "t" })).toBe(true);
    expect(writes("/two-factor/verify-totp", { token: "t" })).toBe(true);
    expect(writes("/sign-out", null)).toBe(true);
  });

  it("nothing stops a session from being renewed while a page is fetched by a click", () => {
    expect("before" in nextCookiesPlugin().hooks).toBe(false);
    // Theirs still has the hook this leaves out. The day it has not, the
    // plugin's own words about it are out of date.
    expect(nextCookies().hooks.before).toHaveLength(1);
  });

  it("stays the plugin Better Auth knows by name", () => {
    expect(nextCookiesPlugin().id).toBe("next-cookies");
  });
});
