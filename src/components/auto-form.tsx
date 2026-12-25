"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { RefusedSaves } from "@/components/refused-saves";
import { Pending } from "@/components/semantic/field";
import { useReach } from "@/components/use-reach";
import { fieldMemory, fieldReducer, leaving, type FieldEvent, type FieldMemory } from "@/lib/auto-form";
import { isHalfDate } from "@/lib/half-date";
import { sameText } from "@/lib/inline-edit";
import { cn } from "@/lib/utils";

export type AutoFormResult = { ok: boolean; message: string };

type TextField = HTMLInputElement | HTMLTextAreaElement;
type Choice = HTMLSelectElement | HTMLInputElement;

const isSelect = (el: unknown): el is HTMLSelectElement => el instanceof HTMLSelectElement;

const isBox = (el: unknown): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "checkbox";

const isTextField = (el: unknown): el is TextField =>
  (el instanceof HTMLInputElement &&
    !["checkbox", "radio", "hidden", "submit", "button", "file"].includes(el.type)) ||
  el instanceof HTMLTextAreaElement;

const isChoice = (el: unknown): el is Choice => isSelect(el) || isBox(el);

/** Around an `<InlineEdit>`'s control, which unmounts on commit and draws its own refusal. */
const INLINE = '[data-slot="inline-edit-field"]';
const inlineOf = (el: Element): HTMLElement | null => el.closest<HTMLElement>(INLINE);

const boxText = (ticked: boolean): string => (ticked ? "on" : "off");

/** Money or hours (`sameWords`). */
const isAmount = (el: TextField | Choice): boolean => el.inputMode === "decimal";

/** What a field holds, as one string: a box's value never changes, its tick does. */
const heldBy = (el: TextField | Choice): string => (isBox(el) ? boxText(el.checked) : el.value);

/** What the server last drew in it, which the browser keeps beside whatever the member has done to it since. */
const drawnIn = (el: TextField | Choice): string => {
  const inline = inlineOf(el);
  if (inline) return inline.dataset.saved ?? "";
  if (isSelect(el)) {
    // A value that is not on offer shows the first choice.
    const choices = Array.from(el.options, (o) => o.value);
    return choices.find((v) => v === el.dataset.saved) ?? choices[0] ?? "";
  }
  return isBox(el) ? boxText(el.defaultChecked) : el.defaultValue;
};

/**
 * Put a value in a field that is always open. A choice goes THROUGH THE EVENTS
 * REACT LISTENS TO, so a form that mirrors it in state (the summary's cadence,
 * the quiet hours' tick) goes with it: a `change` for a select, a click for a
 * box.
 */
const show = (el: TextField | Choice, value: string): void => {
  if (sameText(heldBy(el), value)) return;
  if (isBox(el)) el.click();
  else {
    el.value = value;
    if (isSelect(el)) el.dispatchEvent(new Event("change", { bubbles: true }));
  }
};

/**
 * No-Save-button form (UI.md §5.10, rule 3): every field commits on
 * blur (text) or change (select/checkbox); Enter commits a text input,
 * ⌘/Ctrl+Enter a textarea. The action returns {ok, message}; errors
 * toast, success shows a quiet "Saved" tick and refreshes the route.
 *
 * A SAVE CARRIES THE FIELD THAT WAS CHANGED, and the form's hidden inputs
 * (which row this is) — NEVER THE OTHER FIELDS. They hold what this page was
 * drawn with, and that is not what is stored once somebody else, a job or a
 * save whose answer was lost has changed it: posting the whole row put those
 * old values back, so renaming a milestone a colleague had just made private
 * showed it to the client again. Hence the action's side of the contract: AN
 * ABSENT FIELD IS NOT EDITED (`has`), and a box is posted as "on" or "off"
 * (`tickOf`), never by being left out.
 *
 * A SAVE THAT DID NOT GO THROUGH KEEPS WHAT WAS TYPED AND HOLDS NOTHING ELSE
 * UP — a refusal by the server and a call nobody answered alike (`useReach`: a
 * dropped connection used to take the whole page, words and all). A text field
 * keeps its words and is marked: an `<InlineEdit>` at rest, a field that is
 * always open with `aria-invalid`. A choice goes back, so no select ever
 * claims a setting the workspace does not have. Nothing moves focus.
 */
export function AutoForm({
  action,
  children,
  className,
  onSaved,
}: {
  action: (formData: FormData) => Promise<AutoFormResult>;
  children: React.ReactNode;
  className?: string;
  onSaved?: (result: AutoFormResult) => void;
}) {
  const t = useTranslations("common");
  const router = useRouter();
  const reach = useReach();
  const formRef = useRef<HTMLFormElement>(null);
  /** By field name. */
  const memory = useRef(new Map<string, FieldMemory>());
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());
  const pressed = useRef<{ on: EventTarget; key: string } | null>(null);
  /** The form itself is putting a value in a field: not a member's change. */
  const showing = useRef(false);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, number>>(new Map());
  const [pending, startTransition] = useTransition();
  const [saved, setSaved] = useState(false);

  const note = (name: string, event: FieldEvent): FieldMemory => {
    const next = fieldReducer(memory.current.get(name) ?? fieldMemory(""), event);
    memory.current.set(name, next);
    return next;
  };

  /** What is known of a field, with whatever the server has drawn in it since. */
  const look = (name: string, drawn: string, amount: boolean): FieldMemory => {
    if (!memory.current.has(name)) memory.current.set(name, fieldMemory(drawn, amount));
    return note(name, { type: "drawn", value: drawn });
  };
  const lookAt = (el: TextField | Choice): FieldMemory => look(el.name, drawnIn(el), isAmount(el));

  /** Show what is stored, unless a save is on its way or the member's own words stand there refused. */
  const follow = (el: TextField | Choice) => {
    const m = lookAt(el);
    if (m.pending > 0 || (isTextField(el) && m.refused !== null)) return;
    // One that does not say what is saved is never put on a guess (`NativeSelect`).
    if (isSelect(el) && el.dataset.saved === undefined) return;
    el.removeAttribute("aria-invalid");
    showing.current = true;
    show(el, m.stored);
    showing.current = false;
  };

  // React writes only the DEFAULT of a field like these, and a browser does not
  // show a new default in one that has been touched: a setting changed by
  // somebody else, or by a save whose answer was lost, went on reading as it
  // was. `<InlineEdit>` draws its own; the field the member is in follows when
  // they leave it. One that is gone takes what was known of it along: the
  // quiet hours, switched on again, open on what is stored by then.
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const here = new Set<string>();
    for (const { dataset } of form.querySelectorAll<HTMLElement>(INLINE)) {
      if (!dataset.name) continue;
      here.add(dataset.name);
      look(dataset.name, dataset.saved ?? "", dataset.amount !== undefined);
    }
    for (const el of Array.from(form.elements)) {
      if (!(isTextField(el) || isChoice(el)) || !el.name || inlineOf(el)) continue;
      here.add(el.name);
      const before = memory.current.get(el.name)?.drawn;
      if (lookAt(el).drawn !== before && before !== undefined && el !== document.activeElement) follow(el);
    }
    for (const [name, m] of memory.current) if (!here.has(name) && m.pending === 0) memory.current.delete(name);
  });

  const save = (el: TextField | Choice) => {
    const form = formRef.current;
    if (!form) return;
    lookAt(el);
    const { name } = el;
    const value = heldBy(el);
    const inline = inlineOf(el) !== null;
    const posted = new FormData();
    for (const id of form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name]')) posted.append(id.name, id.value);
    posted.append(name, value);
    note(name, { type: "sent", value });

    const send = async () => {
      const result = await reach(() => action(posted));
      const m = note(name, result.ok ? { type: "saved", value } : { type: "refused", value, answered: !("unreached" in result) });
      setSaved(result.ok);
      if (result.ok) {
        if (!inline && m.pending === 0) el.removeAttribute("aria-invalid");
        onSaved?.(result);
        router.refresh();
        return;
      }
      toast.error(result.message);
      // The member has already changed this field again: that save's answer is
      // the one that counts.
      if (m.pending > 0) return;
      if (inline) setRefusals((all) => new Map(all).set(name, (all.get(name) ?? 0) + 1));
      else if (isTextField(el)) el.setAttribute("aria-invalid", "true");
      else follow(el);
    };
    // One at a time, so two saves of a field are answered in the order they were made.
    startTransition(async () => {
      const mine = lastSave.current.then(send);
      // Next's redirect is the one thing `send` throws: the page is leaving.
      lastSave.current = mine.catch(() => undefined);
      await mine;
    });
  };

  return (
    <form
      ref={formRef}
      className={cn("relative", className)}
      // There is no button here: this is a phone's "Go", which sends no Enter.
      onSubmit={(e) => {
        e.preventDefault();
        const el = document.activeElement;
        if (isTextField(el)) el.blur();
      }}
      onFocusCapture={(e) => {
        const el: EventTarget = e.target;
        if (!(isTextField(el) || isChoice(el)) || !el.name) return;
        lookAt(el);
        note(el.name, { type: "entered", value: heldBy(el) });
      }}
      onBlurCapture={(e) => {
        const el: EventTarget = e.target;
        if (!(isTextField(el) || isChoice(el)) || !el.name) return;
        const inline = inlineOf(el) !== null;
        if (isTextField(el)) {
          const key = pressed.current?.on === el ? pressed.current.key : null;
          const givenUp = key === "Escape" && inline;
          if (isHalfDate(el) && !givenUp) {
            // `<InlineEdit>` says so itself.
            if (!inline) {
              el.setAttribute("aria-invalid", "true");
              toast.error(t("halfDate"));
            }
            return;
          }
          const known = lookAt(el);
          const next = leaving(known, heldBy(el), key === "Enter" || givenUp ? key : null);
          if (next === "save") return save(el);
          if (next === "settled") note(el.name, { type: "settled" });
        }
        if (!inline) follow(el);
      }}
      onChangeCapture={(e) => {
        const el: EventTarget = e.target;
        if (!showing.current && isChoice(el) && el.name) save(el);
      }}
      onKeyDownCapture={(e) => {
        pressed.current = { on: e.target, key: e.key };
      }}
      // Bubbling, so an `<InlineEdit>` has already blurred its own control.
      onKeyDown={(e) => {
        const el: EventTarget = e.target;
        if (
          e.key === "Enter" &&
          !e.defaultPrevented &&
          isTextField(el) &&
          (el instanceof HTMLInputElement || e.metaKey || e.ctrlKey)
        ) {
          e.preventDefault();
          el.blur();
        }
        pressed.current = null;
      }}
      aria-busy={pending || undefined}
    >
      <RefusedSaves value={refusals}>{children}</RefusedSaves>
      <span aria-live="polite" className="pointer-events-none absolute top-0 right-0 text-xs text-muted-foreground">
        {pending ? <Pending label={t("loading")} /> : saved ? t("saved") : null}
      </span>
    </form>
  );
}
