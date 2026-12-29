import { SLOW } from "./fixtures/keys";
import { CONTACT_STORAGE_STATE, requireSeed } from "./fixtures/tenant";
import { expect, test, type Page } from "./fixtures/test";

/**
 * THE GUIDE (slice 157; founder decision C120 (d)): one page that says how the whole
 * system hangs together, with short answers, and a small one of the client's own.
 *
 * `guide.test.ts` holds the texts to the screens they quote. This is the page as
 * somebody meets it: found in the menu, read, and left by the way an answer gives;
 * and what a person may not do is not in it.
 */

const seed = requireSeed();

const question = (page: Page, id: string) => page.locator(`[data-question="${id}"]`);

test.describe("the agency's guide", () => {
  test("stands in the menu, draws the whole of it, and an answer leads to where it is done", async ({ page }) => {
    await page.goto("/home");
    await page.locator("aside").getByRole("link", { name: "Guide", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Guide" })).toBeVisible({ timeout: 20_000 * SLOW });

    // The owner may do everything, so all of it is there: the client, what they have, and their own page.
    const picture = page.locator('[data-slot="guide-picture"]');
    await expect(picture.locator("[data-thing]")).toHaveCount(11);
    await expect(picture.locator('[data-box="portal"]')).toContainText("The client portal");
    await expect(page.locator('[data-slot="guide-job"] a')).toHaveCount(7);

    // An answer waits behind its question.
    const invoice = question(page, "invoice");
    await expect(invoice.locator("ol")).toBeHidden();
    await invoice.locator("summary").click();
    await expect(invoice.locator("ol > li")).toHaveCount(4);
    await expect(invoice.locator("ol > li").first()).toHaveText(
      "Open Invoices and press New invoice. Choose the client and press Create draft.",
    );

    // What it says to press is on the page it opens.
    await invoice.getByRole("link", { name: "Open Invoices" }).click();
    await page.waitForURL((url) => url.pathname === "/invoices" && url.hash === "#new-invoice", { timeout: 20_000 * SLOW });
    await expect(page.locator("#new-invoice").getByRole("button", { name: "Create draft" })).toBeInViewport();
  });

  test.describe("as the employee", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("says what they may do, and nothing about invoices", async ({ page }) => {
      await page.goto("/login?next=%2Fguide");
      await page.locator("#email").fill(seed.employeeEmail);
      await page.locator("#password").fill(seed.employeePassword);
      await page.locator('form button[type="submit"]').click();
      await page.waitForURL((url) => url.pathname === "/guide", { timeout: 30_000 * SLOW });

      await expect(question(page, "hours")).toBeVisible();
      await expect(question(page, "find")).toBeVisible();
      for (const id of ["invoice", "contract", "price", "colleague", "letIn"]) await expect(question(page, id)).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Invoices and contracts" })).toHaveCount(0);
      await expect(page.locator('[data-thing="tasks"]')).toBeVisible();
      await expect(page.locator('[data-thing="invoices"]')).toHaveCount(0);
      // Every way out of it leads to a page that is theirs.
      const ways = await page.locator('main a[href^="/"]').evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute("href")!))]);
      expect(ways.length).toBeGreaterThan(3);
      for (const way of ways) {
        const answer = await page.request.get(way, { maxRedirects: 0 });
        expect(answer.status(), way).toBe(200);
        expect(await answer.text(), way).not.toContain('data-variant="forbidden"');
      }
    });
  });
});

test.describe("the client's guide", () => {
  test.use({ storageState: CONTACT_STORAGE_STATE, viewport: { width: 390, height: 844 } });

  test("is the last page of their menu, lists the pages they have, and answers in the agency's name", async ({ page }) => {
    await page.goto("/portal");
    const menu = page.locator('[data-slot="portal-nav"]').getByRole("link");
    await expect(menu.last()).toHaveText("Guide");
    await menu.last().click();
    await page.waitForURL((url) => url.pathname === "/portal/guide", { timeout: 20_000 * SLOW });
    await expect(page).toHaveTitle(`Guide · ${seed.tenantName}`);

    // The same pages as the menu has, in its order, and not itself.
    const listed = page.locator('[data-slot="portal-guide-where"] a');
    const places = await listed.evaluateAll((links) => links.map((a) => a.getAttribute("href")));
    expect(places).toEqual((await menu.evaluateAll((links) => links.map((a) => a.getAttribute("href")))).slice(0, -1));

    const ask = question(page, "ask");
    await ask.locator("summary").click();
    await expect(ask).toContainText("On Overview, press Ask for something.");
    await expect(ask).toContainText(`${seed.tenantName} answers there`);
    await expect(page.locator("main")).not.toContainText("{");
  });
});
