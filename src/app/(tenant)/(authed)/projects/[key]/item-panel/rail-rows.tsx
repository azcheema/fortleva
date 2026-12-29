"use client";

import { FoldedRows, type FoldedRow } from "@/components/semantic";

const Pairs = ({ children }: { children: React.ReactNode }) => (
  <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">{children}</dl>
);

/**
 * THE RAIL'S ROWS (slice 158): its stage, its person, its day and who can see it,
 * always, and whatever else somebody has filled in. The rest waits behind "More
 * choices" (`<FoldedRows>`), where each row's key still reaches it.
 *
 * `data-slot="item-rail"` is a PRODUCT hook, not a test id: the request band hands
 * the keyboard to the rail's first control when the request it offered to end has
 * ended (request-band.tsx).
 */
export function RailRows({ rows, more }: { readonly rows: readonly FoldedRow[]; readonly more: string }) {
  return (
    <div data-testid="item-properties" data-slot="item-rail">
      <FoldedRows rows={rows} more={more} list={Pairs} />
    </div>
  );
}
