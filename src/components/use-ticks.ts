"use client";

import { useState } from "react";

export type Ticks = {
  /** Whether a box is ticked: the member's own answer, or what is stored. */
  readonly isOn: (id: string) => boolean;
  readonly set: (id: string, on: boolean) => void;
  /** What they ticked and unticked since the last save — all a save may send. */
  readonly mine: ReadonlyMap<string, boolean>;
  readonly forget: () => void;
};

const NONE: ReadonlyMap<string, boolean> = new Map();

/**
 * TICKS OF A STORED SET. Only the boxes the member changed are theirs; the rest
 * follow the server, and a save sends the CHANGES, never the whole set. A page
 * opened before a colleague took a permission away still shows it ticked, and
 * sending it back as "what I want" would give it again with the next save.
 *
 * `answer` is the save's (`useFormAction`): a yes forgets the changes, a no
 * keeps them. `start` is for changes kept from last time. And one that is what
 * the page holds as stored is no change any more, whoever made it: kept on, it
 * would give back tomorrow what a colleague takes away then.
 */
export function useTicks(
  stored: ReadonlySet<string>,
  answer: { ok: boolean } | null,
  start: ReadonlyMap<string, boolean> = NONE,
): Ticks {
  const [mine, setMine] = useState(start);
  const [answered, setAnswered] = useState(answer);
  if (answer !== answered) setAnswered(answer);
  const saved = answer !== answered && answer?.ok === true;
  const left = saved ? [] : [...mine].filter(([id, on]) => on !== stored.has(id));
  if (left.length < mine.size) setMine(new Map(left));
  return {
    isOn: (id) => mine.get(id) ?? stored.has(id),
    set: (id, on) => {
      const next = new Map(mine);
      if (on === stored.has(id)) next.delete(id);
      else next.set(id, on);
      setMine(next);
    },
    mine,
    forget: () => setMine(NONE),
  };
}
