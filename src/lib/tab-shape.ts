export type TabShape = "overview" | "board" | "rows";

/**
 * What the page behind a client's or a project's tab looks like, by its address alone
 * (`/projects/ACME/board`): all that is known while it loads. The address without a tab
 * is the first page. Only the board looks like nothing else; the rest are cards with rows.
 */
export function tabShape(pathname: string): TabShape {
  const tab = pathname.split("/").filter(Boolean)[2];
  if (tab === undefined) return "overview";
  return tab === "board" ? "board" : "rows";
}
