import { LockIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Labelled properties of one thing, a project's on its Overview and on its Settings
 * page, a client's on its Overview: the term on the left, the value on the right. A
 * definition list, not a stack of boxes — a value is text until somebody decides to
 * change it (founder mandate 1).
 *
 * The two stand side by side where the CARD has the room, never the window: on an
 * Overview the card is a side column.
 *
 * A value that can be changed stands in a box with 10px of room beside it, which the
 * list pulls out so that its words begin where the text above them does. One that the
 * reader may not change has no box, and is not pulled.
 *
 * A value longer than its line goes on in the next: this is a list to read, and in a
 * side column an address for invoices ended in "…" on an ordinary laptop. A value of
 * one line stands in the very box of the field it becomes.
 */
export function PropList({ children }: { children: React.ReactNode }) {
  return (
    <div className="@container">
      <dl className="flex flex-col">{children}</dl>
    </div>
  );
}

/** `id`: a place an address can name (`<ReachPlace>`). */
export function Prop({ id, label, children }: { id?: string; label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div
      id={id}
      className={cn(
        "grid grid-cols-1 items-center gap-x-3 gap-y-0.5 py-0.5 @min-[16rem]:grid-cols-[7rem_minmax(0,1fr)] @md:grid-cols-[9rem_minmax(0,1fr)]",
        id && "scroll-mt-16",
      )}
    >
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 **:data-[slot=inline-edit]:h-auto **:data-[slot=inline-edit]:min-h-8 **:data-[slot=inline-edit]:py-0.5 **:data-[slot=inline-edit-field]:-ml-2.5 **:data-[slot=inline-edit-words]:wrap-anywhere **:data-[slot=inline-edit-words]:whitespace-normal">
        {children}
      </dd>
    </div>
  );
}

/**
 * The properties of ONE ROW of a list (an agreement, a domain, a login): two beside each
 * other where the ROW has the room for both, never the window: the menu takes 224px of
 * that from 768px on, and there a day, a price and how often were all cut short.
 */
export function PropColumns({ children }: { children: React.ReactNode }) {
  return (
    <div className="@container">
      <dl className="grid min-w-0 gap-x-4 gap-y-1 @2xl:grid-cols-2">{children}</dl>
    </div>
  );
}

/** A field label that carries the INTERNAL lock glyph (UI.md §10.4). */
export function PrivateLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <LockIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      {children}
    </span>
  );
}
