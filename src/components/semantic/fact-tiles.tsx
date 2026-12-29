import { PlusIcon } from "lucide-react";
import Link from "next/link";

import { cn } from "@/lib/utils";

export type Fact = {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly value: React.ReactNode;
  readonly detail: string | null;
  /** Said by the words as well; the colour only carries it further. */
  readonly tone?: "caution" | "danger";
  /** Nothing is there yet, and the value is what to do about it. */
  readonly ghost?: boolean;
  /** 0–1: how much of it is done or used, as a thin line under the words that say so. In the fact's tone only where the share is what the tone is about. */
  readonly bar?: { readonly share: number; readonly toned?: boolean };
};

/**
 * The strip's columns, by how many facts this reader has and by the room the strip
 * stands in, never by the window: the menu takes a part of it. The last of an odd
 * number fills its row.
 */
const COLUMNS: Readonly<Record<number, string>> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-2 @2xl:grid-cols-3 [&>:last-child]:col-span-2 @2xl:[&>:last-child]:col-span-1",
  4: "grid-cols-2 @4xl:grid-cols-4",
  5: "grid-cols-2 [&>:last-child]:col-span-2 @2xl:grid-cols-3 @4xl:grid-cols-5 @4xl:[&>:last-child]:col-span-1",
};

const barTone = ({ bar, tone }: Fact): string =>
  bar?.toned
    ? tone === "danger"
      ? "bg-(--tone-danger-line)"
      : tone === "caution"
        ? "bg-(--tone-caution-line)"
        : "bg-(--tone-neutral-line)"
    : (bar?.share ?? 0) >= 1
      ? "bg-(--tone-success-line)"
      : "bg-(--tone-neutral-line)";

/**
 * HOW SOMETHING STANDS, IN AT MOST FIVE FACTS: the top of a project's page (slice
 * 156) and of a client's (slice 158), one strip, so that who has learned one has
 * learned both. Each fact is a link to the page that has the rest, so the strip is
 * also the shortest way in for somebody who does not know the tabs yet.
 *
 * What is not there yet is a dashed tile with the verb in it (Home's timer tile does
 * the same): a new page then says how to begin, and stops saying it when it is done.
 * A fact the reader may not know is left out, never "none".
 */
export function FactTiles({ label, facts, testId }: { label: string; facts: readonly Fact[]; testId: string }) {
  if (facts.length === 0) return null;
  return (
    <div className="@container">
      <ul aria-label={label} className={cn("grid gap-3", COLUMNS[facts.length])} data-testid={testId}>
        {facts.map((fact) => (
          <li key={fact.key} className="min-w-0">
            <Link
              href={fact.href}
              data-fact={fact.key}
              className={cn(
                "flex h-full flex-col gap-1 rounded-card border border-border bg-card p-3 transition-colors duration-(--dur-instant) ease-out hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-4",
                fact.ghost && "border-dashed bg-transparent",
              )}
            >
              <span className="eyebrow text-muted-foreground">{fact.label}</span>
              <span
                className={cn(
                  "min-w-0",
                  fact.ghost
                    ? "inline-flex items-start gap-1.5 text-sm font-medium text-muted-foreground"
                    : "num line-clamp-2 text-lg font-semibold wrap-break-word text-foreground",
                )}
              >
                {fact.ghost ? <PlusIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : null}
                {fact.value}
              </span>
              {fact.detail ? (
                <span
                  className={cn(
                    "text-xs wrap-break-word text-muted-foreground",
                    fact.tone === "caution" && "text-(--tone-caution-fg)",
                    fact.tone === "danger" && "text-(--tone-danger-fg)",
                  )}
                >
                  {fact.detail}
                </span>
              ) : null}
              {fact.bar ? (
                <span aria-hidden="true" className="mt-auto block pt-2">
                  <span className="block h-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className={cn("block h-full rounded-full", barTone(fact))}
                      style={{ inlineSize: `${Math.round(Math.min(1, Math.max(0, fact.bar.share)) * 100)}%` }}
                    />
                  </span>
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
