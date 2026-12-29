"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { unfold } from "@/components/jump-link";

/** How long a page may take to draw the place its address names. */
const PATIENCE_MS = 15_000;

/** What says that somebody has begun to do something on the page themselves. */
const SIGNS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * A PLACE NAMED IN THE ADDRESS IS REACHED, however late it comes. A page here is drawn in
 * two steps, the frame first, and neither of the two that should go to `#bookkeeping`
 * waits for the second: the browser stops looking when the page has loaded, and Next's
 * router looks once, at the loading state, and calls it handled (`layout-router.js`: "A
 * missing hash target is still a handled scroll intent"). So a link from an email, a
 * bookmark or a new tab stood at the top of the page, and one pressed inside the app did
 * whenever the page was slower than the press (measured, slice 156).
 *
 * This waits for the place and goes there once. Whoever has begun to scroll, press or type
 * by then is left alone. A page gone back to or loaded again is the browser's: it puts the
 * reader where they were, or at the place again. The keyboard goes along where the place can
 * hold it (`<Place>`), and a closed fold it lies in is opened.
 */
export function ReachPlace(): null {
  const pathname = usePathname();
  const opened = useRef(false);
  /** The page Back or Forward went to. */
  const goneBackTo = useRef<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      goneBackTo.current = window.location.pathname;
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const theBrowsers = opened.current ? goneBackTo.current === window.location.pathname : wasOpenBefore();
    opened.current = true;
    goneBackTo.current = null;
    const id = placeInAddress();
    return id === null || theBrowsers ? undefined : goWhenItComes(id);
  }, [pathname]);

  return null;
}

/** Whether the browser has drawn this very page before: loaded again, or gone back to from another site. */
function wasOpenBefore(): boolean {
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return entry?.type === "reload" || entry?.type === "back_forward";
}

function placeInAddress(): string | null {
  const name = window.location.hash.slice(1);
  if (name === "") return null;
  try {
    return decodeURIComponent(name);
  } catch {
    // Half a percent sign, in an address somebody typed.
    return null;
  }
}

function goWhenItComes(id: string): () => void {
  const go = (): boolean => {
    const place = document.getElementById(id);
    if (place === null) return false;
    unfold(place);
    if (place.getClientRects().length === 0) return false;
    place.scrollIntoView();
    // Not from a field somebody is in.
    if (document.activeElement === null || document.activeElement === document.body) place.focus({ preventScroll: true });
    return true;
  };
  if (go()) return () => {};
  const watcher = new MutationObserver(() => {
    if (go()) stop();
  });
  const patience = window.setTimeout(() => stop(), PATIENCE_MS);
  const stop = () => {
    watcher.disconnect();
    window.clearTimeout(patience);
    for (const sign of SIGNS) window.removeEventListener(sign, stop);
  };
  for (const sign of SIGNS) window.addEventListener(sign, stop, { passive: true });
  watcher.observe(document.body, { childList: true, subtree: true });
  return stop;
}
