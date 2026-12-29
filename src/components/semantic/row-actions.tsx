"use client";

import { MoreHorizontalIcon, type LucideProps } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { InlineConfirm } from "@/components/inline-confirm";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useReach } from "@/components/use-reach";
import {
  hasEnabledAction,
  rowActionFormData,
  rowActionNeedsConfirm,
  rowActionVariant,
  type RowActionSpec,
} from "@/lib/row-actions";
import { cn } from "@/lib/utils";

/**
 * THE ROW'S ACTIONS (FOUNDER MANDATE 2; UI.md §5.9, §9).
 *
 * A solid `--destructive` button repeated on every row of every table
 * is the highest-chroma object on most pages of this product, and it
 * outranks the row it is meant to serve. The weight moves into a menu:
 * the row keeps at most one quiet 28px ghost icon for its everyday verb
 * (download, open) plus a `⋯` trigger, and destructive items are danger
 * TEXT inside the menu — never a fill.
 *
 * The single solid `--destructive` fill left in the product's resting
 * UI is the "Yes" of the confirmation, which replaces the trailing slot
 * in place (§5.9) rather than opening a modal. `tone: "danger"` cannot
 * be expressed without a `confirm` question: the type refuses it.
 *
 * Everything is reachable by keyboard alone — Radix gives the menu
 * roving focus, type-ahead, Esc and `aria-haspopup`; the trigger is a
 * real button in tab order whose accessible name names the ROW, not
 * merely "Actions".
 */

export type RowAction = RowActionSpec & {
  icon?: React.ComponentType<LucideProps>;
};

export type RowActionsProps = {
  /** Trigger's accessible name, e.g. t("common.actionsFor", {name}). */
  label: string;
  /**
   * At most ONE ghost `size="icon-sm"` icon button — the row's everyday
   * verb. Pass the whole node (a `<form action={…}>`, a `<DownloadForm>`,
   * a link).
   */
  primary?: React.ReactNode;
  items: readonly RowAction[];
  className?: string;
};

export function RowActions({ label, primary, items, className }: RowActionsProps) {
  const [askingKey, setAskingKey] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const reach = useReach();
  const returnFocus = useRef(false);

  const setTrigger = (el: HTMLButtonElement | null) => {
    if (el && returnFocus.current) {
      returnFocus.current = false;
      el.focus();
    }
  };

  const run = (item: RowAction) => {
    item.onSelect?.();
    const action = item.formAction;
    if (!action) return;
    const fd = rowActionFormData(item.hidden);
    startTransition(async () => {
      const r = await reach(() => action(fd));
      if (!r.ok) toast.error(r.message);
      else if (r.caution) toast.warning(r.caution);
    });
  };

  const asking = items.find((item) => item.key === askingKey) ?? null;

  if (asking) {
    return (
      <div
        data-slot="row-actions"
        data-asking={asking.key}
        className={cn("flex items-center justify-end gap-1", className)}
      >
        <InlineConfirm
          trigger="none"
          asking
          onAskingChange={(open, left) => {
            if (open) return;
            returnFocus.current = !left;
            setAskingKey(null);
          }}
          tone={asking.tone === "danger" ? "danger" : "neutral"}
          label={asking.label}
          question={asking.confirm ?? asking.label}
          pending={pending}
          onConfirm={() => {
            returnFocus.current = true;
            setAskingKey(null);
            run(asking);
          }}
        />
      </div>
    );
  }

  return (
    <div
      data-slot="row-actions"
      className={cn("flex items-center justify-end gap-1", className)}
    >
      {primary}
      {/* While a verb is under way it opens nothing, but it keeps the
          keyboard: `disabled` would take no focus (`<InlineConfirm>`). */}
      <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !pending)}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            ref={setTrigger}
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            disabled={!hasEnabledAction(items)}
            aria-disabled={pending || undefined}
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <DropdownMenuItem
                key={item.key}
                // A refused verb carries no danger weight: it cannot act.
                variant={item.disabled ? "default" : rowActionVariant(item)}
                // REFUSED, AND STILL FOCUSABLE — `aria-disabled`, not
                // Radix's `disabled`, which drops the item from the menu's
                // roving focus: its reason would only ever be SEEN, the
                // arrows walking past it and a screen reader never speaking
                // it. The WAI-ARIA menu pattern keeps a disabled item
                // focusable and inert; the press below is swallowed and
                // leaves the menu open. Focused, it keeps both of §9's focus
                // channels (the accent fill and the inset bar) and lifts its
                // label to `--muted-foreground`, because `--fg-disabled`
                // falls below 3:1 on the dark accent fill — the bulk bar's
                // refused target, the same way.
                aria-disabled={item.disabled ? true : undefined}
                className={
                  item.disabled
                    ? cn(
                        "cursor-not-allowed text-fg-disabled focus:text-muted-foreground",
                        item.disabledReason && "h-auto py-1",
                      )
                    : undefined
                }
                onSelect={(event) => {
                  if (item.disabled) {
                    event.preventDefault();
                    return;
                  }
                  if (rowActionNeedsConfirm(item)) {
                    setAskingKey(item.key);
                    return;
                  }
                  run(item);
                }}
              >
                {Icon ? <Icon aria-hidden="true" /> : null}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{item.label}</span>
                  {item.disabled && item.disabledReason ? (
                    // WRAPPED, not truncated: a reason cut off mid-word is
                    // a reason nobody can read either.
                    <span className="max-w-56 text-2xs text-muted-foreground">
                      {item.disabledReason}
                    </span>
                  ) : null}
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
