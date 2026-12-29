import { expect, test, type Page } from "./fixtures/test";

import { SLOW } from "./fixtures/keys";
import { importWorkspace, requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * A NEW PROJECT asks for two things, whom it is for and what it is called (slice 158):
 * its short name follows the name while it is typed, stands there to be changed, and is
 * the first free one when nobody touched it.
 *
 * WHAT THIS PROVES THAT THE DBTEST CANNOT: that the field follows, that a short name
 * somebody typed is left alone and is the one that is saved, and that the form is ready
 * for the next project of the same client.
 *
 * In the second workspace, never the shared one, whose lists other specs count.
 */

let seed!: E2ESeed;

test.beforeAll(async () => {
  seed = requireSeed();
  // The client it is for comes with this one.
  await importWorkspace(seed.secondTenantId);
});

async function into(page: Page, name: string) {
  await page.goto("/dashboard");
  await page.getByRole("button", { name: `Open ${name}`, exact: true }).click();
  await page.waitForURL("**/home");
}

test.beforeEach(async ({ page }) => into(page, seed.secondTenantName));
test.afterEach(async ({ page }) => into(page, seed.tenantName));

const said = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });

test("a project needs a client and a name; its short name is made from the name, and can be changed", async ({ page }) => {
  // Letters alone: a digit would end the short name's word.
  const word = `Z${Array.from({ length: 5 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("")}`;
  const key = word.toUpperCase();
  const name = page.locator("#p-name");
  const shortName = page.locator("#p-key");

  await page.goto("/projects");
  await page.locator("#p-client").selectOption({ label: "E2E Import Client" });

  // It follows the name, whatever is written there: accents and all.
  await name.fill("Ångströms bageri");
  await expect(shortName).toHaveValue("ANGS");
  await name.fill(`${word} webb`);
  await expect(shortName).toHaveValue(key);
  await expect(page.locator("#p-key-says")).toContainText(`${key}-12`);
  await name.press("Enter");
  await expect(said(page, key)).toBeVisible({ timeout: 30_000 * SLOW });

  // Ready for the next one: empty, the keyboard in the name, the client still chosen.
  await expect(name).toHaveValue("");
  await expect(name).toBeFocused();
  await expect(shortName).toHaveValue("");
  await expect(page.locator("#p-client option:checked")).toHaveText("E2E Import Client");

  // The same word again: nobody chose it, so nobody is told off for it.
  await name.fill(`${word} butik`);
  await expect(shortName).toHaveValue(key);
  await name.press("Enter");
  await expect(said(page, `${key}2`)).toBeVisible({ timeout: 30_000 * SLOW });

  // One that somebody typed is theirs: it stays while the name changes, and a taken one is said.
  await shortName.fill(key);
  await name.fill("Something else");
  await expect(shortName).toHaveValue(key);
  await name.press("Enter");
  await expect(page.getByText("Another project already has that short name.")).toBeVisible({ timeout: 30_000 * SLOW });
  await expect(name).toHaveValue("Something else");
  await expect(shortName).toHaveValue(key);

  // Emptied, it follows the name again.
  await shortName.fill("");
  await shortName.blur();
  await expect(shortName).toHaveValue("SOME");

  for (const made of [key, `${key}2`]) {
    await page.goto(`/projects/${made}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(word, { timeout: 30_000 * SLOW });
  }
});
