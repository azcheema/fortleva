"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { Pending } from "@/components/semantic/field";
import { Button } from "@/components/ui/button";
import { ESCAPE_LOCAL_ATTR } from "@/components/ui/escape-local";

/**
 * Inline confirm (UI.md §5.9): the button becomes "Question? Yes / No"
 * in place — no modal. Esc or focus leaving the group cancels, and in a
 * panel or a dialog Esc closes the question alone (`data-escape-local`).
 * `onConfirm` runs the (server) action; `pending` disables while it runs.
 *
 * A PRESS ON ITS BUTTONS MOVES NO FOCUS: Safari, and every browser on an
 * iPhone, does not focus a button that is pressed but takes the focus from
 * where it was, and that closed the question before "Yes" had counted
 * (`visibility-question.tsx`, slice 72; here since slice 139).
 *
 * NOR DOES A KEY HELD DOWN ANSWER: "Yes" has the focus the moment the question
 * is there, and the Enter that opened it goes on repeating.
 *
 * ANSWERED, OR CLOSED WITH ESCAPE, IT HANDS THE KEYBOARD BACK to its button, which
 * is why that one waits as `aria-disabled` and never as `disabled`: a disabled
 * button takes no focus, and the next Tab began at the top of the page.
 *
 * RESTING WEIGHT AND CONFIRM WEIGHT ARE SEPARATE. `variant` styles the
 * button at rest and defaults to `outline`; `tone` decides the weight of
 * "Yes". A destructive action therefore sits quietly in the page — as an
 * outline button or, in a table row, as a `<RowActions>` menu item — and
 * spends the product's only solid `--destructive` fill on the moment the
 * question is actually asked.
 *
 * `asking` / `onAskingChange` make it controllable, and `trigger="none"`
 * renders only the asking UI, so `<RowActions>` can drive the question
 * from a menu selection while the confirmation still appears in the row.
 */
export function InlineConfirm({
  label,
  question,
  onConfirm,
  pending = false,
  variant = "outline",
  size = "sm",
  disabled,
  asking: askingProp,
  onAskingChange,
  trigger = "button",
  tone,
}: {
  label: React.ReactNode;
  question: string;
  onConfirm: () => void;
  pending?: boolean;
  variant?: "outline" | "destructive" | "ghost" | "default" | "secondary";
  size?: "xs" | "sm" | "default";
  disabled?: boolean;
  /** Controlled: when given, the parent drives the state. */
  asking?: boolean;
  /** `left`: it closed because something else on the page took the keyboard, which stays there. */
  onAskingChange?: (asking: boolean, left: boolean) => void;
  /** "none" renders only the asking UI — the parent owns the trigger. */
  trigger?: "button" | "none";
  /** The weight of "Yes". Defaults from `variant` so old call sites are unchanged. */
  tone?: "neutral" | "danger";
}) {
  const t = useTranslations("common");
  const [uncontrolled, setUncontrolled] = useState(false);
  const yesRef = useRef<HTMLButtonElement>(null);
  const restRef = useRef<HTMLButtonElement>(null);
  /** Closed by an answer, and not left for something else on the page. */
  const answered = useRef(false);

  const asking = askingProp ?? uncontrolled;
  const setAsking = (next: boolean, left = false) => {
    if (askingProp === undefined) setUncontrolled(next);
    onAskingChange?.(next, left);
  };
  const close = () => {
    answered.current = true;
    setAsking(false);
  };
  const resolvedTone = tone ?? (variant === "destructive" ? "danger" : "neutral");

  useEffect(() => {
    if (asking) yesRef.current?.focus();
    else if (answered.current) restRef.current?.focus();
    answered.current = false;
  }, [asking]);

  if (!asking) {
    if (trigger === "none") return null;
    return (
      <Button
        ref={restRef}
        type="button"
        variant={variant}
        size={size}
        disabled={disabled}
        aria-disabled={pending || undefined}
        onClick={() => {
          if (!pending) setAsking(true);
        }}
      >
        {pending ? <Pending label={t("loading")} /> : label}
      </Button>
    );
  }
  return (
    <span
      role="group"
      data-slot="inline-confirm"
      {...{ [ESCAPE_LOCAL_ATTR]: "" }}
      className="inline-flex items-center gap-1 text-xs"
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAsking(false, e.relatedTarget !== null);
      }}
    >
      <span className="text-muted-foreground">{question}</span>
      <Button
        ref={yesRef}
        type="button"
        variant={resolvedTone === "danger" ? "destructive" : "default"}
        size="sm"
        aria-disabled={pending || undefined}
        onKeyDown={(e) => {
          if (e.repeat && e.key === "Enter") e.preventDefault();
        }}
        onClick={() => {
          if (pending) return;
          close();
          onConfirm();
        }}
      >
        {pending ? <Pending label={t("loading")} /> : t("yes")}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={close}>
        {t("no")}
      </Button>
    </span>
  );
}
