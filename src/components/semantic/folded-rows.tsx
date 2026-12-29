"use client";

import { Fragment, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { Disclosure } from "./disclosure";

export type FoldedRow = {
  readonly id: string;
  /** One of those that may be left empty, and whether nobody has filled it in. Without it, the row always stands on top. */
  readonly empty?: boolean;
  /** The row itself, or two that belong together. */
  readonly row: React.ReactNode;
};

/**
 * In the fold, and gone with it: tells whether the keyboard stood there. React asks this
 * while the fold's nodes are still in the page, and the effects around it only afterwards.
 * And it tells of a fold that is open already: a quick hand opens one before React has
 * started, and nobody has heard of it.
 */
function GoesWithTheFold({ onOpen, onGone }: { readonly onOpen: () => void; readonly onGone: (hadKeyboard: boolean) => void }) {
  const here = useRef<HTMLSpanElement>(null);
  const already = useEffectEvent(onOpen);
  const gone = useEffectEvent(onGone);
  useLayoutEffect(() => {
    const fold = here.current?.closest("details");
    if (fold?.open) already();
    return () => gone(fold?.contains(document.activeElement) === true);
  }, []);
  return <span ref={here} hidden />;
}

/**
 * THE PROPERTIES OF ONE THING, WITH THE EMPTY ONES FOLDED (slice 158): a task's, a
 * project's, a client's. It says what is true of it. What nobody has filled in waits
 * behind one line, where it asks nothing of a newcomer.
 *
 * NOTHING MOVES UNDER THE HAND. Which rows stand on top is settled when the page is
 * opened. After that a row only comes up, and only while the fold is closed: a
 * colleague has filled it in, or the member has, and has closed the fold since. One
 * they empty stays where it is until the page is opened again. Give it the thing's own
 * `key` where one takes the place of another without a new page.
 *
 * Every row is there from the start, folded or not, so what leads to one works from
 * anywhere: a picker opens the fold it lies in (`PropertyPicker`), and so does an
 * address (`unfold`).
 */
export function FoldedRows({
  rows,
  more,
  list: List,
}: {
  readonly rows: readonly FoldedRow[];
  /** From t(). What the fold is called. */
  readonly more: string;
  /** What holds the rows, above the fold and in it: one width for the names, so that the values stand in one line. */
  readonly list: React.ComponentType<{ children: React.ReactNode }>;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState<ReadonlySet<string>>(() => new Set(rows.flatMap((r) => (r.empty === false ? [r.id] : []))));
  const risen = open ? [] : rows.filter((r) => r.empty === false && !up.has(r.id));
  if (risen.length > 0) setUp(new Set([...up, ...risen.map((r) => r.id)]));

  const folds = (r: FoldedRow) => r.empty !== undefined && !up.has(r.id);
  const folded = rows.filter(folds);

  // A closed fold whose last row has got a value goes away: as it is closed, or a moment
  // later, when the page has been drawn anew. A keyboard that stood on it goes to the last
  // row there is instead of nowhere.
  const all = useRef<HTMLDivElement>(null);
  const lost = useRef(false);
  useLayoutEffect(() => {
    if (!lost.current) return;
    lost.current = false;
    [...(all.current?.querySelectorAll("button") ?? [])].at(-1)?.focus({ preventScroll: true });
  }, [folded.length]);

  const drawn = (some: readonly FoldedRow[]) => (
    <List>
      {some.map((r) => (
        <Fragment key={r.id}>{r.row}</Fragment>
      ))}
    </List>
  );
  return (
    <div ref={all}>
      {drawn(rows.filter((r) => !folds(r)))}
      {folded.length > 0 ? (
        <Disclosure
          label={more}
          open={open}
          onOpenChange={setOpen}
          // Its arrow stands under the rows' names, and what it opens goes on with them.
          className="-ms-2.5 mt-1"
          contentClassName="ms-2.5 mt-1"
        >
          <GoesWithTheFold
            onOpen={() => setOpen(true)}
            onGone={(hadKeyboard) => {
              lost.current = hadKeyboard;
            }}
          />
          {drawn(folded)}
        </Disclosure>
      ) : null}
    </div>
  );
}
