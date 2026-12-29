import { LockIcon } from "lucide-react";

/**
 * Labelled properties of a project, on its Overview and on its Settings page: the
 * term on the left, the value on the right. A definition list, not a stack of boxes
 * — a value is text until somebody decides to change it (founder mandate 1).
 *
 * The two stand side by side where the CARD has the room, never the window: on the
 * Overview the card is a side column.
 */
export function PropList({ children }: { children: React.ReactNode }) {
  return (
    <div className="@container">
      <dl className="flex flex-col">{children}</dl>
    </div>
  );
}

export function Prop({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-center gap-x-3 gap-y-0.5 py-0.5 @min-[16rem]:grid-cols-[7rem_minmax(0,1fr)] @md:grid-cols-[9rem_minmax(0,1fr)]">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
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
