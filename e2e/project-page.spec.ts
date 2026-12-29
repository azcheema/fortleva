import { holdBack, isRedraw } from "./fixtures/actions";
import { SLOW } from "./fixtures/keys";
import { createBigProject, dropProject, requireSeed } from "./fixtures/tenant";
import { expect, test, type Locator, type Page } from "./fixtures/test";
import { nextFrames } from "./fixtures/timer";

/**
 * A PROJECT'S PAGE (slice 156; founder decision C120 (b)): eight tabs, the board, the
 * list and the client's requests under one of them, a first page that says how the
 * project is going and what waits, and what it is set up with on a page of its own.
 *
 * `project-tabs.test.ts` proves which tab every page lights and `glance.dbtest.ts` what
 * the first page may say to whom. This is the way through them as somebody presses it.
 */

const seed = requireSeed();

const tabs = (page: Page): Locator => page.locator('nav[data-slot="tab-strip"]').getByRole("link");
const fact = (page: Page, name: string): Locator => page.getByTestId("project-facts").locator(`[data-fact="${name}"]`);

test.describe("a project's page (owner)", () => {
  test("eight tabs, and one of them holds the board, the list and the client's requests", async ({ page }) => {
    const base = `/projects/${seed.projectKey}`;
    await page.goto(base);
    await expect(tabs(page)).toHaveText([
      "Overview", "Tasks", "Milestones", "Updates", "Files", "Logins", "Time", "Client portal",
    ]);
    const views = page.getByTestId("tasks-switch").getByRole("link");
    await expect(views).toHaveCount(0);

    const tasks = tabs(page).filter({ hasText: "Tasks" });
    await tasks.click();
    await expect(views).toHaveText([/^Board$/, /^List$/, /^Requests/], { timeout: 20_000 * SLOW });
    for (const [view, address] of [["backlog", "backlog"], ["triage", "triage"], ["board", "board"]] as const) {
      await page.getByTestId(`tasks-switch-${view}`).click();
      await page.waitForURL((url) => url.pathname === `${base}/${address}`, { timeout: 20_000 * SLOW });
      await expect(page.getByTestId(`tasks-switch-${view}`)).toHaveAttribute("aria-current", "page");
      await expect(views.and(page.locator("[aria-current]"))).toHaveCount(1);
      await expect(tasks).toHaveAttribute("aria-current", "page");
    }
    // On the others there is nothing to switch.
    await tabs(page).filter({ hasText: "Milestones" }).click();
    await page.waitForURL((url) => url.pathname === `${base}/timeline`, { timeout: 20_000 * SLOW });
    await expect(views).toHaveCount(0);
  });

  test("opened in half a window, the tab that is open is shown whole", async ({ page }) => {
    // Beside the open menu the eight are wider than the page: the strip goes to the open one, and no further.
    // The last first: that it is shown is the proof that the strip has been placed by now.
    await page.setViewportSize({ width: 768, height: 900 });
    const open = page.locator('nav[data-slot="tab-strip"] [aria-current="page"]');
    const outside = () =>
      open.evaluate((el) => {
        const [tab, strip] = [el.getBoundingClientRect(), el.parentElement!.getBoundingClientRect()];
        return Math.max(0, strip.left - tab.left) + Math.max(0, tab.right - strip.right);
      });
    for (const [address, name] of [["/portal", "Client portal"], ["", "Overview"]] as const) {
      await page.goto(`/projects/${seed.projectKey}${address}`);
      await expect(open).toHaveText(name);
      await nextFrames(page);
      // Tabs are as wide as their words, and the strip goes by whole pixels.
      await expect.poll(outside, name).toBeLessThan(1);
    }
  });

  test("the first page says how it is going, and each of its facts is the way to the rest", async ({ page }) => {
    const base = `/projects/${seed.projectKey}`;
    await page.goto(base);
    for (const [name, address] of [
      ["tasks", "/board"],
      ["milestone", "/timeline"],
      ["update", "/updates"],
      ["portal", "/portal"],
      ["hours", "/time"],
    ] as const) {
      await expect(fact(page, name)).toHaveAttribute("href", `${base}${address}`);
    }
    await expect(fact(page, "tasks")).toContainText(/\d+ open/);
    await expect(fact(page, "portal")).toContainText("can sign in");
    // What waits is a list of ways to deal with it: the task past its day is among those the line leads to.
    await page.getByTestId("project-waiting-team").locator('[data-waiting="late"]').click();
    await page.waitForURL((url) => url.pathname === "/tasks" && url.searchParams.get("due") === "overdue", { timeout: 20_000 * SLOW });
    await expect(page.getByRole("link", { name: new RegExp(`^${seed.projectKey}-\\d+ `) }).first()).toBeVisible({ timeout: 20_000 * SLOW });
    await page.goBack();

    // The team is here since its tab went, and the old address of that tab leads to it.
    // (In a window so low that it is never there by itself, however little waits today.)
    await page.setViewportSize({ width: 1280, height: 480 });
    const team = page.locator("#team").getByRole("heading", { name: "Team" });
    await expect(team).not.toBeInViewport();
    await page.goto(`${base}/team`);
    await page.waitForURL((url) => url.pathname === base && url.hash === "#team");
    await expect(team).toBeInViewport({ timeout: 20_000 * SLOW });
  });

  test("while a tab loads, what stands there has the shape of what is coming", async ({ page }) => {
    const base = `/projects/${seed.projectKey}`;
    // Next fetches the loading page ahead of the press, with the links it sees; the page itself is held back.
    await page.goto(base, { waitUntil: "networkidle" });
    const shape = page.getByTestId("tab-loading");
    for (const [tab, expected, there] of [
      ["Tasks", "board", page.getByTestId("board")],
      ["Milestones", "rows", page.getByRole("heading", { name: "Milestones", exact: true })],
      ["Overview", "overview", page.getByTestId("project-facts")],
    ] as const) {
      const letGo = await holdBack(page, (request) => isRedraw(request) && !request.headers()["next-router-prefetch"]);
      await tabs(page).filter({ hasText: tab }).click();
      await expect(shape, tab).toHaveAttribute("data-shape", expected, { timeout: 20_000 * SLOW });
      await letGo();
      await expect(there, tab).toBeVisible({ timeout: 20_000 * SLOW });
      await expect(shape, tab).toHaveCount(0);
    }
  });

  test("an address that names a place on the page leads to it, however late the place comes", async ({ page }) => {
    // Opened by itself, as from an email or a bookmark: the frame comes first, and the place after it.
    // In a window so low that neither place is there without being led to.
    await page.setViewportSize({ width: 1280, height: 480 });
    const team = page.locator("#team").getByRole("heading", { name: "Team" });
    await page.goto(`/projects/${seed.projectKey}#team`);
    await expect(team).toBeInViewport({ timeout: 20_000 * SLOW });

    // And on the longest page there is.
    await page.goto("/settings/invoicing#bookkeeping");
    await expect(page.locator("#bookkeeping").getByRole("heading", { name: "Bookkeeping" })).toBeInViewport({ timeout: 20_000 * SLOW });
    await expect(page.getByRole("heading", { level: 1 })).not.toBeInViewport();
  });

  test("what a project is set up with is behind the gear: written there, read on the first page", async ({ page }) => {
    const { projectId, key } = await createBigProject(seed.tenantId, 1);
    const agreed = "A new site in two languages, and a shop.";
    try {
      await page.goto(`/projects/${key}`);
      // What a project has not got yet says how to begin.
      await expect(fact(page, "tasks")).toContainText("1 open");
      await expect(fact(page, "milestone")).toContainText("Add the first milestone");
      await expect(fact(page, "update")).toContainText("Write the first update");
      await expect(page.getByRole("heading", { name: "What is included" })).toHaveCount(0);
      // What is dealt with on this very page is a press away every time, for the keyboard too.
      const about = page.locator("#about");
      const nobody = page.getByTestId("project-waiting-team").locator('[data-waiting="lead"]');
      for (let press = 1; press <= 2; press++) {
        await nobody.click();
        await expect(about).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(about).not.toBeFocused();
      }

      await page.getByTestId("project-settings-link").click();
      await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible({ timeout: 20_000 * SLOW });
      // It belongs to the first page, and the strip says so.
      await expect(tabs(page).filter({ hasText: "Overview" })).toHaveAttribute("aria-current", "page");
      const scope = page.locator("#scope");
      await scope.getByRole("textbox", { name: "What is included" }).fill(agreed);
      await page.keyboard.press("Tab");
      await expect(scope.getByText("Saved")).toBeVisible({ timeout: 20_000 * SLOW });

      await tabs(page).filter({ hasText: "Overview" }).click();
      await expect(page.getByText(agreed)).toBeVisible({ timeout: 20_000 * SLOW });
      await page.getByRole("link", { name: "Edit: What is included" }).click();
      await expect(scope.getByRole("textbox", { name: "What is included" })).toHaveValue(agreed, { timeout: 20_000 * SLOW });
      // The card stands under the header that stays at the top, not behind it.
      await expect(async () => {
        const [header, heading] = [
          await page.locator("header").first().boundingBox(),
          await scope.getByRole("heading", { name: "What is included" }).boundingBox(),
        ];
        expect(heading!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
        expect(heading!.y).toBeLessThan(400);
      }).toPass({ timeout: 10_000 * SLOW });

      // Put away, it owes nobody anything, and offers nothing that can no longer be done.
      await page.getByRole("button", { name: "Archive project" }).click();
      await page.getByRole("button", { name: "Yes" }).click();
      await expect(page.getByRole("button", { name: "Restore project" })).toBeVisible({ timeout: 20_000 * SLOW });
      await tabs(page).filter({ hasText: "Overview" }).click();
      await expect(fact(page, "milestone")).toContainText("None yet", { timeout: 20_000 * SLOW });
      await expect(fact(page, "update")).toContainText("None yet");
      await expect(page.getByTestId("project-waiting")).toHaveCount(0);
      await expect(page.locator("#team")).toContainText("Nobody can be added while the project is archived.");
    } finally {
      await dropProject(projectId);
    }
  });
});

test.describe("a project's page (employee)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("shows what is theirs to see, and sets up what is theirs to set up", async ({ page }) => {
    await page.goto("/login");
    await page.locator("#email").fill(seed.employeeEmail);
    await page.locator("#password").fill(seed.employeePassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL("**/home", { timeout: 30_000 });

    // Neither the hours of everybody nor the client's portal is an employee's: no tab, and no fact.
    await page.goto(`/projects/${seed.projectKey}`);
    await expect(tabs(page)).toHaveText(["Overview", "Tasks", "Milestones", "Updates", "Files", "Logins"]);
    await expect(fact(page, "tasks")).toBeVisible();
    await expect(page.getByTestId("project-facts").locator("[data-fact]")).toHaveCount(3);

    // They may write what is included, and may not archive the project.
    await page.getByTestId("project-settings-link").click();
    await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible({ timeout: 20_000 * SLOW });
    await expect(page.locator("#scope").getByRole("textbox", { name: "What is included" })).toBeEditable();
    await expect(page.getByRole("heading", { name: "Danger zone" })).toHaveCount(0);
  });
});
