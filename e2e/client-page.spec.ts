import { holdBack, isActionPost } from "./fixtures/actions";
import { SLOW, openFold } from "./fixtures/keys";
import { requireSeed } from "./fixtures/tenant";
import { expect, test, type Locator, type Page } from "./fixtures/test";

/**
 * A CLIENT'S PAGE (slice 158): the first page says how things stand with them, in at
 * most four facts, then what waits on the team and on them, and has the company beside
 * it. The same form as a project's page (`project-page.spec.ts`), so that who knows one
 * of them knows both.
 *
 * `clients/glance.dbtest.ts` proves what the page may say to whom. This is the way
 * through it as somebody presses it.
 */

const seed = requireSeed();

const tabs = (page: Page): Locator => page.locator('nav[data-slot="tab-strip"]').getByRole("link");
const fact = (page: Page, name: string): Locator => page.getByTestId("client-facts").locator(`[data-fact="${name}"]`);

/** Their postal code, a detail nobody has filled in: it waits in the company's fold. */
function postalCode(page: Page) {
  const company = page.locator("#company");
  const code = (value: string) => company.getByRole("button", { name: `Edit Postal code, currently ${value}` });
  const save = async (from: string, keys: readonly string[], to: string): Promise<void> => {
    await code(from).click();
    const saved = page.waitForResponse((r) => isActionPost(r.request()));
    for (const key of keys) await page.keyboard.press(key);
    await page.keyboard.press("Enter");
    await saved;
    await expect(code(to)).toBeFocused();
    // As the server has it by now, and not only as it was typed.
    await expect(company.locator('[data-slot="inline-edit-field"][data-name="postalCode"]')).toHaveAttribute(
      "data-saved",
      to === "empty" ? "" : to,
      { timeout: 20_000 * SLOW },
    );
  };
  return {
    company,
    code,
    inTheFold: company.locator("details #client-postalCode"),
    fill: () => save("empty", [..."11122"], "11122"),
    empty: () => save("11122", ["ControlOrMeta+a", "Backspace"], "empty"),
  };
}

test.describe("a client's page (owner)", () => {
  test("the first page says how things stand, and each of its facts is the way to the rest", async ({ page }) => {
    const base = `/clients/${seed.clientId}`;
    await page.goto(base);
    await expect(tabs(page)).toHaveText([
      "Overview", "Contacts", "Projects", "Files", "Logins", "Domains and licences",
      "Agreements", "Contracts", "Invoices", "Reports",
    ]);
    // A fact is called what its tab is called, and leads there.
    for (const [name, label] of [
      ["projects", "Projects"],
      ["contacts", "Contacts"],
      ["invoices", "Invoices"],
      ["agreements", "Agreements"],
    ] as const) {
      await expect(fact(page, name)).toHaveAttribute("href", `${base}/${name}`);
      await expect(fact(page, name)).toContainText(label);
    }
    await expect(fact(page, "projects")).toContainText(/\d+ open/);
    await expect(fact(page, "contacts")).toContainText(/\d+ people\s*\d+ can sign in/);
    await expect(fact(page, "agreements")).toContainText(/\d+ active/);

    // What waits is a list of ways to deal with it, whoever it waits for: a project's
    // line leads to that project, where its own card says it in full.
    const waiting = page.getByTestId("client-waiting").locator("[data-waiting]");
    expect(await waiting.count()).toBeGreaterThan(0);
    for (const row of await waiting.all()) await expect(row).toHaveAttribute("href", /^\//);
    const project = page.getByTestId("client-waiting-client").locator(`[data-waiting="project-${seed.projectKey}"]`);
    await expect(project).toHaveAttribute("href", `/projects/${seed.projectKey}`);

    await fact(page, "projects").click();
    await page.waitForURL((url) => url.pathname === `${base}/projects`, { timeout: 20_000 * SLOW });
    await expect(tabs(page).filter({ hasText: "Projects" })).toHaveAttribute("aria-current", "page");
  });

  test("a client nobody has been added to says how to begin, and leads to the form", async ({ page }) => {
    const base = `/clients/${seed.longClientId}`;
    await page.goto(base);
    // Their one project is finished, which is not the same as having none.
    await expect(fact(page, "projects")).toContainText(/None open\s*1 earlier/);
    const first = fact(page, "contacts");
    await expect(first).toContainText("Add the first person");
    await expect(first).toHaveAttribute("href", `${base}/contacts#new-contact`);
    await first.click();
    await expect(page.locator("#new-contact").getByRole("textbox", { name: "Name" })).toBeInViewport({
      timeout: 20_000 * SLOW,
    });

    // Nor has anybody there a page to look at: their project says that, and draws no empty one under it.
    await page.goto(`${base}/projects`);
    const project = await page.locator('main a[href^="/projects/"]').first().getAttribute("href");
    await page.goto(`${project}/portal`);
    await expect(page.getByText("Nobody at this client can sign in, so there is no page of theirs to show.")).toBeVisible();
    await expect(page.locator("main [inert]")).toHaveCount(0);
  });

  test("a country is chosen and read by its name", async ({ page }) => {
    await page.goto(`/clients/${seed.longClientId}`);
    const company = page.locator("#company");
    const choose = async (from: string, to: string): Promise<void> => {
      await company.getByRole("button", { name: `Edit Country, currently ${from}` }).click();
      const saved = page.waitForResponse((r) => isActionPost(r.request()));
      await company.locator('select[name="countryCode"]').selectOption({ label: to });
      await saved;
      await expect(company.getByRole("button", { name: `Edit Country, currently ${to}` })).toBeVisible({
        timeout: 20_000 * SLOW,
      });
    };
    await choose("Sweden", "Norway");
    try {
      await page.reload();
      await expect(company.getByRole("button", { name: "Edit Country, currently Norway" })).toBeVisible();
    } finally {
      await choose("Norway", "Sweden");
    }
  });

  test("a detail filled in stays where it was, and the keyboard on it, until the fold around it is closed", async ({ page }) => {
    await page.goto(`/clients/${seed.longClientId}`);
    const { company, code, inTheFold, fill, empty } = postalCode(page);
    await openFold(company, "Add details");
    await fill();
    try {
      await expect(inTheFold).toHaveCount(1);
      await expect(code("11122")).toBeFocused();
      await company.locator("summary", { hasText: "Add details" }).click();
      await expect(inTheFold).toHaveCount(0);
      await expect(code("11122")).toBeVisible();
    } finally {
      await empty();
    }
  });

  test("a fold opened before the page has started holds what is filled in all the same", async ({ page }) => {
    await page.goto("/clients");
    // The page as the server drew it, its scripts still on their way: a slow line, and a quick hand.
    const letGo = await holdBack(page, (r) => r.resourceType() === "script");
    await page.evaluate((to) => {
      location.href = to;
    }, `/clients/${seed.longClientId}`);
    const { company, code, inTheFold, fill, empty } = postalCode(page);
    await company.locator("summary", { hasText: "Add details" }).click({ timeout: 20_000 * SLOW });
    await expect(company.locator("details")).toHaveAttribute("open", "");
    await letGo();
    await page.waitForLoadState();
    await fill();
    try {
      await expect(inTheFold).toHaveCount(1);
      await expect(code("11122")).toBeFocused();
    } finally {
      await empty();
    }
  });
});

test.describe("a client's page (employee)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("nothing about money for somebody who may not see it, and a company nobody here may change", async ({ page }) => {
    await page.goto("/login");
    await page.locator("#email").fill(seed.employeeEmail);
    await page.locator("#password").fill(seed.employeePassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL("**/home", { timeout: 30_000 });

    await page.goto(`/clients/${seed.clientId}`);
    await expect(fact(page, "projects")).toContainText(/\d+ open/);
    await expect(fact(page, "contacts")).toBeVisible();
    await expect(fact(page, "invoices")).toHaveCount(0);
    await expect(tabs(page).filter({ hasText: "Invoices" })).toHaveCount(0);
    const company = page.locator("#company");
    await expect(company).toContainText("Sweden");
    await expect(company.getByRole("button")).toHaveCount(0);
  });
});
