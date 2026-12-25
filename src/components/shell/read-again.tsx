"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

import { useTellUpdated } from "@/components/use-tell-updated";
import { noteAnswer, onMaybeBehind } from "@/lib/action-failure";
import { readAgain } from "@/lib/read-again";

/**
 * AFTER A SAVE NOBODY ANSWERED, THE PAGE IS READ AGAIN. The server may have
 * taken it, and until then the page says what is no longer so: a task the
 * client can now see stood as "Private to team", and could not even be taken
 * back, for picking what a list already shows is no change.
 *
 * Whoever made the call may not refresh (`Unreached`), so it is done here, once
 * for the whole app and also when that surface is gone by now — a task panel
 * that was closed. When it is safe is `readAgain`'s to say; a new call without
 * an answer starts it over.
 */
export function ReadAgain() {
  const router = useRouter();
  const tellUpdated = useTellUpdated();
  const read = useEffectEvent(() => {
    noteAnswer(null);
    router.refresh();
  });
  const tell = useEffectEvent(() => tellUpdated());
  useEffect(() => {
    let stop: (() => void) | null = null;
    const stopListening = onMaybeBehind(() => {
      stop?.();
      stop = readAgain(
        () => read(),
        () => tell(),
      );
    });
    return () => {
      stopListening();
      stop?.();
    };
  }, []);
  return null;
}
