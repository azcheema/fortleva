"use client";

import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useReducer, useRef, useState } from "react";
import { toast } from "sonner";

import { useRefusals } from "@/components/refused-saves";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  VISIBILITY_VALUES,
  VisibilityBadge,
  visibilityLabelKey,
  type VisibilityValue,
} from "@/components/visibility-badge";
import { CELL_CONTROL, cellReach, REST_TRIGGER, restBoxClass } from "@/lib/control-classes";
import { dayText } from "@/lib/format";
import { isHalfDate } from "@/lib/half-date";
import {
  inlineEditInitial,
  inlineEditReducer,
  isActivationKey,
  isUnsaved,
  keepsWords,
  optionLabel,
  returnsFocus,
  sameText,
  selectsOnFocus,
  shownValue,
  type InlineEditKind,
  type InlineEditOption,
} from "@/lib/inline-edit";
import { cn } from "@/lib/utils";

/**
 * READ-FIRST EDITABLE VALUE (FOUNDER MANDATE 1; UI.md rule 3, §5.10).
 *
 * A page of labelled properties is content, not a form. So a value
 * renders as TEXT, in a box that is geometrically identical to the
 * control it becomes — same height, same padding, same radius — with a
 * transparent border that only appears on hover. Click, Enter, Space or
 * F2 swaps the text for the real control; Escape restores; Enter (on a
 * single-line control) or blur commits, and a select commits on
 * `change`.
 *
 * It adds NO save path. `<AutoForm>` already posts on exactly those two
 * events, and this component mounts the same `<Input>` / `<Textarea>` /
 * `<NativeSelect>` those handlers already see. At rest there is nothing here
 * to post: a save carries the field that was changed and no other. The field's
 * name, what the server last drew in it and whether that is an amount stand in
 * `data-name`, `data-saved` and `data-amount`, for the form to compare with.
 *
 * FAILURE IS NOT SILENT AND NOT LOSSY. A refused edit goes back to rest
 * showing the member's own words, marked "Not saved", and opens again on
 * them: Enter tries the same words once more, Escape gives them up. It is
 * never held OPEN — an open control in a row of many fields fights the member
 * for focus. A refused CHOICE goes back to what is saved. Inside an
 * `<AutoForm>` the refusal arrives by itself; a standalone caller answers
 * `onCommit` with a promise.
 */

export type InlineEditProps = {
  kind: InlineEditKind;
  /** MUST equal the field name the server action reads. */
  name: string;
  /** The canonical value from the server render. */
  value: string;
  /** Accessible name, from t(). Required — a nameless control is not one. */
  label: string;
  /** Rest-mode node (a formatted date, a badge). Defaults to the value text. */
  display?: React.ReactNode;
  /** Rest-mode node when the value is empty, e.g. t("addDate"). */
  placeholder: string;
  options?: readonly InlineEditOption[];
  /** Renders `display` only: no affordance, no tab stop. */
  readOnly?: boolean;
  /** "table" = 28px control inside a 36px row; "default" = 32px. */
  density?: "default" | "table";
  /**
   * Shrink-wrap to the value instead of filling its column. A property
   * list wants the full width (the hit area is the whole row); a value
   * sitting in a meta line among chips must be exactly as wide as it
   * reads, or it pushes its neighbours onto their own lines.
   */
  fit?: boolean;
  align?: "start" | "end";
  /**
   * After a commit that changed the value (standalone use). Answer with the
   * save's promise — `useRun`'s `run` returns it — and a `false` marks the
   * words "Not saved", or puts a choice back.
   */
  onCommit?: (next: string) => void | Promise<boolean>;
  /** required / maxLength / pattern / inputMode. Applied to `kind` text and date. */
  inputProps?: Omit<React.ComponentProps<"input">, "name" | "defaultValue" | "type" | "ref">;
  /** Classes for the mounted control only (e.g. the warm visibility fill). */
  controlClassName?: string;
  /** data-* the mounted control must emit (e.g. data-visibility). */
  controlData?: Record<`data-${string}`, string>;
  /**
   * Bump to put the control back on `value` — for a commit the caller did not
   * carry out (slice 72: the backlog's visibility cell ASKS before a
   * make-private, and a question the member declines writes nothing, so the
   * server value never changes and nothing else would tell the control). A
   * REFUSED save needs no bump: see `onCommit`.
   */
  resetKey?: number;
  className?: string;
};

/** Two different fields drawn in one place (a type's own facts) never share an edit. */
export function InlineEdit(props: InlineEditProps) {
  return <InlineEditControl key={props.name} {...props} />;
}

function InlineEditControl({
  kind,
  name,
  value,
  label,
  display,
  placeholder,
  options,
  readOnly = false,
  density = "default",
  fit = false,
  align = "start",
  onCommit,
  inputProps,
  controlClassName,
  controlData,
  resetKey,
  className,
}: InlineEditProps) {
  const t = useTranslations("common.inlineEdit");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const [state, dispatch] = useReducer(inlineEditReducer, {
    ...inlineEditInitial,
    amount: inputProps?.inputMode === "decimal",
  });

  // What reaches the machine from outside, during render (React's "adjusting
  // state when a prop changes"), never in an effect: the form's refusal of
  // this field, a caller's reset, a fresh server value — in that order, since
  // the words of a refused edit outlive a fresh value and those of a plain
  // one do not. None of them closes a control the member has open, and none
  // remounts it — a remount drops focus to <body> and takes what is being
  // typed with it.
  const refusals = useRefusals(name);
  const [seen, setSeen] = useState({ value, resetKey, refusals });
  if (seen.value !== value || seen.resetKey !== resetKey || seen.refusals !== refusals) {
    setSeen({ value, resetKey, refusals });
    if (seen.refusals !== refusals) dispatch({ type: "refuse", keep: keepsWords(kind) });
    if (seen.resetKey !== resetKey) dispatch({ type: "reset" });
    if (seen.value !== value) dispatch({ type: "server", value });
  }

  // Refs, not state: none of these change what is rendered.
  const returnFocus = useRef(false);
  const cancelling = useRef(false);
  const focused = useRef(false);
  const entered = useRef(false);
  const openedOn = useRef("");
  const commits = useRef(0);

  const editing = state.mode === "editing";
  const shown = shownValue(state, value);
  const refused = isUnsaved(state, value);
  /** The value as a person reads it, on the screen, in its tooltip and aloud: a choice by its name, a day as a day. */
  const inWords = (one: string) => (kind === "select" ? optionLabel(options, one) : kind === "date" ? dayText(locale, one) : one);
  const text = inWords(shown);
  const filled = shown !== "";
  // Nothing chosen yet, and no choice that says so: a browser would open the
  // list on its first one, and picking that is then no change and saves nothing.
  const unlisted = kind === "select" && !(options ?? []).some((o) => o.value === shown);

  /**
   * The trigger focuses itself when it comes back after a commit or a
   * cancel — a callback ref rather than an effect, because the node is
   * exactly what we are waiting for. ONLY WHEN FOCUS IS NOWHERE — on the page,
   * or the panel around it, which takes it when a control in it goes: a caller
   * that is read-only while it saves draws the trigger a second or two later,
   * and by then the member may be typing in the next field.
   */
  const setTrigger = (el: HTMLButtonElement | null) => {
    if (!el || !returnFocus.current) return;
    returnFocus.current = false;
    if (document.activeElement?.contains(el) ?? true) el.focus();
  };

  const setControl = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null) => {
    if (!el || focused.current) return;
    focused.current = true;
    openedOn.current = el.value;
    el.focus();
    if (selectsOnFocus(kind) && "select" in el) el.select();
  };

  const leave = () => {
    focused.current = false;
  };

  const commit = (next: string) => {
    leave();
    // Left as it was opened — also when a refresh has brought another value
    // since, which must not be written over with the one that was there.
    const same = sameText(next, openedOn.current) || sameText(next, shown);
    if (same && !(state.refused && entered.current)) {
      dispatch({ type: "leave" });
      return;
    }
    // Also when the words of a refused edit were typed back to what is saved: a
    // save nobody answered may have been stored.
    dispatch({ type: "commit", value: next, saved: value });
    const turn = ++commits.current;
    const answer = onCommit?.(next);
    // Only the LAST commit's refusal counts: an earlier one was corrected.
    if (answer) {
      void answer.then((ok) => {
        if (!ok && turn === commits.current) dispatch({ type: "refuse", keep: keepsWords(kind) });
      });
    }
  };

  const onControlKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
  ) => {
    // Enter commits a single-line control. Inside an <AutoForm> the
    // native submit would have done it; standalone there is no form, so
    // without this the edit sits open and the keystroke does nothing —
    // and "Enter or blur commits" is the contract this pattern documents
    // and that AGENTS.md repeats. Blurring reuses the one commit path
    // rather than adding a second. `multiline` is excluded: there Enter
    // is a newline, ⌘/Ctrl+Enter commits, and blur still does too.
    // `entered` tells that blur it was asked for: a refused edit is tried
    // again as it stands on Enter, never on merely being left.
    if (e.key === "Enter" && kind !== "select" && (kind !== "multiline" || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      returnFocus.current = true;
      entered.current = true;
      e.currentTarget.blur();
      entered.current = false;
      return;
    }
    if (e.key !== "Escape") return;
    e.preventDefault();
    // Do not also close a dialog, a menu or the command palette.
    e.stopPropagation();
    cancelling.current = true;
    returnFocus.current = true;
    // `<AutoForm>` has seen the key too, and saves nothing on this blur.
    e.currentTarget.blur();
  };

  const onControlBlur = (
    e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
  ) => {
    if (returnsFocus(e.relatedTarget)) returnFocus.current = true;
    if (cancelling.current) {
      cancelling.current = false;
      leave();
      dispatch({ type: "cancel" });
      return;
    }
    // A select has already saved on `change`; its blur is not a commit.
    if (kind === "select") {
      leave();
      dispatch({ type: "leave" });
      return;
    }
    // There are no words to keep: the browser hands over none. The field goes
    // back to what it showed, and says so (`<AutoForm>` sends nothing either).
    if (isHalfDate(e.currentTarget)) {
      leave();
      dispatch({ type: "leave" });
      toast.error(tCommon("halfDate"));
      return;
    }
    commit(e.currentTarget.value);
  };

  // Read-only is THE RECORD: never words it refused. A draft invoice issued with
  // a reference still marked "Not saved" goes out without it. A value that has
  // been taken and only waits to be drawn is the record already.
  if (readOnly) {
    const record = refused ? value : shown;
    const words = inWords(record);
    return (
      <span
        data-slot="inline-edit-readonly"
        className={cn("flex min-w-0 items-center", align === "end" && "justify-end text-right", className)}
      >
        {record !== "" ? (
          (display ?? <span className="min-w-0 wrap-anywhere">{words}</span>)
        ) : (
          <span className="text-muted-foreground">{placeholder}</span>
        )}
      </span>
    );
  }

  // Shared with PropertyPicker (§5.11's other Mandate-1 control) from a
  // directive-free module — see the note in control-classes.ts.
  const box = restBoxClass({ density, fit, align });

  const control =
    kind === "multiline" ? (
      <Textarea
        name={name}
        defaultValue={shown}
        aria-label={label}
        aria-invalid={refused || undefined}
        ref={setControl}
        onKeyDown={onControlKeyDown}
        onBlur={onControlBlur}
        className={cn("min-h-16", controlClassName)}
        {...controlData}
      />
    ) : kind === "select" ? (
      <NativeSelect
        name={name}
        defaultValue={shown}
        aria-label={label}
        aria-invalid={refused || undefined}
        ref={setControl}
        onKeyDown={onControlKeyDown}
        onBlur={onControlBlur}
        onChange={(e) => {
          const next = e.currentTarget.value;
          returnFocus.current = true;
          commit(next);
        }}
        className={cn(density === "table" ? "h-7 w-auto text-xs" : "h-8", CELL_CONTROL, controlClassName)}
        {...controlData}
      >
        {unlisted ? (
          <option value={shown} disabled hidden>
            {filled ? text : placeholder}
          </option>
        ) : null}
        {(options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    ) : (
      <Input
        {...inputProps}
        type={kind === "date" ? "date" : "text"}
        name={name}
        defaultValue={shown}
        aria-label={label}
        aria-invalid={refused || undefined}
        ref={setControl}
        onKeyDown={onControlKeyDown}
        onBlur={onControlBlur}
        className={cn(
          density === "table" ? "h-7" : "h-8",
          kind === "date" && "num",
          align === "end" && "text-right",
          CELL_CONTROL,
          inputProps?.className,
          controlClassName,
        )}
        {...controlData}
      />
    );

  return (
    <span
      data-slot="inline-edit-field"
      data-name={name}
      data-saved={value}
      data-amount={state.amount || undefined}
      data-editing={editing || undefined}
      className={cn(
        "flex min-w-0 items-center",
        fit ? "w-fit max-w-full" : "w-full",
        cellReach({ fit, align }),
        className,
      )}
    >
      {/* The mode change is announced; the region is always mounted so
          the first transition is not swallowed. */}
      <span role="status" aria-live="polite" className="sr-only">
        {editing ? t("editing", { label }) : null}
      </span>

      {editing ? (
        control
      ) : (
        <button
          type="button"
          ref={setTrigger}
          data-slot="inline-edit"
          data-kind={kind}
          data-empty={filled ? undefined : "true"}
          data-refused={refused || undefined}
          aria-label={
            refused
              ? t("triggerRefused", { label, value: text })
              : filled
                ? t("trigger", { label, value: text })
                : t("triggerEmpty", { label })
          }
          title={refused ? t("refusedTitle", { value: text }) : filled ? text : placeholder}
          onClick={() => dispatch({ type: "activate" })}
          onKeyDown={(e) => {
            if (!isActivationKey(e.key)) return;
            e.preventDefault();
            dispatch({ type: "activate" });
          }}
          className={cn(
            "group/inline-edit relative",
            REST_TRIGGER,
            refused && "border-destructive hover:border-destructive",
            box,
          )}
        >
          <span data-slot="inline-edit-words" className={cn("min-w-0 truncate", !filled && "text-muted-foreground")}>
            {/* `display` is drawn from what is SAVED; refused words are not. */}
            {refused ? text : filled ? (display ?? text) : placeholder}
          </span>
          {refused ? (
            <span className="flex shrink-0 items-center gap-1 text-xs text-(--tone-danger-fg)">
              <CircleAlertIcon aria-hidden="true" className="size-3" />
              {/* A table cell has no room for the words; its title and name say them. */}
              {density === "table" ? null : t("refused")}
            </span>
          ) : null}
          {kind === "select" ? (
            <ChevronDownIcon
              aria-hidden="true"
              // Its room is kept, so that a value does not move when the pointer reaches it: on the
              // left where the value ends under a right-aligned heading. On a phone there is no
              // pointer and no room: in a narrow table it is not there at all. As wide as its value
              // (`fit`) and outside a table it stands in the box's own padding and takes none: among
              // chips in one line the room of an arrow nobody sees was a hole after each of them.
              className={cn(
                "invisible size-3 shrink-0 text-muted-foreground group-hover/inline-edit:visible group-focus-visible/inline-edit:visible @max-[38rem]/data-table:hidden",
                align === "end" ? "order-first" : "ml-auto",
                fit && align !== "end" && "absolute top-1/2 right-0 size-2.5 -translate-y-1/2 in-[td]:static in-[td]:size-3 in-[td]:translate-y-0",
              )}
            />
          ) : null}
        </button>
      )}
    </span>
  );
}

const VISIBILITY_WARM =
  "border-vis-client-border bg-vis-client font-semibold text-vis-client-fg";

/**
 * SAFETY-CRITICAL (UI.md §10.4). The resting state of an editable
 * visibility IS the `<VisibilityBadge>`, so it carries all five
 * channels — fill, icon, shape, weight, border — that a 28px filled
 * `<select>` drops two of. The picker wears the same warm fill while
 * it is set to CLIENT_VISIBLE, so an editable row is never less
 * legible than a read-only one, and `data-visibility` is emitted by the
 * badge at rest and by the select while it is mounted.
 */
export function VisibilityInlineEdit({
  value,
  name = "visibility",
  density = "table",
  fit,
  readOnly,
  onCommit,
  resetKey,
  className,
}: {
  value: VisibilityValue;
  name?: string;
  density?: "default" | "table";
  fit?: boolean;
  readOnly?: boolean;
  /** See `InlineEditProps.onCommit`: a refused one goes back to what is saved. */
  onCommit?: (next: VisibilityValue) => void | Promise<boolean>;
  /** See `InlineEditProps.resetKey`. */
  resetKey?: number;
  className?: string;
}) {
  const t = useTranslations("visibility");
  // The badge's own token order and words, so this control and the item
  // panel's `V` picker cannot offer the pair differently.
  const options: InlineEditOption[] = VISIBILITY_VALUES.map((v) => ({
    value: v,
    label: t(visibilityLabelKey(v)),
  }));

  return (
    <InlineEdit
      kind="select"
      name={name}
      value={value}
      label={t("label")}
      display={<VisibilityBadge value={value} />}
      placeholder={t("internal")}
      options={options}
      readOnly={readOnly}
      density={density}
      fit={fit}
      onCommit={(next) => onCommit?.(next === "CLIENT_VISIBLE" ? "CLIENT_VISIBLE" : "INTERNAL")}
      controlClassName={value === "CLIENT_VISIBLE" ? VISIBILITY_WARM : undefined}
      controlData={{ "data-visibility": value }}
      resetKey={resetKey}
      className={className}
    />
  );
}
