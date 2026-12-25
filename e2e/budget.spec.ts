import { expect, test, type Page } from "@playwright/test";

import { SLOW } from "./fixtures/keys";
import { importWorkspace, requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * A FORM THAT SHOWS WHAT IS STORED shows it again once it has saved
 * (`useStoredFields`): without it the budget's would go on showing what was
 * typed, also where the server stored something else, and post it again with
 * the next save.
 *
 * In the SECOND workspace, on a project of its own (`import-workspace`): the
 * shared project's budget is what the money and portal specs count. The
 * workspace pointer is the SESSION's, so the afterEach switches back.
 */
let seed!: E2ESeed;
let project!: { projectKey: string };

test.beforeAll(async () => {
  seed = requireSeed();
  project = await importWorkspace(seed.secondTenantId);
});

async function into(page: Page, name: string) {
  await page.goto("/dashboard");
  await page.getByRole("button", { name: `Open ${name}`, exact: true }).click();
  await page.waitForURL("**/home");
}

test.beforeEach(({ page }) => into(page, seed.secondTenantName));
test.afterEach(({ page }) => into(page, seed.tenantName));

test("a budget's form shows what was stored after every save, and starts over when the budget is archived", async ({
  page,
}) => {
  const amount = page.locator("#b-amount");
  const alerts = page.locator("#b-thresholds");
  const saved = page.locator("[data-sonner-toast]", { hasText: "Budget saved." });
  await page.goto(`/projects/${project.projectKey}/time`);
  await expect(page.getByRole("button", { name: "Create budget" })).toBeVisible({ timeout: 20_000 * SLOW });

  await amount.fill("40");
  // Stored in order and once each.
  await alerts.fill("100, 80, 80");
  await page.getByRole("button", { name: "Create budget" }).click();
  await expect(page.locator("#b-kind")).toBeDisabled({ timeout: 20_000 * SLOW });
  await expect(saved.first()).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(alerts).toHaveValue("80, 100");

  await alerts.fill("90, 50");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(alerts).toHaveValue("50, 90", { timeout: 20_000 * SLOW });

  // Refused, it is the member's again.
  await alerts.fill("0");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("form", { has: alerts }).getByRole("alert")).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(alerts).toHaveValue("0");

  await page.getByRole("button", { name: "Archive budget" }).click();
  await page.getByRole("button", { name: "Yes" }).click();
  await expect(page.getByRole("button", { name: "Create budget" })).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(amount).toHaveValue("");
  await expect(alerts).toHaveValue("80, 100");
});
