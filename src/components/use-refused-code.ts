"use client";

import { useEffect, useRef, type RefObject } from "react";

/**
 * A REFUSED ONE-TIME CODE MUST NOT STAND IN THE WAY OF THE NEXT ONE. Left in
 * its field, the next is typed onto the end of it or, at `maxLength`, not at
 * all. So after a refusal the field has focus with its text selected, and
 * typing replaces it. `answer` is the state of the form that posts the code.
 *
 * A form that asks for the password beside it hands that field over too, and
 * its action says when it was the password that was refused (`refused`): the
 * code was right, and a backup code copied from paper is not typed again —
 * nor the password typed over it, in plain sight.
 */
export function useRefusedCode(
  answer: { ok: boolean; refused?: "password" } | null,
  password?: RefObject<HTMLInputElement | null>,
) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!answer || answer.ok) return;
    const wrong = answer.refused === "password" ? password : field;
    wrong?.current?.focus();
    wrong?.current?.select();
  }, [answer, password]);
  return field;
}
