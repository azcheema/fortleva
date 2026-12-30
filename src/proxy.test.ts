import { readdirSync } from "node:fs";

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The plane boundary at the door (SECURITY.md §3.3, ARC-12).
 *
 * These cases exist because the platform console's auth API belonged to
 * NEITHER host until 2026-09-09: `/api/platform-auth/*` matched no
 * pass-through, so on the app host it fell through to the generic branch
 * whose only gate is the PRESENCE of a member cookie — a value any
 * scripted client can invent — while on a real ops host the platform
 * branch swept it under `/ops` and 404'd the console's own sign-in. The
 * two halves hid each other, so neither was visible in either
 * configuration.
 *
 * The rules pinned here are cheap to state and were expensive to miss:
 * the console and its API live on the ops host and NOWHERE else.
 */

const OPS = "ops.example.test";
const APP = "app.example.test";

/**
 * `src/config` parses `process.env` at module load, so the ops-host
 * cases need the env stubbed BEFORE the import. resetModules + dynamic
 * import is the only way to get a second, differently-configured copy.
 */
async function proxyWith(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const mod = await import("./proxy");
  return mod.proxy;
}

const req = (host: string, path: string, cookie?: string) =>
  new NextRequest(`https://${host}${path}`, {
    headers: new Headers({ host, ...(cookie ? { cookie } : {}) }),
  });

/** Where a NextResponse actually sends the request. */
const dest = (res: { status: number; headers: Headers }) => {
  const rewrite = res.headers.get("x-middleware-rewrite");
  const location = res.headers.get("location");
  if (rewrite) return `rewrite:${new URL(rewrite).pathname}`;
  if (location) return `redirect:${new URL(location, "https://x.test").pathname}`;
  return "next";
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("proxy: the platform auth API is host-scoped", () => {
  it("serves /api/platform-auth/* on the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // Must NOT be swept under /ops: that path has no route, so the
    // console's own sign-in would 404 on the host meant to serve it.
    expect(dest(proxy(req(OPS, "/api/platform-auth/sign-in/email")))).toBe("next");
    expect(dest(proxy(req(OPS, "/api/platform-auth/two-factor/verify-totp")))).toBe("next");
  });

  it("404s /api/platform-auth/* on the app host, cookie or not", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // The forged-cookie case is the whole point: the generic branch this
    // used to fall into gates on cookie PRESENCE, never on its value.
    expect(dest(proxy(req(APP, "/api/platform-auth/sign-in/email")))).toBe("rewrite:/404");
    expect(
      dest(proxy(req(APP, "/api/platform-auth/sign-in/email", "__Host-flv.member=anything"))),
    ).toBe("rewrite:/404");
    expect(dest(proxy(req(APP, "/api/platform-auth/two-factor/enable")))).toBe("rewrite:/404");
    expect(dest(proxy(req(APP, "/api/platform-auth/forget-password")))).toBe("rewrite:/404");
  });

  it("404s /api/platform-auth/* when no separate ops host is configured", async () => {
    // OPS_URL unset means opsUrl.host === appUrl.host, planeForHost never
    // answers "platform", and the console is absent by construction. Its
    // API must be absent with it rather than answering on the app host.
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/api/platform-auth/sign-in/email")))).toBe("rewrite:/404");
  });

  it("404s the MEMBER auth API on the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(APP, "/api/auth/sign-in/email")))).toBe("next");
    // Cookie signatures do not bind the cookie NAME — better-call signs
    // the value alone, and both instances share one secret and one
    // `verification` table. So a `better-auth.two_factor` challenge
    // minted here would replay verbatim as `flv-ops.two_factor` at the
    // platform verify endpoint and stamp a PLATFORM session's
    // mfaVerifiedAt. Denying the member instance any way to mint a
    // challenge on this host is what closes that; `cookiePrefix` alone
    // does not.
    expect(dest(proxy(req(OPS, "/api/auth/sign-in/email")))).toBe("rewrite:/404");
    expect(dest(proxy(req(OPS, "/api/auth/two-factor/verify-totp")))).toBe("rewrite:/404");
    expect(dest(proxy(req(OPS, "/api/dev-storage/x")))).toBe("rewrite:/404");
  });
});

describe("proxy: the console lives on the ops host and nowhere else", () => {
  it("404s the console login on the app host", async () => {
    // It is in PUBLIC_PATHS for the ops host's benefit, and that used to
    // exempt it here too — giving the platform credential form a second
    // front door on the tenant origin, with no console behind it.
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(APP, "/ops/login")))).toBe("rewrite:/404");
    expect(dest(proxy(req(APP, "/ops")))).toBe("rewrite:/404");
  });

  it("404s it there however it is spelt: Vercel undoes percent signs, and not every route of its asks for capitals", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    const anybody = "__Host-flv.member=anything";
    const spelt = [
      "/%6Fps/login",
      "/%6f%70%73",
      "/OPS/login",
      "//ops/login",
      "/%2Fops",
      "/%6Fps/100%",
      "/api/platform%2Dauth/sign-in/email",
      "/API/Platform-Auth/sign-in/email",
      "/api//platform-auth/sign-in/email",
      "/api%2Fplatform-auth/get-session",
    ];
    for (const path of spelt) expect([path, dest(proxy(req(APP, path, anybody)))]).toEqual([path, "rewrite:/404"]);
    // A project whose key says so is the workspace's own.
    expect(dest(proxy(req(APP, "/projects/OPS/board", anybody)))).toBe("next");
    // On its own host an odd spelling opens nothing either: only our own is let through.
    expect(dest(proxy(req(OPS, "/api/%61uth/sign-in/email")))).toBe("redirect:/ops/api/%61uth/sign-in/email");
    expect(dest(proxy(req(OPS, "/API/portal-auth/sign-in/email")))).toBe("redirect:/ops/API/portal-auth/sign-in/email");
  });

  it("serves the console login on the ops host without demanding a cookie", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // If this ever redirects, the login page redirects to itself and the
    // console is unreachable — the failure the PUBLIC_PATHS entry exists
    // to prevent.
    expect(dest(proxy(req(OPS, "/ops/login")))).toBe("next");
  });

  it("sends a cookieless console request to the console login", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(OPS, "/ops")))).toBe("redirect:/ops/login");
  });

  it("keeps the ops host off the member app", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(OPS, "/home")))).toBe("redirect:/ops/home");
  });
});

describe("proxy: the portal plane (Phase 3)", () => {
  const PORTAL_COOKIE = "__Host-flv.portal";
  const MEMBER_COOKIE = "__Host-flv.member";

  it("serves the portal auth API on the app host and 404s it on ops", async () => {
    // Same rule, same reason as the two APIs above: cookie signatures do
    // not bind the cookie NAME and one secret serves all three
    // instances, so a credential surface answering on the wrong host is
    // a way to mint that plane's cookies where the host's controls do
    // not reach.
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(APP, "/api/portal-auth/sign-in/email")))).toBe("next");
    expect(dest(proxy(req(OPS, "/api/portal-auth/sign-in/email")))).toBe("rewrite:/404");
    // With a cookie too — presence is not a pass on the wrong host.
    expect(dest(proxy(req(OPS, "/api/portal-auth/sign-in/email", `${PORTAL_COOKIE}=x`)))).toBe(
      "rewrite:/404",
    );
  });

  it("carries the whole address into the sign-in form: a task's mail opens the backlog WITH the task", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    const sentTo = (path: string) => new URL(proxy(req(APP, path)).headers.get("location")!, `https://${APP}`);
    const task = sentTo("/projects/WEB/backlog?item=WEB-12");
    expect(task.pathname).toBe("/login");
    // In `next` and nowhere else on the form's address.
    expect([...task.searchParams]).toEqual([["next", "/projects/WEB/backlog?item=WEB-12"]]);
    expect([...sentTo("/portal/send-login?ask=1").searchParams]).toEqual([["next", "/portal/send-login?ask=1"]]);
    // One no page of ours would make comes without its query.
    expect([...sentTo(`/tasks?q=${"a".repeat(3_000)}`).searchParams]).toEqual([["next", "/tasks"]]);
  });

  it("sends a cookieless portal request to the PORTAL login, not the member one", async () => {
    // Before the portal arm existed this landed on /login: a form that
    // cannot authenticate a contact, on a plane they have no account in,
    // asking a client for the agency's own staff credentials.
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/portal/projects")))).toBe("redirect:/portal/login");
  });

  it("serves the portal login without demanding a cookie", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/portal/login")))).toBe("next");
  });

  it("serves a portal INVITATION without demanding a cookie — the invitee has none", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // The whole point of the route: an invitee is bounced to a sign-in
    // form for a credential they do not have yet unless this passes.
    expect(dest(proxy(req(APP, "/portal/invite/abc123")))).toBe("next");
  });

  it("does not open the portal on a lookalike of the invite prefix", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // `startsWith("/portal/invite")` without the trailing slash would
    // match these; anchoring on the segment boundary is what keeps a
    // future `/portal/invitations` behind the cookie gate.
    expect(dest(proxy(req(APP, "/portal/invitations")))).toBe("redirect:/portal/login");
    expect(dest(proxy(req(APP, "/portal/invite")))).toBe("redirect:/portal/login");
  });

  it("keeps invitation acceptance OFF the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // The public-path branch runs after the plane sweep, so a
    // credential-setting surface never answers on the ops origin.
    expect(dest(proxy(req(OPS, "/portal/invite/abc123")))).toBe("redirect:/ops/portal/invite/abc123");
  });

  it("serves both halves of the password reset without a cookie — whoever needs it has none", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // The request form, and the new-password form its mail links to.
    expect(dest(proxy(req(APP, "/portal/reset-password")))).toBe("next");
    expect(dest(proxy(req(APP, "/portal/reset-password/abc123")))).toBe("next");
  });

  it("does not open the portal on a lookalike of the reset path", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // The bare path is an EXACT entry and the token route a segment-
    // anchored prefix, so neither sweeps a sibling in with it.
    expect(dest(proxy(req(APP, "/portal/reset-passwords")))).toBe("redirect:/portal/login");
    expect(dest(proxy(req(APP, "/portal/reset-password-history")))).toBe(
      "redirect:/portal/login",
    );
  });

  it("keeps the password reset OFF the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(OPS, "/portal/reset-password")))).toBe("redirect:/ops/portal/reset-password");
    expect(dest(proxy(req(OPS, "/portal/reset-password/abc123")))).toBe(
      "redirect:/ops/portal/reset-password/abc123",
    );
  });

  it("serves a vault SHARE LINK without a cookie — its recipient is outside every plane (slice 90)", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/portal/share/abc123")))).toBe("next");
    // Segment-anchored: a sibling route is not swept in, nor the bare path.
    expect(dest(proxy(req(APP, "/portal/shared")))).toBe("redirect:/portal/login");
    expect(dest(proxy(req(APP, "/portal/share")))).toBe("redirect:/portal/login");
  });

  it("keeps share links OFF the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(OPS, "/portal/share/abc123")))).toBe("redirect:/ops/portal/share/abc123");
  });

  it("does not accept a MEMBER cookie as entry to the portal", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/portal/projects", `${MEMBER_COOKIE}=x`)))).toBe(
      "redirect:/portal/login",
    );
    // …nor the reverse. The door checks the NAME only; the authoritative
    // check is the session table behind it (src/auth/portal.ts).
    expect(dest(proxy(req(APP, "/home", `${PORTAL_COOKIE}=x`)))).toBe("redirect:/login");
  });

  it("keeps the portal off the ops host entirely", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // The ops host serves only the console, so /portal is swept under
    // /ops — where nothing answers.
    expect(dest(proxy(req(OPS, "/portal/projects")))).toBe("redirect:/ops/portal/projects");
  });
});

describe("proxy: the member plane's public doors (C30)", () => {
  it("serves both halves of the member password reset without a cookie — whoever needs it has none", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // The request form, and the new-password form its mail links to.
    expect(dest(proxy(req(APP, "/reset-password")))).toBe("next");
    expect(dest(proxy(req(APP, "/reset-password/abc123")))).toBe("next");
  });

  it("does not open the member app on a lookalike of the reset path", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // The bare path is an EXACT entry and the token route a segment-
    // anchored prefix, so neither sweeps a sibling in with it.
    expect(dest(proxy(req(APP, "/reset-passwords")))).toBe("redirect:/login");
    expect(dest(proxy(req(APP, "/reset-password-history")))).toBe("redirect:/login");
  });

  it("keeps the member password reset OFF the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(OPS, "/reset-password")))).toBe("redirect:/ops/reset-password");
    expect(dest(proxy(req(OPS, "/reset-password/abc123")))).toBe("redirect:/ops/reset-password/abc123");
  });

  it("serves the confirmation page without a cookie — nobody has a session before confirming", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/confirm-email/eyJhbGciOiJIUzI1NiJ9.e30.sig")))).toBe("next");
  });

  it("does not open the member app on a lookalike of the confirmation path", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // A prefix only, and segment-anchored: there is no bare page, so the
    // bare path is not public either.
    expect(dest(proxy(req(APP, "/confirm-email")))).toBe("redirect:/login");
    expect(dest(proxy(req(APP, "/confirm-emails")))).toBe("redirect:/login");
    expect(dest(proxy(req(APP, "/confirm-email-history")))).toBe("redirect:/login");
  });

  it("keeps the confirmation page OFF the ops host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(req(OPS, "/confirm-email/abc123")))).toBe("redirect:/ops/confirm-email/abc123");
  });

  it("serves the reply-address confirmation without a cookie, segment-anchored, and never on the ops host (slice 100)", async () => {
    const app = await proxyWith({ APP_URL: `https://${APP}` });
    const token = `0192f3a4-5b6c-7d8e-9f01-23456789abcd.${"a".repeat(43)}`;
    expect(dest(app(req(APP, `/reply-address/${token}`)))).toBe("next");
    expect(dest(app(req(APP, "/reply-address")))).toBe("redirect:/login");
    expect(dest(app(req(APP, "/reply-addresses")))).toBe("redirect:/login");
    const both = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(both(req(OPS, "/reply-address/abc123")))).toBe("redirect:/ops/reply-address/abc123");
  });

  it("serves the weekly summary's unsubscribe page and one-click address without a cookie, segment-anchored, and never on the ops host (slice 101)", async () => {
    const app = await proxyWith({ APP_URL: `https://${APP}` });
    const token = "abc.def.ghi";
    expect(dest(app(req(APP, `/portal/unsubscribe/${token}`)))).toBe("next");
    expect(dest(app(req(APP, `/api/client-summary/unsubscribe/${token}`)))).toBe("next");
    // Segment-anchored: neither bare path nor a sibling is swept in.
    expect(dest(app(req(APP, "/portal/unsubscribe")))).toBe("redirect:/portal/login");
    expect(dest(app(req(APP, "/portal/unsubscribed")))).toBe("redirect:/portal/login");
    expect(dest(app(req(APP, "/api/client-summary/unsubscribe")))).toBe("redirect:/login");
    expect(dest(app(req(APP, "/api/client-summary/other")))).toBe("redirect:/login");
    const both = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(both(req(OPS, `/portal/unsubscribe/${token}`)))).toBe(`redirect:/ops/portal/unsubscribe/${token}`);
    expect(dest(both(req(OPS, `/api/client-summary/unsubscribe/${token}`)))).toBe(
      `redirect:/ops/api/client-summary/unsubscribe/${token}`,
    );
  });

  it("serves Amazon SES's feedback webhook without a cookie, exactly that path, and never on the ops host (slice 103)", async () => {
    const app = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(app(req(APP, "/api/mail-feedback")))).toBe("next");
    // An exact path: nothing beneath or beside it is swept in.
    expect(dest(app(req(APP, "/api/mail-feedback/x")))).toBe("redirect:/login");
    expect(dest(app(req(APP, "/api/mail-feedbacks")))).toBe("redirect:/login");
    const both = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(both(req(OPS, "/api/mail-feedback")))).toBe("redirect:/ops/api/mail-feedback");
  });

  it("serves a member invitation without a cookie, and nothing that merely begins like one", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(dest(proxy(req(APP, "/invite/abc123")))).toBe("next");
    expect(dest(proxy(req(APP, "/invitations")))).toBe("redirect:/login");
    expect(dest(proxy(req(APP, "/invite")))).toBe("redirect:/login");
  });
});

/**
 * VIEW-AS-CONTACT'S REQUEST HEADER (Phase 3 slice 5).
 *
 * `/view-as` renders a client's portal in the CONTACT'S language and
 * time zone rather than the member's, and next-intl's only lever
 * (`getRequestConfig`) runs once per request above every layout and
 * cannot see a pathname. This layer is the one that knows, so it stamps
 * the fact and `src/clients/view-as-context.ts` reads it.
 *
 * THE DELETION IS THE LOAD-BEARING HALF and is why these cases exist at
 * all. A header the proxy only ever SETS is a header a caller can also
 * send; without the `delete`, `curl -H 'x-flv-view-as: 1'` against any
 * route would arrive indistinguishable from one this layer stamped.
 * Forging it still buys nothing — the render needs a member session, a
 * `Session.viewAsContactId` pointer, `project:manage_portal` and the
 * client scope before a byte changes — but "it cannot be forged" and
 * "forging it is useless" are different claims, and only the first one
 * survives someone later deciding the header is a cheap way to answer a
 * question.
 */
describe("the view-as request header", () => {
  const MEMBER_COOKIE = "__Host-flv.member";
  /** The request headers the proxy forwarded, as the render would see them. */
  const forwarded = (res: { headers: Headers }): Headers => {
    const raw = res.headers.get("x-middleware-override-headers");
    const out = new Headers();
    if (!raw) return out;
    for (const name of raw.split(",").map((n) => n.trim())) {
      const v = res.headers.get(`x-middleware-request-${name}`);
      if (v !== null) out.set(name, v);
    }
    return out;
  };

  const reqWith = (path: string, headers: Record<string, string>) =>
    new NextRequest(`https://${APP}${path}`, {
      headers: new Headers({ host: APP, cookie: `${MEMBER_COOKIE}=x`, ...headers }),
    });

  it("is set on the view-as route and on nothing else", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    expect(forwarded(proxy(reqWith("/view-as", {}))).get("x-flv-view-as")).toBe("1");
    // A nested view-as route (the one-screen project page, later) too —
    // the prefix, not the exact path.
    expect(forwarded(proxy(reqWith("/view-as/projects/x", {}))).get("x-flv-view-as")).toBe("1");
    // …and never anywhere else, which is what keeps a member's own
    // application in their own language while they are inside the mode
    // in another tab.
    expect(forwarded(proxy(reqWith("/home", {}))).get("x-flv-view-as")).toBeNull();
    expect(forwarded(proxy(reqWith("/projects/ACME/portal", {}))).get("x-flv-view-as")).toBeNull();
  });

  it("strips an inbound copy rather than letting it through", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // The whole point: a caller sending it on a route that is not
    // view-as must not have it forwarded.
    expect(
      forwarded(proxy(reqWith("/home", { "x-flv-view-as": "1" }))).get("x-flv-view-as"),
    ).toBeNull();
    // A public path is a pass-through too, and pass-throughs are where
    // an un-sanitised branch would hide.
    expect(
      forwarded(proxy(reqWith("/login", { "x-flv-view-as": "1" }))).get("x-flv-view-as"),
    ).toBeNull();
    // And a forged value on the real route is REPLACED, never trusted:
    // whatever arrives, what leaves is this layer's own answer.
    expect(
      forwarded(proxy(reqWith("/view-as", { "x-flv-view-as": "haxx" }))).get("x-flv-view-as"),
    ).toBe("1");
  });

  it("strips it on the plane-boundary REWRITES too, not only on forwards", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // A `rewrite` PROXIES the original request to the destination, and
    // `/404` renders through the root layout — so these three branches
    // reach `resolveLocale` exactly as a forward does. The first cut
    // sanitised only the forwards while three docblocks claimed the
    // strip was universal (code review).
    const ops = new NextRequest(`https://${APP}/ops/x`, {
      headers: new Headers({ host: APP, "x-flv-view-as": "1" }),
    });
    expect(forwarded(proxy(ops)).get("x-flv-view-as")).toBeNull();

    const platformApi = new NextRequest(`https://${APP}/api/platform-auth/sign-in`, {
      headers: new Headers({ host: APP, "x-flv-view-as": "1" }),
    });
    expect(forwarded(proxy(platformApi)).get("x-flv-view-as")).toBeNull();

    const memberApi = new NextRequest(`https://${OPS}/api/auth/sign-in`, {
      headers: new Headers({ host: OPS, "x-flv-view-as": "1" }),
    });
    expect(forwarded(proxy(memberApi)).get("x-flv-view-as")).toBeNull();
  });

  it("adds no header override at all to a request that is owed neither header", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // Cloning and re-emitting every inbound header turns each middleware
    // response into an `x-middleware-request-*` per header, cookies included,
    // which Next's own docs warn can reach 431 (code review). So only where
    // something is owed: not a public page, not an API route.
    const overridden = (path: string, headers: Record<string, string> = {}) =>
      proxy(reqWith(path, headers)).headers.get("x-middleware-override-headers");
    expect(overridden("/login")).toBeNull();
    expect(overridden("/portal/invite/abc")).toBeNull();
    expect(overridden("/api/version")).toBeNull();
    // …but a request that DOES need correcting still gets it.
    expect(overridden("/view-as")).not.toBeNull();
    expect(overridden("/login", { "x-flv-view-as": "1" })).not.toBeNull();
    expect(overridden("/login", { "x-flv-asked-for": "/home" })).not.toBeNull();
  });

  it("tells the page's guard what was asked for: the cookie may have no session behind it any more", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    const askedFor = (request: NextRequest) => forwarded(proxy(request)).get("x-flv-asked-for");
    const both = `${MEMBER_COOKIE}=x; __Host-flv.portal=x`;
    const page = (path: string, headers: Record<string, string> = {}) => reqWith(path, { cookie: both, ...headers });

    expect(askedFor(page("/portal/contracts/abc"))).toBe("/portal/contracts/abc");
    expect(askedFor(page("/projects/WEB/backlog?item=WEB-12"))).toBe("/projects/WEB/backlog?item=WEB-12");
    expect(askedFor(page(`/tasks?q=${"a".repeat(3_000)}`))).toBe("/tasks");
    // This layer's word, whatever arrived under the name.
    expect(askedFor(page("/home", { "x-flv-asked-for": "/elsewhere" }))).toBe("/home");
    // Nowhere else, and a copy sent along goes there too.
    for (const path of ["/login", "/portal/login", "/api/version", "/ops/x"]) {
      expect(askedFor(page(path, { "x-flv-asked-for": "/elsewhere" })), path).toBeNull();
    }
    // An action's own page: Next draws it again with the answer, and it is named after the agency.
    const action = (path: string) =>
      new NextRequest(`https://${APP}${path}`, {
        method: "POST",
        headers: new Headers({ host: APP, cookie: both, "next-action": "0123abcd", "x-flv-asked-for": "/elsewhere" }),
      });
    expect(askedFor(action("/portal/requests/new"))).toBe("/portal/requests/new");
    expect(askedFor(action("/api/version"))).toBeNull();
  });

  it("does not mistake a lookalike path for the mode", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}` });
    // `startsWith("/view-as")` alone would match these. The prefix test
    // is anchored on the segment boundary.
    expect(forwarded(proxy(reqWith("/view-assets", {}))).get("x-flv-view-as")).toBeNull();
    expect(forwarded(proxy(reqWith("/view-as-contact", {}))).get("x-flv-view-as")).toBeNull();
  });
});

describe("proxy: which addresses it runs for", () => {
  it("is all but the files a page is drawn with, and an address is one of those by how it ENDS", async () => {
    vi.resetModules();
    vi.stubEnv("APP_URL", `https://${APP}`);
    const { config } = await import("./proxy");
    const runs = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });
    for (const url of ["/home", "/portal/contracts/x", "/portal/files/logo.png/x", "/logo.png/x", "/logo.svgs", "/api/version"]) expect(runs(url), url).toBe(true);
    // Nor is an ending enough: the app's pictures stand at the root and among the icons, and nowhere else.
    for (const url of ["/api/platform-auth/callback/x.png", "/api%2Fplatform-auth%2Fcallback%2Fx.png", "/portal/share/x.svg", "/projects/WEB.ico"]) {
      expect(runs(url), url).toBe(true);
    }
    for (const url of ["/icon.svg", "/favicon.ico", "/_next/static/chunks/a.js"]) expect(runs(url), url).toBe(false);
    const icons = readdirSync("public", { recursive: true, encoding: "utf8" }).filter((path) => path.includes("."));
    expect(icons.length).toBeGreaterThan(3);
    for (const icon of icons) expect(runs(`/${icon.replaceAll("\\", "/")}`), icon).toBe(false);
  });
});

describe("proxy: the scheduler's two paths are not behind the member cookie", () => {
  it("lets Vercel Cron reach both job routes on the app host — the routes check CRON_SECRET themselves", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // No cookie: a cron has none. A redirect to /login would silently stop
    // every mail and every job (slice 122, going live).
    expect(dest(proxy(req(APP, "/api/jobs/run")))).toBe("next");
    expect(dest(proxy(req(APP, "/api/jobs/outbox")))).toBe("next");
  });
});

describe("proxy: a server action with no session is answered, not redirected", () => {
  const post = (path: string, init: { action?: boolean; cookie?: string } = {}) =>
    new NextRequest(`https://${APP}${path}`, {
      method: "POST",
      headers: new Headers({
        host: APP,
        ...(init.action === false ? {} : { "next-action": "0123abcd" }),
        ...(init.cookie ? { cookie: init.cookie } : {}),
      }),
    });

  it("says so in the exact shape Next's client reads, on each plane of the app host", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    // The status and the content type ARE the contract: below 400, or with a
    // charset added, Next's client never hands the body to the caller, and the
    // page somebody was typing on is replaced by the error screen.
    for (const path of ["/projects/WEB/backlog", "/portal/requests/new"]) {
      const res = proxy(post(path));
      expect(res.status, path).toBe(401);
      expect(res.headers.get("content-type"), path).toBe("text/plain");
      expect(await res.text(), path).toBe("FORTLEVA_SIGNED_OUT");
      expect(dest(res), path).toBe("next");
    }
  });

  it("opens nothing: a page is still sent to the sign-in form, and the other gates stand", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    expect(dest(proxy(post("/projects/WEB/backlog", { action: false })))).toBe("redirect:/login");
    expect(dest(proxy(post("/portal/requests/new", { action: false })))).toBe("redirect:/portal/login");
    // The console is not on this host, whatever the header says.
    expect(dest(proxy(post("/ops")))).toBe(dest(proxy(req(APP, "/ops"))));
    expect(await proxy(post("/ops")).text()).toBe("");
    // A page that needs no session keeps its action.
    expect(dest(proxy(post("/portal/share/abc")))).toBe("next");
    expect(proxy(post("/portal/share/abc")).status).toBe(200);
  });
});

/**
 * A redirect is followed by the page's own script, which then keeps the sign-in
 * form as the page asked for (`e2e/portal-invite.spec.ts` and
 * `e2e/devices.spec.ts` sign in again after it, in a browser).
 */
describe("proxy: a page a script asks for with no session is refused, not redirected", () => {
  const ask = (host: string, path: string, headers: Record<string, string>) =>
    new NextRequest(`https://${host}${path}`, { headers: new Headers({ host, ...headers }) });
  const script = { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" };

  it("on every plane, so that the browser loads the address itself", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    for (const [host, path] of [
      [APP, "/tasks"],
      [APP, "/portal/files?from=mail"],
      [OPS, "/ops"],
    ] as const) {
      const res = proxy(ask(host, path, script));
      expect(res.status, path).toBe(401);
      expect(dest(res), path).toBe("next");
      // What makes Next's router leave it to the browser: not its own content type.
      expect(res.headers.get("content-type"), path).toBe("text/plain");
      // …whose own request is brought to the form.
      expect(proxy(ask(host, path, { "sec-fetch-dest": "document" })).status, path).toBe(307);
    }
  });

  it("and nothing else changes: with a cookie, without one, or for an API address", async () => {
    const proxy = await proxyWith({ APP_URL: `https://${APP}`, OPS_URL: `https://${OPS}` });
    const { sessionCookieName } = await import("@/config");
    // The page's own guard says whether that cookie still stands for anybody.
    expect(proxy(ask(APP, "/tasks", { ...script, cookie: `${sessionCookieName("member")}=x` })).status).toBe(200);
    // A browser that does not say who asks.
    expect(dest(proxy(ask(APP, "/tasks", {})))).toBe("redirect:/login");
    // "Signed out" to the scripts that ask these is that they were sent elsewhere.
    expect(dest(proxy(ask(APP, "/api/version", script)))).toBe("redirect:/login");
    expect(dest(proxy(ask(APP, "/api/vault/x/reveal", script)))).toBe("redirect:/login");
    // Public pages are drawn for a script as they are for a browser.
    expect(proxy(ask(APP, "/login", script)).status).toBe(200);
    expect(proxy(ask(APP, "/portal/reset-password", script)).status).toBe(200);
  });
});
