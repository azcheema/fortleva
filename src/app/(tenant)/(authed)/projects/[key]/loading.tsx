import { SectionCard } from "@/components/semantic";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * A loading boundary INSIDE the project shell, so the h1, the entity
 * mark, the status badge and the tab strip the layout has already
 * rendered stay on screen while a tab loads. Without it the route-level
 * (authed)/loading.tsx greys out the whole page, including chrome that
 * is not being fetched at all.
 *
 * The shape matches the Overview it most often replaces (slice 156): the
 * facts across, the card of what waits, and beside it what the project is,
 * not a generic four-column table (§10.9).
 */
export default function ProjectLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div className="@container">
        <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-3 @4xl:grid-cols-5 [&>:last-child]:col-span-2 @4xl:[&>:last-child]:col-span-1">
          {[0, 1, 2, 3, 4].map((i) => (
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
