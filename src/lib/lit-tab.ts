/** What of a tab decides whether it is the current one. */
export type TabRule = {
  readonly href: string;
  readonly exact?: boolean;
  /** Sibling routes this tab also owns (a sub-view living outside its path prefix). */
  readonly also?: readonly string[];
  /**
   * Overrides the pathname comparison. Tabs that differ only by a query
   * param (`/inbox?filter=archived`) all share one pathname, so the
   * server — which already parsed the param to build the page — says
   * which one is current. Omitted, the pathname decides.
   */
  readonly active?: boolean;
};

/** Whether the tab is the current one at an address (`TabNav`). */
export function isLitTab(tab: TabRule, pathname: string): boolean {
  const owns = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  return tab.active ?? ((tab.exact ? pathname === tab.href : owns(tab.href)) || (tab.also ?? []).some(owns));
}
