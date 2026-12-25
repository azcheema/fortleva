import { amountText } from "@/lib/amount";

/**
 * The inline-edit state machine (UI.md rule 3, §5.11).
 *
 * Kept out of the component so the part that can be wrong — what the field
 * shows between a commit and the server's answer to it, and after one it did
 * not get — is testable without a DOM.
 *
 * The contract the machine encodes:
 *
 *  - A FIELD FOLLOWS THE SERVER unless the member has a value of their
 *    `own`: a commit the server has not answered with a fresh render yet,
 *    or one it refused. `own: null` is "whatever the last render said",
 *    so putting a field back is forgetting `own`, never copying a value
 *    that may be out of date by the time it lands.
 *  - A REFUSED EDIT KEEPS THE MEMBER'S WORDS. It goes back to rest, marked,
 *    and opens again on those words. Nothing is held open: a row of many
 *    fields with an open control in it fights the member for focus (slice 87
 *    patched that three times, then dropped the words instead).
 *  - A refused CHOICE goes back (there are no words to keep, and a
 *    visibility must never show what is not so), and so does an emptied
 *    field.
 */

export type InlineEditKind = "text" | "multiline" | "date" | "select";

export type InlineEditMode = "rest" | "editing";

export type InlineEditState = {
  mode: InlineEditMode;
  /** It holds money or hours: see `sameWords`. */
  amount: boolean;
  /** The member's own value, or null: the field shows what the server rendered. */
  own: string | null;
  /** The server refused `own`, or nobody answered: shown, and marked. */
  refused: boolean;
  /** What was their own before `own`: a refresh asked for then may still bring it. */
  earlier: readonly string[];
};

export type InlineEditEvent =
  /** Click, Enter, Space or F2 on the resting trigger. */
  | { type: "activate" }
  /** The control was left without a change. */
  | { type: "leave" }
  /** Escape: leave without saving — and give a refused edit up. */
  | { type: "cancel" }
  /** Blur (text, multiline, date) or change (select). `saved`: what the page shows as stored. */
  | { type: "commit"; value: string; saved: string }
  /** The save came back not-ok. `keep` is `keepsWords(kind)`. */
  | { type: "refuse"; keep: boolean }
  /** A fresh server render brought another value. */
  | { type: "server"; value: string }
  /** The caller did not carry the commit out (`InlineEditProps.resetKey`). */
  | { type: "reset" };

export const inlineEditInitial: InlineEditState = {
  mode: "rest",
  amount: false,
  own: null,
  refused: false,
  earlier: [],
};

/** What the field shows, and what its control opens on. */
export const shownValue = (state: InlineEditState, saved: string): string => state.own ?? saved;

/** Whether what it shows is NOT SAVED. Refused words that are what the page has as stored are nobody's loss. */
export const isUnsaved = (state: InlineEditState, saved: string): boolean =>
  state.refused && !sameWords(shownValue(state, saved), saved, state.amount);

/** Back to what the server says, without closing a control that is open. */
const putBack = ({ mode, amount }: InlineEditState): InlineEditState => ({ ...inlineEditInitial, mode, amount });

export function inlineEditReducer(
  state: InlineEditState,
  event: InlineEditEvent,
): InlineEditState {
  switch (event.type) {
    case "activate":
      return state.mode === "editing" ? state : { ...state, mode: "editing" };
    case "leave":
      return { ...state, mode: "rest" };
    case "cancel":
      return { ...(state.refused ? putBack(state) : state), mode: "rest" };
    case "commit": {
      // Changed back to what the page still shows: no fresh value will come to
      // end it, so whichever comes next is news, the one in between too.
      const back = sameWords(event.value, event.saved, state.amount);
      return {
        ...state,
        mode: "rest",
        own: back ? event.saved : event.value,
        refused: false,
        earlier: back || state.own === null ? [] : [...state.earlier, state.own],
      };
    }
    case "refuse":
      return event.keep && state.own?.trim() ? { ...state, refused: true } : putBack(state);
    case "server":
      if (state.own !== null && event.value !== state.own) {
        // A typo corrected at once: the first save's refresh, not news.
        if (state.earlier.includes(event.value)) return state;
        // The words of a refused edit outlive somebody else's change to the
        // same field — unless they are what is saved now (the answer was lost,
        // not the save).
        if (state.refused && !sameWords(event.value, state.own, state.amount)) return state;
      }
      return putBack(state);
    case "reset":
      return putBack(state);
  }
}

/** Typed values are kept when refused; a pick is made again in one click. */
export const keepsWords = (kind: InlineEditKind): boolean => kind !== "select";

/** A textarea reads its newlines back as LF whatever it was given. */
export const sameText = (a: string, b: string): boolean =>
  a === b || a.replace(/\r\n?/g, "\n") === b.replace(/\r\n?/g, "\n");

/**
 * The same thing to whoever typed it: a server trims, and keeps an AMOUNT typed
 * as "25 000" as "25000.00". Only in a field that holds one (`inputMode` is
 * "decimal"): version 1.10 is not version 1.1, nor is a telephone number the
 * same without its first zero.
 */
export const sameWords = (a: string, b: string, amount: boolean): boolean => {
  if (sameText(a.trim(), b.trim())) return true;
  if (!amount) return false;
  const [x, y] = [amountText(a), amountText(b)];
  return x !== null && y !== null && Number(x) === Number(y);
};

/**
 * Which DOM event `<AutoForm>` already listens for. A native <select>
 * posts on `change`; everything else — including `type="date"`, which
 * AutoForm treats as a text field — posts on `blur`. InlineEdit must
 * not invent a second save path, so it leaves edit mode on exactly
 * the event that already saves.
 */
export const commitsOn = (kind: InlineEditKind): "blur" | "change" =>
  kind === "select" ? "change" : "blur";

/** Enter, Space and F2 all open the editor (F2 is the spreadsheet alias). */
export const isActivationKey = (key: string): boolean =>
  key === "Enter" || key === " " || key === "Spacebar" || key === "F2";

/** Only text-shaped controls may be select-all'd; `.select()` throws on a date input. */
export const selectsOnFocus = (kind: InlineEditKind): boolean =>
  kind === "text" || kind === "multiline";

/**
 * Focus goes back to the trigger only when the blur was not the user
 * moving somewhere deliberately: Enter and Escape blur programmatically
 * and leave `relatedTarget` null, Tab names the element it moved to.
 * Stealing focus from a Tab would be a trap.
 */
export const returnsFocus = (relatedTarget: unknown): boolean => relatedTarget == null;

export type InlineEditOption = { value: string; label: string };

/** The rest-mode text of a select-backed value; falls back to the raw value. */
export const optionLabel = (
  options: readonly InlineEditOption[] | undefined,
  value: string,
): string => options?.find((o) => o.value === value)?.label ?? value;

/**
 * THE CURRENT VALUE IS ALWAYS OFFERED. A select's options are what may
 * be CHOSEN, which is not the same set as what a row may already HOLD:
 * the backlog's states drop TRIAGE and the gated ones, and its assignees
 * are ACTIVE members only. A row sitting on a value outside that set
 * breaks the control twice over, and both halves are silent:
 *
 *   • `optionLabel` above falls back to the raw VALUE, so the trigger's
 *     `aria-label` and `title` announce an opaque id — a screen reader
 *     reading a UUID where a person's name belongs;
 *   • `NativeSelect` takes `defaultValue`, so a value matching no option
 *     leaves the browser on the FIRST one. The picker then states a
 *     current value the row does not have — "Unassigned" over a task
 *     that is assigned.
 *
 * Prepending the held value fixes both: it is labelled, it is what the
 * select opens on, and re-picking it fires no `change`, so it commits
 * nothing (the item panel's `A` picker reaches the same end by leaving
 * the row unchecked and Enter inert). It is NOT re-offered to a row that
 * does not hold it, so a deactivated member cannot be assigned to
 * anything new, and a filtered state cannot be entered — only kept.
 *
 * `value === ""` means "none" by the convention these cells share, and
 * "none" is always a real option, so it is never prepended. Where it is not
 * one (a bookkeeping method nobody has chosen yet), `<InlineEdit>` opens the
 * list on its placeholder by itself.
 *
 * A MISSING LABEL STILL GETS AN OPTION, labelled with the raw value —
 * which looks like the very thing this helper exists to keep off the
 * screen, and is still right (review). The two halves of the bug are not
 * equally bad: an ugly option is cosmetic, but a MISSING one leaves the
 * select anchored on some other row's value, where a single arrow key
 * commits a change nobody chose. Dropping the option would have been a
 * regression on the state cell, whose inline predecessor prepended
 * unconditionally. On the assignee path the case is unreachable anyway —
 * `assigneeName` comes from the item's own join and `User.name` is
 * non-null, so it is null only when `assigneeMemberId` is, and that is
 * the `""` bail above.
 */
export const withCurrentOption = (
  options: readonly InlineEditOption[],
  value: string,
  label: string | null | undefined,
): readonly InlineEditOption[] => {
  if (value === "") return options;
  if (options.some((o) => o.value === value)) return options;
  return [{ value, label: label || value }, ...options];
};
