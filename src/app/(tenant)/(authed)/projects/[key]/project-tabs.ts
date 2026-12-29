import type { TabLink } from "@/components/tab-nav";

/** The tabs only some readers have; each of those pages holds its own gate as well (UI.md §3.1). */
export type ProjectTabCaps = {
  readonly files: boolean;
  readonly logins: boolean;
  readonly time: boolean;
  readonly portal: boolean;
};

export type ProjectTabKey = "overview" | "tasks" | "timeline" | "updates" | "files" | "vault" | "time" | "portal";

/**
 * A PROJECT'S EIGHT TABS, in the founder's order (slice 156; C120 (b)): Overview ·
 * Tasks · Milestones · Updates · Files · Logins · Time · Client portal. There were
 * eleven, and three of them were the same tasks.
 *
 * WHAT WAS A TAB STAYS AN ADDRESS: the board, the list and the client's requests are
 * one tab with a switch (`TasksSwitch`), the team stands on the Overview, and what a
 * project is set up with is a page of its own under it. A page that is no tab lights
 * the one it belongs to, or the strip says that one is nowhere.
 *
 * Files, Logins, Time and Client portal are left out for a reader who may not open
 * them, never greyed. The other four are always there (`layout.tsx`).
 */
export function projectTabs(base: string, may: ProjectTabCaps, label: (key: ProjectTabKey) => string): TabLink[] {
  return [
    { href: base, label: label("overview"), exact: true, also: [`${base}/settings`] },
    {
      href: `${base}/board`,
      label: label("tasks"),
      also: ["backlog", "triage", "items", "import", "deleted", "stages"].map((page) => `${base}/${page}`),
    },
    { href: `${base}/timeline`, label: label("timeline") },
    { href: `${base}/updates`, label: label("updates") },
    ...(may.files ? [{ href: `${base}/files`, label: label("files") }] : []),
    ...(may.logins ? [{ href: `${base}/vault`, label: label("vault") }] : []),
    // The money page is a part of Time's (UI.md §3.1).
    ...(may.time ? [{ href: `${base}/time`, label: label("time"), also: [`${base}/money`] }] : []),
    ...(may.portal ? [{ href: `${base}/portal`, label: label("portal") }] : []),
  ];
}
