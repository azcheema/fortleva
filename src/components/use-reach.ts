"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";

import { actionFailure, noteAnswer, signInPath, type ActionFailure } from "@/lib/action-failure";
import { isActionRedirect } from "@/lib/action-redirect";
import { isHomeScreenApp } from "@/push/browser";

/**
 * What a call that got no answer reads as: a refusal, in words. `unreached`
 * says why and tells it from the server's own refusal, and there is one thing that must not
 * follow it — `router.refresh()`. Next answers a refresh it cannot fetch by
 * NAVIGATING the browser to the address, so a member whose connection dropped
 * would be shown the browser's own error page in place of what they had typed.
 * The page is read again all the same, when that is safe: `<ReadAgain>`.
 */
export type Unreached = { ok: false; message: string; unreached: ActionFailure; code?: undefined };

/** A call that saves may have gone through unheard, and its sentence says so; one that only loads something may not. */
type CallKind = "saves" | "loads";

/** The sentence for a rejected action, for a caller that keeps its own `catch` — asked for once, as it fails. */
export function useFailureText(call: CallKind = "saves"): (e: unknown) => string {
  const t = useTranslations("common.failure");
  const tCommon = useTranslations("common");
  return (e) => {
    const why = actionFailure(e);
    noteAnswer(why, call === "saves");
    if (call === "loads" && (why === "unreachable" || why === "server")) return tCommon("loadFailed");
    if (why !== "signedOut") return t(why);
    if (isHomeScreenApp()) return t("signedOutApp");
    // The address in words: a client has no menu that leads to their sign-in,
    // and this page has to stay as it is for what is typed on it.
    return t(why, { address: window.location.host + signInPath(window.location.pathname) });
  };
}

/**
 * CALL A SERVER ACTION AND ALWAYS GET AN ANSWER.
 *
 * `await reach(() => saveAction(x))` is the action's own result, or
 * `{ ok: false, message, unreached }` when nobody answered (`action-failure.ts`
 * holds the four reasons) — so the branch a caller already has for a refusal is
 * the one that runs, the page stays, and what was typed on it stays with it.
 *
 * Next's redirect is thrown on: Next is already navigating, and React's
 * redirect boundary expects to see it.
 */
export function useReach(kind: CallKind = "saves"): <T>(call: () => Promise<T>) => Promise<T | Unreached> {
  const failure = useFailureText(kind);
  return async (call) => {
    try {
      const answer = await call();
      noteAnswer(null);
      return answer;
    } catch (e) {
      if (isActionRedirect(e)) throw e;
      return { ok: false, message: failure(e), unreached: actionFailure(e) };
    }
  };
}

/**
 * `useActionState` for a server action, with the same promise: a call nobody
 * answered comes back as a refusal in `state`, never as the error screen.
 * Pairs with `<ActionForm>`, which keeps the fields.
 *
 * WHILE THE SERVER RENDERS it is handed the action ITSELF: React writes a
 * server action into the HTML as a real POST, so a press before the page's
 * script has run — a slow phone, a chunk that failed, a proxy that strips
 * scripts — still arrives, and never as a GET with a secret in the address
 * bar (`portal-send-login.spec.ts` sends one with JavaScript off). A function
 * that exists only in the browser cannot be written that way.
 *
 * `onAway` is for an action whose yes is a redirect: there is no answer to
 * read, and the page goes with it. Called just before that.
 */
export function useFormAction<S>(
  action: (previous: Awaited<S>, formData: FormData) => Promise<S>,
  onAway?: () => void,
) {
  const reach = useReach();
  const inBrowser = async (previous: unknown, formData: FormData) => {
    try {
      return await reach(() => action(previous as Awaited<S>, formData));
    } catch (e) {
      onAway?.();
      throw e;
    }
  };
  return useActionState<S | Unreached | null, FormData>(
    typeof window === "undefined" ? (action as typeof inBrowser) : inBrowser,
    null,
  );
}
