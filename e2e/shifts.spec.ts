import { localDateString, localTimeInstant } from "@/lib/duration";
import { addDays } from "@/lib/week";

import { expect, test, type Locator, type Page } from "./fixtures/test";

import { isActionPost } from "./fixtures/actions";
import { SLOW, typeDay } from "./fixtures/keys";
import { clearShifts, forgetStaffNotice, plantForgottenShifts, requireSeed, type E2ESeed } from "./fixtures/tenant";
import { acknowledgeNoticeIfShown } from "./fixtures/timer";

/**
 * The working-time record put right in a browser (slice 145): a shift nobody
 * clocked out of asks its member when they stopped, however long ago it was,
 * and a day nobody clocked can be added, changed and taken away. On a week
 * three weeks back, so nothing here meets the shifts `time.spec.ts` clocks
 * today. The rules for the times are unit tests, the writes a dbtest's; this is
 * whether a person can do it.
 */

let seed!: E2ESeed;
let days: string[] = [];

const WAIT = { timeout: 15_000 * SLOW };
const ZONE = "Europe/Stockholm";
const dialog = (page: Page) => page.getByTestId("shift-dialog");
const outcome = (page: Page) => dialog(page).getByTestId("shift-outcome");
const rows = (page: Page) => page.getByTestId("shift-row");
const field = (page: Page, label: string) => dialog(page).getByLabel(label, { exact: true });
/** Where the keyboard goes when what it stood on has left the page: the ones still waiting, then the week's shifts. */
const waitingList = (page: Page) => page.locator("#forgotten-shifts");
const card = (page: Page) => page.locator("#shifts");
/** The week's entries, by the words it has while there are none. */
const week = (page: Page) => page.locator('[data-slot="section-card"]').filter({ hasText: /No hours in week \d+/ });
const emptyWeek = () => `/time?w=${addDays(days[0]!, -70)}`;
const GONE = "This shift was changed or deleted in the meantime. Check the list and try again.";
/** A shift's own menu, its question, and yes. */
async function takeAway(row: Locator): Promise<void> {
  await row.getByRole("button", { name: /^Actions for/ }).click();
  await row.page().getByRole("menuitem", { name: "Delete" }).click();
  await expect(row.getByText("Delete this shift? Its time leaves your working-time statement.")).toBeVisible();
  await row.getByRole("button", { name: "Yes" }).click();
}
/**
 * A link on the page has led to `place`: the keyboard is there, the place not
 * under the bar that stands still at the top (48 px), and the address as it
 * was: a step of the browser's own in its history is one at which Back does nothing.
 */
async function ledTo(page: Page, place: Locator): Promise<void> {
  await expect(place).toBeFocused();
  await expect(place).toBeInViewport();
  expect((await place.boundingBox())!.y).toBeGreaterThanOrEqual(48);
  expect(new URL(page.url()).hash).toBe("");
}

test.beforeEach(async ({ page }) => {
  seed = requireSeed();
  days = await plantForgottenShifts(seed.tenantId, seed.memberId);
  await page.goto("/time");
  await acknowledgeNoticeIfShown(page);
});

test.afterEach(async () => {
  await clearShifts(seed.tenantId, seed.memberId, days);
});

test("a forgotten clock-out is asked about weeks later: the end is put in, or said to be right", async ({ page }) => {
  await page.goto("/time");
  const waiting = page.getByTestId("forgotten-shifts").getByRole("listitem");
  await expect(waiting).toHaveCount(2);

  // The latest first: Tuesday's. Its end stands empty, and the keyboard is in it.
  await waiting.first().getByRole("button", { name: /^Put in the end/ }).click();
  const end = dialog(page).getByLabel("End", { exact: true });
  await expect(end).toBeFocused();
  await expect(end).toHaveValue("");
  await expect(dialog(page).getByLabel("Start", { exact: true })).toHaveValue("08:00");
  await expect(dialog(page).getByText("Closed automatically at 22:00. Put in when you stopped.")).toBeVisible();
  const save = dialog(page).getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await end.fill("16:45");
  await expect(outcome(page)).toHaveText("Worked: 8h 45m. Over five hours without a recorded break.");

  // The lunch nobody clocked, first put where the day had already ended.
  await dialog(page).getByRole("button", { name: "Add a break" }).click();
  const from = dialog(page).getByLabel("Break 1, start");
  await expect(from).toBeFocused();
  await from.fill("16:30");
  await dialog(page).getByLabel("Break 1, end").fill("17:00");
  await expect(outcome(page)).toHaveText("A break must lie inside its shift.");
  await expect(save).toBeDisabled();
  await from.fill("12:00");
  await dialog(page).getByLabel("Break 1, end").fill("12:30");
  await expect(outcome(page)).toHaveText("Worked: 8h 15m.");
  await save.click();
  await expect(dialog(page)).toHaveCount(0, WAIT);
  await expect(page.getByText("Shift saved.", { exact: true })).toBeVisible();
  await expect(waiting).toHaveCount(1, WAIT);
  await expect(waitingList(page)).toBeFocused();

  // Monday's was right as it stands.
  await waiting.first().getByRole("button", { name: /^It's right/ }).click();
  await expect(page.getByText("When did you stop working?")).toHaveCount(0, WAIT);
  await expect(card(page)).toBeFocused();

  await page.goto(`/time?w=${days[0]}`);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText("08:00–22:00");
  await expect(rows(page).nth(1)).toContainText("08:00–16:45");
  await expect(rows(page).nth(1)).toContainText("30m");
  await expect(rows(page).nth(1)).toContainText("8h 15m");
  await expect(page.getByText("Not confirmed", { exact: true })).toHaveCount(0);
});

test("a night nobody clocked is added, put right and taken away", async ({ page }) => {
  await page.goto(`/time?w=${days[0]}`);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first().getByText("Not confirmed", { exact: true })).toBeVisible();

  const add = async (day: string, start: string, end: string) => {
    await page.getByTestId("add-shift").click();
    await expect(dialog(page).getByLabel("Day", { exact: true })).toHaveValue(days[0]!);
    await dialog(page).getByLabel("Day", { exact: true }).fill(day);
    await dialog(page).getByLabel("Start", { exact: true }).fill(start);
    await dialog(page).getByLabel("End", { exact: true }).fill(end);
  };
  const submit = dialog(page).getByRole("button", { name: "Add a shift", exact: true });

  await add(days[3]!, "22:00", "02:00");
  await expect(outcome(page)).toHaveText("Worked: 4h. Ends the next day.");
  await submit.click();
  await expect(dialog(page)).toHaveCount(0, WAIT);
  await expect(rows(page)).toHaveCount(3, WAIT);
  const night = rows(page).nth(2);
  await expect(night).toContainText("22:00–02:00");
  await expect(night).toContainText("4h");

  // Over itself: refused in the dialog, with everything typed still there.
  await add(days[3]!, "23:00", "23:30");
  await submit.click();
  await expect(dialog(page).getByRole("alert")).toHaveText("There is already a shift at that time.", WAIT);
  await expect(dialog(page).getByLabel("Start", { exact: true })).toHaveValue("23:00");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("add-shift")).toBeFocused();

  await night.getByRole("button", { name: /^Change the shift on/ }).click();
  const save = dialog(page).getByRole("button", { name: "Save", exact: true });
  // Nothing changed yet: nothing to save.
  await expect(save).toBeDisabled();
  await dialog(page).getByLabel("End", { exact: true }).fill("01:30");
  await save.click();
  await expect(night).toContainText("22:00–01:30", WAIT);
  await expect(night).toContainText("3h 30m");

  // It was the night after: the whole shift moves.
  const day = night.getByRole("cell").first();
  const before = (await day.textContent())!;
  await night.getByRole("button", { name: /^Change the shift on/ }).click();
  await expect(field(page, "Start")).toBeFocused();
  await field(page, "Day").fill(days[4]!);
  await expect(outcome(page)).toHaveText("Worked: 3h 30m. Ends the next day.");
  await save.click();
  await expect(dialog(page)).toHaveCount(0, WAIT);
  await expect(day).not.toHaveText(before, WAIT);
  await expect(night).toContainText("22:00–01:30");

  await takeAway(night);
  await expect(rows(page)).toHaveCount(2, WAIT);
  // The row went, and what the keyboard stood on with it.
  await expect(card(page)).toBeFocused();
  await page.reload();
  await expect(rows(page)).toHaveCount(2);

  // Whoever types on elsewhere while it is being deleted is left there.
  const next = rows(page).nth(1);
  const id = (await next.getAttribute("id"))!.replace("shift-", "");
  let release = () => {};
  const released = new Promise<void>((r) => {
    release = r;
  });
  await page.route("**/*", async (route) => {
    if (isActionPost(route.request()) && (route.request().postData() ?? "").includes(id)) await released;
    await route.fallback();
  });
  try {
    const asked = page.waitForRequest((r) => isActionPost(r) && (r.postData() ?? "").includes(id));
    await takeAway(next);
    await asked;
    const note = page.getByTestId("new-entry-description");
    await note.fill("half a sentence");
    release();
    await expect(rows(page)).toHaveCount(1, WAIT);
    await expect(note).toBeFocused();
    await expect(note).toHaveValue("half a sentence");
  } finally {
    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }

  // One that is gone already says so. Its row goes all the same, and the keyboard not with it.
  await clearShifts(seed.tenantId, seed.memberId, [days[0]!]);
  await takeAway(rows(page).first());
  await expect(page.getByText(GONE, { exact: true })).toBeVisible(WAIT);
  await expect(rows(page)).toHaveCount(0, WAIT);
  await expect(card(page)).toBeFocused();
});

test("until the staff notice has been read it is the one thing there is to do", async ({ page }) => {
  await forgetStaffNotice(seed.tenantId, seed.email);
  const notice = page.locator("#notice");
  const start = page.locator("#quick-start");
  // The page's own, over the cards.
  const newEntry = page.getByRole("link", { name: "New entry", exact: true }).first();
  // A new version of it, months in: a week with shifts of their own keeps them, and the way to it.
  await page.goto(`/time?w=${days[0]}`);
  await expect(rows(page).first()).toBeVisible();
  const fromShifts = card(page).getByRole("link", { name: "Read the notice", exact: true });
  for (const press of [() => fromShifts.click(), () => fromShifts.press("Enter")]) {
    await press();
    await ledTo(page, notice);
  }

  // A week in which nobody has clocked anything: the way everybody first sees this page.
  await page.goto(emptyWeek());
  await expect(notice).toBeVisible();
  for (const waits of [start, newEntry, card(page), week(page), page.getByTestId("shift-clock-in"), page.getByTestId("new-entry-submit")]) {
    await expect(waits).toHaveCount(0);
  }
  // It is answered where they are when they have read it: at its end, with the keyboard too.
  await notice.getByTestId("notice-acknowledge").focus();
  await page.keyboard.press("Enter");
  await expect(card(page).getByTestId("add-shift")).toBeVisible(WAIT);
  await expect(notice).toHaveCount(0);
  await expect(newEntry).toBeVisible();
  // The notice went with its answer, and the keyboard is where time is started, and so is the page.
  await expect(start).toBeFocused();
  await expect(start).toBeInViewport();
});

test("a link to a place on My Time leads there at every press, and one press of Back still leaves it", async ({ page }) => {
  await page.goto(emptyWeek());
  const links = [
    [week(page).getByRole("link", { name: "New entry", exact: true }), page.locator("#new-entry")],
    [page.getByRole("link", { name: "New entry", exact: true }).first(), page.locator("#new-entry")],
  ] as const;
  const twice = async (link: Locator, place: Locator) => {
    for (const press of [() => link.click(), () => link.press("Enter")]) {
      await press();
      await ledTo(page, place);
    }
  };
  for (const [link, place] of links) await twice(link, place);
  // A week to come has no shifts, and none to add. The card is called "Today": it leads to this week's all the same.
  await page.goto(`/time?w=${addDays(localDateString(new Date(), ZONE), 14)}`);
  await expect(week(page)).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  const change = page.getByRole("link", { name: "Change or add a shift", exact: true });
  await change.click();
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible(WAIT);
  await expect(card(page)).toBeFocused();
  await expect(card(page)).toBeInViewport();
  await page.goto("/time");
  await twice(change, card(page));
  await page.getByRole("navigation").getByRole("link", { name: "Projects", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible(WAIT);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "My time", exact: true })).toBeVisible(WAIT);
});

test("on a page drawn hours ago the dialog knows what time it is, and a date can be typed digit by digit", async ({ page }) => {
  await page.goto("/time");
  await expect(page.getByTestId("add-shift")).toBeVisible();
  // The night goes by with the page open, and nothing draws it again: it is noon. (Not so many
  // hours on: an hour of the night the clocks change is two hours, or none.)
  const tomorrow = addDays(localDateString(new Date(), ZONE), 1);
  await page.clock.setFixedTime(localTimeInstant(tomorrow, "12:00", ZONE));
  await page.getByTestId("add-shift").click();
  await expect(field(page, "Day")).toHaveValue(tomorrow);
  await field(page, "Start").fill("10:00");
  await field(page, "End").fill("11:00");
  await expect(outcome(page)).toHaveText("Worked: 1h.");
  // One o'clock is still to come, says this computer. Its clock can be wrong: it says so, and does not stand in the way.
  const submit = dialog(page).getByRole("button", { name: "Add a shift", exact: true });
  await field(page, "End").fill("13:00");
  await expect(outcome(page)).toHaveText("A shift or a break can't start or end later than now.");
  await expect(submit).toBeEnabled();
  await field(page, "End").fill("11:00");

  // The server has a clock of its own, and the last word.
  await submit.click();
  await expect(dialog(page).getByRole("alert")).toHaveText("A shift or a break can't start or end later than now.", WAIT);

  // Until its last digit the year is 2, 20 and 202.
  await field(page, "Day").focus();
  await typeDay(page, field(page, "Day"), days[2]!);
  await expect(outcome(page)).toHaveText("Worked: 1h.");
  // What was refused is not what stands there now.
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  await submit.click();
  await expect(dialog(page)).toHaveCount(0, WAIT);
  await expect(page.getByText("Shift added.", { exact: true })).toBeVisible();
});

test("a shift that is gone by now says so, and leaves the list once the server answers again", async ({ page, context }) => {
  await page.goto(`/time?w=${days[0]}`);
  await expect(rows(page)).toHaveCount(2);
  const note = page.getByTestId("new-entry-description");
  await note.fill("half a sentence");
  await clearShifts(seed.tenantId, seed.memberId, [days[1]!]);
  await rows(page).nth(1).getByRole("button", { name: /^Change the shift on/ }).click();
  await field(page, "End").fill("16:00");
  const save = dialog(page).getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(dialog(page).getByRole("alert")).toHaveText(GONE, WAIT);
  // The button was disabled while it saved: the keyboard is back on it, not on the page behind.
  await expect(save).toBeFocused();

  // No connection by now. The page would be read again, and with nobody to answer that would take it away.
  await context.setOffline(true);
  const unanswered = page.waitForEvent("requestfailed", (r) => r.url().includes("/api/version"));
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await unanswered;
  await expect(dialog(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);
  // Not on the row's own button, which is about to leave.
  await expect(card(page)).toBeFocused();
  await context.setOffline(false);
  await expect(rows(page)).toHaveCount(1, WAIT);
  await expect(note).toHaveValue("half a sentence");
  await expect(card(page)).toBeFocused();

  // So does the question about one, when it is said to be right.
  await clearShifts(seed.tenantId, seed.memberId, [days[0]!]);
  await page.getByTestId("forgotten-shifts").getByRole("button", { name: /^It's right/ }).click();
  await expect(page.getByText(GONE, { exact: true })).toBeVisible(WAIT);
  await expect(page.getByText("When did you stop working?")).toHaveCount(0, WAIT);
  await expect(card(page)).toBeFocused();
});
