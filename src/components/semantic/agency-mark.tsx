import { entityInitials } from "@/lib/entity-color";

/**
 * THE AGENCY'S MARK ON THE PAGES ITS CLIENTS SEE (slice 151; founder decision
 * C119 (a): its name everywhere, and no logo): its initials on the accent, where
 * a logo would stand. Decorative, as `<EntityTile>` is: the name is beside it.
 */
export function AgencyMark({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      data-slot="agency-mark"
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground"
    >
      {entityInitials(name)}
    </span>
  );
}
