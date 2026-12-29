import { cn } from "@/lib/utils";

/**
 * The one boxed surface in the product. It replaces both the raw <Card>
 * uses and the hand-rolled `rounded-md border border-border` wrappers,
 * so every screen has exactly one surface language: --card fill, 1px
 * hairline, 10px radius, 16px rhythm (12px at size="sm"), no shadow.
 *
 * A FLUSH body (`contentClassName="p-0"`, for a table that runs edge to
 * edge) gives an `EmptyState` standing directly in it the card's own side
 * padding back: without one, the words that stood in the table's place
 * were flush against the border on four pages (slice 150). The visual
 * walk's `flushText` rule measures it.
 */
export function SectionCard({
  id,
  title,
  titleAs: Title = "h2",
  description,
  actions,
  size = "default",
  contentClassName,
  className,
  children,
}: {
  /** Anchor target, so a page can link to the card ("#new-project"). It then stops below the header, which stays at the top. */
  id?: string;
  title?: React.ReactNode;
  /** A card under a heading of its own part of the page is an h3; it looks the same. */
  titleAs?: "h2" | "h3";
  description?: React.ReactNode;
  actions?: React.ReactNode;
  size?: "default" | "sm";
  contentClassName?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const pad = size === "sm" ? "p-3" : "p-4";
  const flush = (contentClassName ?? "").split(/\s+/).includes("p-0");
  return (
    <section
      id={id}
      data-slot="section-card"
      data-size={size}
      className={cn(
        "overflow-hidden rounded-card border border-border bg-card text-card-foreground",
        id && "scroll-mt-16",
        className,
      )}
    >
      {title || description || actions ? (
        <header
          className={cn(
            "flex flex-wrap items-start justify-between gap-2 border-b border-border",
            pad,
          )}
        >
          <div className="min-w-0">
            {title ? (
              <Title
                className={cn(
                  "font-semibold text-foreground",
                  size === "sm" ? "text-base" : "text-lg",
                )}
              >
                {title}
              </Title>
            ) : null}
            {description ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {actions ? (
            // Never wider than the card: a select is as wide as its longest option, and a client's long name
            // pushed the invoice list's off a phone's edge (slice 154). It narrows, and buttons go below each other.
            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>
          ) : null}
        </header>
      ) : null}
      <div
        className={cn(
          pad,
          contentClassName,
          flush && (size === "sm" ? "[&>[data-slot=empty-state]]:mx-3" : "[&>[data-slot=empty-state]]:mx-4"),
        )}
      >
        {children}
      </div>
    </section>
  );
}
