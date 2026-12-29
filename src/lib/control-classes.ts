import { cn } from "@/lib/utils";

/**
 * IN A TABLE CELL THE BOX COVERS THE CELL'S OWN PADDING (UI.md §5.11). The cell keeps 8px
 * on both sides already. A box with 11 more of its own set every value 11px to the right
 * of its heading, made its column 22px wider than its words, and left a number at the
 * left of a column whose heading stands at the right. So there it reaches over that
 * padding, and its border and `px-1.75` are the same 8px: the words begin, or end, where
 * the heading does. In the first column that is the table's very edge, so the focus ring
 * is drawn inside the box.
 *
 * Asked of the CELL (`in-[td]`) and not of `density="table"`: rows that are no tables
 * are as dense (an agreement, a login), and the labels beside them have the box's inset.
 */
export const CELL_CONTROL = "in-[td]:px-1.75 in-[td]:focus-visible:-outline-offset-2";

/** How far such a box reaches: for its outermost element, which is the control itself where nothing stands round it. */
export const cellReach = (o: { fit?: boolean; align?: "start" | "end" } = {}): string =>
  cn(
    o.fit ? "in-[td]:max-w-[calc(100%+--spacing(4))]" : "in-[td]:w-[calc(100%+--spacing(4))]",
    o.fit && o.align === "end" ? "in-[td]:-mr-2 in-[td]:ml-auto" : "in-[td]:-mx-2",
  );

/**
 * The §5.11 resting control box, shared by `InlineEdit`'s rest button
 * and `PropertyPicker`'s trigger — the two controls whose rest state IS
 * the value as text (Founder Mandate 1).
 *
 * It lives in `lib` rather than being exported from `inline-edit.tsx`
 * because that module is `"use client"`, and a client module's exported
 * constant interpolated into a SERVER component's `className` becomes a
 * throwing client reference — the standing trap, and the same reason
 * `src/lib/work-view/params.ts` carries no directive. Keeping the
 * geometry here means slice 6's four pickers cannot each invent their
 * own.
 */
export const restBoxClass = (o: {
  density?: "default" | "table";
  fit?: boolean;
  align?: "start" | "end";
}): string =>
  cn(
    "flex min-w-0 items-center gap-1.5 rounded-md border bg-clip-padding px-2.5 text-sm",
    CELL_CONTROL,
    o.fit ? "w-fit max-w-full" : "w-full",
    o.density === "table" ? "h-7" : "h-8",
    o.align === "end" && "justify-end text-right",
  );

/** What a resting value that can be changed looks like in that box: plain text until the pointer or the keyboard is on it. */
export const REST_TRIGGER =
  "border-transparent bg-transparent text-left text-foreground transition-[background-color,border-color] duration-(--dur-instant) ease-out hover:border-input hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * One day of `CalendarGrid` (UI.md §9). Lives here, directive-free, for
 * the same reason `restBoxClass` does.
 *
 * · rest — `text-foreground` (≥ 4.5 on `--popover`); outside the month
 *   `text-muted-foreground`, never an opacity.
 * · hover — `bg-accent`, and only for an UNSELECTED day, so hovering
 *   never erases the selection.
 * · focus — a 2px `outline-ring` at a NEGATIVE offset: the popover is
 *   `overflow-hidden` and would clip a positive one. A negative ring
 *   covers the day's own 1px border and the outer pixel of its fill.
 * · selected — brand-tone fill + tone text + weight + a
 *   `--tone-brand-line` border, plus `aria-selected` on the cell. The
 *   LINE is the selection's only boundary of ≥ 3:1 (`contrast.test.ts`
 *   gates every `--tone-*-line` on `--popover`): the tint alone is about
 *   1.02:1 on the dark popover, fainter than the hover fill, so without
 *   it a hovered day read as the selected one. But at the default hue
 *   the line is the ring's own indigo, and a focused selected day — the
 *   first day Tab reaches whenever a date is set — read only as its
 *   border thickening by 1px. So `focus-visible:border-transparent`:
 *   while focused the line steps aside and the ring lands wholly on
 *   `--tone-brand-bg` ("--ring is >= 3:1 on --tone-brand-bg"). Never
 *   `bg-primary`, where the ring would vanish into the fill.
 * · today — an UNDERLINE plus `aria-current="date"`: a shape cue that
 *   survives on the selected day and that the ring never covers, where a
 *   "today" border would sit exactly under the ring and a fill would be
 *   the same slate as hover.
 */
export const calendarDayClass = (o: { outside: boolean; today: boolean; selected: boolean }): string =>
  cn(
    "inline-flex size-7 items-center justify-center rounded-md border border-transparent text-sm num",
    "transition-colors duration-(--dur-instant) ease-out",
    "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
    o.selected
      ? "border-(--tone-brand-line) bg-(--tone-brand-bg) font-semibold text-(--tone-brand-fg) focus-visible:border-transparent"
      : cn("hover:bg-accent hover:text-accent-foreground", o.outside ? "text-muted-foreground" : "text-foreground"),
    o.today && "underline decoration-2 underline-offset-4",
  );
