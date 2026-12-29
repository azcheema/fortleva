import { SLOW } from "./fixtures/keys";
import { createBigProject, dropProject, requireSeed } from "./fixtures/tenant";
import { expect, test, type Locator, type Page } from "./fixtures/test";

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
    // What waits is a list of ways to deal with it, whoever it waits for.
    const waiting = page.getByTestId("project-waiting").locator("[data-waiting]");
    expect(await waiting.count()).toBeGreaterThan(0);
    for (const row of await waiting.all()) await expect(row).toHaveAttribute("href", /^(\/|#)/);

    // The team is here since its tab went, and the old address of that tab leads to it.
    await page.goto(`${base}/team`);
    await page.waitForURL((url) => url.pathname === base && url.hash === "#team");
    await expect(page.locator("#team").getByRole("heading", { name: "Team" })).toBeInViewport();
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
      await expect(page.locator("main")).not.toContainText("What is included");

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
    } finally {
      await dropProject(projectId);
    }
  });
});

test.describe("a project's page (employee)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("no gear for somebody who may set nothing up, and nothing stands at its address", async ({ page }) => {
    await page.goto("/login");
    await page.locator("#email").fill(seed.employeeEmail);
    await page.locator("#password").fill(seed.employeePassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL("**/home", { timeout: 30_000 });

    await page.goto(`/projects/${seed.projectKey}`);
    await expect(fact(page, "tasks")).toBeVisible();
    await expect(page.getByTestId("project-settings-link")).toHaveCount(0);
    await page.goto(`/projects/${seed.projectKey}/settings`);
    await expect(page.getByText("Page not found")).toBeVisible();
    await expect(page.getByText("Project settings")).toHaveCount(0);
  });
});
