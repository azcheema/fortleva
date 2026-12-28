import { expect, test } from "./fixtures/test";

import { CONTACT_STORAGE_STATE, requireSeed, resetCompanyFace, STORAGE_STATE } from "./fixtures/tenant";
import { signInVaultOwner, totpNow } from "./fixtures/vault-session";

/**
 * WHOSE PORTAL IT IS (slice 151; founder decision C119 (a): the agency's own
 * name everywhere a client looks), as far as only a browser can say: the tab,
 * the name a phone's home screen would give it, and the page that is not there.
 * What the portal's sentences say is `portal-comments.spec.ts`'s and its
 * neighbours', and what the mails say is `client-digests.dbtest.ts`'s and
 * `client-templates.test.ts`'s. And who may change that name: somebody with
 * their authenticator in hand, whatever a sign-in left open would allow.
 */

const seed = requireSeed();

test.describe("the agency's portal", () => {
  test.describe("to somebody signed in", () => {
    test.use({ storageState: CONTACT_STORAGE_STATE });

    test("carries the agency's name in the tab, at the top and on a home screen, and Fortleva's once, in small print", async ({ page }) => {
      await page.goto("/portal/files");
      await expect(page).toHaveTitle(`Files · ${seed.tenantName}`);
      await expect(page.getByRole("banner")).toContainText(seed.tenantName);
      await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", seed.tenantName);
      // The staff app's file for a home screen is called Fortleva and opens the staff's pages,
      // and a page without one is no app: it opens as a page does, with the browser's own Back.
      await expect(page.locator('link[rel="manifest"], meta[name="mobile-web-app-capable"]')).toHaveCount(0);
      const said = (await page.locator("[data-portal-surface]").innerText()).match(/Fortleva/g) ?? [];
      expect(said).toHaveLength(1);
      await expect(page.locator('[data-slot="portal-foot"]')).toContainText("Client portal by Fortleva");
    });

    // An address the portal has no page for, and a contract that is not there: its tab keeps the section's name.
    for (const [address, tab] of [
      ["/portal/there-is-no-such-page", "Page not found"],
      ["/portal/contracts/there-is-no-such-contract", "Contracts"],
    ] as const) {
      test(`${address} leads back to the portal, not to the staff's sign-in`, async ({ page }) => {
        await page.goto(address);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
        await expect(page).toHaveTitle(`${tab} · ${seed.tenantName}`);
        await expect(page.locator("body")).toContainText(seed.tenantName);
        await expect(page.locator('a[href="/login"]')).toHaveCount(0);
        await page.getByRole("link", { name: "Go to the overview" }).click();
        await page.waitForURL((url) => url.pathname === "/portal");
      });
    }
  });

  test.describe("to nobody in particular", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("the sign-in names no agency: whose client reads it is not known there", async ({ page }) => {
      await page.goto("/portal/login");
      await expect(page).toHaveTitle("Sign in · Client portal");
      await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(seed.tenantName);
      // The staff's own does offer the app.
      await page.goto("/login");
      await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
    });
  });
});

/*
 * ONE CODE of the six the owner with an authenticator has in ten minutes, shared
 * by every spec of a run (`invoices.spec.ts`): the name that is refused costs
 * none, and the fixture puts both values back without a second.
 */
test.describe.serial("who may change it", () => {
  const putBack = () => resetCompanyFace(seed.tenantId, seed.tenantName);
  test.beforeAll(putBack);
  test.afterAll(putBack);

  test("nobody without an authenticator", async ({ browser }) => {
    const context = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    try {
      const page = await context.newPage();
      await page.goto("/settings/preferences");
      const card = page.getByTestId("company-face");
      await expect(card).toContainText(seed.tenantName);
      await expect(page.getByTestId("company-face-needs-factor")).toBeVisible();
      await expect(card.getByRole("button")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("somebody with one, once: an address is no name, and the client reads the new one at once", async ({ browser }) => {
    const { context, page } = await signInVaultOwner(browser, seed);
    const client = await browser.newContext({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });
    try {
      await page.goto("/settings/preferences");
      const card = page.getByTestId("company-face");
      await card.getByRole("button", { name: "Change what clients see…" }).click();
      const form = card.getByRole("form", { name: "Your company" });
      const [name, code] = [form.getByLabel("Company name"), form.getByLabel("Your authenticator code")];
      await name.fill("www.byran.test");
      await code.fill("123456");
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form.getByRole("alert")).toContainText("Write the company name on one line");
      // Refused before the code was looked at, so what they typed is all still there.
      await expect(name).toHaveValue("www.byran.test");
      await expect(code).toHaveValue("123456");

      await name.fill("Byrån i Örebro");
      await form.getByLabel("Privacy policy page").fill("byran.test/integritet");
      await code.fill(totpNow(seed.vaultOwnerTotpSecret));
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form).toHaveCount(0);
      await expect(card.locator('[data-field="name"]')).toHaveText("Byrån i Örebro");
      await expect(page.getByTestId("company-face-changed")).toContainText("Last changed by E2E Vault Owner");

      const portal = await client.newPage();
      await portal.goto("/portal/files");
      await expect(portal).toHaveTitle("Files · Byrån i Örebro");
      const privacy = portal.locator('[data-slot="portal-foot"]').getByRole("link", { name: "Privacy policy" });
      await expect(privacy).toHaveAttribute("href", "https://byran.test/integritet");
    } finally {
      await client.close();
      await context.close();
    }
  });
});
