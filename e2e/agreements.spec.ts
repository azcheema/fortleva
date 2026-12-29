import { expect, test, type Locator, type Page } from "./fixtures/test";

import { actionAnswered, isActionPost } from "./fixtures/actions";
import { openFold, typeDay } from "./fixtures/keys";
import { requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * A CLIENT'S AGREEMENTS, EDITED READ-FIRST (Phase 4 slice 113; founder
 * decision C88): an agreement's price and renewal date now move renewal
 * dates on and (slice 113b) draft invoices, so both are editable on the
 * Agreements tab — every value text until pressed, saved through the row;
 * pause and run again on one click; ending and deleting ask first.
 *
 * As the OWNER. Every value is asserted after a full reload, so what is
 * checked is the stored row and not the DOM the edit left behind. The
 * services' guarantees — the gates, the scope, the kind's rules, the year
 * range, the job that moves dates on — are `agreement-renewals.dbtest.ts`'s;
 * this proves the screen reaches them. Everything happens inside the
 * throwaway e2e tenant and is removed by teardown.
 */

let seed!: E2ESeed;

test.beforeAll(() => {
  seed = requireSeed();
});

/**
 * The agreement this spec adds lives on the seed's OTHER client (the long
 * name): `settings.spec.ts` counts the main client's agreements in its rate
 * form, and a run that fails half-way (a retry adds a second) must not leave
 * one there (the code review).
 */
const tab = (clientId = seed.longClientId) => `/clients/${clientId}/agreements`;
const rowOf = (page: Page, name: string) => page.locator(`[data-testid="agreement-item"][data-name="${name}"]`);
/** The form is a fold: open while the client has no agreement, closed after that. */
const openForm = (page: Page): Promise<void> => openFold(page.locator("#new-service"), "Add agreement");
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test.describe("a client's Agreements tab (owner)", () => {
  test("add an agreement, edit its price and renewal date read-first, pause it, run it again, end it, delete it", async ({ page }) => {
    await page.goto(tab());
    await openForm(page);
    const name = `E2E hosting ${Date.now()}`;
    await page.locator("#s-name").fill(name);
    await page.locator("#s-how-often").selectOption("MONTHLY");
    await page.locator("#s-price").fill("500");
    await page.locator("#s-renews").fill(inDays(40));
    await page.getByRole("button", { name: "Add agreement" }).click();
    await expect(page.getByText(`Added ${name}`)).toBeVisible();
    const row = rowOf(page, name);
    await expect(row).toBeVisible();
    // The form stays open for the next one, whatever stands above it now.
    await expect(page.locator("#s-name")).toHaveValue("");
    await expect(page.locator("#s-name")).toBeVisible();
    await expect(row.getByRole("button", { name: /^Edit Price ex\. VAT, currently / })).toContainText("500");
    // What becomes of its invoices is said on the row, and below what keeps one from being drafted.
    const invoicing = row.getByTestId("agreement-invoicing-state");
    await expect(invoicing).toHaveText("Fortleva drafts its invoice 14 days before each renewal.");

    // The price: a button until pressed; Enter saves.
    await row.getByRole("button", { name: /^Edit Price ex\. VAT, currently / }).click();
    const priced = page.waitForResponse((res) => isActionPost(res.request()));
    await page.keyboard.type("650");
    await page.keyboard.press("Enter");
    await priced;
    await page.reload();
    await expect(rowOf(page, name).getByRole("button", { name: /^Edit Price ex\. VAT, currently / })).toContainText("650");

    // The renewal date: a date control, TYPED as a person types it — the row's
    // form saves a date on BLUR, and Enter blurs it. Not `fill`: on CI run 38267530088 a `fill`
    // then Enter closed the editor on the new date and posted NOTHING (the
    // form's focus snapshot already held the filled value), the one inline
    // date no other spec had exercised.
    const next = inDays(70);
    await rowOf(page, name).getByRole("button", { name: /^Edit Renews on, currently / }).click();
    const control = rowOf(page, name).locator('input[type="date"][name="renewsAt"]');
    await expect(control).toBeFocused();
    const dated = page.waitForResponse((res) => isActionPost(res.request()));
    await typeDay(page, control, next);
    await page.keyboard.press("Enter");
    await dated;
    await page.reload();
    await expect(rowOf(page, name).locator(`[data-slot="inline-edit-field"][data-saved="${next}"]`)).toHaveCount(1);
    // …and the price is what it was: the date's save carried the date alone.
    await expect(rowOf(page, name).getByRole("button", { name: /^Edit Price ex\. VAT, currently / })).toContainText("650");

    // Pause and run again act on one click.
    await rowOf(page, name).getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Pause" }).click();
    await expect(rowOf(page, name).getByText("Paused", { exact: true })).toBeVisible();
    await expect(invoicing).toHaveText("On, but the agreement is paused: no invoice is drafted until it runs again.");
    await rowOf(page, name).getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Run again" }).click();
    await expect(rowOf(page, name).getByText("Paused", { exact: true })).toHaveCount(0);

    // Ending asks first — it used to act on one click — and can't be undone.
    const yes = rowOf(page, name).getByRole("button", { name: "Yes" });
    const question = rowOf(page, name).locator('[data-slot="inline-confirm"]');
    const askToEnd = async () => {
      await rowOf(page, name).getByRole("button", { name: `Actions for ${name}` }).click();
      await page.getByRole("menuitem", { name: "End agreement" }).click();
      await expect(yes).toBeFocused();
      // Nothing has been invoiced for it yet, and nothing is said of invoices.
      await expect(question).toHaveText(/^End .*\? It stops renewing, and an ended agreement can't be started again\.YesNo$/);
    };
    // Left for a field, the question closes and the keyboard stays in the field: the row's
    // menu used to take it back, and what was typed next went nowhere.
    await openForm(page);
    await askToEnd();
    await page.locator("#s-name").click();
    await expect(yes).toHaveCount(0);
    await page.keyboard.type("The next one");
    await expect(page.locator("#s-name")).toHaveValue("The next one");

    await askToEnd();
    await expect(rowOf(page, name).getByText("Ended", { exact: true })).toHaveCount(0);
    await rowOf(page, name).getByRole("button", { name: "Yes" }).click();
    await expect(rowOf(page, name).getByText("Ended", { exact: true })).toBeVisible();
    // An ended agreement's end date is text now: the day it ended, kept.
    await expect(rowOf(page, name).getByRole("button", { name: /^Edit Ends on/ })).toHaveCount(0);
    await rowOf(page, name).getByRole("button", { name: `Actions for ${name}` }).click();
    await expect(page.getByRole("menuitem", { name: "Pause" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "End agreement" })).toHaveCount(0);

    // Delete asks first too. The form is a closed fold by then, as whoever opens the page finds it.
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.locator("#s-name")).toBeHidden();
    await rowOf(page, name).getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Delete agreement" }).click();
    await yes.click();
    await expect(rowOf(page, name)).toHaveCount(0);
    // With the last one gone the page says how to begin, and its button leads into the form,
    // out of its fold. (An attempt that broke off half-way has left its own agreement here.)
    if ((await page.getByTestId("agreement-item").count()) === 0) {
      await page.getByRole("link", { name: "Add agreement" }).click();
      await expect(page.locator("#s-name")).toBeFocused();
      await expect(page.locator("#s-name")).toBeInViewport();
    }
  });

  test("the form asks for four things and keeps the rest behind More choices", async ({ page }) => {
    await page.goto(tab(seed.clientId));
    await openForm(page);
    const form = page.getByTestId("new-agreement");
    await expect(form.getByLabel("What they buy")).toBeVisible();
    await expect(form.locator("#s-ends")).toBeHidden();
    await openFold(form, "More choices");
    await expect(form.locator("#s-ends")).toBeVisible();
    // The price says what it is in, wherever that was chosen.
    await expect(form.getByLabel("Price ex. VAT (SEK)")).toBeVisible();
    await form.locator("#s-currency").selectOption("EUR");
    await expect(form.getByLabel("Price ex. VAT (EUR)")).toBeVisible();
    // What is bought once is not asked when it renews, and a day already typed is still there.
    await form.locator("#s-renews").fill("2027-03-01");
    await form.locator("#s-how-often").selectOption("ONCE");
    await expect(form.locator("#s-renews")).toBeHidden();
    await form.locator("#s-how-often").selectOption("YEARLY");
    await expect(form.locator("#s-renews")).toHaveValue("2027-03-01");
  });

  // Posts a form that says two things at once, or leaves one out, which only a page
  // whose list has slipped sends: never guess which is meant. A one-off job was once
  // saved as a monthly agreement that way.
  for (const { title, howOften, slip } of [
    {
      title: "an agreement that comes without how often is refused, not made monthly",
      howOften: "MONTHLY",
      slip: (form: Locator) => form.locator("#s-how-often").evaluate((el) => el.removeAttribute("name")),
    },
    {
      title: "what is bought once and comes with a renewal date is refused",
      howOften: "ONCE",
      slip: (form: Locator) =>
        form.locator("#s-renews").evaluate((el) => {
          (el as HTMLInputElement).disabled = false;
          (el as HTMLInputElement).value = "2027-03-01";
        }),
    },
  ]) {
    test(title, async ({ page }) => {
      await page.goto(tab());
      await openForm(page);
      const name = `E2E slipped ${howOften} ${Date.now()}`;
      const form = page.getByTestId("new-agreement");
      await form.locator("#s-name").fill(name);
      await form.locator("#s-how-often").selectOption(howOften);
      await slip(form);
      const answered = actionAnswered(page, { contains: name });
      await page.getByRole("button", { name: "Add agreement" }).click();
      await answered;
      await expect(page.getByText("Invalid input.").first()).toBeVisible();
      await page.reload();
      await expect(page.locator("#s-name")).toBeAttached();
      await expect(rowOf(page, name)).toHaveCount(0);
    });
  }

  test("a one-time agreement shows neither an interval nor a renewal date", async ({ page }) => {
    await page.goto(tab(seed.clientId));
    const migration = rowOf(page, "Migrering");
    await expect(migration).toBeVisible();
    // "Once" is text, never a control (one keystroke must not clear a date).
    await expect(migration.getByText("Once", { exact: true })).toBeVisible();
    await expect(migration.getByRole("button", { name: /^Edit How often/ })).toHaveCount(0);
    await expect(migration.getByRole("button", { name: /^Edit Renews on/ })).toHaveCount(0);
    // Nor does the question before it is ended speak of renewing.
    await migration.getByRole("button", { name: "Actions for Migrering" }).click();
    await page.getByRole("menuitem", { name: "End agreement" }).click();
    await expect(migration.locator('[data-slot="inline-confirm"]')).toHaveText("End Migrering? An ended agreement can't be started again.YesNo");
    await migration.getByRole("button", { name: "No", exact: true }).click();
    await expect(migration.getByText("Ended", { exact: true })).toHaveCount(0);
  });
});
