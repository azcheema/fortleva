import { expect, test, type Browser, type Locator, type Page } from "./fixtures/test";

import { CONTACT_STORAGE_STATE, STORAGE_STATE, requireSeed, resetUpdateSchedule } from "./fixtures/tenant";
import { SLOW } from "./fixtures/keys";

/** The one toast that says `text` — never the whole stack (see the note at the first use). */
const toast = (page: Page, text: string | RegExp): Locator => page.locator("[data-sonner-toast]", { hasText: text });

/**
 * PROGRESS UPDATES, ACROSS BOTH PLANES (Phase 3, DATA_MODEL §6.16).
 *
 * A member writes a post in the composer, publishes it to the client,
 * and the contact reads it on their portal — the health chip, the title,
 * the summary — then the member archives it and it is gone from the
 * portal again. The seed has already published update #1 (AT_RISK), so
 * this one is #2, and archiving it in the same test leaves the seeded
 * post the newest for the visual sweep that runs after this file.
 *
 * WHAT ONLY A BROWSER CAN MEASURE: that five Tiptap editors, the publish
 * dialog's audience choice and the server action agree on ONE
 * document — `updates.dbtest.ts` calls the service with a body an
 * assertion built; this types into the editor and reads the row back
 * off a client's screen.
 */

const seed = requireSeed();

test.use({ storageState: STORAGE_STATE, locale: "en-US" });

async function portalShows(browser: Browser, text: string, present: boolean): Promise<void> {
  const contact = await browser.newContext({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });
  try {
    const page = await contact.newPage();
    await page.goto("/portal");
    await expect(page.locator("[data-portal-surface]")).toBeVisible({ timeout: 30_000 });
    // The seeded post is always there, so the card has rendered before
    // the count below is read — an absence must not be a page still loading.
    await expect(page.locator('[data-slot="portal-update"]').first()).toBeVisible({ timeout: 30_000 });
    const hit = page.locator('[data-slot="portal-update"]', { hasText: text });
    await expect(hit).toHaveCount(present ? 1 : 0, { timeout: 20_000 * SLOW });
  } finally {
    await contact.close();
  }
}

test.describe("progress updates", () => {
  test("a member publishes an update, the client reads it, and archiving takes it back", async ({ page, browser }) => {
    const title = `Sprint review ${Date.now()}`;
    const summary = `The homepage is live on staging ${Date.now()}`;

    await page.goto(`/projects/${seed.projectKey}/updates`);
    // The seeded post is pinned as the latest, with its health.
    await expect(page.locator('[data-slot="update-view"][data-health="AT_RISK"]').first()).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId("new-update").click();
    await expect(page.getByTestId("update-composer")).toBeVisible({ timeout: 30_000 });

    await page.getByTestId("health-OFF_TRACK").click();
    await page.getByLabel("Title").fill(title);
    const editor = page.getByTestId("update-section-SUMMARY");
    await editor.click();
    await page.keyboard.type(summary);
    // The live preview draws the same component the portal does.
    await expect(page.getByTestId("update-preview")).toContainText(summary);
    await expect(page.getByTestId("update-preview").locator('[data-slot="health-chip"]')).toHaveAttribute(
      "data-value",
      "OFF_TRACK",
    );

    await page.getByTestId("open-publish").click();
    await expect(page.getByRole("dialog", { name: "Publish update" })).toBeVisible();
    // The portal is on for the seeded project, so the client is the default audience.
    await expect(page.getByTestId("publish-audience-CLIENT_VISIBLE")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("publish-confirm").click();

    // Every toast assertion in this file filters by its TEXT: on a fast
    // machine the previous toast is still on screen when the next one
    // appears, and a bare `[data-sonner-toast]` then matches two
    // elements, which strict mode refuses (CI run 36169282318 — the
    // archive had succeeded; the locator had not).
    await expect(toast(page, /Update #\d+ published\. Your client can read it\./)).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/updates\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    const detail = page.getByTestId("update-detail");
    await expect(detail).toContainText(title);
    await expect(detail.locator('[data-slot="health-chip"]')).toHaveAttribute("data-value", "OFF_TRACK");
    await expect(detail).toHaveAttribute("data-visibility", "CLIENT_VISIBLE");

    await portalShows(browser, summary, true);

    // The all-updates page lists the seeded post too, newest first.
    const contact = await browser.newContext({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });
    try {
      const portal = await contact.newPage();
      await portal.goto(`/portal/projects/${seed.projectKey}/updates`);
      const posts = portal.locator('[data-slot="update-view"]');
      await expect(posts).toHaveCount(2, { timeout: 30_000 });
      await expect(posts.first().locator('[data-slot="health-chip"]')).toHaveAttribute("data-value", "OFF_TRACK");
      await expect(posts.nth(1).locator('[data-slot="health-chip"]')).toHaveAttribute("data-value", "AT_RISK");
    } finally {
      await contact.close();
    }

    // Archive from the detail page: a danger verb, so it asks first
    // (`InlineConfirm` swaps the button for the question and Yes / No).
    await page.getByTestId("published-actions").getByRole("button", { name: "Archive" }).click();
    await page.getByTestId("published-actions").getByRole("button", { name: "Yes" }).click();
    await expect(toast(page, "Update archived.")).toBeVisible({ timeout: 30_000 });
    await portalShows(browser, summary, false);
  });

  test("a saved draft shows in the list as a draft and never reaches the client", async ({ page, browser }) => {
    const summary = `Only the team reads this ${Date.now()}`;
    await page.goto(`/projects/${seed.projectKey}/updates/new`);
    await expect(page.getByTestId("update-composer")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("update-section-SUMMARY").click();
    await page.keyboard.type(summary);
    await page.getByTestId("save-draft").click();
    await expect(toast(page, "Draft saved.")).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/updates\/[0-9a-f-]{36}$/, { timeout: 30_000 });

    await page.goto(`/projects/${seed.projectKey}/updates`);
    const row = page.getByTestId("updates-list").locator("li", { hasText: summary });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText("Draft");
    await portalShows(browser, summary, false);

    // Discard it, so the list is as the seed left it.
    await row.getByRole("link").click();
    await expect(page.getByTestId("update-composer")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Discard draft" }).click();
    await page.getByTestId("update-composer").getByRole("button", { name: "Yes" }).click();
    await expect(toast(page, "Draft discarded.")).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(new RegExp(`/projects/${seed.projectKey}/updates$`), { timeout: 30_000 });
  });

  test("an update left half-written is put back, and thrown away on request", async ({ page }) => {
    const words = `Half an update ${Date.now()}`;
    const composer = page.getByTestId("update-composer");
    const notice = page.getByTestId("kept-text-notice");
    const back = page.getByRole("link", { name: "Back to updates" });
    // By links, never `page.goto`: a page load empties the browser's memory,
    // which is the one place unsaved words wait (ARC-25).
    const write = async () => {
      await page.getByTestId("new-update").click();
      await expect(composer).toBeVisible({ timeout: 30_000 });
    };
    await page.goto(`/projects/${seed.projectKey}/updates`);
    await write();
    await expect(notice).toHaveCount(0);
    await page.getByTestId("update-section-SUMMARY").click();
    await page.keyboard.type(words);
    await back.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${seed.projectKey}/updates$`), { timeout: 30_000 });

    await write();
    await expect(notice).toHaveAttribute("data-is", "restored");
    await expect(page.getByTestId("update-section-SUMMARY")).toContainText(words);
    await notice.getByRole("button", { name: "Throw it away" }).click();
    // The only copy, so it is asked about.
    await expect(notice).toContainText("Throw your text away?");
    await notice.getByRole("button", { name: "Yes" }).click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("update-section-SUMMARY")).not.toContainText(words);
    await back.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${seed.projectKey}/updates$`), { timeout: 30_000 });
    await write();
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("update-section-SUMMARY")).not.toContainText(words);
  });

  test("a draft somebody else has saved since is never written over: theirs is shown, and the words wait beside it", async ({
    page,
    context,
  }) => {
    const words = `Written twice ${Date.now()}`;
    const parts = (p: Page) => ({
      summary: p.getByTestId("update-section-SUMMARY"),
      save: p.getByTestId("save-draft"),
      notice: p.getByTestId("kept-text-notice"),
    });
    const type = async (p: Page, text: string) => {
      await parts(p).summary.click();
      await p.keyboard.press("ControlOrMeta+End");
      await p.keyboard.type(text);
    };
    const { summary, save, notice } = parts(page);
    await page.goto(`/projects/${seed.projectKey}/updates/new`);
    await expect(summary).toBeVisible({ timeout: 30_000 });
    await type(page, words);
    await save.click();
    await expect(page).toHaveURL(/\/updates\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(summary).toContainText(words, { timeout: 30_000 });

    // Somebody else, or the same person in another tab.
    const elsewhere = await context.newPage();
    await elsewhere.goto(page.url());
    await expect(parts(elsewhere).summary).toContainText(words, { timeout: 30_000 });
    await type(elsewhere, ", says a colleague");
    await parts(elsewhere).save.click();
    await expect(toast(elsewhere, "Draft saved.")).toBeVisible({ timeout: 30_000 });
    await expect(parts(elsewhere).save).toBeFocused();
    await elsewhere.close();

    await type(page, ", says the author");
    // To publish is to save first, and that is refused: nothing goes out.
    await page.getByTestId("open-publish").click();
    await page.getByTestId("publish-confirm").click();
    await expect(toast(page, /A newer version has been saved since you opened this/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(summary).toContainText(`${words}, says a colleague`, { timeout: 30_000 });
    await expect(notice).toHaveAttribute("data-is", "offered");
    // Never left on the page itself, where the next letter is a command: here
    // C, whose dialog would stand over the rest of this test, is not.
    await expect(notice).toBeFocused();
    await page.keyboard.press("c");
    await notice.getByRole("button", { name: "Put my text back" }).click();
    await expect(notice).toHaveAttribute("data-is", "restored");
    await expect(notice).toBeFocused();
    await expect(summary).toContainText(`${words}, says the author`);
    await expect(summary).not.toContainText("colleague");
    // Asked for with theirs in view, so now it may be saved.
    await save.click();
    await expect(notice).toHaveCount(0, { timeout: 30_000 });
    await page.reload();
    await expect(summary).toContainText(`${words}, says the author`, { timeout: 30_000 });

    // Half a date reads as none. Save stops at the box, and what is kept for
    // the way back is the whole date that stood there before.
    const to = page.locator("#update-to");
    await to.fill("2026-03-31");
    await save.click();
    await expect(toast(page, "Draft saved.")).toBeVisible({ timeout: 30_000 });
    await type(page, ", once more");
    await to.press("Backspace");
    await save.click();
    await expect(to).toBeFocused();
    await page.getByRole("link", { name: "Back to updates" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${seed.projectKey}/updates$`), { timeout: 30_000 });
    await page.goBack();
    await expect(notice).toHaveAttribute("data-is", "restored", { timeout: 30_000 });
    await expect(summary).toContainText(`${words}, says the author, once more`);
    await expect(to).toHaveValue("2026-03-31");

    // Discard it, so the list is as the seed left it.
    await page.getByRole("button", { name: "Discard draft" }).click();
    await page.getByTestId("update-composer").getByRole("button", { name: "Yes" }).click();
    await expect(toast(page, "Draft discarded.")).toBeVisible({ timeout: 30_000 });
  });

  /**
   * SCHEDULING (slice 135, founder decision C112): Later, a day and an hour —
   * the post is then LOCKED (its page is the post, a banner and Unschedule,
   * never the composer), the list says Scheduled, and the client cannot read
   * it. The hourly job's publish is `scheduled-updates.dbtest.ts`'s (a clock a
   * browser cannot move). Unscheduled and discarded at the end, so the list is
   * as the seed left it.
   */
  test("a scheduled update is locked, listed as Scheduled, unseen by the client, and Unschedule frees it", async ({
    page,
    browser,
  }) => {
    const summary = `Goes out tomorrow ${Date.now()}`;
    await page.goto(`/projects/${seed.projectKey}/updates/new`);
    await expect(page.getByTestId("update-composer")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("update-section-SUMMARY").click();
    await page.keyboard.type(summary);

    await page.getByTestId("open-publish").click();
    await expect(page.getByRole("dialog", { name: "Publish update" })).toBeVisible();
    await page.getByTestId("publish-when-later").click();
    await expect(page.getByTestId("publish-when-later")).toHaveAttribute("aria-checked", "true");
    // Tomorrow is the first answer, so any hour of it lies ahead.
    await expect(page.getByTestId("publish-date")).not.toHaveValue("");
    await page.getByTestId("publish-hour").selectOption("10");
    await expect(page.getByTestId("publish-confirm")).toHaveText("Schedule");
    await page.getByTestId("publish-confirm").click();
    await expect(toast(page, /Scheduled for .*10:00/)).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/updates\/[0-9a-f-]{36}$/, { timeout: 30_000 });

    // Locked: the post as it will read, when, and Unschedule — no composer.
    await expect(page.getByTestId("update-scheduled-banner")).toContainText("Your client will read it on the portal", {
      timeout: 30_000,
    });
    await expect(page.getByTestId("update-detail")).toContainText(summary);
    await expect(page.getByTestId("update-composer")).toHaveCount(0);
    const updatePage = page.url();

    await page.goto(`/projects/${seed.projectKey}/updates`);
    const row = page.getByTestId("updates-list").locator("li", { hasText: summary });
    await expect(row.getByTestId("update-scheduled-chip")).toHaveText("Scheduled", { timeout: 30_000 });
    await portalShows(browser, summary, false);

    await page.goto(updatePage);
    await page.getByTestId("update-unschedule").click();
    await expect(toast(page, "Unscheduled. It is a draft again.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("update-composer")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Discard draft" }).click();
    await page.getByTestId("update-composer").getByRole("button", { name: "Yes" }).click();
    await expect(toast(page, "Draft discarded.")).toBeVisible({ timeout: 30_000 });
  });
});

/**
 * THE UPDATE SCHEDULE (Phase 5 slice 102, founder decision C70): a cadence
 * and a day set on the Overview, and the Updates tab saying when the next
 * one is due. On the seed's ACTIVE project — a schedule exists only while a
 * project is active — with no post yet, so the next due day is the chosen
 * weekday after today: always ahead, never "late", whatever day CI runs on.
 * The reminders themselves are `update-reminders.dbtest.ts`'s (a clock a
 * browser cannot move), and the pre-filled "What got done" is
 * `update-body.test.ts`'s (the seed's one update leaves an empty window, so
 * a browser test of it would prove nothing). The schedule is reset by the
 * fixture before AND after — not through the UI this test may have failed
 * in — so a retry starts where the first attempt did and the project is
 * left as the seed made it.
 */
test.describe("the update schedule", () => {
  test.beforeAll(async () => {
    await resetUpdateSchedule(seed.tenantId, seed.activeProjectKey);
  });
  test.afterAll(async () => {
    await resetUpdateSchedule(seed.tenantId, seed.activeProjectKey);
  });

  /** Pick an option and wait for AutoForm's save to come back, before anything reloads. */
  const choose = async (page: Page, field: string, value: string) => {
    // The form's own save — a server action whose body carries the field —
    // never the timer pill's state check, which also posts on focus.
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        Boolean(r.request().headers()["next-action"]) &&
        (r.request().postData() ?? "").includes(field),
    );
    await page.locator(`select[name="${field}"]`).selectOption(value);
    await saved;
  };
  // AutoForm saves on change and shows no toast: reload until the server has it.
  const settles = async (page: Page, name: string) =>
    expect(async () => {
      await page.reload();
      await expect(page.getByRole("button", { name })).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 60_000 * SLOW });

  test("a weekly cadence on a Monday shows the next Monday on the Updates tab", async ({ page }) => {
    const key = seed.activeProjectKey;
    await page.goto(`/projects/${key}`);
    // A blank cadence sits behind "Add details" — a native <details>, whose
    // <summary> is no button to the accessibility tree.
    await page.locator("summary", { hasText: "Add details" }).click();
    await page.getByRole("button", { name: "Edit Updates to the client, currently None" }).click();
    await choose(page, "updateCadence", "WEEKLY");
    // Set, it moves out from behind the disclosure — and the day appears, Friday by default.
    await settles(page, "Edit Day for the update, currently Friday");
    await page.getByRole("button", { name: "Edit Day for the update, currently Friday" }).click();
    await choose(page, "updateWeekday", "1");
    await settles(page, "Edit Day for the update, currently Monday");

    await page.goto(`/projects/${key}/updates`);
    await expect(page.getByTestId("update-schedule")).toContainText(/Next update due Mon/, { timeout: 30_000 });
    await expect(page.getByTestId("update-late")).toHaveCount(0);
    await expect(page.getByTestId("update-due")).toHaveCount(0);

    // Back to None through the UI: the line goes (the fixture resets the day too).
    await page.goto(`/projects/${key}`);
    await page.getByRole("button", { name: "Edit Updates to the client, currently Weekly" }).click();
    await choose(page, "updateCadence", "NONE");
    await expect(async () => {
      await page.goto(`/projects/${key}/updates`);
      await expect(page.getByTestId("update-schedule")).toHaveCount(0, { timeout: 5_000 });
    }).toPass({ timeout: 60_000 * SLOW });
  });
});
