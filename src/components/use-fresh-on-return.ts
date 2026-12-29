"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

import { useTellUpdated } from "@/components/use-tell-updated";
import { whenServerAnswers, type ServerAnswer } from "@/lib/ask-server";

/** A tab that was away shorter than this is not stale enough to draw its page again. */
const STALE_AFTER_MS = 60_000;

/**
 * A PAGE THAT SPEAKS OF TODAY READS ITSELF AGAIN WHEN SOMEBODY COMES BACK TO IT, after a
 * real absence, so that alt-tabbing draws nothing: Home with its hours, and My time, whose
 * form still had yesterday in it the next morning.
 *
 * IT ASKS FIRST (`whenServerAnswers`): a laptop that has just woken has no connection yet,
 * and Next answers a refresh it cannot fetch with a browser navigation, the page replaced
 * by the browser's own error page. After a deploy it loads the whole page, over whatever is
 * half typed on it: that is said instead.
 */
export function useFreshOnReturn(): void {
  const router = useRouter();
  const tellUpdated = useTellUpdated();
  const answered = useEffectEvent((answer: ServerAnswer) => {
    if (answer === "yes") router.refresh();
    else if (answer === "updated") tellUpdated();
  });

  useEffect(() => {
    // One opened behind another tab is away from the start.
    let awaySince = document.visibilityState === "hidden" ? Date.now() : null;
    let stopAsking: (() => void) | undefined;
    const onChange = () => {
      if (document.visibilityState === "hidden") {
        awaySince ??= Date.now();
        return;
      }
      const since = awaySince;
      awaySince = null;
      if (since === null || Date.now() - since <= STALE_AFTER_MS) return;
      stopAsking?.();
      stopAsking = whenServerAnswers((answer) => {
        answered(answer);
        // Signed out: the page stays as it was, and the next return asks again.
        if (answer === "elsewhere") awaySince ??= since;
      });
    };
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("focus", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("focus", onChange);
      stopAsking?.();
    };
  }, []);
}
