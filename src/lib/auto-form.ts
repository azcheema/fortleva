import { sameText, sameWords } from "@/lib/inline-edit";

/**
 * WHAT A FORM THAT SAVES ITSELF REMEMBERS OF ONE FIELD (`<AutoForm>`, UI.md
 * §5.10). Kept out of the component so the part that can be wrong — what the
 * server holds, whose words those are, and whether leaving the field is a save
 * — is testable without a DOM.
 */
export type FieldMemory = {
  /** It holds money or hours: see `sameWords`. */
  readonly amount: boolean;
  /** What the server last DREW in it: another value there is news. */
  readonly drawn: string;
  /** The newest value the server is known to hold. */
  readonly stored: string;
  /** Values `stored` has moved on from, which a late refresh may still bring. */
  readonly overtaken: readonly string[];
  /** What it held when it was entered; null when that was never sent. */
  readonly entered: string | null;
  /** What the server did not take, or nobody answered for. */
  readonly refused: string | null;
  /** Nobody answered its last save, so the server may hold those words after all. */
  readonly unsure: boolean;
  /** Its saves that have had no answer yet. */
  readonly pending: number;
};

export type FieldEvent =
  | { type: "drawn"; value: string }
  | { type: "entered"; value: string }
  | { type: "sent"; value: string }
  | { type: "saved"; value: string }
  | { type: "refused"; value: string; answered: boolean }
  /** Given up, or typed back to what is stored. */
  | { type: "settled" };

export const fieldMemory = (drawn: string, amount = false): FieldMemory => ({
  amount,
  drawn,
  stored: drawn,
  overtaken: [],
  entered: null,
  refused: null,
  unsure: false,
  pending: 0,
});

export function fieldReducer(m: FieldMemory, event: FieldEvent): FieldMemory {
  switch (event.type) {
    case "drawn":
      if (event.value === m.drawn) return m;
      // A refresh asked for before the last save landed: older than what is known.
      if (event.value !== m.stored && m.overtaken.includes(event.value)) return { ...m, drawn: event.value };
      return {
        ...m,
        drawn: event.value,
        stored: event.value,
        overtaken: [],
        // The answer was lost, not the save.
        refused: m.refused !== null && sameWords(m.refused, event.value, m.amount) ? null : m.refused,
        unsure: m.unsure && m.pending > 0,
      };
    case "entered": {
      // Words typed before the page was alive are neither stored nor on their
      // way: leaving them counts as a change. `sameWords`, because what is
      // stored is known in the member's own spelling, and a field that draws
      // the server's would be saved by a visit.
      const known = m.pending > 0 || m.refused !== null || sameWords(event.value, m.stored, m.amount);
      return { ...m, entered: known ? event.value : null };
    }
    case "sent":
      // `entered` too: Enter saves, and the blur after it is no second change.
      return { ...m, entered: event.value, pending: m.pending + 1 };
    case "saved": {
      // Changed and changed back: what is stored is what the page has shown all
      // along, so no redraw will say that nothing is out of date any more.
      const asDrawn = m.pending === 1 && sameWords(event.value, m.drawn, m.amount);
      return {
        ...m,
        stored: event.value,
        overtaken: asDrawn ? [] : event.value === m.stored ? m.overtaken : [...m.overtaken, m.stored],
        refused: null,
        unsure: false,
        pending: m.pending - 1,
      };
    }
    case "refused":
      return { ...m, refused: event.value, unsure: m.unsure || !event.answered, pending: m.pending - 1 };
    case "settled":
      return { ...m, refused: null };
  }
}

/**
 * What leaving a text field calls for. `key` is what it was left with, when
 * that was Enter, or an `<InlineEdit>`'s Escape.
 */
export function leaving(
  m: FieldMemory,
  value: string,
  key: "Enter" | "Escape" | null,
): "save" | "settled" | "untouched" {
  if (key === "Escape") return "settled";
  const untouched = m.entered !== null && sameText(value, m.entered);
  // Enter on refused words tries them once more; leaving them does not.
  if (untouched && !(key === "Enter" && m.refused !== null)) return "untouched";
  // Refused words typed back to what is stored: nothing to save — unless nobody
  // answered, when the server may hold the very words being taken back. Any
  // other change is sent, whatever is thought to be stored: a save that changes
  // nothing costs nothing, and one left out is somebody's words gone.
  if (m.refused !== null && sameText(value, m.stored) && m.pending === 0 && !m.unsure) return "settled";
  return "save";
}
