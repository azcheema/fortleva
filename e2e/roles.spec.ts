import { expect, test, type BrowserContext, type Locator, type Page } from "./fixtures/test";

import { actionAnswered } from "./fixtures/actions";
import { SLOW, openFold } from "./fixtures/keys";
import { ageVaultFactor, requireSeed, type E2ESeed } from "./fixtures/tenant";
import { signInVaultOwner, totpNow } from "./fixtures/vault-session";

/**
 * A ROLE'S TICKS, SAVED FROM A PAGE THAT IS NOT FRESH (slice 139). The card
 * used to send every box as it stood, so a page opened before somebody took a
 * permission away gave it back with its next save; and a save that wanted a
 * fresh code sent the owner to type it and brought them back to a card that
 * looked saved, with none of their changes in it.
 *
 * As the fixture's owner with an authenticator (`vault-session.ts`): saving a
 * role asks for a fresh factor, which signing in with a code stamps. TWO CODES
 * SPENT, ON PURPOSE — their step-ups are six per ten minutes, shared with other
 * specs. SERIAL, one signed-in context: a sign-in per test would run into the
 * sign-in limiter, and the last two tests age the factor.
 *
 * What the services refuse is `roles.dbtest.ts`'s and `admin.dbtest.ts`'s. The
 * role is this file's own, and is deleted at the end.
 */
let seed!: E2ESeed;

test.describe.serial("a role's permissions", () => {
  const name = `E2E ticks ${Date.now()}`;
  let context!: BrowserContext;
  let page!: Page;

  const card = (p: Page): Locator =>
    p.locator('[data-slot="section-card"]', { has: p.getByRole("heading", { name: `${name} Your own`, exact: true }) });
  /** By its code, which no page says any more: a name is a sentence, and may be written better one day. */
  const box = (p: Page, code: string): Locator => card(p).locator(`[data-code="${code}"]`).getByRole("checkbox");
  /** The page as it is now, with the role's card open. */
  const open = async (p: Page) => {
    await p.goto("/settings/roles");
    await openFold(card(p), "What it may do");
    await expect(box(p, "client:view")).toBeVisible({ timeout: 20_000 * SLOW });
  };
  const save = async (p: Page, changed: string, says: string) => {
    const answered = actionAnswered(p, { contains: changed });
    await card(p).getByRole("button", { name: "Save changes" }).click();
    await answered;
    await expect(card(p).getByText(says)).toBeVisible({ timeout: 20_000 * SLOW });
  };

  test.beforeAll(async ({ browser }) => {
    seed = requireSeed();
    ({ context, page } = await signInVaultOwner(browser, seed));
    await page.goto("/settings/roles");
    await page.getByLabel("Role name").fill(name);
    await page.getByRole("button", { name: "Create role" }).click();
    await expect(card(page)).toBeVisible({ timeout: 20_000 * SLOW });
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test("a page from before somebody else changed the role gives nothing back", async () => {
    await open(page);
    const elsewhere = await context.newPage();
    await open(elsewhere);
    await box(elsewhere, "client:view").check();
    await box(elsewhere, "project:view").check();
    await save(elsewhere, "project:view", "Saved (2 added, 0 taken away)");

    // This page never saw that, and adds a third to it.
    await expect(box(page, "client:view")).not.toBeChecked();
    await box(page, "work_item:view").check();
    await save(page, "work_item:view", "Saved (1 added, 0 taken away)");
    await expect(box(page, "client:view")).toBeChecked({ timeout: 20_000 * SLOW });

    // Taken away elsewhere; this page still shows it ticked, and saves another.
    await box(elsewhere, "client:view").uncheck();
    await save(elsewhere, "client:view", "Saved (0 added, 1 taken away)");
    await elsewhere.close();
    await expect(box(page, "client:view")).toBeChecked();
    await box(page, "comment:create").check();
    await save(page, "comment:create", "Saved (1 added, 0 taken away)");
    await open(page);
    await expect(box(page, "client:view")).not.toBeChecked();
    for (const code of ["project:view", "work_item:view", "comment:create"]) await expect(box(page, code)).toBeChecked();
  });

  test("the page says in words what a role is for and what it may do", async () => {
    await page.goto("/settings/roles");
    const cards = page.locator('[data-slot="section-card"]');
    // The four that come with Fortleva stand first, the one who may do most before the others; the database calls it CEO.
    for (const [i, says] of ["Owner", "Manager", "Admin", "Employee"].entries()) {
      await expect(cards.nth(i).getByRole("heading", { name: `${says} Built in`, exact: true })).toBeVisible();
    }
    await expect(page.getByText("CEO", { exact: false })).toHaveCount(0);
    await expect(cards.nth(3)).toContainText("Sees no invoices and no contracts.");
    await openFold(cards.nth(3), "What it may do");
    const invoices = cards.nth(3).locator('[data-code="invoice:view"]');
    await expect(invoices).toContainText("See invoices");
    await expect(invoices).toContainText("not allowed");
    // No code is left to read, and nothing is offered that does nothing yet.
    await expect(cards.nth(3).getByText(/[a-z]+:[a-z_]+/)).toHaveCount(0);
    await expect(page.locator('[data-code^="continuity_box"], [data-code^="issue:"], [data-code="audit:view"]')).toHaveCount(0);
    // What the pages call one of the four is not to be had, in either language, nor the word behind it.
    const role = page.getByLabel("Role name");
    const kept = page.getByText("That name belongs to one of the roles that come with Fortleva. Choose another one.");
    const taken = page.getByText("There is already a role with that name. Choose another one.");
    for (const [asked, refusal, other] of [
      ["Owner", kept, taken],
      [name, taken, kept],
      ["CEO", kept, taken],
      [name.toUpperCase(), taken, kept],
      ["Ägare", kept, taken],
    ] as const) {
      await role.fill(asked);
      await page.getByRole("button", { name: "Create role" }).click();
      await expect(refusal, asked).toBeVisible({ timeout: 20_000 * SLOW });
      await expect(other).toHaveCount(0);
      await expect(role).toHaveValue(asked);
    }
  });

  test("a member's roles are added and taken away one by one", async () => {
    await page.goto("/members");
    const roles = page.getByRole("button", { name: "Edit roles for E2E Employee", exact: true });
    const popover = page.locator('[data-slot="popover-content"]');
    const change = async (on: boolean, says: string) => {
      await roles.click();
      await popover.getByRole("checkbox", { name, exact: true }).setChecked(on);
      await popover.getByRole("button", { name: "Save roles" }).click();
      await expect(popover.getByText(says)).toBeVisible({ timeout: 20_000 * SLOW });
      await page.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
    };
    await expect(roles).toBeVisible({ timeout: 20_000 * SLOW });
    const before = await roles.innerText();
    await change(true, "Roles updated (1 added, 0 removed)");
    await expect(roles).toContainText(name);
    await change(false, "Roles updated (0 added, 1 removed)");
    await expect(roles).toHaveText(before);
  });

  test("inviting somebody to a role with protected powers takes a code, asked for in the form", async () => {
    expect(await ageVaultFactor(seed.tenantId, seed.vaultOwnerEmail)).toBeGreaterThan(0);
    await page.goto("/members");
    const form = page.locator("form", { has: page.locator("#invite-email") });
    const code = form.getByLabel("Authenticator code");
    const address = `invited-${Date.now()}@test.invalid`;
    await form.getByLabel("Email").fill(address);
    // Each says what it is for. An ordinary role asks for nothing; one with protected powers asks at once.
    await expect(form.getByRole("checkbox", { name: "Employee", exact: true })).toHaveAccessibleDescription(/their own hours/);
    await form.getByRole("checkbox", { name: "Employee", exact: true }).check();
    await expect(code).toHaveCount(0);
    await form.getByRole("checkbox", { name: "Manager", exact: true }).check();
    await expect(code).toBeVisible();
    // One that is refused does not stand in the way of the next, typed from the
    // keyboard; and what was filled in is still there.
    await code.fill("000000");
    await page.keyboard.press("Enter");
    await expect(form.getByText("Code did not match", { exact: false })).toBeVisible({ timeout: 20_000 * SLOW });
    await expect(code).toBeFocused();
    await page.keyboard.type("1");
    await expect(code).toHaveValue("1");
    // Without that role no code is asked for, whatever was refused; with it, again.
    const manager = form.getByRole("checkbox", { name: "Manager", exact: true });
    await manager.uncheck();
    await expect(code).toHaveCount(0);
    await expect(form.getByText("Code did not match", { exact: false })).toHaveCount(0);
    await manager.check();
    await code.fill(totpNow(seed.vaultOwnerTotpSecret));
    await page.keyboard.press("Enter");
    await expect(form.getByText(`Invitation sent to ${address}`)).toBeVisible({ timeout: 20_000 * SLOW });
    await expect(form.getByLabel("Email")).toHaveValue("");
    await expect(code).toHaveCount(0);
    // The field it was sent from is gone, and focus is where the next one begins.
    await expect(form.getByLabel("Email")).toBeFocused();

    // Who invited them and to what, for whoever reads the list; then taken back.
    const row = page.getByRole("row").filter({ hasText: address });
    await expect(row).toContainText("invited by E2E Vault Owner");
    await expect(row).toContainText("Manager");
    await row.getByRole("button", { name: `Actions for ${address}` }).click();
    await page.getByRole("menuitem", { name: "Cancel invitation" }).click();
    await row.getByRole("button", { name: "Yes" }).click();
    await expect(row).toHaveCount(0, { timeout: 20_000 * SLOW });
  });

  test("a save that needs a fresh code is said not to be done, and its ticks wait on the card", async () => {
    await open(page);
    expect(await ageVaultFactor(seed.tenantId, seed.vaultOwnerEmail)).toBeGreaterThan(0);
    await box(page, "document:view").check();
    await card(page).getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(/\/account\/step-up\?/, { timeout: 20_000 * SLOW });
    await expect(page.getByText("What you just tried has not been done yet.")).toBeVisible();
    await page.locator("#step-up-code").fill(totpNow(seed.vaultOwnerTotpSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL("**/settings/roles", { timeout: 20_000 * SLOW });

    // The card is open by itself, and says that these are not saved.
    const unsaved = card(page).getByTestId("role-unsaved");
    await expect(unsaved).toBeVisible({ timeout: 20_000 * SLOW });
    await expect(box(page, "document:view")).toBeChecked();
    await save(page, "document:view", "Saved (1 added, 0 taken away)");
    await expect(unsaved).toHaveCount(0);
    await open(page);
    await expect(box(page, "document:view")).toBeChecked();
    await expect(unsaved).toHaveCount(0);

    await card(page).getByRole("button", { name: "Delete" }).click();
    await card(page).getByRole("button", { name: "Yes" }).click();
    await expect(card(page)).toHaveCount(0, { timeout: 20_000 * SLOW });
  });
});
