/**
 * Member-plane navigation registry (UI.md §3.1; founder decision C120 (a)).
 *
 * THE MENU IS IN GROUPS — Work, Clients, Money, with where one starts above
 * them and what is set up once below — so that a newcomer sees what belongs
 * together. Everything a member does in a day is one click away; what is set
 * up once (the team, the roles, the workspace, one's own account) stands
 * behind `Settings`, on a page of its own that says what each of them is for.
 *
 * Fixed order, no reordering; an entry is HIDDEN (not disabled) when the
 * member lacks its view permission OR its module is closed for the tenant
 * (the kill-switch, the plan, or the tenant's own switch) — the layout
 * resolves visibility with one accessibleCodes() call over `RAIL_CODES`
 * and hands the shell a filtered list. Modules register
 * entries here later (ARC-16 module registry); nothing here is
 * tenant-specific. Icons are names so the registry stays serialisable
 * from server to client.
 */

/** The groups of the menu, in their order. The first and the last carry no heading. */
export const NAV_GROUPS = ["start", "work", "clients", "money", "end"] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];

/** The parts of the Settings page, in their order. */
export const SETTINGS_AREAS = ["you", "company", "work", "clients"] as const;
export type SettingsArea = (typeof SETTINGS_AREAS)[number];

export type NavIcon =
  | "home"
  | "inbox"
  | "search"
  | "notifications"
  | "clients"
  | "projects"
  | "tasks"
  | "calendar"
  | "activity"
  | "time"
  | "files"
  | "vault"
  | "renewals"
  | "invoices"
  | "contracts"
  | "reports"
  | "members"
  | "guide"
  | "settings"
  | "roles"
  | "preferences"
  | "rates"
  | "timeSettings"
  | "vaultSettings"
  | "updateSettings"
  | "invoiceSettings"
  | "contractSettings"
  | "stageSettings"
  | "labelSettings"
  | "templateSettings"
  | "export"
  | "design"
  | "account";

export type NavEntry = {
  id: string;
  /** Key under the `nav` message namespace. */
  labelKey:
    | "home"
    | "inbox"
    | "search"
    | "notifications"
    | "clients"
    | "projects"
    | "tasks"
    | "calendar"
    | "activity"
    | "time"
    | "files"
    | "vault"
    | "renewals"
    | "invoices"
    | "contracts"
    | "reports"
    | "members"
    | "guide"
    | "settings"
    | "roles"
    | "preferences"
    | "rates"
    | "timeSettings"
    | "vaultSettings"
    | "updateSettings"
    | "invoiceSettings"
    | "contractSettings"
    | "stageSettings"
    | "labelSettings"
    | "templateSettings"
    | "export"
    | "design"
    | "account";
  href: string;
  icon: NavIcon;
  /**
   * The group of the menu it stands in. None = it is no part of the menu:
   * the search window and its `G` key still know it (Search, whose place is
   * the box in the header), or it stands on the page of its parent.
   */
  group?: NavGroup;
  /** For what stands behind `Settings`: the part of that page it is in. */
  area?: SettingsArea;
  /** Permission that must be held for the entry to show — on all four
   * gates, so its module must be open too; none = always. */
  permission?: string;
  /** Two-key "go to" sequence shown in the ? overlay and the palette (UI.md §6). */
  goKey?: string;
  /** Renders the unread badge (UI.md §3.1 "Inbox — core; unread badge").
   * Exactly one entry carries it; the shell reads the count off its own
   * required prop rather than guessing from the href. */
  badge?: "inboxUnread";
  /** Shown as a bottom tab on a phone, in the menu's own order; the rest is in `More` (UI.md §3.3). */
  mobileTab?: boolean;
  /** Development-only entry (the design preview): dropped in production. */
  devOnly?: boolean;
  /** What stands behind this entry, on its page (`/settings`). */
  children?: NavEntry[];
};

export const NAV: readonly NavEntry[] = [
  { id: "home", labelKey: "home", href: "/home", icon: "home", group: "start", goKey: "H", mobileTab: true },
  // 2W notifications core: NEVER permission-gated — "notifications core, never
  // entitlement-gated" (DATA_MODEL.md §6.18), and the only rows an inbox can
  // hold are the member's own. Not a phone tab: it lives in `More`, badge and
  // all.
  { id: "inbox", labelKey: "inbox", href: "/inbox", icon: "inbox", group: "start", goKey: "I", badge: "inboxUnread" },

  // ── Work ──────────────────────────────────────────────────────────
  {
    id: "projects",
    labelKey: "projects",
    href: "/projects",
    icon: "projects",
    group: "work",
    permission: "project:view",
    goKey: "P",
    mobileTab: true,
  },
  // Slice 130 (founder decision C107 (a)): every open task in one list, across
  // the projects the member reaches. Gated on the code its read asks first (it
  // also asks `project:view`, as the calendar does). No `G` key (none fits, the
  // calendar's reason). The member's saved views hang under it.
  {
    id: "tasks",
    labelKey: "tasks",
    href: "/tasks",
    icon: "tasks",
    group: "work",
    permission: "work_item:view",
  },
  // Slice 128 (founder decision C105 (a)): the calendar of tasks — every task
  // with a due date across the projects the member reaches. Gated on the code
  // its read asks first (it also asks `project:view`, as Projects does). No
  // `G` key: D, E and L are refused (keymap.test.ts) and no other fits.
  {
    id: "calendar",
    labelKey: "calendar",
    href: "/calendar",
    icon: "calendar",
    group: "work",
    permission: "work_item:view",
  },
  // 2T: hidden without time:track.
  {
    id: "time",
    labelKey: "time",
    href: "/time",
    icon: "time",
    group: "work",
    permission: "time:track",
    goKey: "T",
    mobileTab: true,
  },
  // Slice 133 (founder decision C110 (c)): what happened across the projects
  // the member reaches — work events, newest first, by day. Gated on the code
  // its read asks first (it also asks `project:view`, as Tasks does). No `G`
  // key (A is Account's).
  {
    id: "activity",
    labelKey: "activity",
    href: "/activity",
    icon: "activity",
    group: "work",
    permission: "work_item:view",
  },

  // ── Clients ───────────────────────────────────────────────────────
  {
    id: "clients",
    labelKey: "clients",
    href: "/clients",
    icon: "clients",
    group: "clients",
    permission: "client:view",
    goKey: "C",
    mobileTab: true,
  },
  {
    id: "files",
    labelKey: "files",
    href: "/files",
    icon: "files",
    group: "clients",
    permission: "document:view",
    goKey: "F",
  },
  // 3V slice 86 (§6's `G V`): LOGINS — every login the member's scope reaches,
  // our own first. On `credential:view` across all four gates, so it goes with
  // the vault module; the page behind it is the vault's door, which wants a
  // fresh second factor before the list. (The code goes on saying `vault`,
  // which nobody using the product reads any more: C120 (c).)
  {
    id: "vault",
    labelKey: "vault",
    href: "/vault",
    icon: "vault",
    group: "clients",
    permission: "credential:view",
    goKey: "V",
  },
  // 3V slice 88: RENEWALS (`/expirations`) — what renews, expires or ends soon
  // across every client the member reaches. On `asset:view` across all four
  // gates, so it goes with the vault module; NOT behind the vault's door
  // (logins are only counted there, C54). No `G` key: `G E` stays swallowed
  // (keymap.test.ts).
  {
    id: "renewals",
    labelKey: "renewals",
    href: "/expirations",
    icon: "renewals",
    group: "clients",
    permission: "asset:view",
  },

  // ── Money ─────────────────────────────────────────────────────────
  // Phase 4 slice 107: INVOICES. On `invoice:view` across all four gates, so
  // it goes with the invoicing module. No `G` key: `G I` is the inbox's.
  {
    id: "invoices",
    labelKey: "invoices",
    href: "/invoices",
    icon: "invoices",
    group: "money",
    permission: "invoice:view",
  },
  // Phase 4 slice 112: CONTRACTS (C84). On `contract:view` across all four
  // gates, so it goes with the contracts module.
  {
    id: "contracts",
    labelKey: "contracts",
    href: "/contracts",
    icon: "contracts",
    group: "money",
    permission: "contract:view",
  },
  // Phase 6 slice 116: REPORTS — the project health table (C92). On
  // `report:view_portfolio` across all four gates, so it goes with the
  // reports module; owners and managers by default. No `G` key.
  {
    id: "reports",
    labelKey: "reports",
    href: "/reports",
    icon: "reports",
    group: "money",
    permission: "report:view_portfolio",
  },

  // Slice 157 (founder decision C120 (d)): THE GUIDE, how it all hangs together
  // and how the usual things are done. Everybody has it, and each finds there
  // what they themselves may do (`guide/guide.ts`). No `G` key: `G G` is no word.
  { id: "guide", labelKey: "guide", href: "/guide", icon: "guide", group: "end" },

  // ── What is set up once ───────────────────────────────────────────
  // Behind one entry, on a page of its own (C120 (a)). Everybody has it: their
  // own account and their own notices are there whatever else they may do.
  {
    id: "settings",
    labelKey: "settings",
    href: "/settings",
    icon: "settings",
    group: "end",
    children: [
      { id: "account", labelKey: "account", href: "/account", icon: "account", area: "you", goKey: "A" },
      // No permission: every other Settings page administers the
      // WORKSPACE and is hidden without its code; this one administers
      // one person's own mail, and no seat in this product decides on
      // someone else's behalf whether they are emailed.
      {
        id: "notifications",
        labelKey: "notifications",
        href: "/settings/notifications",
        icon: "notifications",
        area: "you",
      },
      {
        id: "members",
        labelKey: "members",
        href: "/members",
        icon: "members",
        area: "company",
        permission: "member:view",
        goKey: "M",
      },
      { id: "roles", labelKey: "roles", href: "/settings/roles", icon: "roles", area: "company", permission: "role:view" },
      {
        id: "preferences",
        labelKey: "preferences",
        href: "/settings/preferences",
        icon: "preferences",
        area: "company",
        permission: "settings:view",
      },
      {
        id: "export",
        labelKey: "export",
        href: "/settings/export",
        icon: "export",
        area: "company",
        permission: "settings:view",
      },
      // Slice 123 (C99): the workspace's default stages and its labels —
      // each on the code its page asks, so the entry and the page agree.
      {
        id: "stageSettings",
        labelKey: "stageSettings",
        href: "/settings/stages",
        icon: "stageSettings",
        area: "work",
        permission: "workflow:manage",
      },
      {
        id: "labelSettings",
        labelKey: "labelSettings",
        href: "/settings/labels",
        icon: "labelSettings",
        area: "work",
        permission: "label:manage",
      },
      // Slice 124 (C100 (b)): the workspace's project templates — renamed and
      // deleted here, made by "Save as template" on a project. On the code the
      // page asks.
      {
        id: "templateSettings",
        labelKey: "templateSettings",
        href: "/settings/templates",
        icon: "templateSettings",
        area: "work",
        permission: "project_template:manage",
      },
      // Phase 5 slice 105 (C73 (c)): the workspace's progress-update layouts.
      {
        id: "updateSettings",
        labelKey: "updateSettings",
        href: "/settings/updates",
        icon: "updateSettings",
        area: "work",
        permission: "settings:view",
      },
      // 2T: the staff notice and the work types.
      {
        id: "timeSettings",
        labelKey: "timeSettings",
        href: "/settings/time",
        icon: "timeSettings",
        area: "work",
        permission: "settings:view",
      },
      // Phase 3V slice 91: what clients may do with logins, and the share links.
      {
        id: "vaultSettings",
        labelKey: "vaultSettings",
        href: "/settings/vault",
        icon: "vaultSettings",
        area: "clients",
        permission: "settings:view",
      },
      // Bill-rate cards need rate:view_bill.
      {
        id: "rates",
        labelKey: "rates",
        href: "/settings/rates",
        icon: "rates",
        area: "clients",
        permission: "rate:view_bill",
      },
      // Phase 4 slice 107: what the workspace's invoices say about it. On
      // `invoice:view` (all four gates) so it goes with the invoicing module;
      // the page itself also wants `settings:view` (held by the same roles).
      {
        id: "invoiceSettings",
        labelKey: "invoiceSettings",
        href: "/settings/invoicing",
        icon: "invoiceSettings",
        area: "clients",
        permission: "invoice:view",
      },
      // Phase 4 slice 112: the company's contract templates — owners and
      // admins (C84 (g)); the page asks the same code.
      {
        id: "contractSettings",
        labelKey: "contractSettings",
        href: "/settings/contracts",
        icon: "contractSettings",
        area: "clients",
        permission: "contract:manage_templates",
      },
      // The design system preview: every member may open it, and it
      // 404s in production (src/app/(tenant)/(authed)/settings/design).
      { id: "design", labelKey: "design", href: "/settings/design", icon: "design", area: "company", devOnly: true },
    ],
  },

  // 2W search: no entry in the menu, its place is the box in the header
  // (C120 (a)); the search window and `G S` lead to its page. No permission:
  // the page itself gates every kind of result through `requireAccess`, so a
  // member who may read nothing simply gets nothing.
  { id: "search", labelKey: "search", href: "/search", icon: "search", goKey: "S" },
];

/** Every page the menu knows, one after another: an entry, then what stands behind it. */
export const flatNav = (entries: readonly NavEntry[]): NavEntry[] =>
  entries.flatMap((e) => [e, ...(e.children ? flatNav(e.children) : [])]);

/** What stands behind `Settings`: the page at `/settings` lists it, part by part. */
export const SETTINGS: readonly NavEntry[] = NAV.find((e) => e.id === "settings")!.children!;

const permissionsOf = (entries: readonly NavEntry[]): string[] =>
  entries.flatMap((e) => [
    ...(e.permission ? [e.permission] : []),
    ...(e.children ? permissionsOf(e.children) : []),
  ]);

/**
 * Every code the shell asks about on each render, in ONE call: the
 * entries' PLUS the shell's own — the global `C` is a key, not a
 * nav entry, and it needs `work_item:create` and `project:view` (the
 * layout says why both), and its dialog offers "Client can see" only to
 * a member holding `work_item:change_visibility` (slice 73, C38).
 * Exported so a test can ask exactly what the layout asks.
 */
export const RAIL_CODES: readonly string[] = [
  ...new Set([...permissionsOf(NAV), "work_item:create", "project:view", "work_item:change_visibility"]),
];

/** The codes of what stands behind `Settings`: what its page asks about. */
export const SETTINGS_CODES: readonly string[] = [...new Set(permissionsOf(SETTINGS))];

/**
 * Filter the registry by a "may see" predicate. A parent with children
 * survives only if at least one child survives.
 */
export function visibleNav(
  entries: readonly NavEntry[],
  allowed: (permission: string) => boolean,
): NavEntry[] {
  const out: NavEntry[] = [];
  const isProduction = process.env.NODE_ENV === "production";
  for (const e of entries) {
    if (e.devOnly && isProduction) continue;
    if (e.permission && !allowed(e.permission)) continue;
    if (e.children) {
      const children = visibleNav(e.children, allowed);
      if (children.length === 0) continue;
      out.push({ ...e, children });
    } else {
      out.push(e);
    }
  }
  return out;
}
