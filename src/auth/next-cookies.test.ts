import { describe, expect, it } from "vitest";

import { nextCookiesPlugin } from "./next-cookies";

/** Would the cookies of this answer be written through Next? */
const writes = (path: string, returned: unknown): boolean =>
  nextCookiesPlugin().hooks.after.some((hook) =>
    hook.matcher({ path, context: { returned } } as unknown as Parameters<typeof hook.matcher>[0]),
  );

describe("which answers write their cookies through Next", () => {
  it("not a session check that found nobody: clearing its cookie would redraw the page a server action was sent from", () => {
    expect(writes("/get-session", null)).toBe(false);
  });

  it("a session check that found somebody (a session moved on is a cookie renewed), and everything else", () => {
    expect(writes("/get-session", { session: {}, user: {} })).toBe(true);
    expect(writes("/sign-in/email", { token: "t" })).toBe(true);
    expect(writes("/sign-out", null)).toBe(true);
  });

  it("stays the plugin Better Auth knows by name: it warns when this one is not the last", () => {
    expect(nextCookiesPlugin().id).toBe("next-cookies");
  });
});
