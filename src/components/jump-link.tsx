"use client";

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
        place.scrollIntoView();
        place.focus({ preventScroll: true });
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
 */
export function moveKeyboard({ from, to }: { readonly from: string; readonly to: string }): void {
  const at = document.activeElement;
  if (at !== null && at !== document.body && !document.getElementById(from)?.contains(at)) return;
  document.getElementById(to)?.focus({ preventScroll: true });
}
