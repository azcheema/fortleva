"use client";

import { useState } from "react";

import { isHalfDate } from "@/lib/half-date";

/**
 * A DATE BOX AS IT IS KEPT while its surface is unsaved (`useKeptText`): with
 * half a date in it, the whole one that stood there before. The box itself
 * reads "" then, and put back as that it is a box with no date in it, which a
 * save stores.
 *
 * `look` on change AND on blur: once the last part of a date is deleted the box
 * holds none, and the browser tells nobody about that one.
 */
export function useWholeDate(initial: string): {
  readonly whole: string;
  readonly look: (box: HTMLInputElement) => void;
} {
  const [whole, setWhole] = useState(initial);
  return {
    whole,
    look: (box) => {
      if (!isHalfDate(box)) setWhole(box.value);
    },
  };
}
