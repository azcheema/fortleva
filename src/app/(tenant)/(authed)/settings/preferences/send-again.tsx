"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";

import { sendUnsentMailAgainAction } from "./actions";

const buttons = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("#unsent [data-send-again]")];

/**
 * The button pressed leaves with its row, and focus would fall to the page's
 * start: it goes to the button that stands in its place now, or to the page's
 * heading once the last row, and the card with it, has gone.
 */
function focusInPlaceOf(at: number): void {
  if (document.activeElement !== null && document.activeElement !== document.body) return;
  const left = buttons();
  const next = left[Math.min(at, left.length - 1)] ?? document.querySelector<HTMLElement>("main h1");
  if (!next) return;
  if (left.length === 0) {
    next.setAttribute("tabindex", "-1");
    next.classList.add("outline-none");
  }
  next.focus();
}

/** "Send again" for one mail that was given up, or for all of them (slice 146). The answer is toasted. */
export function SendAgain({ which, to }: { which: readonly string[] | "all"; /** Where it goes, for the button's own name. */ to?: string }) {
  const t = useTranslations("settings.preferences.unsent");
  const { pending, run } = useRun();
  const place = useRef(0);
  // Pending ends with the page drawn again, or with this button gone from it.
  useEffect(() => {
    if (!pending) return;
    return () => focusInPlaceOf(place.current);
  }, [pending]);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-send-again=""
      aria-disabled={pending || undefined}
      aria-label={to ? t("againTo", { email: to }) : undefined}
      onClick={(e) => {
        if (pending) return;
        place.current = Math.max(0, buttons().indexOf(e.currentTarget));
        void run(() => sendUnsentMailAgainAction(which));
      }}
    >
      {which === "all" ? t("allAgain") : t("again")}
    </Button>
  );
}
