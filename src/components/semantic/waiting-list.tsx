import type { LucideIcon } from "lucide-react";
import Link from "next/link";

import { JumpLink } from "@/components/jump-link";
import { SectionCard } from "@/components/semantic/section-card";
import { cn } from "@/lib/utils";

export type WaitingRow = {
  readonly key: string;
  readonly icon: LucideIcon;
  readonly text: string;
  /** What of it waits, where the text says only whose it is. */
  readonly detail?: string;
  /** A page, or a `<Place>` on this one ("#about"). */
  readonly href: string;
  /** "since Dec 12", in the reader's words. */
  readonly since?: string;
  readonly late?: boolean;
};

export type WaitingGroup = { readonly key: string; readonly heading: string; readonly rows: readonly WaitingRow[] };

const ROW =
  "flex items-center gap-3 px-4 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

/** To a place on this very page Next goes once, and leaves the keyboard behind (`jump-link.tsx`). */
function RowLink({ row, children }: { row: WaitingRow; children: React.ReactNode }) {
  return row.href.startsWith("#") ? (
    <JumpLink to={row.href.slice(1)} data-waiting={row.key} className={ROW}>
      {children}
    </JumpLink>
  ) : (
    <Link href={row.href} data-waiting={row.key} className={ROW}>
      {children}
    </Link>
  );
}

/**
 * WHAT IS WAITING, AND FOR WHOM: a project's card (slice 156) and a client's (slice
 * 158). First what waits for the agency's own team, then what waits for the client. Only
 * what is true is a line, each line is one link to the place where it is dealt with, and
 * with nothing at all the card says so in one sentence (`nothing`). No counts of what is
 * in order: the facts above say how it goes, this says what to do.
 */
export function WaitingList({
  title,
  groups,
  nothing,
  testId,
  children,
}: {
  title: string;
  groups: readonly WaitingGroup[];
  nothing: string;
  testId: string;
  /** A last line of the card, under a rule of its own. */
  children?: React.ReactNode;
}) {
  const filled = groups.filter((group) => group.rows.length > 0);
  return (
    <SectionCard title={title} contentClassName="p-0">
      <div data-testid={testId}>
        {filled.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">{nothing}</p>
        ) : (
          filled.map((group) => (
            <section key={group.key} data-testid={`${testId}-${group.key}`} className="border-t border-border first:border-t-0">
              {/* An h3, not a landmark: a screen reader walks one card (Home's waiting card). */}
              <h3 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{group.heading}</h3>
              <ul>
                {group.rows.map((row) => (
                  <li key={row.key} className="border-t border-border first:border-t-0">
                    <RowLink row={row}>
                      <row.icon
                        aria-hidden="true"
                        className={cn("size-4 shrink-0", row.late ? "text-(--tone-danger-fg)" : "text-muted-foreground")}
                      />
                      <span className="min-w-0 flex-1 text-sm font-medium wrap-break-word">
                        {row.text}
                        {row.detail ? <span className="block font-normal text-muted-foreground">{row.detail}</span> : null}
                      </span>
                      {row.since ? (
                        <span className={cn("num shrink-0 text-xs", row.late ? "text-(--tone-danger-fg)" : "text-muted-foreground")}>
                          {row.since}
                        </span>
                      ) : null}
                    </RowLink>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        {children ? <p className="border-t border-border px-4 py-2.5 text-sm">{children}</p> : null}
      </div>
    </SectionCard>
  );
}
