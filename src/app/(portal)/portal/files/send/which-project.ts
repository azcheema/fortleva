/** "No particular project": a choice of its own, so that one still to be made (`""`) is never taken for it. */
export const NO_PROJECT = "none";

/**
 * What the picker starts on: the project whose page they came from, else the one they
 * had picked before they looked elsewhere, else none. Either may be closed to them by
 * now, on a page that has stood open since yesterday: then they are asked, as on a
 * request. Its files would go to the company without a word, and what is sent cannot be
 * taken back.
 */
export function startingProject(about: string, kept: string | null, open: readonly { readonly id: string }[]): string {
  const meant = about !== "" ? about : (kept ?? NO_PROJECT);
  return meant === NO_PROJECT || open.some((project) => project.id === meant) ? meant : "";
}
