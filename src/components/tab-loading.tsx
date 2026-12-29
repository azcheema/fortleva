"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { SectionCard } from "@/components/semantic";
import { Skeleton } from "@/components/ui/skeleton";
import { tabShape } from "@/lib/tab-shape";

/** As `FactTiles` places them; written out because Tailwind reads the source, not the number. */
const FACTS = {
  4: "grid grid-cols-2 gap-3 @4xl:grid-cols-4",
  5: "grid grid-cols-2 gap-3 [&>:last-child]:col-span-2 @2xl:grid-cols-3 @4xl:grid-cols-5 @4xl:[&>:last-child]:col-span-1",
} as const;

/** The first page of a client or a project: the facts across, what waits, and beside it what it is. */
function OverviewShape({ facts }: { facts: keyof typeof FACTS }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="@container">
        <div className={FACTS[facts]}>
          {Array.from({ length: facts }, (_, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-card border border-border bg-card p-3 sm:p-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-6 w-20" />
              <Skeleton className="h-3 w-full max-w-32" />
            </div>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <SectionCard>
            <div className="flex flex-col gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="size-4 shrink-0" />
                  <Skeleton className="h-4 w-full max-w-96" />
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
        <SectionCard>
          <div className="flex flex-col gap-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-full max-w-40" />
              </div>
            ))}
          </div>
        </SectionCard>
      </div>
    </div>
  );
}

/** The board's columns, as wide and as far apart as they will be. */
function BoardShape() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-8 w-80 max-w-full" />
      <div className="grid grid-cols-1 gap-3 overflow-hidden md:auto-cols-[minmax(16rem,1fr)] md:grid-flow-col md:grid-cols-none">
        {[1, 3, 2, 1, 2].map((cards, i) => (
          <div key={i} className="flex flex-col rounded-card border border-border bg-card">
            <div className="flex h-9 items-center border-b border-border px-3">
              <Skeleton className="h-3.5 w-24" />
            </div>
            <div className="flex flex-col gap-2 p-2">
              {Array.from({ length: cards }, (_, j) => (
                <div key={j} className="flex flex-col gap-2 rounded-md border border-border p-2.5">
                  <Skeleton className="h-3 w-14" />
                  <Skeleton className="h-4 w-full max-w-44" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Everything else is a card with rows in it. */
function RowsShape() {
  return (
    <SectionCard contentClassName="p-0">
      <div className="border-b border-border p-4">
        <Skeleton className="h-5 w-32" />
      </div>
      <div className="divide-y divide-border">
        {["w-44", "w-56", "w-36", "w-48", "w-40"].map((width) => (
          <div key={width} className="row-h flex items-center gap-6 px-4">
            <Skeleton className={`h-3 ${width}`} />
            <Skeleton className="ml-auto h-3 w-16" />
          </div>
        ))}
      </div>
    </SectionCard>
  );
}

/**
 * WHAT STANDS UNDER THE TABS OF A CLIENT OR A PROJECT while the one pressed loads
 * (UI.md §10.9). Its header and its tabs stay: `loading.tsx` lies inside their frame.
 *
 * Next has ONE loading page for all the tabs, and shows it from the press to the answer.
 * So this asks the address which of them it stands for: the first page's facts and cards
 * flashed before the board and before every list (slice 158).
 */
export function TabLoading({ facts }: { facts: keyof typeof FACTS }) {
  const t = useTranslations("common");
  const shape = tabShape(usePathname());
  return (
    <div role="status" aria-label={t("loading")} aria-busy="true" data-testid="tab-loading" data-shape={shape}>
      {shape === "overview" ? <OverviewShape facts={facts} /> : shape === "board" ? <BoardShape /> : <RowsShape />}
    </div>
  );
}
