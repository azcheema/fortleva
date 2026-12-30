import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "./fixtures/test";

import { requireSeed, type E2ESeed } from "./fixtures/tenant";
import { signInVaultOwner } from "./fixtures/vault-session";

/**
 * WHOSE PAGE ASKED FOR IT (founder decision C122; `src/lib/asked-by-us.ts`), in a
 * real browser, because `Sec-Fetch-Site` is the browser's own word. An owner who
 * has just typed their code presses a link on a page that is not ours. No cost is
 * shown for it and no file handed out, by way of the page that opens a
 * notification neither, and the ask has left the address, so that our own next
 * redraw does not answer it after all. Our own button shows the costs as ever.
 */

let seed!: E2ESeed;
const SLOW = process.env["CI"] ? 3 : 1;
const WAIT = { timeout: 15_000 * SLOW };

test.beforeAll(() => {
  seed = requireSeed();
});

/** Presses the one link on a page of `site`. */
async function pressedOn(page: Page, site: string, href: string): Promise<void> {
  await page.route(`${site}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: `<!doctype html><a href="${href.replaceAll("&", "&amp;")}">Go</a>` }),
  );
  await page.goto(`${site}/`);
  await page.getByRole("link", { name: "Go" }).click();
}

test("a page that is not ours has no cost shown and no file handed out in a member's name; our own button does", async ({ browser }) => {
  const { context, page } = await signInVaultOwner(browser, seed);
  try {
    const ours = new URL(test.info().project.use.baseURL!).origin;
    const shown = page.getByTestId("cost-hide");
    const hidden = page.getByTestId("cost-reveal");
    const FILE = "kind=entries&from=2026-12-01&to=2026-12-07";
    let filesAskedFor = 0;
    page.on("request", (r) => {
      if (r.url().startsWith(`${ours}/time/export`)) filesAskedFor += 1;
    });

    // Something to show: what an hour costs, for everyone.
    await page.goto("/settings/rates");
    const form = page.getByTestId("rate-cost-form");
    await form.getByTestId("rate-cost-amount").fill("410");
    await form.getByTestId("rate-cost-submit").click();
    await expect(form.getByRole("status")).toContainText("rate added", WAIT);
    await expect(hidden).toBeVisible(WAIT);

    // The first stands for a website on the app's own registered domain: to a browser, one address is one
    // site at every port, and it says `same-site`. Of the second it says `cross-site`.
    for (const site of [ours.replace(/:\d+$/, ":4999"), "http://elsewhere.test"]) {
      await pressedOn(page, site, `${ours}/settings/rates?cost=1`);
      await page.waitForURL((url) => url.href === `${ours}/settings/rates`, WAIT);
      await expect(hidden).toBeVisible(WAIT);
      await expect(shown).toHaveCount(0);

      // This page goes on by itself, so to the browser the next request is ours. `/time/export/` is the
      // file too, once the router has taken the last slash off.
      const byItself = (to: string) => pressedOn(page, site, `${ours}/inbox/open/${randomUUID()}?to=${encodeURIComponent(to)}`);
      await byItself("/settings/rates?cost=1");
      await page.waitForURL((url) => url.href === `${ours}/settings/rates`, WAIT);
      await expect(hidden).toBeVisible(WAIT);
      await expect(shown).toHaveCount(0);
      await byItself(`/time/export/?${FILE}`);
      await page.waitForURL((url) => url.href === `${ours}/time`, WAIT);
      expect(filesAskedFor).toBe(0);

      await pressedOn(page, site, `${ours}/projects/${seed.projectKey}/money?from=2026-12-01&to=2026-12-31&cost=1`);
      await page.waitForURL((url) => url.href === `${ours}/projects/${seed.projectKey}/money?from=2026-12-01&to=2026-12-31`, WAIT);

      // On a page of its own: what comes next would run into a navigation that ends on no page.
      const other = await context.newPage();
      const answer = other.waitForResponse((r) => r.url().startsWith(`${ours}/time/export`));
      await pressedOn(other, site, `${ours}/time/export?${FILE}`);
      expect((await answer).status()).toBe(403);
      await other.close();
    }

    await page.goto("/settings/rates");
    await hidden.click();
    await expect(shown).toBeVisible(WAIT);
    await expect(page.getByTestId("rate-card-row").filter({ hasText: "410" }).first()).toBeVisible();
    // Reading it again is the member's own doing.
    await page.reload();
    await expect(shown).toBeVisible(WAIT);
  } finally {
    await context.close();
  }
});
