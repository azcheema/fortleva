import { NextResponse, type NextRequest } from "next/server";

import { ASKED_FOR_HEADER, VIEW_AS_HEADER, VIEW_AS_PREFIX, planeForHost, sessionCookieName } from "@/config";
import { SERVER_ACTION_HEADER, SIGNED_OUT } from "@/lib/action-failure";
import { asRouted } from "@/lib/safe-next";

/**
 * Plane separation at the door (SECURITY.md §3.3, ARC-12). This layer
 * is deliberately THIN: it routes hosts to their plane and gates on
 * cookie PRESENCE. Authoritative session validation — including the
 * Session.plane row check and platformRole — happens server-side in
 * each route group's layout; a cookie name alone is never trusted.
 */

const OPS_PREFIX = "/ops";
/**
 * The platform plane's auth API. It belongs to the OPS host exactly as
 * `/ops` does, and until 2026-09-09 it belonged to neither.
 *
 * It matched no pass-through, so on the app host it fell through to the
 * generic branch below, whose only gate is the PRESENCE of a member
 * cookie — a value any scripted client can invent. The whole console
 * credential surface (sign-in, two-factor enable/verify, forget-password)
 * was therefore operable from the tenant origin, minting
 * `__Host-flv.platform` in a second, unmonitored namespace and defeating
 * every host-level control placed on ops. Better Auth's `trustedOrigins`
 * does not close it: its origin check stops a real browser, but a
 * scripted caller chooses its own Origin header.
 *
 * And on a REAL ops host the platform branch below swept it under
 * `/ops`, redirecting `/api/platform-auth/*` to
 * `/ops/api/platform-auth/*` — a route that does not exist. So the
 * console's auth API answered on the host that must not serve it, and
 * 404'd on the host that must. The two halves hid each other.
 */
const PLATFORM_API_PREFIX = "/api/platform-auth";
const PORTAL_PREFIX = "/portal";
/**
 * The PORTAL auth API. Host-scoped for the same reason the member one
 * above is, and the reason is not symmetry: cookie signatures do not
 * bind the cookie NAME (better-call signs the value alone) and the
 * member and platform instances share one BETTER_AUTH_SECRET (the
 * portal's is derived from it, `portalAuthSecret`), so any credential
 * surface reachable on the wrong host is a way to mint that plane's
 * cookies where the host's controls do not apply. The portal belongs
 * to the APP host — `planeForHost`: "app.naxdor.se serves tenant +
 * portal" — so the ops host must 404 it, exactly as it does /api/auth.
 */
const PORTAL_API_PREFIX = "/api/portal-auth";
/** The portal's own sign-in page: a contact with no session must be
 * able to reach it. */
const PORTAL_LOGIN = "/portal/login";
/**
 * INVITATION ACCEPTANCE, and it is a PREFIX rather than a `PUBLIC_PATHS`
 * entry because the token is a path segment — `PUBLIC_PATHS.has()` is an
 * exact match and could only ever exempt the bare `/portal/invite`,
 * leaving every real link bounced to a sign-in form for a credential the
 * invitee does not have yet. The trailing slash anchors it on a segment
 * boundary so `/portal/invitations` is not swept in with it.
 *
 * **THIS OPENS THE PAGE'S SERVER ACTION TOO**, because a Server Action
 * POSTs to its own pathname: the same branch that lets an invitee load
 * the page lets anyone POST to it. That is the sharp edge of the whole
 * slice and it is why the route rate-limits through `allowStrict` — the
 * one limiter in the product that holds without Upstash — rather than
 * through the fail-open `allow` its member-plane sibling uses.
 *
 * It stays BELOW the host/plane branches, so the ops host still sweeps
 * it under /ops and 404s it: a credential-setting surface must not be
 * reachable on the origin whose controls are meant to be tighter.
 */
const PORTAL_INVITE_PREFIX = "/portal/invite/";
/**
 * THE PORTAL'S PASSWORD RESET, both halves — the request form at the bare
 * path and the new-password form under it, whose token is a path segment
 * exactly like an invitation's. Somebody who has forgotten their password
 * has no session by definition, so gating either on the portal cookie
 * would bounce them to the sign-in form they have just come from.
 *
 * Two entries rather than one prefix without the slash, for the reason
 * `PORTAL_INVITE_PREFIX` gives: `startsWith("/portal/reset-password")`
 * would also exempt `/portal/reset-passwords` and anything else a later
 * route happens to begin with.
 *
 * Neither page has a Server Action — both forms call the portal auth API
 * from the browser — so, unlike the invitation's exemption, these open a
 * page render and nothing else. The same placement rule holds: below the
 * host/plane branches, so the ops host sweeps them under /ops and 404s.
 */
const PORTAL_RESET = "/portal/reset-password";
const PORTAL_RESET_PREFIX = `${PORTAL_RESET}/`;
/**
 * A VAULT SHARE LINK (Phase 3V slice 90, `/portal/share/[token]`): the
 * person it was made for is somebody outside the agency, with no session
 * on any plane — often not a contact at all. A prefix for the reason
 * `PORTAL_INVITE_PREFIX` gives (the token is a path segment; the slash
 * anchors it), and like that one it opens the page's Server Actions too —
 * mailing a code and checking it — which is why both spend through
 * `allowStrict`, and why their authority is the link's own row, which
 * allows five codes and five checks in its life. Below the host/plane
 * branches, so the ops host sweeps it under /ops and 404s it.
 */
const PORTAL_SHARE_PREFIX = "/portal/share/";
/**
 * Member INVITATION acceptance (`/invite/[token]`), a prefix for the
 * reason `PORTAL_INVITE_PREFIX` gives — and, like it, it opens the page's
 * Server Action too, which needs a member session and meters itself
 * (`allow`, the fail-open limiter the portal's note above contrasts).
 */
const MEMBER_INVITE_PREFIX = "/invite/";
/**
 * THE MEMBER PLANE'S PASSWORD RESET (OPEN_QUESTIONS C30), both halves — the
 * request form at the bare path and the new-password form its mail links
 * to, whose token is a path segment. The portal's pair, one plane over, for
 * the portal's reasons: somebody who has forgotten their password has no
 * session by definition, so gating either page on the member cookie would
 * bounce them to the sign-in form they have just come from.
 *
 * An exact entry and a segment-anchored prefix, never
 * `startsWith("/reset-password")`, which would also exempt
 * `/reset-passwords` and whatever a later route happens to begin with.
 *
 * Neither page has a Server Action — both forms call the member auth API
 * from the browser — so these open a page render and nothing else. The
 * same placement rule holds: below the host/plane branches, so the ops
 * host sweeps them under /ops and 404s. (The member auth API they call
 * already 404s there, so on the ops origin they could only ever render a
 * form that cannot work; one credential row serves the member and console
 * planes, and the console's password is never a mailbox's to reset —
 * the instance refuses a console principal's reset outright,
 * src/auth/member-recovery.ts.)
 */
const MEMBER_RESET = "/reset-password";
const MEMBER_RESET_PREFIX = `${MEMBER_RESET}/`;
/**
 * THE CONFIRMATION PAGE the member plane's confirmation mail links to
 * (C30), in place of Better Auth's `/api/auth/verify-email`, which
 * confirmed on the GET a mail scanner makes. The person holding the link
 * has no session — nobody can have one before confirming — so the page
 * must not be gated on one. A prefix, segment-anchored, because the token
 * is a path segment; there is no bare `/confirm-email` page, so no exact
 * entry.
 *
 * **THIS OPENS THE PAGE'S SERVER ACTION TOO** (the invitation's note above
 * says why an exemption does): the page changes nothing on GET, and its one
 * action — the member plane's only way to confirm an address — trusts nothing
 * the call carries: it verifies the link again, checks the account's password,
 * and is limited per network like sign-in (`confirmEmailAction`). Below the
 * host/plane branches, like every other exemption.
 */
const CONFIRM_EMAIL_PREFIX = "/confirm-email/";
/**
 * THE WORKSPACE'S NEW REPLY ADDRESS, CONFIRMED FROM ITS OWN MAILBOX (Phase 5
 * slice 100, founder decision C68 (f)). The link is mailed to an address an
 * owner or admin typed — often a shared one, read by somebody with no seat in
 * the workspace — so the page cannot ask for a session. A prefix,
 * segment-anchored, for the reason above.
 *
 * **THIS OPENS THE PAGE'S SERVER ACTION TOO**: the page changes nothing on GET
 * (a business inbox's scanner opens every link), and its one action trusts
 * nothing the call carries — it re-checks the link's hash, its age and the
 * asker's standing under a row lock, and is limited per network
 * (`confirmReplyAddressAction`). All a token can ever do is confirm the
 * address the asker already chose. Below the host/plane branches, like every
 * other exemption, so the ops host never serves it.
 */
const REPLY_ADDRESS_PREFIX = "/reply-address/";
/**
 * A CLIENT PERSON STOPS THEIR WEEKLY SUMMARY (Phase 5 slice 101, founder
 * decision C69; RFC 8058), or their mail of the same day (slice 152) — two doors, both without a session, because
 * stopping mail must never need a password. The PAGE the mail's body links to
 * (`/portal/unsubscribe/<token>`), which changes nothing on GET and whose one
 * action flips the setting; and the ONE-CLICK address in the mail's
 * `List-Unsubscribe` header (`/api/client-summary/unsubscribe/<token>`), which
 * a mailbox provider POSTs to and whose GET only redirects to the page.
 *
 * **THESE OPEN THE PAGE'S SERVER ACTION AND THE ROUTE'S POST TOO**: both trust
 * nothing but the token — an HMAC over the workspace and the person, checked
 * before anything else — and all a token can ever do is stop or start that
 * one person's two mails. The page's renders and presses are limited per
 * network, the one-click POST per person (`src/ratelimit/index.ts`). Prefixes,
 * segment-anchored, for the reason above; below the host/plane branches, so
 * the ops host never serves either.
 */
const PORTAL_UNSUBSCRIBE_PREFIX = "/portal/unsubscribe/";
const CLIENT_SUMMARY_API_PREFIX = "/api/client-summary/unsubscribe/";
const MAIL_FEEDBACK_PATH = "/api/mail-feedback";
// The PWA shell's manifest and worker (ARC-25) carry no tenant data and
// must be fetchable without a session; on the ops host they are swept
// under /ops/… by the platform branch and 404 there — un-installable.
// /api/jobs/run authenticates itself (JOBS_RUN_TOKEN on a POST, Vercel
// Cron's CRON_SECRET on a GET) and so does /api/jobs/outbox (CRON_SECRET,
// slice 122): a cron has no member cookie, so the presence gate must not
// redirect it to /login.
// /api/mail-feedback is Amazon SNS delivering SES's bounces and complaints
// (Phase 5 slice 103): SNS has no session either, and the route trusts a
// message only when AWS signed it AND it came from our topic
// (`src/mailer/feedback-handler.ts`). An exact path, on the app host only —
// the ops host sweeps it under /ops, where it 404s.
const PUBLIC_PATHS = new Set(["/login", "/signup", MEMBER_RESET, "/ops/login", PORTAL_LOGIN, PORTAL_RESET, "/api/health", "/api/jobs/run", "/api/jobs/outbox", MAIL_FEEDBACK_PATH, "/manifest.webmanifest", "/sw.js"]);

/** To a script: refused, and not somewhere else to go. */
const signedOut = (): NextResponse =>
  new NextResponse(SIGNED_OUT, { status: 401, headers: { "content-type": "text/plain" } });

/** Longer than any address the app makes. A longer one is handed on without its query. */
const ASKED_FOR_MAX = 2_000;

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const host = request.headers.get("host") ?? "";
  const plane = planeForHost(host);

  /**
   * The two headers THIS LAYER OWNS, `VIEW_AS_HEADER` and `ASKED_FOR_HEADER`,
   * as it sees the address — which means deleting whatever arrived under
   * those names before setting them.
   *
   * The deletion is the load-bearing half. A header the proxy only ever
   * sets is a header a caller can also send: without it, a request to
   * any route carrying `x-flv-view-as: 1` would reach the render
   * indistinguishable from one this layer stamped. Setting it on the
   * view-as prefix and clearing it everywhere else makes the header a
   * fact this layer OWNS rather than a hint the client contributes to.
   *
   * `null` MEANS "NOTHING TO DO", and that is not an optimisation for
   * its own sake. The first cut cloned and re-emitted the entire inbound
   * header set on every request the proxy forwarded, for a feature that
   * matters on one prefix — and Next re-serialises those into
   * `x-middleware-request-*` response headers, cookies included, which
   * its own middleware documentation warns can reach 431 Request Header
   * Fields Too Large (code review). So a request that is owed neither
   * header and carries no copy of one gets no override at all. Since slice
   * 143 every page behind a sign-in is owed the second one (at the foot of
   * this function), and that is worth the copy: a cookie outlives its
   * session now, so it is the guard, and not this layer, that sends most
   * people to a sign-in form.
   */
  const isViewAsPath = pathname === VIEW_AS_PREFIX || pathname.startsWith(`${VIEW_AS_PREFIX}/`);
  const cleanedHeaders = (askedFor: string | null = null): Headers | null => {
    const inbound = request.headers.has(VIEW_AS_HEADER) || request.headers.has(ASKED_FOR_HEADER);
    if (!isViewAsPath && askedFor === null && !inbound) return null;
    const headers = new Headers(request.headers);
    headers.delete(VIEW_AS_HEADER);
    headers.delete(ASKED_FOR_HEADER);
    if (isViewAsPath) headers.set(VIEW_AS_HEADER, "1");
    if (askedFor !== null) headers.set(ASKED_FOR_HEADER, askedFor);
    return headers;
  };

  /** Forward the request, with the headers corrected if they need correcting. */
  const pass = (askedFor: string | null = null): NextResponse => {
    const headers = cleanedHeaders(askedFor);
    return headers ? NextResponse.next({ request: { headers } }) : NextResponse.next();
  };

  /**
   * The plane-boundary 404, sanitised the same way.
   *
   * A `rewrite` PROXIES the original request to the destination — Next's
   * own docs say so — so the three branches below used to forward a
   * forged `x-flv-view-as` into the `/404` render, which goes through the
   * root layout and therefore through `resolveLocale`. A code review
   * caught that three docblocks claimed the strip was universal when it
   * covered only the forwarding paths. What it could achieve was small
   * (a 404 page formatted in a contact's language, for a caller who
   * already holds the session, the pointer, the permission and the
   * scope) — but an absolute claim that is not true is the thing a later
   * reader relies on.
   */
  const deny404 = (): NextResponse => {
    const url = new URL("/404", request.url);
    const headers = cleanedHeaders();
    return headers ? NextResponse.rewrite(url, { request: { headers } }) : NextResponse.rewrite(url);
  };

  // The MEMBER auth API is host-scoped too, and this is not symmetry for
  // its own sake. Cookie SIGNATURES do not bind the cookie's NAME:
  // better-call signs the value alone (`signCookieValue(value, secret)`),
  // both instances derive from one BETTER_AUTH_SECRET, and both resolve
  // challenges against one `verification` table. So a
  // `better-auth.two_factor` value minted by the member instance replays
  // verbatim as `flv-ops.two_factor` at
  // `/api/platform-auth/two-factor/verify-totp` — which would stamp a
  // PLATFORM session `mfaVerifiedAt`, the artifact the console gate
  // treats as proof of a factor. `cookiePrefix` alone does NOT close
  // that, contrary to an earlier comment in src/auth/platform.ts; what
  // closes it is denying the member instance any way to mint a challenge
  // on the ops host in the first place.
  //
  // The dev-only storage stand-in is authorized by its own signed URL,
  // like R2, and is likewise app-plane only.
  if (
    pathname.startsWith("/api/auth") ||
    pathname.startsWith(PORTAL_API_PREFIX) ||
    pathname.startsWith("/api/dev-storage")
  ) {
    return plane === "platform" ? deny404() : pass();
  }

  // The PLATFORM auth API is host-scoped exactly like the console it
  // serves. Checked BEFORE the platform branch below, so the ops host
  // does not sweep it under /ops and 404 its own sign-in.
  if (pathname.startsWith(PLATFORM_API_PREFIX)) {
    return plane === "platform" ? pass() : deny404();
  }

  /**
   * WHAT IS REFUSED IS REFUSED HOWEVER IT IS SPELT, and what is let through is
   * let through as we spell it. This layer sees an address as it was written:
   * `/%6Fps/login` begins with nothing of ours here, and is the console's
   * sign-in page to Vercel (`asRouted`). Behind it stood only the console's own
   * cookie and the sign-in library's own look at the address.
   */
  const read = asRouted(pathname).toLowerCase();

  if (plane === "platform") {
    // The ops host serves ONLY the platform console.
    if (!pathname.startsWith(OPS_PREFIX)) {
      const url = request.nextUrl.clone();
      url.pathname = `${OPS_PREFIX}${pathname === "/" ? "" : pathname}`;
      return NextResponse.redirect(url);
    }
  } else if (read.startsWith(OPS_PREFIX) || read.startsWith(PLATFORM_API_PREFIX)) {
    // The app host never serves the console (separate host by decision 9)
    // — INCLUDING `/ops/login`, which used to be exempted here because it
    // is in PUBLIC_PATHS. That exemption gave the console a second front
    // door on the tenant origin: a login page with no console behind it
    // (`/ops` already 404s here), whose only purpose was to put the
    // platform credential form somewhere the ops host's controls do not
    // reach. PUBLIC_PATHS still lists it, because on the OPS host the
    // cookie gate below must not redirect the login page to itself.
    return deny404();
  }

  if (
    PUBLIC_PATHS.has(pathname) ||
    pathname.startsWith(MEMBER_INVITE_PREFIX) ||
    pathname.startsWith(MEMBER_RESET_PREFIX) ||
    pathname.startsWith(CONFIRM_EMAIL_PREFIX) ||
    pathname.startsWith(REPLY_ADDRESS_PREFIX) ||
    pathname.startsWith(PORTAL_UNSUBSCRIBE_PREFIX) ||
    pathname.startsWith(CLIENT_SUMMARY_API_PREFIX) ||
    pathname.startsWith(PORTAL_INVITE_PREFIX) ||
    pathname.startsWith(PORTAL_RESET_PREFIX) ||
    pathname.startsWith(PORTAL_SHARE_PREFIX)
  ) {
    return pass();
  }

  // Where the sign-in form is to bring them. WITH THE QUERY: a mail about a task
  // opens the backlog with that task in it (`?item=WEB-12`), and the backlog
  // alone is not what was asked for.
  const { search } = request.nextUrl;
  const askedFor = pathname.length + search.length > ASKED_FOR_MAX ? pathname : pathname + search;

  const cookieFor =
    pathname.startsWith(OPS_PREFIX)
      ? sessionCookieName("platform")
      : pathname.startsWith(PORTAL_PREFIX)
        ? sessionCookieName("portal")
        : sessionCookieName("member");

  if (!request.cookies.has(cookieFor)) {
    // A SERVER ACTION'S POST IS ANSWERED, NOT REDIRECTED. Its caller is a
    // script holding a page somebody is typing on: it would follow the
    // redirect, read the sign-in form's HTML as garbage, and the page would be
    // replaced by the error screen with the words still on it. The status and
    // the EXACT content type are what make Next's client hand the body to the
    // caller as the error's message (`server-action-reducer`: 400 or above and
    // `text/plain` to the letter, so no charset); `actionFailure` reads it.
    // Nothing is decided here that was not decided before — the request is
    // refused either way.
    if (request.headers.has(SERVER_ACTION_HEADER)) return signedOut();
    // NOR IS A PAGE ASKED FOR BY A SCRIPT: Next's router, at a link pressed in a
    // tab that stood open while somebody signed out in another. It follows a
    // redirect by itself and remembers the sign-in form AS THE PAGE ASKED FOR,
    // for five minutes: whoever then signed in was brought to that page, and
    // looked at the form they had just filled in until they loaded it again.
    // Anything that is not its own kind of answer it leaves to the browser, which
    // loads the address as a page, and that load is redirected below. Its own
    // headers are taken off before this layer sees them, so the browser's says
    // whose request it is. An API address keeps the redirect, which its callers
    // read as "signed out" (`ask-server.ts`, `vault-call.ts`).
    if (request.headers.get("sec-fetch-dest") === "empty" && !pathname.startsWith("/api/")) return signedOut();
    const url = request.nextUrl.clone();
    // Each plane bounces to ITS OWN login. Before the portal arm
    // existed, a contact opening a bookmarked /portal/... URL with an
    // expired cookie was sent to the MEMBER sign-in page — a form that
    // cannot authenticate a contact at all, on a plane they have no
    // account in, asking a client for credentials that would only ever
    // match one of the agency's own staff.
    url.pathname = pathname.startsWith(OPS_PREFIX)
      ? "/ops/login"
      : pathname.startsWith(PORTAL_PREFIX)
        ? PORTAL_LOGIN
        : "/login";
    url.search = "";
    url.searchParams.set("next", askedFor);
    return NextResponse.redirect(url);
  }

  // THE COOKIE MAY HAVE NOTHING BEHIND IT ANY MORE. It outlives the session's
  // row on purpose (`src/auth/lasting-cookie.ts`), so whoever comes back after
  // their sign-in ran out gets past this point, and is sent to the form by the
  // page's own guard, which is told here what to bring them back to. A file's
  // address is no place to come back to: the form reads the page it stands on out
  // of it (`safeNext`). Nor is an API route's. A SERVER ACTION's is the page it was
  // called from: its guard answers instead of redirecting and does not read this
  // (`signedOut`), but Next draws that page again in the same request, title and
  // all, and a client's page is named after the agency (`src/i18n/resolve.ts`).
  return pass(pathname.startsWith("/api/") ? null : askedFor);
}

export const config = {
  // A picture is one of ours, at the root or under `/icons/`, and its address ENDS there (`$`). Whatever else
  // ends as a picture's does is seen: `/api/platform-auth/callback/x.png` went round the wall above.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|(?:icons/)?[\\w-]+\\.(?:svg|png|ico)$).*)"],
};
