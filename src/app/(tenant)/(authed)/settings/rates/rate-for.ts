import { addDays } from "@/lib/week";
import type { RateCardView } from "@/modules/time";

/**
 * When a rate applies, and what a new one meets on its first day (slice 158): one answer for
 * the form, which says it before the rate is added, and for the two pages that list them.
 */

/** What a rate is for: everyone, or the member, project or agreement it names. */
export type RateFor = Pick<RateCardView, "scope" | "memberId" | "projectId" | "serviceId">;
/** Its days: from the first, up to the one it no longer applies on; null for no end. */
type Days = Pick<RateCardView, "effectiveFrom" | "effectiveTo">;
export type RateDays = RateFor & Days;

/** Applies today, not yet, no more, or on no day at all: the order they are listed in. */
export const STANDINGS = ["now", "later", "past", "never"] as const;
export type RateStanding = (typeof STANDINGS)[number];

export const standingOn = (today: string, { effectiveFrom, effectiveTo }: Days): RateStanding => {
  if (effectiveTo !== null && effectiveTo <= effectiveFrom) return "never";
  if (effectiveTo !== null && effectiveTo <= today) return "past";
  return effectiveFrom > today ? "later" : "now";
};

/** What a new rate can meet: those with a day at all, and no more of them than the form needs. */
export const daysOf = (cards: readonly RateCardView[]): RateDays[] =>
  cards.flatMap(({ scope, memberId, projectId, serviceId, effectiveFrom, effectiveTo }) =>
    effectiveTo !== null && effectiveTo <= effectiveFrom ? [] : [{ scope, memberId, projectId, serviceId, effectiveFrom, effectiveTo }],
  );

/**
 * What a new one for `what` meets when it begins on `day`, by `createRateCard`'s own rule: the
 * one it takes over from, begun earlier or on the same day; the last day that one was to have,
 * where the new one goes on after it; and the day the next one begins.
 */
export function metOn(
  day: string,
  what: RateFor,
  rates: readonly RateDays[],
): { readonly takesOver: "earlier" | "sameDay" | null; readonly outlasts: string | null; readonly next: string | null } {
  const same = rates.filter(
    (r) =>
      r.scope === what.scope &&
      r.memberId === what.memberId &&
      r.projectId === what.projectId &&
      r.serviceId === what.serviceId,
  );
  const there = same.find((r) => r.effectiveFrom <= day && (r.effectiveTo === null || r.effectiveTo > day));
  const next = same.map((r) => r.effectiveFrom).filter((from) => from > day).sort()[0] ?? null;
  const ended = there?.effectiveTo ?? null;
  return {
    takesOver: there === undefined ? null : there.effectiveFrom === day ? "sameDay" : "earlier",
    outlasts: ended !== null && (next === null || ended < next) ? addDays(ended, -1) : null,
    next,
  };
}
