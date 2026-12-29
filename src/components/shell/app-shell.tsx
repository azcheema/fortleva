"use client";

import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  KeyboardIcon,
  LogOutIcon,
  MenuIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SearchIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";

import { flatNav, NAV_GROUPS, type NavEntry, type NavGroup } from "@/app/(tenant)/(authed)/nav";
import type { TimerPillState } from "@/app/(tenant)/(authed)/time/actions";
import { authClient } from "@/auth/client";
import { KeyboardHint } from "@/components/semantic/keyboard-hint";
import { clearPwaCaches } from "@/components/shell/pwa-register";
import { ThemeToggle } from "@/components/semantic/theme-toggle";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFocusReturn } from "@/components/ui/use-focus-return";
import { useReach } from "@/components/use-reach";
import { endWords } from "@/lib/kept-text";
import type { SavedViewLink } from "@/lib/saved-view-plan";
import type { ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";

import { CommandPalette } from "./command-palette";
import { NavIcon } from "./nav-icon";
import { ShortcutsOverlay } from "./shortcuts-overlay";
import { QuickCreate } from "./quick-create";
import { SavedViewsNav } from "./saved-views-nav";
import { StopConfirm } from "./stop-confirm";
import { ReachPlace } from "./reach-place";
import { ReadAgain } from "./read-again";
import { WorkspaceWatch } from "./workspace-watch";
import { TimerPill } from "./timer-pill";
import { useGlobalHotkeys } from "./use-hotkeys";

const RAIL_KEY = "flv.rail.collapsed";
const RAIL_EVENT = "flv:rail";

const readRail = (): boolean => window.localStorage.getItem(RAIL_KEY) === "1";
const writeRail = (collapsed: boolean): void => {
  window.localStorage.setItem(RAIL_KEY, collapsed ? "1" : "0");
  window.dispatchEvent(new Event(RAIL_EVENT));
};
const subscribeRail = (cb: () => void): (() => void) => {
  window.addEventListener(RAIL_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(RAIL_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};

type ShellUser = { name: string; email: string };

/**
 * The mobile tab. The current-tab indicator sits INSIDE the bar's
 * padding box (`top-1`): drawn on the bar's own top hairline it read as
 * a stray 2px segment floating over the content above it.
 */
const TAB =
  "relative flex flex-1 flex-col items-center justify-center gap-0.5 text-2xs text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const TAB_CURRENT =
  "font-semibold text-foreground before:absolute before:inset-x-4 before:top-1 before:h-0.5 before:rounded-full before:bg-primary";

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");

const isActive = (pathname: string, href: string): boolean =>
  pathname === href || pathname.startsWith(`${href}/`);

/** An entry is where you are on its own page, on the pages below it, and on those that stand behind it (Settings). */
const holdsPage = (pathname: string, entry: NavEntry): boolean =>
  isActive(pathname, entry.href) || (entry.children ?? []).some((c) => holdsPage(pathname, c));

/** The groups' headings; where one starts and what is set up once have none (C120 (a)). */
const GROUP_HEADING = {
  start: null,
  work: "groupWork",
  clients: "groupClients",
  money: "groupMoney",
  end: null,
} as const satisfies Record<NavGroup, string | null>;

/**
 * Member-plane app shell (UI.md §3, ARC-15). The menu stands in groups with a
 * heading each (`nav.ts`); folded, a hairline stands where a heading was. The
 * rail RECEDES — it is
 * darker than the canvas in both themes — and it is collapsible at
 * every breakpoint from 768px up, not only above 1280px, so the
 * 768-1280 band is no longer permanently icon-only with no escape.
 *
 * The active nav item carries three channels at once: aria-current, a
 * 2px indicator bar and a colour change.
 */
export function AppShell({
  nav,
  tenantName,
  activeTenantId,
  activeTenantAt,
  canCreateTask,
  canShareTask,
  user,
  theme,
  onSwitchLocale,
  timer,
  unreadInbox,
  workspaceCount,
  savedViews,
  children,
}: {
  nav: readonly NavEntry[];
  tenantName: string | null;
  /**
   * The workspace the SERVER resolved for this render — REQUIRED
   * (`null` = this member is in none), for the reason `timer` and
   * `unreadInbox` are: state a shared component must reflect is a prop,
   * never a default. `<WorkspaceWatch>` compares it against what the
   * member's other tabs say, and a fence that quietly defaults to
   * "nothing to watch" is not a fence (see `src/lib/workspace-watch.ts`).
   */
  activeTenantId: string | null;
  /**
   * WHEN the server resolved it — the instant tabs order themselves by,
   * as an ISO string, the product's `serverNow` convention (§ every
   * other live clock): one clock, the server's, for every tab of every
   * session, and a value rather than a `Date.now()` in render.
   */
  activeTenantAt: string;
  /**
   * May this member create a task at all (`work_item:create`)? REQUIRED,
   * like every other piece of state the shell mirrors: it decides only
   * whether the global `C` is OFFERED — the picker shows what the
   * member's scope allows and `createItem` refuses server-side either
   * way — and a `false` default would silently take a shipped key away.
   */
  canCreateTask: boolean;
  /**
   * May this member create a task the client sees from the start
   * (`work_item:change_visibility`, founder decision C38)? REQUIRED: it
   * decides whether quick create OFFERS "Client can see"; `createItem`
   * refuses the share without it either way.
   */
  canShareTask: boolean;
  user: ShellUser;
  /** Preference the server rendered <html> with (src/lib/theme-server). */
  theme: ThemePreference;
  onSwitchLocale: (locale: string) => Promise<void>;
  /** The time module's server snapshot for the pill — REQUIRED (null = no
   * time:track / module off): state a shared component mirrors is never a
   * default (PLAN.md standing trap), so a new layout cannot silently lose it. */
  timer: TimerPillState | null;
  /** Unread notifications for THIS member — REQUIRED (0 = none), for the
   * same reason `timer` is: state a shared component must reflect is a
   * prop, never a default, or a new layout silently loses the badge. */
  unreadInbox: number;
  /**
   * How many workspaces this USER belongs to, active or suspended —
   * REQUIRED (0 = none), for the same reason the two above are. The
   * account menu offers "Switch workspace" only above 1: with a single
   * membership `/dashboard` is a picker with nothing to pick, and rule 8
   * says it is the picker "only for > 1 membership". The route itself
   * stays reachable — a member with NO active membership is redirected
   * there by `requireTenantContext`, and it is the only surface that
   * shows a SUSPENDED membership's status.
   */
  workspaceCount: number;
  /**
   * The member's own saved views (slice 136, C113), drawn under Tasks —
   * REQUIRED (`[]` = none), for the reason `unreadInbox` is: state a shared
   * component must reflect is a prop, never a default, or a new layout
   * silently loses the menu's views.
   */
  savedViews: readonly SavedViewLink[];
  children: React.ReactNode;
}) {
  const t = useTranslations("nav");
  const tShell = useTranslations("shell");
  const tCommon = useTranslations("common");
  const pathname = usePathname();
  const router = useRouter();
  const reach = useReach();
  const [, startTransition] = useTransition();

  // Rail state lives in localStorage; read via useSyncExternalStore so the
  // server render (no storage) and the client agree without an effect.
  const collapsed = useSyncExternalStore(subscribeRail, readRail, () => false);
  const toggleRail = () => writeRail(!collapsed);
  // The palette's open state AND whether it may offer "On this page"
  // rows (`paletteOffersPageRows` in `@/lib/keymap`), held in ONE state
  // so ⌘K stays a functional toggle. `pageRows` is set when the palette
  // OPENS and left alone on close. Resetting it on close would make the
  // rows vanish mid fade-out whenever ⌘K closes the palette from its own
  // input, and that input is a menu layer.
  //
  // A header button always opens it WITH page rows. Radix disables
  // outside pointer events under every modal layer, and a non-modal one
  // is dismissed by the same pointerdown, so a click can only come from
  // the page itself.
  const [palette, setPalette] = useState({ open: false, pageRows: true });
  const openPalette = () => setPalette({ open: true, pageRows: true });
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The More tab sets `sheetOpen` directly; there is no SheetTrigger, so
  // Radix had nothing to return focus to and closing dropped it on <body>.
  const sheetFocusReturn = useFocusReturn();

  const flat = flatNav(nav);
  const goTargets = new Map(flat.filter((e) => e.goKey).map((e) => [e.goKey!, e.href]));

  useGlobalHotkeys({
    goKeys: [...goTargets.keys()],
    onPalette: ({ pageRows }) =>
      setPalette((p) => (p.open ? { ...p, open: false } : { open: true, pageRows })),
    // A TOGGLE, like the palette beside it. It was `setOverlayOpen(true)`,
    // so `?` could open the overlay and never close it — the asymmetry
    // showed up the moment the overlay started registering its own
    // exclusive scope and `?` became an ordinary binding.
    onOverlay: () => setOverlayOpen((o) => !o),
    overlayLabel: tShell("shortcuts.overlay"),
    onGo: (key) => {
      const href = goTargets.get(key);
      if (href) startTransition(() => router.push(href));
    },
  });

  const signOut = async () => {
    await clearPwaCaches();
    // Nobody is taken to the sign-in form still signed in: a refused or lost
    // sign-out says so, and the page stays with everything on it.
    const r = await reach(() => authClient.signOut());
    const failed = "unreached" in r ? r.message : r.error ? tCommon("failure.server") : null;
    if (failed !== null) {
      toast.error(failed);
      return;
    }
    // The way to /login keeps this tab's memory, and the words half-written in it.
    endWords();
    router.push("/login");
    router.refresh();
  };
  const switchLocale = (locale: string) => {
    startTransition(async () => {
      const unanswered = await reach(() => onSwitchLocale(locale));
      if (unanswered) toast.error(unanswered.message);
      else router.refresh();
    });
  };

  const tabs = nav.filter((e) => e.mobileTab);
  const labelClass = collapsed ? "hidden" : "hidden md:inline";

  // WHERE YOU ARE: the deepest entry that owns this route, and the one it
  // stands behind ("Settings › Roles"). On a phone its name replaces the
  // workspace's in the header.
  const activeEntry = flat
    .filter((e) => isActive(pathname, e.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  const behind = nav.find((e) => (e.children ?? []).some((c) => c.id === activeEntry?.id));
  const sectionLabel = activeEntry ? t(activeEntry.labelKey) : (tenantName ?? tCommon("appName"));
  // "More" owns every route none of the four tabs does (UI.md §3.3).
  const tabOwnsRoute = tabs.some((e) => isActive(pathname, e.href));
  // A page the menu leads to is where one starts from: a way back on Home
  // pointed nowhere in particular (slice 155). Deeper pages keep theirs, and
  // one opened from an email, with nothing behind it, goes to its section; one
  // that is no page of the menu and stands at the top itself (the search) goes Home.
  const atMenuPage = nav.some((e) => e.group !== undefined && e.href === pathname);
  const goBack = () => {
    if (window.history.length > 1) router.back();
    else router.push([behind?.href, activeEntry?.href].find((href) => href !== undefined && href !== pathname) ?? "/home");
  };

  /** The menu in its groups; one that holds nothing for this member is not drawn. */
  const groups = NAV_GROUPS.map((id) => {
    const heading = GROUP_HEADING[id];
    return { id, heading: heading === null ? null : t(heading), entries: nav.filter((e) => e.group === id) };
  }).filter((g) => g.entries.length > 0);

  /** The count a badged entry shows, or null when it shows none — a
   * zero badge is noise, and only entries that declare `badge` in the
   * registry can carry one at all. */
  const badgeCount = (entry: NavEntry): number | null =>
    entry.badge === "inboxUnread" && unreadInbox > 0 ? unreadInbox : null;

  const railLink = (entry: NavEntry) => {
    const active = holdsPage(pathname, entry);
    const label = t(entry.labelKey);
    const link = (
      <Link
        href={entry.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex h-8 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground transition-colors duration-(--dur-instant) ease-out hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          active &&
            "bg-sidebar-accent font-medium text-sidebar-accent-foreground before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:rounded-full before:bg-sidebar-primary",
        )}
      >
        <NavIcon name={entry.icon} className={cn("size-4 shrink-0", active && "text-sidebar-primary")} />
        <span className={cn("truncate", labelClass)}>{label}</span>
        {/* More pages stand behind it: they are on its page, not here. */}
        {entry.children && !collapsed ? (
          <ChevronRightIcon aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
        ) : null}
        {badgeCount(entry) === null ? null : (
          <>
            {/* Collapsed there is no label and so no room for a count:
                the same fact becomes a dot on the icon. Either way the
                number is in the accessible name, so the rail never
                announces "Inbox" alone while it is not empty. */}
            {collapsed ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
              />
            ) : (
              <span
                aria-hidden="true"
                className="ml-auto hidden shrink-0 rounded-full bg-primary px-1.5 text-2xs leading-4 font-medium text-primary-foreground tabular-nums md:inline"
              >
                {badgeCount(entry)}
              </span>
            )}
            <span className="sr-only">{tShell("unreadCount", { count: badgeCount(entry)! })}</span>
          </>
        )}
      </Link>
    );
    return (
      <li key={entry.id}>
        <Tooltip>
          <TooltipTrigger asChild>
            {link}
          </TooltipTrigger>
          <TooltipContent side="right" className={cn(!collapsed && "md:hidden")}>
            {label}
          </TooltipContent>
        </Tooltip>
        {entry.id === "tasks" && !collapsed ? <SavedViewsNav views={savedViews} variant="rail" /> : null}
      </li>
    );
  };

  const sheetLink = (entry: NavEntry) => (
    <li key={entry.id}>
      <Link
        href={entry.href}
        onClick={() => setSheetOpen(false)}
        aria-current={holdsPage(pathname, entry) ? "page" : undefined}
        className={cn(
          "flex h-10 items-center gap-3 rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          holdsPage(pathname, entry) && "bg-accent font-medium",
        )}
      >
        <NavIcon name={entry.icon} className="size-4" />
        {t(entry.labelKey)}
        {badgeCount(entry) === null ? null : (
          <>
            <span
              aria-hidden="true"
              className="ml-auto shrink-0 rounded-full bg-primary px-1.5 text-2xs leading-4 font-medium text-primary-foreground tabular-nums"
            >
              {badgeCount(entry)}
            </span>
            <span className="sr-only">{tShell("unreadCount", { count: badgeCount(entry)! })}</span>
          </>
        )}
        {entry.children ? (
          <ChevronRightIcon aria-hidden="true" className="ml-auto size-4 shrink-0 text-muted-foreground" />
        ) : null}
      </Link>
      {entry.id === "tasks" ? (
        <SavedViewsNav views={savedViews} variant="sheet" onNavigate={() => setSheetOpen(false)} />
      ) : null}
    </li>
  );

  return (
    <div className="flex min-h-screen">
      {/* Desktop rail */}
      <aside
        className={cn(
          "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-sidebar-border bg-sidebar px-2 py-3 text-sidebar-foreground md:flex print:hidden",
          collapsed ? "w-(--rail-w-collapsed)" : "w-(--rail-w-collapsed) md:w-(--rail-w)",
        )}
      >
        <div className={cn("flex items-center px-1", collapsed ? "justify-center" : "md:justify-between")}>
          <Link
            href="/home"
            className={cn(
              "truncate rounded-sm text-sm font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              labelClass,
            )}
          >
            {tCommon("appName")}
          </Link>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={toggleRail}
                aria-label={collapsed ? t("expand") : t("collapse")}
              >
                {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{collapsed ? t("expand") : t("collapse")}</TooltipContent>
          </Tooltip>
        </div>
        <nav aria-label={t("menu")} className="mt-3 flex-1 overflow-y-auto">
          {/* What is set up once stands at the foot, wherever there is room for a foot. */}
          <div className="flex min-h-full flex-col gap-3">
            {groups.map((g) => (
              <div key={g.id} className={cn(g.id === "end" && "mt-auto")}>
                {g.heading === null ? null : (
                  <>
                    <p
                      id={`rail-${g.id}`}
                      className={cn("eyebrow px-2 pb-1 text-muted-foreground", collapsed && "sr-only")}
                    >
                      {g.heading}
                    </p>
                    {collapsed ? <div aria-hidden="true" className="mx-1 mb-3 border-t border-sidebar-border" /> : null}
                  </>
                )}
                <ul aria-labelledby={g.heading === null ? undefined : `rail-${g.id}`} className="flex flex-col gap-0.5">
                  {g.entries.map(railLink)}
                </ul>
              </div>
            ))}
          </div>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header */}
        <header className="group/bar sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-border bg-background/95 px-3 backdrop-blur md:px-4 print:hidden">
          {/* No hamburger here: §3.3 names `More` as the single sheet
              entry, and the same navigation offered at two opposite
              corners of a phone is duplication, not redundancy. */}
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetContent side="left" className="w-72 overflow-y-auto p-4" {...sheetFocusReturn}>
              <SheetHeader className="p-0">
                <SheetTitle className="pr-7">{tenantName ?? tCommon("appName")}</SheetTitle>
                <SheetDescription>{t("signedInAs", { email: user.email })}</SheetDescription>
              </SheetHeader>
              <nav aria-label={t("menu")} className="mt-2 flex flex-col gap-3">
                {groups.map((g) => (
                  <div key={g.id}>
                    {g.heading === null ? null : (
                      <p id={`sheet-${g.id}`} className="eyebrow px-3 pb-1 text-muted-foreground">
                        {g.heading}
                      </p>
                    )}
                    <ul aria-labelledby={g.heading === null ? undefined : `sheet-${g.id}`} className="flex flex-col gap-0.5">
                      {g.entries.map(sheetLink)}
                    </ul>
                  </div>
                ))}
              </nav>
              <Separator className="my-2" />
              <Button variant="ghost" className="justify-start" onClick={signOut}>
                <LogOutIcon />
                {tCommon("signOut")}
              </Button>
            </SheetContent>
          </Sheet>

          {/* Phone: the section you are in, and a way back where there is one.
              Desktop: the workspace, then where you are. */}
          <div className="flex min-w-0 items-center gap-1 md:hidden">
            {atMenuPage ? null : (
              <Button variant="ghost" size="icon-sm" aria-label={tCommon("back")} onClick={goBack}>
                <ChevronLeftIcon />
              </Button>
            )}
            <span className="truncate text-sm font-semibold">{sectionLabel}</span>
          </div>
          {/* A small window has no room for all of it, and what stands elsewhere too steps back. Behind Settings
              the page's own name was "M…" in half a window: the workspace's goes there. Beside a running timer the
              bar was 132px wider than a window of 768px, and up to 1100px nothing was left of either name: there
              the page's goes as well, which stands over the page. The account menu names the workspace at every
              width. Of what is left the timer's words yield first, its clock and its stop never. */}
          <div className="hidden min-w-0 items-center gap-2 group-has-data-running/bar:max-lg:hidden md:flex">
            <span
              title={tenantName ?? undefined}
              className={cn(
                "shrink-1000 truncate text-sm font-semibold group-has-data-running/bar:max-xl:hidden",
                behind && "max-lg:hidden",
              )}
            >
              {tenantName ?? tCommon("appName")}
            </span>
            {activeEntry ? (
              <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                {behind ? (
                  <>
                    <Link
                      href={behind.href}
                      className="shrink-0 rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {t(behind.labelKey)}
                    </Link>
                    <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
                  </>
                ) : null}
                <span className="truncate">{t(activeEntry.labelKey)}</span>
              </span>
            ) : null}
          </div>

          {timer ? (
            <TimerPill className="ml-2 hidden data-running:min-w-48 data-running:shrink-1000 md:block" initial={timer} show="both" />
          ) : null}

          <div className="ml-auto flex items-center gap-1">
            {/* On a phone the start stands here, and a running timer in a line
                of its own below: with nothing running there was an empty line
                with a lone stopwatch on every page. */}
            {timer ? <TimerPill className="md:hidden" initial={timer} show="idle" /> : null}
            {/* A box to search in, by its looks: the window behind it is the
                search, the way to every page, and what one can do here. */}
            <Button
              variant="outline"
              size="sm"
              className="hidden w-42 justify-start gap-2 text-muted-foreground md:inline-flex xl:w-64"
              onClick={openPalette}
              aria-label={tShell("palette.open")}
            >
              <SearchIcon />
              <span className="flex-1 text-left">{tShell("palette.box")}</span>
              <KeyboardHint keys={["mod", "K"]} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              onClick={openPalette}
              aria-label={tShell("palette.open")}
            >
              <SearchIcon />
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                {/* A keyboard, not a question mark: this lists keys, and
                    whoever presses a question mark wants to be helped. Not on
                    a phone, which has none. */}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="hidden md:inline-flex"
                  onClick={() => setOverlayOpen(true)}
                  aria-label={tShell("shortcuts.open")}
                >
                  <KeyboardIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{tShell("shortcuts.open")}</TooltipContent>
            </Tooltip>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                {/* Named from t(), like every icon-only control (UI.md
                    §9): its content is an avatar and a chevron, so the
                    computed name was the two INITIALS — "TT, button" is
                    what a screen reader announced for the whole account
                    surface, and for want of a name the specs that reach
                    this trigger located it by data-slot (`theme.spec`
                    still does; `account.spec` now asks for the name).
                    It says the workspace too: the bar leaves that out
                    where it has no room, and the menu takes its name
                    from here and never reads out its own heading. */}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={tenantName ? tShell("accountMenuIn", { workspace: tenantName }) : tShell("accountMenu")}
                  className="gap-1.5 px-1.5"
                >
                  <Avatar className="size-6">
                    <AvatarFallback>{initials(user.name)}</AvatarFallback>
                  </Avatar>
                  <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel className="flex flex-col gap-0.5 normal-case tracking-normal">
                  <span className="truncate text-sm font-medium text-foreground">{user.name}</span>
                  <span className="truncate text-xs font-normal text-muted-foreground">
                    {user.email}
                  </span>
                  {tenantName ? (
                    <span title={tenantName} className="truncate text-xs font-normal text-muted-foreground">
                      {t("openWorkspace", { name: tenantName })}
                    </span>
                  ) : null}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/account">
                    <NavIcon name="account" />
                    {t("account")}
                  </Link>
                </DropdownMenuItem>
                {workspaceCount > 1 ? (
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard">{t("switchWorkspace")}</Link>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <div className="px-2 py-1.5">
                  <ThemeToggle value={theme} className="w-full" />
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={signOut}>
                  <LogOutIcon />
                  {tCommon("signOut")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {timer ? <TimerPill className="px-4 pt-2 md:hidden" initial={timer} show="running" /> : null}
        {/* The stop confirm — ONE host for every stop (pill, `T`, quick
            start, a task's control), for a member who can track time. */}
        {timer ? <StopConfirm /> : null}

        {/* The global `C` (UI.md rule 2) — one host, every authed page,
            because "anywhere" is the whole point of the key. The board
            shadows it with its own `C` by scope order, not by a guard. */}
        <QuickCreate canCreateTask={canCreateTask} canShareTask={canShareTask} />

        {/* The stale-tab fence — one host, every authed page, because a
            tab is stale wherever it happens to be sitting. Keyed on the
            workspace AND the render that resolved it: a new server
            render is a new watcher, which is both how `stale` clears
            and how a tab that has just put the session pointer back
            tells the other tab that IT is now the stale one (see the
            component). */}
        <WorkspaceWatch
          key={`${activeTenantId ?? "none"}:${activeTenantAt}`}
          tenantId={activeTenantId}
          tenantName={tenantName}
          at={activeTenantAt}
        />

        <ReadAgain />
        <ReachPlace />

        {/* 64px clears the 56px bar; the safe-area inset clears the home
            indicator underneath it on a notched phone. */}
        <main className="flex-1 pb-[calc(--spacing(16)+env(safe-area-inset-bottom))] md:pb-0">
          {children}
        </main>
      </div>

      {/* The phone's tabs: Home / Projects / Time / Clients / More, in the menu's order (UI.md §3.3). */}
      <nav
        data-slot="tab-bar"
        aria-label={t("menu")}
        className="fixed inset-x-0 bottom-0 z-30 flex h-14 items-stretch border-t border-border bg-background pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
      >
        {tabs.map((e) => (
          <Link
            key={e.id}
            href={e.href}
            aria-current={isActive(pathname, e.href) ? "page" : undefined}
            className={cn(
              TAB,
              isActive(pathname, e.href) && TAB_CURRENT,
            )}
          >
            <NavIcon name={e.icon} className="size-5" />
            {t(e.labelKey)}
          </Link>
        ))}
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          aria-current={tabOwnsRoute ? undefined : "page"}
          className={cn(TAB, !tabOwnsRoute && TAB_CURRENT)}
        >
          <MenuIcon className="size-5" />
          {t("more")}
        </button>
      </nav>

      <CommandPalette
        open={palette.open}
        onOpenChange={(open) => setPalette((p) => ({ ...p, open }))}
        offerPageRows={palette.pageRows}
        nav={nav}
        onSignOut={signOut}
        onSwitchLocale={switchLocale}
        onShowShortcuts={() => setOverlayOpen(true)}
      />
      <ShortcutsOverlay open={overlayOpen} onOpenChange={setOverlayOpen} nav={nav} />
    </div>
  );
}
