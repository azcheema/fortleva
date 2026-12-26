import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { ASKED_FOR_HEADER } from "@/config";
import { SERVER_ACTION_HEADER, SIGNED_OUT } from "@/lib/action-failure";

import { auth } from "./index";
import { platformGateDecision, type PlatformGate } from "./platform-gate";
import { platformAuth } from "./platform";
import { portalGateDecision, type PortalGate } from "./portal-gate";
import { portalAuth } from "./portal";

/**
 * Server-side session guards — the authoritative checks behind the
 * thin cookie gate in proxy.ts. Each plane accepts only its own
 * cookie AND its own Session.plane value (SECURITY.md §3.3).
 */

/**
 * NOBODY IS SIGNED IN HERE. A page goes to its plane's sign-in form, which
 * brings them back to it (`ASKED_FOR_HEADER`, the proxy's; the form checks the
 * address with `safeNext`; the console's opens its front page always). A server
 * action ANSWERS it, as the proxy does for a request with no cookie at all — a
 * redirect would carry the member off the page they are typing on, words and
 * all. The mark travels as the error's `digest`, which Next sends to the browser
 * as it is, and `actionFailure` reads it there. Refused either way: nothing
 * after this line runs.
 *
 * An action that checks a code says it too when the check answers `no_session`:
 * a day's last wrong code ends the sign-in (`./step-up.ts`), with a dialog open
 * and its words typed. Never `redirect("/login")` in one
 * (`session.test.ts` looks).
 *
 * And a link that IS a download (`<a download>`) is refused: sent to the form,
 * the browser would save the form, under the file's name. Refused, it says that
 * the download failed. No other request comes with both of these headers.
 */
export async function signedOut(login: string): Promise<never> {
  const request = await headers();
  if (request.has(SERVER_ACTION_HEADER)) {
    throw Object.assign(new Error("A server action was called by nobody signed in."), { digest: SIGNED_OUT });
  }
  if (request.get("sec-fetch-dest") === "empty" && request.get("sec-fetch-mode") === "navigate") notFound();
  const askedFor = request.get(ASKED_FOR_HEADER);
  redirect(askedFor === null ? login : `${login}?${new URLSearchParams({ next: askedFor })}`);
}

export const getMemberSession = cache(async () => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  // Plane check on the row: a PLATFORM session replayed against the
  // member plane is rejected even if cookie handling ever regresses.
  const plane = (session.session as { plane?: string }).plane ?? "MEMBER";
  if (plane !== "MEMBER") return null;
  return session;
});

export async function requireMemberSession() {
  const session = await getMemberSession();
  if (!session) return signedOut("/login");
  return session;
}

/** The gate's verdict for the current request, session included. */
export const getPlatformGate = cache(async () => {
  const session = await platformAuth.api.getSession({ headers: await headers() });
  const user = session?.user as
    | { platformRole?: string | null; twoFactorEnabled?: boolean | null }
    | undefined;
  const row = session?.session as
    | { plane?: string; mfaVerifiedAt?: Date | string | null }
    | undefined;
  const gate = platformGateDecision({
    hasSession: Boolean(session),
    plane: row?.plane ?? null,
    platformRole: user?.platformRole ?? null,
    twoFactorEnabled: user?.twoFactorEnabled ?? null,
    mfaVerifiedAt: row?.mfaVerifiedAt ?? null,
  });
  return { gate, session } as const;
});

/**
 * The session, or null. Deliberately null for EVERY non-"ok" verdict,
 * including the two MFA ones: a caller that only asks "is there a
 * platform session?" must not be handed one that has not presented a
 * second factor.
 */
export const getPlatformSession = cache(async () => {
  const { gate, session } = await getPlatformGate();
  return gate === "ok" ? session : null;
});

/**
 * THE platform guard. Call it first in every console page AND in every
 * console Server Action — a layout is NOT a boundary here: Next's own
 * documentation says a layout "does not control whether the rest of the
 * route renders", that the pattern is "not recommended since Next.js
 * applications have multiple entry points, which will not prevent
 * nested route segments and Server Actions from being accessed", and
 * that layouts do not re-render and may be cached
 * (node_modules/next/dist/docs/app/guides/authentication.md).
 * A Server Action is a POST addressed by action id; it never runs the
 * layout of the page that rendered it. This function is the boundary,
 * and React `cache()` is what makes calling it everywhere cheap.
 *
 * Every denial lands on /ops/login, which is in proxy.ts's PUBLIC_PATHS
 * — the one console route this gate structurally cannot block, which
 * is what makes the enrolment ramp reachable instead of a redirect
 * loop. The `reason` tells that page which remedy to present.
 */
export async function requirePlatformAdmin() {
  const { gate, session } = await getPlatformGate();
  if (gate === "ok" && session) return session;
  if (gate === "not_enrolled") redirect("/ops/login?reason=enrol");
  if (gate === "unverified") redirect("/ops/login?reason=verify");
  return signedOut("/ops/login");
}

/** The portal gate's verdict for the current request, session included. */
export const getPortalGate = cache(async () => {
  const session = await portalAuth.api.getSession({ headers: await headers() });
  // The contact row as this instance returns it. Every field named here
  // is declared in CONTACT_ADDITIONAL_FIELDS; anything not declared
  // arrives undefined however full the row is, which is precisely what
  // portalGateDecision's "incomplete" verdict exists to refuse.
  const contact = session?.user as
    | {
        tenantId?: string | null;
        clientId?: string | null;
        portalStatus?: string | null;
        emailVerified?: boolean | null;
      }
    | undefined;
  const gate = portalGateDecision({
    hasSession: Boolean(session),
    tenantId: contact?.tenantId ?? null,
    clientId: contact?.clientId ?? null,
    portalStatus: contact?.portalStatus ?? null,
    emailVerified: contact?.emailVerified ?? null,
  });
  return { gate, session } as const;
});

/**
 * The portal session, or null — null for EVERY verdict but "ok".
 * There is no plane check on the row here and none is needed: the
 * session was looked up in `contact_session`, a table no member or
 * platform token has a row in. The table IS the plane (see
 * ./portal.ts).
 */
export const getPortalSession = cache(async () => {
  const { gate, session } = await getPortalGate();
  return gate === "ok" ? session : null;
});

/**
 * THE portal guard. Call it first in every portal page AND in every
 * portal Server Action, for the reason spelled out on
 * requirePlatformAdmin above: a layout is not a boundary in Next, and
 * a Server Action never runs the layout of the page that rendered it.
 *
 * It establishes IDENTITY only. What a contact may then do is
 * authorizePortal()'s question (AUTHZ.md §8), and what rows it can
 * reach at all is the `portal_gate` RLS policy's.
 */
export async function requirePortalContact() {
  const { gate, session } = await getPortalGate();
  if (gate === "ok" && session) return session;
  return signedOut("/portal/login");
}

export type { PlatformGate, PortalGate };
