import { expect, test, type Locator, type Page } from "./fixtures/test";

import { isActionPost } from "./fixtures/actions";
import { openFold } from "./fixtures/keys";
import {
  clearUnsentMail,
  createBigProject,
  dropProject,
  plantHours,
  plantUnsentMail,
  readReplyAddressMailLink,
  requireSeed,
  type E2ESeed,
} from "./fixtures/tenant";

/**
 * The 2T settings surfaces in a browser (PLAN.md 2T screens; UI.md §3.1
 * "Settings", rule 12, rule 14): /settings/rates lists the seeded bill
 * cards, and takes a rate from the day it is added to the day it is taken
 * back, one that takes over from another, and one given to the hours logged
 * before it; the COST half is offered only behind a two-factor
 * confirmation (the owner has no factor enrolled, so the section shows the
 * confirm link and no amounts); /settings/time shows
 * the acknowledgment table and manages work types (add, rename inline,
 * archive, restore); the client's Agreements tab shows the seeded
 * agreement with its rate and the agreement-rate cards. The employee
 * (no rate:view_bill, no settings:view) reaches neither settings page.
 * Everything happens inside the throwaway e2e tenant and is removed by
 * teardown.
 */

let seed!: E2ESeed;
const SLOW = process.env["CI"] ? 3 : 1;

test.beforeAll(() => {
  seed = requireSeed();
});

test.describe("rates (owner)", () => {
  const WAIT = { timeout: 15_000 * SLOW };
  const rows = (page: Page) => page.getByTestId("rate-card-row");
  const theForm = (page: Page) => page.getByTestId("rate-bill-form");
  /** The rate stays on the row it is about: its menu, and one of the verbs in it. */
  const choose = async (row: Locator, verb: string) => {
    await row.getByRole("button", { name: /^Actions for/ }).click();
    await row.page().getByRole("menuitem", { name: verb, exact: true }).click();
  };

  /** A project of the test's own: nobody else's hours get these rates, and a second attempt starts from none. */
  let own: { projectId: string; key: string } | undefined;

  test.afterEach(async () => {
    if (own) await dropProject(own.projectId);
    own = undefined;
  });

  test("lists the seeded rates, and keeps what hours cost behind two-factor", async ({ page }) => {
    await page.goto("/settings/rates");
    await expect(page.getByRole("heading", { name: "Hourly rates", level: 1 })).toBeVisible();
    // The fixture seeds a rate for everyone (950 SEK) and one for an agreement (1 200 SEK).
    const everyone = rows(page).filter({ hasText: "Everyone" }).first();
    await expect(everyone).toContainText("950");
    await expect(everyone).toHaveAttribute("data-standing", "now");
    await expect(rows(page).filter({ hasText: "Förvaltning" }).first()).toBeVisible();

    // COST: the owner holds rate:view_cost but has no factor enrolled —
    // the section offers the confirmation, lists nothing, reveals nothing.
    await expect(page.getByRole("heading", { name: /What hours cost you/ })).toBeVisible();
    await expect(page.getByTestId("cost-mfa-link")).toBeVisible();
    await expect(page.getByTestId("cost-reveal")).toHaveCount(0);
    await expect(theForm(page)).toBeVisible();
    await expect(page.getByTestId("rate-cost-form")).toHaveCount(0);
  });

  test("a rate is added, ended today and taken back, and each step says what it did", async ({ page }) => {
    own = await createBigProject(seed.tenantId, 1);
    await page.goto("/settings/rates");
    const form = theForm(page);
    // What a new one meets stands under its day: for everyone there is a rate, for these two there is none.
    const ends = form.getByText("The rate that is there ends the day before.", { exact: true });
    await expect(ends).toBeVisible();
    await form.locator("#rate-bill-scope").selectOption("PROJECT_MEMBER");
    await form.locator("#rate-bill-member").selectOption({ label: "E2E Owner" });
    await form.locator("#rate-bill-project").selectOption(own.projectId);
    await expect(ends).toHaveCount(0);
    await form.getByTestId("rate-bill-amount").fill("875");
    await form.getByTestId("rate-bill-submit").click();
    await expect(form.getByRole("status")).toHaveText(
      new RegExp(`^E2E Owner · ${own.key} · .+: rate added from .+\\. Hours already logged are left as they are\\.$`),
      WAIT,
    );
    const row = rows(page).filter({ hasText: `E2E Owner · ${own.key}` });
    await expect(row).toHaveCount(1, WAIT);
    await expect(row).toContainText("875");
    await expect(row).toHaveAttribute("data-standing", "now");
    await expect(row).toHaveAttribute("data-open", "1");
    // THE FORM IS READY FOR THE NEXT ONE, AND SAYS WHAT IT WOULD POST. Its
    // person list used to go back to blank while the form still meant "one
    // person", and the next rate was saved for nobody — for everybody.
    await expect(form.locator("#rate-bill-scope")).toHaveValue("TENANT");
    await expect(form.locator("#rate-bill-member")).toHaveCount(0);

    // "Change logged hours" looks every one of them up again. It began on today's date, which
    // changed none of the hours logged before it, whatever the rate's new day was.
    await choose(row, "Change logged hours…");
    const again = page.getByTestId("rate-card-reprice-form");
    await expect(again.locator("#reprice-mode")).toHaveValue("ALL_UNBILLED");
    await expect(again.locator("#row-form-date")).toHaveCount(0);
    await again.getByRole("button", { name: "Cancel" }).click();
    await expect(again).toHaveCount(0);

    // The last day counts: ended today, it is still the one that applies today.
    await choose(row, "End this rate…");
    await page.getByTestId("rate-card-close-form").getByRole("button", { name: "Save the last day" }).click();
    await expect(page.getByText("The last day is saved.")).toBeVisible(WAIT);
    await expect(row).toHaveAttribute("data-open", "0", WAIT);
    await expect(row).toHaveAttribute("data-standing", "now");

    await choose(row, "Take it back…");
    await page.getByTestId("rate-card-takeBack-form").getByRole("button", { name: "Take it back" }).click();
    await expect(page.getByText("Taken back: it applies to no day.")).toBeVisible(WAIT);
    await expect(row).toHaveAttribute("data-standing", "never", WAIT);
    await expect(row).toContainText("Applies to no day");
    // There is nothing left of it to end.
    await row.getByRole("button", { name: /^Actions for/ }).click();
    await expect(page.getByRole("menuitem")).toHaveText(["Change logged hours…"]);
  });

  test("two rates follow each other, and hours logged before there was any get the one of their day", async ({ page }) => {
    own = await createBigProject(seed.tenantId, 1);
    const project = own;
    await plantHours(seed.tenantId, project.projectId, seed.memberId, 2);
    const fill = async (on: Page, amount: string, from?: string) => {
      const form = theForm(on);
      await form.locator("#rate-bill-scope").selectOption("PROJECT");
      await form.locator("#rate-bill-project").selectOption(project.projectId);
      await form.getByTestId("rate-bill-amount").fill(amount);
      if (from !== undefined) await form.locator("#rate-bill-from").fill(from);
      return form;
    };
    // Drawn before any of these rates was there.
    const elsewhere = await page.context().newPage();
    await elsewhere.goto("/settings/rates");
    await page.goto("/settings/rates");

    // THE FORM BEGINS ON TODAY, so whoever just fills it in has priced none of the hours before.
    const form = await fill(page, "700");
    const answer = form.getByRole("status");
    await form.getByTestId("rate-bill-submit").click();
    await expect(answer).toHaveText(/: rate added from .+\. Hours already logged are left as they are\.$/, WAIT);

    // A page from before that rate cannot say what the next one meets. It takes over all the
    // same, instead of being refused, and the answer says so.
    const late = await fill(elsewhere, "650");
    await late.getByTestId("rate-bill-submit").click();
    await expect(late.getByRole("status")).toContainText("It takes over from the one that was there.", WAIT);
    await elsewhere.close();

    // For the time before: it lasts until the other begins, and the hours of those days get it.
    await fill(page, "600", "2026-01-01");
    await expect(form.getByText(/^It lasts until .+: the next one begins the day after\.$/)).toBeVisible();
    const also = form.getByLabel("Also for hours already logged, for that day and later");
    await expect(also).not.toBeChecked();
    await also.check();
    await form.getByTestId("rate-bill-submit").click();
    await expect(answer).toHaveText(
      new RegExp(`^${project.key} · .+: rate added from Jan 1, 2026 to .+\\. After that, the next one applies\\. 2 entries changed\\.$`),
      WAIT,
    );
    await expect(also).not.toBeChecked();

    // The one that applies comes first, whichever was added last; what was replaced applies to no day.
    const theirs = rows(page).filter({ hasText: project.key });
    await expect(theirs).toHaveCount(3, WAIT);
    for (const [i, [amount, standing]] of ([["650", "now"], ["600", "past"], ["700", "never"]] as const).entries()) {
      await expect(theirs.nth(i)).toContainText(amount);
      await expect(theirs.nth(i)).toHaveAttribute("data-standing", standing);
    }

    // A last day chosen wrongly is put right, though only to an earlier one.
    const past = theirs.nth(1);
    await choose(past, "End it earlier…");
    const close = page.getByTestId("rate-card-close-form");
    await close.locator("#row-form-date").fill("2026-03-31");
    await close.getByRole("button", { name: "Save the last day" }).click();
    await expect(page.getByText("The last day is saved.")).toBeVisible(WAIT);
    await expect(past).toContainText("Mar 31, 2026", WAIT);

    // One that takes over from it goes on after that day, up to the next: said before it is added, and after.
    await page.getByRole("link", { name: "Add rate", exact: true }).click();
    await expect(form.locator("#rate-bill-scope")).toBeFocused();
    await fill(page, "610", "2026-02-01");
    const outlasts = "The old one was to end on Mar 31, 2026; the new one goes on after that day.";
    await expect(form.getByText(new RegExp(`^The rate that is there ends the day before\\. ${outlasts} It lasts until .+: the next one begins the day after\\.$`))).toBeVisible();
    await form.getByTestId("rate-bill-submit").click();
    await expect(answer).toContainText(`It takes over from the one that was there. ${outlasts}`, WAIT);
  });
});

test.describe("time tracking settings (owner)", () => {
  test("shows the notice status and manages work types: add, rename inline, archive, restore", async ({ page }) => {
    await page.goto("/settings/time");
    await expect(page.getByRole("heading", { name: "Time tracking", level: 1 })).toBeVisible();
    await expect(page.getByText(/Version 1, published/)).toBeVisible();
    // Every fixture member is listed with their standing against version 1:
    // the owner, the employee, (slice 85) the vault manager and (slice 93b)
    // the vault owner.
    const ackRows = page.getByTestId("notice-ack-row");
    await expect(ackRows).toHaveCount(4);
    await expect(page.getByText(/of 4 members have read version 1/)).toBeVisible();
    // The publish editor waits behind the disclosure; opening it reveals both locales' fields.
    await page.locator('summary[data-slot="disclosure-trigger"]', { hasText: "Edit the text and publish" }).click();
    await expect(page.getByTestId("notice-publish-form")).toBeVisible();
    await expect(page.locator("#notice-title-sv")).toHaveValue(/Fortleva/);

    // Six seeded work types (in the tenant's default locale, sv).
    const typeRows = page.getByTestId("work-type-row");
    await expect(typeRows).toHaveCount(6);

    // Add one.
    await page.getByTestId("work-type-name").fill("E2E Review");
    await page.locator("#work-type-billable").selectOption("no");
    await page.getByTestId("work-type-submit").click();
    const row = typeRows.filter({ hasText: "E2E Review" }).first();
    await expect(row).toBeVisible({ timeout: 15_000 * SLOW });
    await expect(row).toContainText("Not billable");

    // Rename it through the inline edit (Enter opens, type, Enter commits — AutoForm posts on blur).
    // While editing, the value lives in the control, not in the row's text, so the open
    // control is found by its accessible name rather than through the row's hasText filter.
    const trigger = row.getByRole("button", { name: "Edit Name, currently E2E Review" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const input = typeRows.getByRole("textbox", { name: "Name", exact: true });
    await expect(input).toBeVisible();
    await input.fill("E2E Review renamed");
    await page.keyboard.press("Enter");
    // AutoForm's success is its quiet "Saved" tick (the action's message is only used for errors).
    await expect(typeRows.filter({ hasText: "E2E Review renamed" }).first()).toBeVisible({ timeout: 15_000 * SLOW });
    await expect(typeRows.filter({ hasText: "E2E Review renamed" }).first().getByText("Saved")).toBeVisible({ timeout: 15_000 * SLOW });

    // Archive → it leaves the live table, reappears under the disclosure; restore brings it back.
    const renamed = typeRows.filter({ hasText: "E2E Review renamed" }).first();
    await renamed.getByRole("button", { name: /Actions for/ }).click();
    // Reversible, so the menu item acts at once — no confirm question.
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await expect(page.getByText("Work type archived.")).toBeVisible({ timeout: 15_000 * SLOW });
    const archivedRow = typeRows.filter({ hasText: "E2E Review renamed" }).first();
    await expect(archivedRow).toHaveAttribute("data-archived", "1", { timeout: 15_000 * SLOW });
    // The archived list waits behind the product's one disclosure (<details>/<summary>).
    await page.locator('summary[data-slot="disclosure-trigger"]', { hasText: "Archived types" }).click();
    await expect(archivedRow).toBeVisible();
    await archivedRow.getByRole("button", { name: /Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Restore" }).click();
    await expect(page.getByText("Work type restored.")).toBeVisible({ timeout: 15_000 * SLOW });
    await expect(typeRows.filter({ hasText: "E2E Review renamed" }).first()).toHaveAttribute("data-archived", "0", {
      timeout: 15_000 * SLOW,
    });
  });
});

test.describe("client agreements tab (owner)", () => {
  test("lists the agreements with their rate and the agreement rate cards", async ({ page }) => {
    await page.goto(`/clients/${seed.clientId}`);
    const tabs = page.locator('nav[data-slot="tab-strip"]');
    await tabs.getByRole("link", { name: "Agreements", exact: true }).click();
    await page.waitForURL(/\/clients\/[^/]+\/agreements$/);
    await expect(tabs.getByRole("link", { name: "Agreements", exact: true })).toHaveAttribute("aria-current", "page");
    // The Overview no longer carries the services card; this tab does.
    const maintenance = page.getByTestId("agreement-item").filter({ hasText: "Förvaltning" }).first();
    await expect(maintenance).toBeVisible();
    await expect(maintenance.getByTestId("agreement-rate")).toContainText("1,200.00");
    const cards = page.getByTestId("rate-card-row");
    await expect(cards.filter({ hasText: "Förvaltning" }).first()).toBeVisible();
    await openFold(page.locator("main"), "Add an hourly rate");
    await expect(page.getByTestId("rate-bill-form")).toBeVisible();
    // Pinned to SERVICE: what it applies to is no question here, and only this client's agreements are offered.
    await expect(page.locator("#rate-bill-scope")).toHaveCount(0);
    await expect(page.locator("#rate-bill-service option")).toHaveCount(3); // placeholder + 2 agreements
  });
});

/**
 * `/settings/notifications` — the one Settings page that is NOT gated,
 * because it administers one person's own mail rather than the
 * workspace. Both halves of it are asserted through a full reload, so
 * what is checked is the stored row and not the DOM the click left
 * behind.
 */
test.describe("notification settings", () => {
  type P = import("@playwright/test").Page;
  const level = (page: P) => page.locator("#n-email-level");
  const weekly = (page: P) => page.locator("#n-weekly");

  /**
   * `<AutoForm>` saves in a React transition with no navigation, so a
   * `page.reload()` fired straight after a `selectOption` CANCELS the
   * in-flight action and the page comes back with the old value — which
   * is exactly how this suite first went red.
   *
   * Waiting on the "Saved" tick would not fix it either: that live
   * region is per form, so the email form's tick can satisfy an
   * assertion while the CHECKBOX form's save is still in flight. Both
   * halves therefore confirm the same way — reload until the stored
   * value comes back changed. The reload is the assertion: what it
   * reads is the database, not the DOM the click left behind.
   */
  const savedLevel = async (page: P, value: string) => {
    await level(page).selectOption(value);
    await expect
      .poll(
        async () => {
          await page.reload();
          return level(page).inputValue();
        },
        { timeout: 20_000 * SLOW },
      )
      .toBe(value);
  };
  const savedWeekly = async (page: P, on: boolean) => {
    await weekly(page).setChecked(on);
    await expect
      .poll(
        async () => {
          await page.reload();
          return weekly(page).isChecked();
        },
        { timeout: 20_000 * SLOW },
      )
      .toBe(on);
  };

  test.afterEach(async ({ page }) => {
    // Restore the defaults, pass or fail: the owner's preference row
    // decides whether later specs get assignment mail, and a leftover
    // NONE would make a future test pass for the wrong reason.
    await page.goto("/settings/notifications");
    if (await weekly(page).isChecked()) await savedWeekly(page, false);
    if ((await level(page).inputValue()) !== "PARTICIPATING") {
      await savedLevel(page, "PARTICIPATING");
    }
  });

  test("the email level and the weekly reminder both survive a reload, and NONE says the reminder will not arrive", async ({
    page,
  }) => {
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
    // The default is the schema's, with no row written yet.
    await expect(level(page)).toHaveValue("PARTICIPATING");
    await expect(weekly(page)).not.toBeChecked();

    await savedLevel(page, "NONE");

    // Opting in while email is off is not an error — it is two settings
    // of the member's own that disagree, and the page says which wins.
    // The note is local state, so it appears on the click rather than
    // after the save.
    await weekly(page).check();
    await expect(page.getByText("this reminder will not be sent", { exact: false })).toBeVisible();
    await expect
      .poll(
        async () => {
          await page.reload();
          return weekly(page).isChecked();
        },
        { timeout: 20_000 * SLOW },
      )
      .toBe(true);
    // Neither form clobbered the other.
    await expect(level(page)).toHaveValue("NONE");
  });

  test("without a connection a list goes back to what is saved; typed text stays, marked, until it is saved", async ({
    page,
    context,
  }) => {
    const nobody = page.getByText(/The connection failed before we heard back/).first();
    await page.goto("/settings/notifications");
    await expect(level(page)).toHaveValue("PARTICIPATING");
    await context.setOffline(true);
    await level(page).selectOption("NONE");
    await expect(nobody).toBeVisible({ timeout: 20_000 * SLOW });
    // A list that went on saying "Nothing" would be a setting nobody has.
    await expect(level(page)).toHaveValue("PARTICIPATING");
    await context.setOffline(false);

    await page.goto("/settings/preferences");
    const hours = page.locator("#p-time-autoStopHours");
    const before = await hours.inputValue();
    const typed = before === "9" ? "8" : "9";
    await context.setOffline(true);
    await hours.fill(typed);
    await hours.press("Tab");
    await expect(nobody).toBeVisible({ timeout: 20_000 * SLOW });
    await expect(hours).toHaveValue(typed);
    await expect(hours).toHaveAttribute("aria-invalid", "true");
    await context.setOffline(false);
    // Enter tries the same words once more.
    const saved = async (value: string) => {
      const answered = page.waitForResponse((res) => isActionPost(res.request()));
      await hours.press("Enter");
      await answered;
      await expect(hours).not.toHaveAttribute("aria-invalid", "true");
      await page.reload();
      await expect(hours).toHaveValue(value);
    };
    await saved(typed);
    await hours.fill(before);
    await saved(before);
  });
});

/**
 * THE SUMMARY EMAIL's controls (Phase 5 slice 100; C68 (b)): how often, on
 * what day when weekly, at what hour of the member's own day — each asserted
 * through a reload, as above. The weekday select exists only while "Every
 * week" is chosen, and "Never" leaves no time to choose.
 */
test.describe("summary email settings", () => {
  type P = import("@playwright/test").Page;
  const cadence = (page: P) => page.locator("#n-summary-cadence");
  const hour = (page: P) => page.locator("#n-summary-hour");
  const weekday = (page: P) => page.locator("#n-summary-weekday");
  const saved = async (page: P, field: (p: P) => import("@playwright/test").Locator, value: string) => {
    await field(page).selectOption(value);
    await expect
      .poll(
        async () => {
          await page.reload();
          return field(page).inputValue();
        },
        { timeout: 20_000 * SLOW },
      )
      .toBe(value);
  };

  test.afterEach(async ({ page }) => {
    // Back to the defaults — every day at 08:00, Monday when weekly — pass or
    // fail: the shared owner's summary must not move for later specs.
    await page.goto("/settings/notifications");
    if ((await cadence(page).inputValue()) !== "WEEKLY") await saved(page, cadence, "WEEKLY");
    if ((await weekday(page).inputValue()) !== "1") await saved(page, weekday, "1");
    if ((await hour(page).inputValue()) !== "8") await saved(page, hour, "8");
    await saved(page, cadence, "DAILY");
  });

  test("cadence, weekday and hour survive a reload; the weekday shows only when weekly; Never leaves no time", async ({
    page,
  }) => {
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { name: "Summary email" })).toBeVisible();
    await expect(cadence(page)).toHaveValue("DAILY");
    await expect(hour(page)).toHaveValue("8");
    await expect(weekday(page)).toHaveCount(0);
    await expect(page.getByText("Your time zone:", { exact: false })).toBeVisible();

    await saved(page, cadence, "WEEKLY");
    await expect(weekday(page)).toHaveValue("1");
    await saved(page, weekday, "5");
    await saved(page, hour, "16");
    await expect(weekday(page)).toHaveValue("5");
    await expect(cadence(page)).toHaveValue("WEEKLY");

    await cadence(page).selectOption("NONE");
    await expect(hour(page)).toHaveCount(0);
    await expect(weekday(page)).toHaveCount(0);
    await expect
      .poll(
        async () => {
          await page.reload();
          return cadence(page).inputValue();
        },
        { timeout: 20_000 * SLOW },
      )
      .toBe("NONE");
  });
});

/**
 * THE MONTHLY REPORTS DRAFTED BY THEMSELVES (Phase 7 slice 120; founder
 * decision C96 (b)): one workspace switch on Preferences, ON by default. The
 * drafter's judgement is `src/documents/report-drafts.dbtest.ts`'s; the
 * browser proves the switch is where the founder was told and starts on.
 */
test.describe("monthly reports drafted by themselves (owner)", () => {
  test("the Workspace page offers the switch, on by default", async ({ page }) => {
    await page.goto("/settings/preferences");
    const box = page.getByTestId("pref-reports-draft-monthly");
    await expect(box).toBeVisible();
    await expect(box).toBeChecked();
    await expect(box).toBeEnabled();
    await expect(page.getByText("Draft a monthly report for every client on the 1st")).toBeVisible();
  });
});

/**
 * THE WORKSPACE'S REPLY ADDRESS (Phase 5 slice 100; C68 (k)): asking for one
 * takes a FRESH second factor, and this shared owner has no authenticator at
 * all — so the press sends them to set one up, and nothing is mailed. The
 * whole flow, with a factor, is `vault-owner.spec.ts`'s.
 */
test.describe("reply address (owner without an authenticator)", () => {
  test("shows where replies go, and asking for an address sends them to set up an authenticator first", async ({ page }) => {
    const address = `replies-nofactor-${Date.now()}@test.invalid`;
    await page.goto("/settings/preferences");
    const card = page.getByTestId("reply-address");
    await expect(card.getByTestId("reply-address-now")).toContainText("the owner's address");
    await card.getByLabel("New address for replies").fill(address);
    await card.getByRole("button", { name: "Send confirmation link" }).click();
    await page.waitForURL(/\/account\?notice=mfa_required/, { timeout: 15_000 * SLOW });
    expect(readReplyAddressMailLink(address)).toBeNull();
  });
});

/**
 * EMAILS THAT WERE GIVEN UP (slice 146; C117). Who may see the list, and what
 * "Send again" does to a mail, is `src/notify/given-up.dbtest.ts`'s. The browser
 * proves that the list opens the page while there is one, that a press says what
 * happened and takes the row away, that focus goes to what stands in its place,
 * and that the card leaves with the last row.
 */
test.describe("emails that were not sent (owner)", () => {
  test.afterAll(async () => {
    await clearUnsentMail(seed.tenantId);
  });

  test("open the Workspace page while there are any, and are sent again one by one or all at once", async ({ page }) => {
    const card = page.locator("#unsent");
    const rows = card.getByTestId("unsent-mail").getByRole("listitem");
    await page.goto("/settings/preferences");
    await expect(page.getByTestId("reply-address")).toBeVisible();
    await expect(card).toHaveCount(0);

    const former = await plantUnsentMail(seed.tenantId, seed.memberId, seed.contactEmail);
    await page.reload();
    await expect(card).toContainText("Emails that were not sent");
    await expect(rows).toHaveCount(3);
    // Newest first: to whom, what about, when it was written, and where it goes if their address is another by now.
    await expect(rows.first()).toContainText(seed.contactEmail);
    await expect(rows.first()).toContainText(`“Your contract with ${seed.tenantName} is signed” · written `);
    await expect(rows.first()).not.toContainText("their address now");
    await expect(rows.nth(1)).toContainText(former);
    await expect(rows.nth(1)).toContainText(`Goes to ${seed.email}, their address now.`);

    await card.getByRole("button", { name: `Send again to ${seed.contactEmail}` }).click();
    await expect(page.getByText("1 email is back in the queue.")).toBeVisible({ timeout: 15_000 * SLOW });
    await expect(rows).toHaveCount(2);
    await expect(card).not.toContainText(seed.contactEmail);
    await expect(rows.first().getByRole("button", { name: `Send again to ${seed.email}` })).toBeFocused();

    await card.getByRole("button", { name: "Send all again" }).click();
    await expect(page.getByText("2 emails are back in the queue.")).toBeVisible({ timeout: 15_000 * SLOW });
    await expect(card).toHaveCount(0);
    await expect(page.locator("main h1")).toBeFocused();
    await page.reload();
    await expect(page.getByTestId("reply-address")).toBeVisible();
    await expect(card).toHaveCount(0);
  });
});

test.describe("as the employee", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.locator("#email").fill(seed.employeeEmail);
    await page.locator("#password").fill(seed.employeePassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL("**/home", { timeout: 30_000 });
  });

  test("has neither settings page and sees no rate anywhere on the client", async ({ page }) => {
    await page.goto("/settings/rates");
    await expect(page.getByText("You do not have permission to see the hourly rates.")).toBeVisible();
    await expect(page.getByTestId("rate-card-row")).toHaveCount(0);
    await page.goto("/settings/time");
    await expect(page.getByText("You do not have permission to see time-tracking settings.")).toBeVisible();
    await expect(page.getByTestId("notice-ack-row")).toHaveCount(0);
    // The employee is assigned to the client: agreements show names, never rates (UI.md rule 14).
    await page.goto(`/clients/${seed.clientId}/agreements`);
    await expect(page.getByTestId("agreement-item").filter({ hasText: "Förvaltning" }).first()).toBeVisible();
    await expect(page.getByTestId("agreement-rate")).toHaveCount(0);
    await expect(page.getByTestId("rate-card-row")).toHaveCount(0);
    await expect(page.getByText("1,200.00")).toHaveCount(0);
  });

  test("but DOES reach /settings/notifications — that page is nobody else's to administer", async ({
    page,
  }) => {
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
    await expect(page.locator("#n-email-level")).toHaveValue("PARTICIPATING");
  });
});
