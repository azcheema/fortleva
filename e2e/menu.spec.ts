import { SLOW } from "./fixtures/keys";
import { requireSeed } from "./fixtures/tenant";
import { expect, test, type Page } from "./fixtures/test";

/**
 * THE MENU AND THE SETTINGS PAGE BEHIND IT (slice 155; founder decision C120 (a)):
 * everything a member does in a day is one click away, in groups; what is set up once
 * stands on one page that says what each of it is for.
 *
 * `nav.test.ts` holds the registry to the pages. This is the way through them as
 * somebody presses it, and what somebody who may do less finds there.
 */

const seed = requireSeed();

const settings = (page: Page) => page.locator("[data-setting]");
const offered = (page: Page) => settings(page).evaluateAll((links) => links.map((a) => a.getAttribute("data-setting")));

test.describe("the menu (owner)", () => {
  test("is in groups, and what is set up once is a page behind Settings that says where one is", async ({ page }) => {
    await page.goto("/home");
    const menu = page.locator("aside");
    for (const group of ["Work", "Clients", "Money"]) {
      await expect(menu.getByRole("list", { name: group, exact: true }).getByRole("link").first()).toBeVisible();
    }
    await menu.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 20_000 * SLOW });
    expect(await offered(page)).toEqual(expect.arrayContaining(["account", "members", "roles", "stageSettings", "rates"]));

    await settings(page).and(page.locator('[data-setting="roles"]')).click();
    await page.waitForURL("**/settings/roles", { timeout: 20_000 * SLOW });
    // The header says where this stands, and leads back there; the menu keeps its entry lit.
    const header = page.locator("header").first();
    await expect(header).toContainText(/Settings\s*Roles/);
    await expect(menu.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
    await header.getByRole("link", { name: "Settings", exact: true }).click();
    await page.waitForURL("**/settings", { timeout: 20_000 * SLOW });
  });
});

test.describe("the menu (employee)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("offers what is theirs, and Settings what they may open", async ({ page }) => {
    await page.goto("/login?next=%2Fsettings");
    await page.locator("#email").fill(seed.employeeEmail);
    await page.locator("#password").fill(seed.employeePassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === "/settings", { timeout: 30_000 * SLOW });
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 20_000 * SLOW });
    expect(await offered(page)).toEqual(["account", "notifications", "members"]);
    // No invoices, contracts or reports are theirs: the group's heading goes with them.
    const menu = page.locator("aside");
    await expect(menu.getByRole("list", { name: "Work", exact: true })).toBeVisible();
    await expect(menu.getByRole("list", { name: "Money", exact: true })).toHaveCount(0);
  });
});

test.describe("the way back on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("leads Home from a page with nothing before it", async ({ page }) => {
    await page.goto("/home");
    // A tab opened by a link, as from an email: its history begins here.
    const [opened] = await Promise.all([page.waitForEvent("popup"), page.evaluate(() => window.open("/search", "_blank"))]);
    await expect(opened.getByRole("searchbox", { name: "Search the workspace" })).toBeVisible({ timeout: 20_000 * SLOW });
    expect(await opened.evaluate(() => window.history.length)).toBe(1);
    await expect(async () => {
      await opened.getByRole("button", { name: "Back", exact: true }).click({ timeout: 2_000 });
      await opened.waitForURL("**/home", { timeout: 3_000 });
    }).toPass({ timeout: 30_000 * SLOW });
    await opened.close();
  });
});
