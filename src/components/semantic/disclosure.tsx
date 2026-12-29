import { ChevronRightIcon } from "lucide-react";

import { cn } from "@/lib/utils";

const TRIGGER = {
  button:
    "inline-flex h-7 w-fit items-center gap-1.5 rounded-md border border-transparent px-2.5 text-sm text-muted-foreground hover:border-input hover:text-foreground focus-visible:outline-offset-2",
  row: "flex w-full items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-foreground focus-visible:-outline-offset-2",
} as const;

/**
 * The one progressive-disclosure trigger in the product.
 *
 * Three screens grew their own `<details>` during the refinement pass —
 * client Overview's "Add details", project Overview's blank-field
 * disclosure and the role card's list — at three sizes, with
 * three hover treatments. A disclosure is a control, so it wears the
 * control box: a 28px ghost trigger with a transparent border that
 * becomes `--input` on hover, control padding, and the standard
 * `outline` focus ring (§9 — never a ring shadow).
 *
 * `<details>`/`<summary>` rather than a button plus state: it is
 * keyboard-operable, announced as an expandable group and, crucially,
 * findable by the browser's find-in-page — which a React-state
 * disclosure is not. It also renders identically on the server, so a
 * card that opens it by default costs no JavaScript.
 *
 * AS A ROW (`variant="row"`, slice 157) it is a line of a list in a card, the
 * whole width of it, for a page of questions: what it opens stands under its
 * words, clear of the arrow.
 *
 * WHOEVER HAS TO KNOW whether it is open (`onOpenChange`, slice 158) is told, however
 * it was opened: by hand, by find-in-page or by a picker inside it. A client
 * component's only, as every handler is.
 */
export function Disclosure({
  label,
  variant = "button",
  open,
  onOpenChange,
  contentClassName,
  className,
  children,
}: {
  /** From t(). The trigger's visible text and its accessible name. */
  label: string;
  variant?: keyof typeof TRIGGER;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  contentClassName?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <details
      data-slot="disclosure"
      open={open}
      onToggle={onOpenChange ? (e) => onOpenChange(e.currentTarget.open) : undefined}
      className={className}
    >
      <summary
        data-slot="disclosure-trigger"
        className={cn(
          "cursor-pointer list-none transition-[color,background-color,border-color] duration-(--dur-instant) ease-out select-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden",
          TRIGGER[variant],
        )}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-(--dur-instant) ease-out [details[open]>summary>&]:rotate-90",
            variant === "row" && "text-muted-foreground",
          )}
        />
        {variant === "row" ? <span className="min-w-0 flex-1">{label}</span> : label}
      </summary>
      <div className={cn(variant === "row" ? "pr-4 pb-4 pl-10" : "mt-3", contentClassName)}>{children}</div>
    </details>
  );
}
