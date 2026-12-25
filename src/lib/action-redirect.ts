/**
 * Next rejects a server action's promise with its redirect (a step-up, a
 * workspace that has to be picked again), then navigates by itself — so a
 * client `catch` around an action call must let it pass silently rather than
 * toast a failure over a page that is already leaving. `useReach` does; a
 * caller with a `catch` of its own asks here. A session that has ended is not
 * one of these: `action-failure.ts`.
 */
export const isActionRedirect = (e: unknown): boolean => {
  const digest = typeof e === "object" && e !== null ? (e as { digest?: unknown }).digest : undefined;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
};
