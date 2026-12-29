"use client";

/** A place in a closed fold is reached by opening it, as the browser does for a word it finds in one. */
export function unfold(place: Element): void {
  for (let fold = place.closest("details"); fold !== null; fold = fold.parentElement?.closest("details") ?? null) {
    if (!fold.open) fold.open = true;
  }
}

/** What is typed in or chosen from. React and Radix keep hidden ones of their own beside the ones people see. */
const FIELD = ["input:not([type=hidden])", "select", "textarea"].map((kind) => `${kind}:enabled:not([aria-hidden=true])`).join(", ");

/**
 * What takes the keyboard there: a place that can hold it (a `<Place>`), or else the first field of the form it is.
 * With neither a field nor a button to be had in it (they are all locked while it saves), the place itself, which is
 * made to hold it until it leaves again.
 */
function goalOf(place: HTMLElement): HTMLElement {
  if (place.hasAttribute("tabindex")) return place;
  const within = place.querySelector<HTMLElement>(FIELD) ?? place.querySelector<HTMLElement>("button:enabled");
  if (within === null) {
    place.tabIndex = -1;
    place.addEventListener("blur", () => place.removeAttribute("tabindex"), { once: true });
  }
  return within ?? place;
}

/**
 * A LINK TO A PLACE ON ITS OWN PAGE (a `<Place>`, below). The two usual ways
 * both fail at it (seen in a browser, slice 145). `next/link` goes there only
 * while the address does not end in the place's name yet, so the second press
 * does nothing, and it leaves the keyboard where it was. A plain
 * `<a href="#…">` does both, but the browser writes a step of its own into the
 * history, one that Next passes over (`handlePopState`): from the next page the
 * first press of Back changes the address and nothing else.
 *
 * Here the page and the keyboard go, at every press, and the address stays. The
 * link keeps its own for a press that opens a new tab. From ANOTHER page the
 * place is part of the address, and `next/link` is right: `/time#quick-start`.
 *
 * A form somebody presses "Add" to get to is ready to be filled in: its first field takes
 * the keyboard, out of its fold if it lies in a closed one. A line that becomes its field
 * at a press (`data-opens-field`, the list's "New task") is pressed.
 */
export function JumpLink({ to, onClick, ...props }: Omit<React.ComponentProps<"a">, "href"> & { readonly to: string }) {
  return (
    <a
      {...props}
      href={`#${to}`}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const place = document.getElementById(to);
        if (place === null) return;
        e.preventDefault();
        const goal = goalOf(place);
        unfold(goal);
        place.scrollIntoView();
        if (goal.hasAttribute("data-opens-field")) goal.click();
        else goal.focus({ preventScroll: true });
      }}
    />
  );
}

/** What a link on its own page leads to: a card that says its name and can hold the keyboard, though it is no stop of the Tab key. */
export function Place({ id, name, children }: { readonly id: string; readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div
      id={id}
      tabIndex={-1}
      role="group"
      aria-label={name}
      className="scroll-mt-16 rounded-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {children}
    </div>
  );
}

/**
 * For what leaves the page with its answer: the keyboard goes from there to
 * another place instead of nowhere. Not when it stands somewhere else by then:
 * somebody typing on would find their next letters read as the page's keys.
 *
 * `show`: the page goes along, as far as it has to, where what leaves was long
 * enough to have put the place out of sight.
 */
export function moveKeyboard({ from, to, show = false }: { readonly from: string; readonly to: string; readonly show?: boolean }): void {
  const at = document.activeElement;
  const place = document.getElementById(to);
  if (place === null) return;
  if (at !== null && at !== document.body && at !== place && !document.getElementById(from)?.contains(at)) return;
  if (show) place.scrollIntoView({ block: "nearest" });
  place.focus({ preventScroll: true });
}
