import { expect, type Page } from "@playwright/test";

import { isActionPost } from "./actions";
import { pressUntil } from "./keys";
import type { E2ESeed, EmptyWorkspaces } from "./tenant";

/**
 * THE STOP LIST AND THE WIDTHS, in one place because there are now two
 * walks over them (`visual.spec.ts` in English, `zz-swedish-widths.spec.ts`
 * in Swedish) and a route that existed in one list and not the other
 * would be a route nobody audits. Moved here from visual.spec.ts, which
 * owned them alone until 2026-09-19; a spec file cannot import from
 * another spec file without registering its tests twice.
 */

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
} as const;

/**
 * Widths at which `offscreenRowActions` is asked again, on every stop of one
 * walk. Since the actions column is PINNED (UI.md §10.12) this walk proves
 * the pin holds at every rung — a table may now overflow there and still
 * pass, so it no longer bounds how FAR a table overflows; a column-priority
 * mistake that adds scroll is caught by review and by the screenshots, not
 * here (an overflow budget per table is owed, PLAN §0). What it guards is
 * still worth nine resizes: a pin that breaks at some width, a sticky cell
 * that loses its layer, a table whose header and cells come apart.
 *
 * Column priority reads the TABLE's box, not the viewport (UI.md §10.12),
 * and from `md` up the open rail takes 224px of it, so 1440 and 390 say
 * nothing about the band between: the backlog overflowed its box
 * everywhere from 768px to ~1370px, its row actions out of view below
 * ~1350px, while both shots were clean.
 *
 * The worst box a rung's columns ever get is the rung itself (38/46/61.5/71rem
 * = 608/736/984/1136px), so each rung is asked at the viewport that puts a
 * box exactly ON it with the rail open — twice, because a box sits 272px
 * under the viewport for a flush table on the canvas (rail 224 + two 24px
 * gutters; the backlog) and 274px for a bordered or carded one. 768 is the
 * narrowest box the rail ever leaves (494/496px), where only `high` columns
 * render but the identifying cells' `sm:` caps are already wide. A phone
 * needs no widths of its own: a box of 608–735px holds the same columns
 * under the same `sm:` caps at 640–767px as at 880–1009px, and the mobile
 * walk asks 390. What this CANNOT see: the harness is English and its
 * headless Chromium hides scrollbars, while the rungs are calibrated for
 * Swedish content and a classic 17px scrollbar (UI.md §10.12). The Swedish
 * widths were measured by hand with a throwaway probe; the scrollbar is
 * arithmetic (the headless box less 17px).
 */
export const RUNG_WIDTHS = [768, 880, 882, 1008, 1010, 1256, 1258, 1408, 1410] as const;

/**
 * The Monday of the week both walks plant hours in and take away again
 * (`plantMarkedWeek`): nine weeks back, before anything a spec reads. Read ONCE
 * for a worker: the planting and the page's address must mean the same week, also
 * over midnight.
 */
export const MARKED_WEEK = ((): string => {
  const day = new Date(Date.now() - 63 * 86_400_000);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();

export type Stop = {
  /** File-name stem; stable, so shots diff across runs. */
  name: string;
  path: string;
  /** Rendered signed out (the auth lockup). */
  anon?: true;
  /**
   * Rendered under a plane OTHER than the member one. `"contact"` walks
   * the stop in a real portal session (`.auth/contact.json`,
   * global-setup) — the harness's third principal, added with the first
   * portal route (memo §2.4: "the portal walk needs an anonymous-ish
   * fixture — a contact session — which the harness has no concept of
   * today").
   *
   * The Swedish width walk SKIPS these, and that is a gap rather than a
   * decision: its `setLanguage` writes `User.locale`, and a contact's
   * language comes from `Contact.locale` (src/i18n/resolve.ts). Covering
   * the portal in Swedish needs a contact-side switch, which the invite
   * slice's profile menu is the natural home for.
   */
  session?: "contact";
  /** Accepted document statuses; defaults to [200]. */
  status?: number[];
  /** Expected landing path when the route deliberately redirects. */
  url?: string;
  /** This stop is *about* a failure, so its noise is the point. */
  expectsFailure?: true;
  /**
   * Drive the page into the state worth photographing.
   *
   * KEEP IT LOCALE-AGNOSTIC — a keystroke, a test id, a role with no
   * name — or the stop can only ever be walked in English: the Swedish
   * width walk shares this list.
   */
  drive?: (page: Page) => Promise<void>;
};

/**
 * THE SAME PAGES WITH NOTHING ON THEM (slice 150): what somebody meets on their
 * first day. `stops` above photographs a workspace full of data, and there an
 * empty list never shows; the founder opened the timeline of a new project and
 * found its words flush against the card's border, on four pages.
 *
 * Two workspaces, because a page is empty in two ways: nobody has made anything
 * yet (`empty`), and there is one client with one project and nothing in it
 * (`begun`), which is where the client's own first visit happens too. Only pages
 * that LIST something, or lead somewhere from nothing; a form looks the same
 * either way and the walk above has it.
 */
export const emptyStops = (w: EmptyWorkspaces): Record<"empty" | "begun" | "portal", Stop[]> => {
  const client = `/clients/${w.begun.clientId}`;
  const project = `/projects/${w.begun.projectKey}`;
  const portal = `/portal/projects/${w.begun.projectKey}`;
  const workspace: readonly (readonly [string, string])[] = [
    ["home", "/home"],
    ["inbox", "/inbox"],
    ["search", "/search?q=Webbplats"],
    ["projects", "/projects"],
    ["projects-timeline", "/projects?view=timeline"],
    ["tasks", "/tasks"],
    ["calendar", "/calendar"],
    ["calendar-week", "/calendar?view=week"],
    ["time", "/time"],
    ["time-team", "/time/team"],
    ["activity", "/activity"],
    ["clients", "/clients"],
    ["clients-archived", "/clients?archived=1"],
    ["files", "/files"],
    ["vault", "/vault"],
    ["expirations", "/expirations"],
    ["invoices", "/invoices"],
    ["invoices-hours", "/invoices/ready"],
    ["invoices-bookkeeping", "/invoices/bookkeeping"],
    ["contracts", "/contracts"],
    ["reports", "/reports"],
  ];
  const named = (prefix: string, rows: readonly (readonly [string, string])[]): Stop[] =>
    rows.map(([name, path]) => ({ name: `${prefix}-${name}`, path }));
  return {
    empty: named("empty", [
      ...workspace,
      ["members", "/members"],
      ["settings-labels", "/settings/labels"],
      ["settings-templates", "/settings/templates"],
      ["settings-rates", "/settings/rates"],
      ["settings-time", "/settings/time"],
      ["settings-contracts", "/settings/contracts"],
      ["settings-updates", "/settings/updates"],
      ["settings-export", "/settings/export"],
    ]),
    begun: named("begun", [
      ...workspace,
      ["client", client],
      ["client-projects", `${client}/projects`],
      ["client-contacts", `${client}/contacts`],
      ["client-files", `${client}/files`],
      ["client-reports", `${client}/reports`],
      ["client-agreements", `${client}/agreements`],
      ["client-vault", `${client}/vault`],
      ["client-assets", `${client}/assets`],
      ["client-contracts", `${client}/contracts`],
      ["client-invoices", `${client}/invoices`],
      ["invoices-ready", `/invoices/ready/${w.begun.clientId}`],
      ["project", project],
      ["project-board", `${project}/board`],
      ["project-backlog", `${project}/backlog`],
      ["project-triage", `${project}/triage`],
      ["project-deleted", `${project}/deleted`],
      ["project-timeline", `${project}/timeline`],
      ["project-updates", `${project}/updates`],
      ["project-update-new", `${project}/updates/new`],
      ["project-files", `${project}/files`],
      ["project-vault", `${project}/vault`],
      ["project-time", `${project}/time`],
      ["project-time-reports", `${project}/time/reports`],
      ["project-money", `${project}/money`],
      ["project-settings", `${project}/settings`],
      ["project-portal", `${project}/portal`],
    ]),
    portal: named("begun-portal", [
      ["home", "/portal"],
      ["project", portal],
      ["project-updates", `${portal}/updates`],
      ["files", "/portal/files"],
      ["files-send", "/portal/files/send"],
      ["company", "/portal/company"],
      ["reports", "/portal/reports"],
      ["invoices", "/portal/invoices"],
      ["contracts", "/portal/contracts"],
      ["logins", "/portal/logins"],
      ["request-new", `/portal/requests/new?project=${w.begun.projectKey}`],
    ]).map((stop) => ({ ...stop, session: "contact" as const })),
  };
};

/** A route that does not exist, for the root 404. */
const MISSING = "/this-route-does-not-exist";

export const stops = (seed: E2ESeed): Stop[] => {
  const client = `/clients/${seed.clientId}`;
  const project = `/projects/${seed.projectKey}`;
  return [
    // ── the unauthenticated lockup ──────────────────────────────────
    { name: "login", path: "/login", anon: true },
    { name: "signup", path: "/signup", anon: true },
    { name: "invite", path: `/invite/${seed.inviteToken}`, anon: true },
    { name: "invite-unavailable", path: "/invite/expired-or-unknown-token", anon: true },
    // MEMBER ACCOUNT RECOVERY (C30): the password reset's three states —
    // the request form, the new-password form over a live link, the
    // dead-link state — and the confirmation page's two. The live links
    // stand still because the fixture seeds them for two people who belong
    // to no workspace (`memberResetToken`, `memberConfirmToken`), and a
    // visit only READS either: the new-password page checks its link, and
    // the confirmation page changes nothing on GET by design (a mail
    // scanner's GET must not confirm an address), which is also what makes
    // photographing it four times per run safe. NEVER add a `drive` that
    // presses either page's button. The drives below only ASSERT the live
    // form rendered — by id and element, never by English words — because
    // a dead link still renders one h1 and an icon, and without them these
    // stops would photograph "Link not available" under the live state's
    // name and pass. None of the five is metered.
    { name: "reset-request", path: "/reset-password", anon: true },
    {
      name: "reset",
      path: `/reset-password/${seed.memberResetToken}`,
      anon: true,
      drive: async (page) => {
        await expect
          .soft(page.locator("#reset-password"), "the seeded member reset link is live")
          .toBeVisible();
      },
    },
    { name: "reset-unavailable", path: "/reset-password/expired-or-unknown-token", anon: true },
    {
      name: "confirm-email",
      path: `/confirm-email/${seed.memberConfirmToken}`,
      anon: true,
      drive: async (page) => {
        await expect
          .soft(
            page.locator('main form button[type="submit"]'),
            "the seeded confirmation link is live and its address unconfirmed",
          )
          .toBeVisible();
      },
    },
    { name: "confirm-email-unavailable", path: "/confirm-email/not-a-token", anon: true },
    // Phase 5 slice 100: the reply-address link's dead state — the one an
    // expired, replaced or used link meets (its live state needs a mailed
    // secret; `settings.spec.ts` walks it).
    { name: "reply-address-unavailable", path: "/reply-address/not-a-token", anon: true },
    // Signed out, an unknown path never reaches a 404: the proxy gates
    // every non-public route to /login (src/proxy.ts). That redirect is
    // the state an anonymous visitor actually gets.
    { name: "404-anon", path: MISSING, anon: true, url: "/login" },

    // ── the member plane ────────────────────────────────────────────
    { name: "home", path: "/home" },
    // Slice 128 (C105): the calendar of tasks — the month, and a week. The
    // shared workspace's seeded tasks are due 3 days ago, in 3 days and in 10
    // (relative to the run), so what the month holds moves with the date; the
    // craft audits hold whatever it holds.
    { name: "calendar", path: "/calendar" },
    { name: "calendar-week", path: "/calendar?view=week" },
    // Slice 130 (C107): every open task in one list, soonest due first.
    { name: "tasks", path: "/tasks" },
    // Slice 133 (C110): what happened across projects, by day.
    { name: "activity", path: "/activity" },
    {
      // Global chrome (UI.md §3.2) that held none of the design shots
      // until now — and the stop that would have caught the palette
      // shipping broken, since every walk asserts `trace.pageErrors`.
      // `drive` is how a stop reaches state that only exists after an
      // interaction, exactly as `project-backlog-selection` does.
      name: "palette",
      path: "/home",
      drive: async (page) => {
        await pressUntil(page, "ControlOrMeta+k", page.getByRole("dialog"));
      },
    },
    // 2W notifications: the standing fixture holds exactly one real
    // notification (the employee assigned a task to the owner), so this
    // stop photographs a row that resolved its subject AND the rail
    // badge that every other stop now carries too.
    { name: "inbox", path: "/inbox" },
    // 2W search: with a query, so the stop photographs RESULTS rather
    // than the idle state — grouped headings, the row rail and the
    // state icon are what the craft audit needs to see.
    { name: "search", path: "/search?q=Designgranskning" },
    { name: "dashboard", path: "/dashboard" },
    { name: "clients", path: "/clients" },
    { name: "clients-archived", path: "/clients?archived=1" },
    { name: "client-overview", path: client },
    { name: "client-projects", path: `${client}/projects` },
    { name: "client-contacts", path: `${client}/contacts` },
    { name: "client-files", path: `${client}/files` },
    // Phase 6 slice 115 (C91): the Reports tab — the seed's published report
    // (the warm row cue, "Client can see", its date) above its INTERNAL draft,
    // the legend, and the Add a report card with its month and year. Since
    // Phase 7 slice 119 (C95): the made report's row ("Made in Fortleva")
    // and the Make a report card above the upload card.
    { name: "client-reports", path: `${client}/reports` },
    // 2T: agreements with their rate and this month's hours, plus the
    // agreement-scoped rate cards.
    { name: "client-agreements", path: `${client}/agreements` },
    // 3V slice 85 (C52): the Vault tab as the OWNER sees it — no
    // authenticator, so the door that sends them to set one up. The open
    // vault needs a fresh factor the shared owner session never has; its
    // screen is driven by `vault.spec.ts` as the fixture's vault manager.
    { name: "client-vault", path: `${client}/vault` },
    // 3V slice 87: the Assets tab — not behind the door, so the owner sees
    // it open: the "coming up" strip (a domain due in 20 days, a licence
    // lapsed 3 days ago), read-first rows, and the inline add form.
    { name: "client-assets", path: `${client}/assets` },
    // Phase 4 slice 112c (C86): the Contracts tab — the contracts
    // `contracts.spec.ts` wrote for the seeded client, when it ran first; else
    // the empty state with Put in a signed contract… and Write a contract.
    { name: "client-contracts", path: `${client}/contracts` },
    { name: "projects", path: "/projects" },
    // Slice 130 (C107 (d)): the same projects on one timeline. The shared
    // workspace's projects carry the dates their fixture gave them, so where
    // a bar falls moves with the run's date; the craft audits hold what it holds.
    { name: "projects-timeline", path: "/projects?view=timeline" },
    // Since Phase 6 slice 118 (C94) the Overview also photographs the Website
    // speed card with the fake Google's numbers for the seeded project's site,
    // its switch on.
    { name: "project-overview", path: project },
    { name: "project-board", path: `${project}/board` },
    // Slice 123 (C99 (a)): the project's own stages, reached from the
    // board's "Edit stages" — the seeded set, untouched (`stages.spec.ts`
    // edits a project of its own in the second workspace).
    { name: "project-stages", path: `${project}/stages` },
    {
      // Phase 3 slice 73: the column "+" with "Client can see" picked — the
      // select in its warm fill and the sentence that says who will see the
      // task, BEFORE Enter. Never submitted: nothing is created, so the
      // board every later stop photographs is unchanged. Test ids and an
      // option VALUE only, so the Swedish walk runs the same drive.
      name: "project-board-create-shared",
      path: `${project}/board`,
      drive: async (page) => {
        await expect(page.getByTestId("board-card").first()).toBeVisible({ timeout: 20_000 });
        await page.locator("#board-create").click();
        await page.getByTestId("board-create-visibility").selectOption("CLIENT_VISIBLE");
        await expect(page.getByTestId("board-create-visibility")).toHaveAttribute("data-visibility", "CLIENT_VISIBLE");
      },
    },
    { name: "project-backlog", path: `${project}/backlog` },
    // 2W-F: the same list with the view turned on — two ACTIVE chips,
    // the Clear control they reveal, and the group header rows. The
    // resting stop above photographs the bar at rest, so between them
    // both states of the new chrome are audited (and a chip row that
    // wrapped or overflowed at 390 px would fail here, not in review).
    { name: "project-backlog-grouped", path: `${project}/backlog?group=assignee&hideDone=true` },
    // Slice 126 (C102): the project's bin — at least the task provision
    // deletes (seed-cli.ts), plus whatever specs that ran earlier deleted
    // in the shared project; its Bring back in the pinned actions column.
    // Not volatile: the title cell is contained, so rows never widen it.
    { name: "project-deleted", path: `${project}/deleted` },
    {
      // 2W-F slice 4: the selection bar, which only exists once a row is
      // ticked — so the audit reaches it through `drive`. This is the one
      // stop that photographs a STICKY element. The DESKTOP walk is what
      // audits the bar; on a phone the select column is dropped, so the
      // bar is unreachable there and the stop degrades to a second look
      // at the list rather than failing.
      name: "project-backlog-selection",
      path: `${project}/backlog`,
      drive: async (page) => {
        // The select column is phone-dropped (`priority="medium"`), so at
        // 390px there is nothing to tick and this stop simply re-audits
        // the list. `.first()` keeps the visibility probe on ONE element —
        // never `isVisible()` on a multi-match locator, where a strict
        // violation is swallowed as "not visible".
        const box = page.locator('[data-testid="backlog-select-row"]').first();
        if (!(await box.isVisible())) return;
        await box.click();
        await expect(page.getByTestId("bulk-bar")).toBeVisible({ timeout: 20_000 });
      },
    },
    // 2W-B: the item side-peek over the backlog, on the seeded first task,
    // which has no files and no subtasks.
    { name: "project-item-peek", path: `${project}/backlog?item=${seed.projectKey}-1` },
    // The same panel as a page (2W-P): the shot that shows the two
    // surfaces cannot drift apart.
    { name: "project-item-page", path: `${project}/items/1` },
    {
      // Slice 158: the same page with its folds open — the facts nobody has
      // filled in, and the form that uploads a file. Nothing is filled in here.
      name: "project-item-choices",
      path: `${project}/items/1`,
      drive: async (page) => {
        const folds = page.locator('[data-slot="disclosure-trigger"]');
        await expect(folds).toHaveCount(2, { timeout: 20_000 });
        for (const fold of [folds.first(), folds.last()]) await fold.click();
        await expect(page.locator('[data-slot="file-drop"]')).toBeVisible();
      },
    },
    {
      // Phase 3 slice 73: the Subtasks add row under the seeded SHARED task
      // (KEY-2) — the lower-only switch at "Client can see" and the sentence
      // under it (founder decision (8)). The FULL PAGE, deliberately: it has
      // no DataTable behind it, so the Swedish width walk asks only whether
      // it fits a phone and needs no estimated keys. Never typed into, never
      // submitted: KEY-2's children are counted by the private-question
      // stop below and by later specs.
      name: "project-item-subtask-add-shared",
      path: `${project}/items/2`,
      drive: async (page) => {
        await page.getByTestId("item-subtask-add").click();
        await expect(page.getByTestId("item-subtask-visibility")).toHaveAttribute("data-visibility", "CLIENT_VISIBLE", {
          timeout: 20_000,
        });
      },
    },
    {
      // Phase 3 slice 72: the rail's make-private QUESTION — "Make this
      // task private, together with 1 comment?" — on the seeded shared
      // spec task (KEY-2), which carries one client-visible reply seeded
      // for exactly this stop. The drive OPENS the question and NEVER
      // answers it: KEY-2 must stay shared for every later spec and for
      // the Swedish width walk, which walks this same drive.
      name: "project-item-private-question",
      path: `${project}/backlog?item=${seed.projectKey}-2`,
      drive: async (page) => {
        await page.getByTestId("item-properties").getByTestId("item-visibility").click();
        await page.getByTestId("item-visibility-INTERNAL").click();
        await expect(page.getByTestId("item-visibility-question")).toBeVisible({ timeout: 20_000 });
      },
    },
    {
      // …and the selection bar's (C35): a shared row ticked, Visibility →
      // Make private…, the preview, the question under the verbs. Never
      // answered. Desktop only in effect — on a phone the select column
      // is dropped (`priority="medium"`) and the stop degrades to a second
      // look at the list, as `project-backlog-selection` does.
      name: "project-backlog-visibility-question",
      path: `${project}/backlog`,
      drive: async (page) => {
        const shared = page
          .locator('[data-testid="backlog-row"]')
          .filter({ has: page.locator('[data-slot="visibility-badge"][data-visibility="CLIENT_VISIBLE"]') })
          .first();
        const box = shared.locator('[data-testid="backlog-select-row"]');
        if (!(await box.isVisible())) return;
        await box.click();
        await page.getByTestId("bulk-visibility").click();
        await page.getByTestId("bulk-make-private").click();
        await expect(page.getByTestId("bulk-question")).toBeVisible({ timeout: 20_000 });
      },
    },
    { name: "project-timeline", path: `${project}/timeline` },
    // 2T: the Time tab (rollups, budget) and the Money tab (value; cost
    // stays behind the tenant's cost layer, which the fixture leaves off).
    { name: "project-time", path: `${project}/time` },
    { name: "project-money", path: `${project}/money` },
    { name: "project-files", path: `${project}/files` },
    // 3V slice 86: the project's Vault tab — the owner's door again (no
    // authenticator), under the project's tab strip, which it lengthens.
    { name: "project-vault", path: `${project}/vault` },
    // Slice 156 (C120 (b)): what a project is set up with, behind the gear in its header.
    { name: "project-settings", path: `${project}/settings` },
    // Phase 3 slice 4: the master switch beside a preview that renders
    // through the portal's OWN projection and components. The seed
    // switches this project's portal on and activates a CONTACT_PRIMARY,
    // so the stop photographs the live panel rather than its empty
    // state — which makes it the second place a human ever looks at what
    // a client sees, and the only place both views are on one screen.
    { name: "project-portal", path: `${project}/portal` },
    // Phase 3, progress updates: the tab with the seeded post pinned,
    // and the composer with its five editors, the pull-in panel and the
    // live preview.
    { name: "project-updates", path: `${project}/updates` },
    { name: "project-update-new", path: `${project}/updates/new` },
    { name: "files", path: "/files" },
    {
      // Slice 153: a new version of a file the client has been asked to approve, which
      // is the dialog with everything in it. Never pressed: nothing is uploaded.
      name: "file-new-version",
      path: "/files",
      drive: async (page) => {
        const row = page.locator('[data-slot="table-row"]', { hasText: seed.deliverableDocName });
        await row.locator('button[aria-haspopup="menu"]').click();
        await page.getByRole("menuitem").first().click();
        await expect(page.getByTestId("new-version")).toBeVisible();
      },
    },
    // 3V slice 86: the tenant's /vault — the door under the page header, as
    // the owner (no authenticator) meets it. The open page is `vault.spec.ts`'s.
    { name: "vault", path: "/vault" },
    // 3V slice 88: Renewals — the lapsed licence, the domain due in 20 days
    // and the agreement renewing in ~30, as the owner (no door).
    { name: "expirations", path: "/expirations" },
    // Phase 4 slice 107: the invoice list (the seeded draft on it) and that
    // draft's editor — lines in a table, the totals as the lines make them.
    { name: "invoices", path: "/invoices" },
    // Slice 154: one of its tabs with nothing in it, and a client's own.
    { name: "invoices-waiting", path: "/invoices?show=waiting" },
    { name: "client-invoices", path: `${client}/invoices` },
    { name: "invoice-draft", path: `/invoices/${seed.invoiceDraftId}` },
    // Slice 158: the clients with hours on no invoice yet, a page of their own.
    { name: "invoices-hours", path: "/invoices/ready" },
    // Phase 4 slice 110: one client's hours to invoice — the waiting hours
    // (`invoice-hours.spec.ts`'s, when it ran first; else the empty state),
    // the lines' preview, the Marked card.
    { name: "invoices-ready", path: `/invoices/ready/${seed.clientId}` },
    // Phase 4 slice 111: the bookkeeping files — File 1 and what is new since
    // (`invoices-bookkeeping.spec.ts` made it, when it ran first; else the
    // "choose a method" caution).
    { name: "invoices-bookkeeping", path: "/invoices/bookkeeping" },
    // Phase 4 slice 112: the contracts list with New contract inline (the
    // drafts `contracts.spec.ts` made, when it ran first; else the empty
    // state). No draft stop: the fixture cannot seed one — the database lets
    // only a member start a contract, as themselves.
    { name: "contracts", path: "/contracts" },
    // Phase 6 slice 116 (C92): the project health table — the seeded
    // project's At risk chip first, then the running projects without a
    // post, the legend, Show finished and (with two clients) the filter.
    { name: "project-health", path: "/reports" },
    // 2T: My time (week grid, shift strip) and the team view.
    {
      // The page as it is worked with: before the staff notice has been read there is only that
      // (`begun-time` and `empty-time` show it).
      name: "time",
      path: "/time",
      drive: async (page) => {
        const answer = page.getByTestId("notice-acknowledge");
        if ((await answer.count()) > 0) await answer.click();
        await page.locator("#quick-start").waitFor({ state: "visible" });
      },
    },
    {
      // A week with every mark an hour's row can carry beside its name but Locked and an
      // invoice's own. The walks plant it themselves: what `time` shows is whatever the
      // specs before them left (slice 158).
      name: "time-marked-week",
      path: `/time?w=${MARKED_WEEK}`,
      drive: async (page) => {
        const answer = page.getByTestId("notice-acknowledge");
        if ((await answer.count()) > 0) await answer.click();
        await expect(page.getByTestId("time-entry-row")).toHaveCount(6);
        await expect(page.getByTestId("entry-billing")).toHaveCount(3);
      },
    },
    { name: "time-team", path: "/time/team" },
    // 2T D1: the member's own monthly working-time statement — the page IS the print layout.
    { name: "time-statement", path: "/time/statement" },
    { name: "members", path: "/members" },
    {
      // Slice 84 (C50): a teammate's row menu, open — the owner's "Sign out
      // everywhere" above Suspend. (Its "Reset two-factor…" shows only for
      // a teammate with a factor, and the fixture's has none.) The first
      // row that HAS a menu: the owner's own row has none. Attributes and
      // roles only, so the Swedish walk runs the same drive.
      name: "members-row-actions",
      path: "/members",
      drive: async (page) => {
        const trigger = page.locator('tr[data-status="ACTIVE"] button[aria-haspopup="menu"]').first();
        await expect(trigger).toBeVisible({ timeout: 20_000 });
        await trigger.click();
        await expect(page.locator('[data-slot="dropdown-menu-content"]')).toBeVisible();
      },
    },
    { name: "settings", path: "/settings" },
    // Slice 157 (C120 (d)): the guide, with an answer of each kind open: steps, facts, and a way out.
    {
      name: "guide",
      path: "/guide",
      drive: async (page) => {
        for (const id of ["invoice", "views", "phone"]) await page.locator(`[data-question="${id}"] summary`).click();
        await expect(page.locator('[data-question="invoice"] ol')).toBeVisible();
      },
    },
    { name: "settings-roles", path: "/settings/roles" },
    { name: "settings-preferences", path: "/settings/preferences" },
    // Slice 123 (C99): the workspace's default stages (Fortleva's original
    // set in the fixture) and its labels.
    { name: "settings-stages", path: "/settings/stages" },
    { name: "settings-labels", path: "/settings/labels" },
    // Slice 124 (C100 (b)): the workspace's project templates — the one the
    // fixture saves from the shared project.
    { name: "settings-templates", path: "/settings/templates" },
    // 2T: bill cards + the ✦ cost section in its "confirm two-factor"
    // state (the fixture owner has no factor); notice status + work types.
    { name: "settings-rates", path: "/settings/rates" },
    { name: "settings-time", path: "/settings/time" },
    // 3V slice 91: the vault's two workspace switches (share links, logins
    // shown to clients) — both on in the fixture.
    { name: "settings-vault", path: "/settings/vault" },
    // Phase 4 slice 107: the workspace's details on its invoices (the
    // missing-details caution shows: the fixture sets none).
    { name: "settings-invoicing", path: "/settings/invoicing" },
    // Phase 4 slice 112: the contract templates (`contracts.spec.ts`'s, when
    // it ran first; else the empty state).
    { name: "settings-contracts", path: "/settings/contracts" },
    // 2W/2T: the member's own notification settings — the one Settings
    // page with no permission gate.
    { name: "settings-notifications", path: "/settings/notifications" },
    { name: "settings-export", path: "/settings/export" },
    // Dev-only preview: it 404s under `next start` by design (nav.ts
    // devOnly + notFound() in the page), so both statuses are legal.
    { name: "settings-design", path: "/settings/design", status: [200, 404] },
    { name: "account", path: "/account" },
    // A member with no enrolled factor cannot step up — the page sends
    // them to enrol instead, and that redirect is the state to inspect.
    { name: "account-step-up", path: "/account/step-up" },

    // ── the portal plane (Phase 3) ──────────────────────────────────
    // The sign-in lockup, which every portal redirect lands on, and the
    // contact's own landing page. The second is the FIRST stop in this
    // list that is not rendered for a member, so it is also the first
    // thing the craft audit has ever said about what a client sees.
    { name: "portal-login", path: "/portal/login", anon: true },
    { name: "portal-home", path: "/portal", session: "contact" },
    // Every published update of the seeded project, as the contact reads it.
    // The one-screen project page (UI.md §4; Phase 3, the Client
    // Timeline slice): header with the health chip, the phase line and
    // the milestone meter, the latest update, the dated rail, the
    // shared tasks. The seed gives the rail every kind of entry.
    { name: "portal-project", path: `/portal/projects/${seed.projectKey}`, session: "contact" },
    { name: "portal-project-updates", path: `/portal/projects/${seed.projectKey}/updates`, session: "contact" },
    // A shared task's own page (Phase 3 slice 75, C41): the header with
    // its category and phase, the seeded thread — the agency's note signed
    // the agency's name, then the client's question under the contact's name —
    // and the comment box. The seed's INTERNAL note on the same task is the
    // photograph's negative control.
    { name: "portal-task", path: `/portal/tasks/${seed.sharedTaskId}`, session: "contact" },
    // The files page and the company page (Phase 3, the portal
    // files-and-services slice): the shared deliverable at version 2
    // under the project's card, the company's own file under its own;
    // the record and the one shared agreement with its fee.
    { name: "portal-files", path: "/portal/files", session: "contact" },
    // Where a client sends files without a word (slice 153, C119 (b)).
    { name: "portal-files-send", path: "/portal/files/send", session: "contact" },
    // Phase 6 slice 115 (C91): the client's Reports page — last month's card
    // with the seed's published report and its download; the draft nowhere.
    { name: "portal-reports", path: "/portal/reports", session: "contact" },
    { name: "portal-company", path: "/portal/company", session: "contact" },
    // The client's own guide (slice 157), with two answers open.
    {
      name: "portal-guide",
      path: "/portal/guide",
      session: "contact",
      drive: async (page) => {
        for (const id of ["ask", "approve"]) await page.locator(`[data-question="${id}"] summary`).click();
        await expect(page.locator('[data-question="approve"] ol')).toBeVisible();
      },
    },
    // Which emails the person signed in gets, linked at the foot of every page (slice 152, C119 (c)).
    { name: "portal-emails", path: "/portal/emails", session: "contact" },
    // Phase 4 slice 112b2 (C85): Astrid's contracts — the ones
    // `contracts.spec.ts` sent her and she signed or declined, when it ran
    // first; else the empty state. (The contract's own page needs an id the
    // fixture does not make; the spec walks it.)
    { name: "portal-contracts", path: "/portal/contracts", session: "contact" },
    // 3V slice 91: the logins the agency shows Astrid — the door (her
    // password, then a mailed code), or, when `portal-logins.spec.ts` has
    // opened it in this same session within the staff window, the list
    // behind it with every value masked. Either is a page a client sees.
    { name: "portal-logins", path: "/portal/logins", session: "contact" },
    // 3V slice 96 (C64): "Send us a login" — the form, and Astrid's own list
    // of what she sent when there is one (`portal-send-login.spec.ts` hands
    // its logins back in `afterAll`, so the walk draws the form alone).
    { name: "portal-send-login", path: "/portal/send-login", session: "contact" },
    // INVITATION ACCEPTANCE, both states, mirroring the member plane's
    // pair at the top of this list. The live one needs a token that
    // stands still, which is why the fixture seeds one
    // (`contactInviteToken`); a visit only previews, so the walk cannot
    // consume it. Both are `anon` by construction — the whole point of
    // the page is that the visitor has no session yet — and both are
    // metered by `portal.invite_preview`, which is sized at sixty an
    // hour precisely so that these four visits per walk, twice over,
    // cannot exhaust it (src/ratelimit's own note).
    { name: "portal-invite", path: `/portal/invite/${seed.contactInviteToken}`, anon: true },
    {
      name: "portal-invite-unavailable",
      path: "/portal/invite/expired-or-unknown-token",
      anon: true,
    },
    // THE PASSWORD RESET, all three states a visitor can land on: the
    // request form, the new-password form over a live link, and the
    // dead-link state. The live one needs a link that stands still, so
    // the fixture seeds one for the ACTIVE contact (`contactResetToken`);
    // a visit only reads it. NEVER add a `drive` that submits it — a
    // reset revokes every session that contact holds, and later specs
    // share hers. None of the three is metered, so the walks spend
    // nothing on them.
    { name: "portal-reset-request", path: "/portal/reset-password", anon: true },
    {
      name: "portal-reset",
      path: `/portal/reset-password/${seed.contactResetToken}`,
      anon: true,
    },
    {
      name: "portal-reset-unavailable",
      path: "/portal/reset-password/expired-or-unknown-token",
      anon: true,
    },
    // 3V slice 90: A VAULT SHARE LINK, both states a visitor can land on —
    // the live page over the fixture's link (`vaultShareToken`; loading it
    // only previews — no code is mailed and nothing opens until the
    // visitor presses, so the walk spends nothing on the link) and the
    // dead-link state. Metered by `vault.share_open`, sized at 120 an hour
    // so these four visits per walk, twice over, cannot exhaust it.
    { name: "portal-share", path: `/portal/share/${seed.vaultShareToken}`, anon: true },
    { name: "portal-share-unavailable", path: "/portal/share/expired-or-unknown-token", anon: true },

    // ── the states nobody designs twice ─────────────────────────────
    // An unmatched path resolves to the ROOT not-found (the auth lockup),
    // because it never enters the (authed) segment.
    { name: "404-root", path: MISSING, status: [404] },
    // notFound() inside the member plane answers 200, not 404: the
    // segment has a loading.tsx, so the shell is streamed — and the
    // status committed — before the page body ever runs. Worth knowing,
    // not worth removing a loading boundary over.
    { name: "404-app", path: "/clients/no-such-client-id", status: [200, 404] },
    {
      // The in-page failure banner: what a refused download's redirect makes —
      // a CODE the page looks up (`bounce-code.ts`, slice 137), never a sentence.
      name: "error-banner",
      path: "/files?error=files.notFound",
    },
    {
      // The error boundary, reached the only way it can be without
      // touching app code: a Server Action that answers 500, from one of the
      // few plain forms — it holds nothing anybody typed (UI.md §5.10).
      name: "error-boundary",
      path: "/dashboard",
      expectsFailure: true,
      drive: async (page) => {
        await page.route("**/dashboard", async (route) => {
          const request = route.request();
          if (isActionPost(request)) {
            return route.fulfill({ status: 500, contentType: "text/plain", body: "" });
          }
          return route.fallback();
        });
        await page.locator("main form button").first().click();
        await expect(page.locator('[data-slot="empty-state"]')).toBeVisible({ timeout: 20_000 });
        await page.unrouteAll({ behavior: "ignoreErrors" });
      },
    },
  ];
};
