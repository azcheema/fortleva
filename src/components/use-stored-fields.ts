"use client";

import { useEffect, useRef } from "react";

import { sameText } from "@/lib/inline-edit";

/** Whether it holds something else than it was drawn with. */
const isChanged = (el: Element): boolean => {
  if (el instanceof HTMLSelectElement) {
    const choices = Array.from(el.options);
    return el.value !== (choices.find((o) => o.defaultSelected) ?? choices[0])?.value;
  }
  if (el instanceof HTMLInputElement && ["checkbox", "radio"].includes(el.type)) return el.checked !== el.defaultChecked;
  return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !sameText(el.value, el.defaultValue);
};

/**
 * FOR AN `<ActionForm saved="keep">` WHOSE PLAIN FIELDS SHOW WHAT IS STORED:
 * spread what it returns onto the form.
 *
 * A field nobody has typed in follows the server by itself. One that was keeps
 * its text for good, also when the save stored something else — "80, 250" stood
 * there over a stored 80 — and the next save posted it again, with an amount a
 * colleague had changed since. So once a save has gone through, and until the
 * member types again, every fresh page puts the stored values in the fields
 * (the browser's own reset: React writes a new default, never the text).
 *
 * `stored` is the prop the fields are drawn from. Disable them while a save is
 * on its way: what is typed then cannot be told from what was sent.
 *
 * The first time there is nothing to put back, and what a field then holds
 * beyond its default was typed on a slow connection, before the page's script
 * was alive to hear of it.
 */
export function useStoredFields(stored: unknown, answer: { ok: boolean } | null) {
  const ref = useRef<HTMLFormElement>(null);
  const typed = useRef(false);
  const first = useRef(true);
  useEffect(() => {
    if (answer?.ok) typed.current = false;
  }, [answer]);
  useEffect(() => {
    if (first.current) typed.current = Array.from(ref.current?.elements ?? []).some(isChanged);
    else if (!typed.current) ref.current?.reset();
    first.current = false;
  }, [stored]);
  return {
    ref,
    onInput: () => {
      typed.current = true;
    },
  };
}
