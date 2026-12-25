/**
 * WHY A SERVER ACTION'S PROMISE REJECTED, as far as the browser can tell.
 *
 * An action that REFUSES answers `{ ok: false, message }`; a rejection is
 * something else — nobody answered, or the answer was not the action's. Left
 * uncaught inside a transition or a `useActionState` it replaces the whole
 * page with the error screen, and everything typed on it goes with the page.
 * Every client call to an action therefore goes through `useReach`,
 * `useFormAction`, `useRun`, `<AutoForm>` or a `catch` that says
 * `useFailureText()` (`action-calls-guard.test.ts`), and this is where the four
 * meanings are told apart:
 *
 *  - `signedOut` — the request carried no session, or one that has ended.
 *    The proxy answers an action's POST with 401 and the mark below (a page
 *    is redirected to the sign-in form; an action's caller would only follow
 *    that redirect and read the form's HTML as garbage), and the session
 *    guards throw the mark as an error's `digest`, which Next carries to the
 *    browser unchanged. Signing in in another tab is enough: the cookie is
 *    the browser's, not the tab's.
 *  - `updated` — the page was opened before a deploy, and the new build no
 *    longer knows its action ids. Only a reload helps, so what was typed has
 *    to be copied first, and the sentence says so. (Mostly it does know them:
 *    Next keeps ids for up to 14 days beside the build cache. The save then
 *    goes through, and Next loads the whole page again by itself.)
 *  - `server` — the action threw. Next puts a `digest` on what it sends.
 *  - `unreachable` — no answer, or one that was not ours: offline, a gateway's
 *    timeout page, a proxy's. It may have been saved, so no sentence here
 *    ever says it was not.
 *
 * Next's own redirect (`isActionRedirect`) is none of these: the caller lets
 * it pass, and Next navigates by itself.
 */
export type ActionFailure = "signedOut" | "updated" | "server" | "unreachable";

/** The proxy's 401 body and the session guards' digest: one word for both. */
export const SIGNED_OUT = "FORTLEVA_SIGNED_OUT";

/** What Next's client puts on a server action's POST, and on nothing else. */
export const SERVER_ACTION_HEADER = "next-action";

/**
 * Whether the newest call to settle was answered at all. `navigator.onLine`
 * only knows that a cable is in; this knows that nobody was at the other end.
 * For what would have Next fetch a page: one it cannot fetch, it sends the
 * browser to, and the browser's own error page takes everything typed with it.
 */
let unheard = false;
export const canFetchPages = (): boolean => navigator.onLine && !unheard;

const listeners = new Set<() => void>();

/**
 * How a call ended: null for an answer, whichever it was. When nobody answered,
 * and when a SAVE broke off on the server, the page may be out of date.
 */
export function noteAnswer(failure: ActionFailure | null, saves = false): void {
  unheard = failure === "unreachable";
  if (unheard || (saves && failure === "server")) for (const tell of listeners) tell();
}

/** Told each time the page may have fallen behind (`<ReadAgain>`). */
export function onMaybeBehind(tell: () => void): () => void {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
}

/** The sign-in page of the plane a page belongs to. */
export function signInPath(pathname: string): string {
  const on = (prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
  return on("/portal") ? "/portal/login" : on("/ops") ? "/ops/login" : "/login";
}

export function actionFailure(e: unknown): ActionFailure {
  if (typeof e !== "object" || e === null) return "unreachable";
  const { message, digest, name } = e as { message?: unknown; digest?: unknown; name?: unknown };
  if (digest === SIGNED_OUT || message === SIGNED_OUT) return "signedOut";
  // Next's own guard for this is `instanceof` behind an `unstable_` name; the
  // class names itself, and a name survives two copies of the module.
  if (name === "UnrecognizedActionError") return "updated";
  return typeof digest === "string" && digest !== "" ? "server" : "unreachable";
}
