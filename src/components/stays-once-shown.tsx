"use client";

import { useState } from "react";

/**
 * A part of the page that is left out while it has nothing to do, and STAYS once
 * it has been there (slice 150): a list with nothing in it draws no filters, but
 * the press that takes the last filter off is made inside them, and taking them
 * away from under it drops the reader's focus on <body>.
 */
export function StaysOnceShown({ when, children }: { when: boolean; children: React.ReactNode }) {
  const [shown, setShown] = useState(when);
  if (when && !shown) setShown(true);
  return when || shown ? children : null;
}
