"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

import { Sheet, SheetContent } from "@/components/ui/sheet";
import { canFetchPages } from "@/lib/action-failure";

/**
 * The item side-peek's shell (UI.md §5.4, started minimal in 2W-B): a
 * right sheet the server renders INTO — the content stays a server
 * component; this wrapper only owns open/close. Closing navigates back
 * to the surface's own URL (the peek IS the `?item=` param, so every
 * peek is a link and Back closes it too).
 *
 * WITH NOBODY TO ANSWER (`canFetchPages`) ONLY THE ADDRESS CHANGES, and the peek
 * is open for as long as the address names a task. Next answers a page it
 * cannot fetch by sending the browser there, whose own error page would take
 * the list behind the peek, and every word kept in this tab
 * (`src/lib/kept-text.ts`), with it.
 */
export function PeekShell({
  returnHref,
  children,
}: {
  returnHref: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const open = useSearchParams().has("item");
  const [, startTransition] = useTransition();
  const close = () => {
    if (canFetchPages()) startTransition(() => router.push(returnHref, { scroll: false }));
    else window.history.pushState(null, "", returnHref);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <SheetContent
        side="right"
        data-testid="item-peek"
        className="overflow-y-auto data-[side=right]:w-full sm:data-[side=right]:max-w-xl"
      >
        {children}
      </SheetContent>
    </Sheet>
  );
}

/**
 * Whether a task is open beside a list, whose keys then rest: as the page was
 * drawn, until the address alone has changed (above).
 */
export const usePeekOpen = (drawn: boolean): boolean => useSearchParams().has("item") && drawn;
