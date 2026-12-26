import { expect, test, type Browser, type BrowserContext, type Page } from "./fixtures/test";

import { SLOW, pressUntil } from "./fixtures/keys";
import { requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * "YOUR DEVICES" ON `/account` (slice 84, founder decision C50), in a
 * browser: a device signed out from another really is signed out.
 *
 * As the fixture EMPLOYEE, never the owner: the owner's session is the
 * storage state every other spec shares, and "Sign out everywhere else"
 * from it would end them all. The second device is told apart by its user
 * agent — the list names a device by what its browser says it is.
 *
 * The DB suite (`src/auth/account-security.dbtest.ts`) proves the rows;
 * this proves the screen reaches them, that the question is asked before
 * anything happens (`InlineConfirm`), and that the signed-out device lands
 * on the sign-in page — but not before its member has done something about
 * what stands half-written there. Whoever signs out themselves takes their
 * half-written words with them.
 *
 * RE-RUNNABLE: a failed first attempt leaves its devices signed in, and
 * the employee has sessions from other specs too, so the test first signs
 * every other device out from the one it is holding. And it rides out
 * Better Auth's own sign-in limiter (on under `next start`: three sign-ins
 * per ten seconds, one bucket for the whole run on localhost) by retrying
 * a refused sign-in rather than asserting on the first.
 */

let seed!: E2ESeed;

test.beforeAll(() => {
  seed = requireSeed();
});

const FIREFOX_ON_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0";

async function signedIn(browser: Browser, userAgent?: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: { cookies: [], origins: [] },
    serviceWorkers: "block",
    ...(userAgent ? { userAgent } : {}),
  });
  const page = await context.newPage();
  await page.goto("/login");
  await signIn(page);
  return { context, page };
}

/** On the sign-in page the tab stands on, without loading it again. */
async function signIn(page: Page, landing = "/home"): Promise<void> {
  await expect(async () => {
    // A sign-in that SUCCEEDED but was slow to land on /home must not be
    // repeated: `/login` does not redirect a signed-in visitor, so a second
    // pass would mint a second session for this context (the fix-pass
    // review's low) — an extra device row after the purge below.
    if (new URL(page.url()).pathname === landing) return;
    await page.locator("#email").fill(seed.employeeEmail);
    await page.locator("#password").fill(seed.employeePassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(`**${landing}`, { timeout: 15_000 });
  }).toPass({ timeout: 60_000, intervals: [2_000, 4_000, 6_000] });
}

test("a device signed out from \"Your devices\" is signed out, and \"everywhere else\" leaves only this one", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const here = await signedIn(browser);
  const opened: BrowserContext[] = [here.context];
  try {
    const devices = here.page.getByTestId("device");
    const signOutOthers = here.page.getByRole("button", { name: "Sign out everywhere else" });

    // Start from this device alone, whatever a retry or another spec left.
    await here.page.goto("/account");
    await expect(devices.first()).toBeVisible();
    if ((await devices.count()) > 1) {
      await signOutOthers.click();
      await here.page.getByRole("button", { name: "Yes" }).click();
      await expect(devices).toHaveCount(1);
    }

    const laptop = await signedIn(browser, FIREFOX_ON_LINUX);
    opened.push(laptop.context);
    const spare = await signedIn(browser);
    opened.push(spare.context);
    await laptop.page.goto("/time");

    await here.page.reload();
    await expect(devices).toHaveCount(3);
    await expect(devices.and(here.page.locator("[data-current]"))).toHaveCount(1);

    // One device, by name: the question first, nothing until "Yes".
    const row = devices.filter({ hasText: "Firefox on Linux" });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "Sign out" }).click();
    await expect(row.getByText("Sign out Firefox on Linux?")).toBeVisible();
    await row.getByRole("button", { name: "Yes" }).click();
    await expect(here.page.locator("[data-sonner-toast]", { hasText: "Firefox on Linux was signed out." })).toBeVisible();
    await expect(devices).toHaveCount(2);

    // It still has its cookie, and is sent to the form. A file is no place to
    // come back to: whoever pressed for one stood on the form for good, signed in.
    await laptop.page.getByTestId("time-export-csv").click();
    await laptop.page.waitForURL("**/login**", { timeout: 30_000 });
    expect(new URL(laptop.page.url()).searchParams.get("next")).toMatch(/^\/time\/export\?/);
    await signIn(laptop.page, "/time");
    await expect(laptop.page.getByTestId("time-export-csv")).toBeVisible();

    // Everywhere else: the spare goes, this device stays. The spare has a new
    // task half-written, and keeps its cookie: only the row behind it is gone.
    const title = spare.page.getByTestId("quick-create-title");
    await spare.page.goto(`/projects/${seed.projectKey}/backlog`);
    await pressUntil(spare.page, "c", title);
    await title.fill("Half a thought");
    await signOutOthers.click();
    await here.page.getByRole("button", { name: "Yes" }).click();
    // The plural's own words: the single device's toast may still be up.
    await expect(here.page.locator("[data-sonner-toast]", { hasText: /\bdevices? signed out\./ })).toBeVisible();
    await expect(devices).toHaveCount(1);
    await expect(devices.first()).toHaveAttribute("data-current", "true");

    await title.press("Enter");
    await expect(spare.page.getByText(/You have been signed out/).first()).toBeVisible({ timeout: 20_000 * SLOW });
    await expect(title).toHaveValue("Half a thought");
    // To the form, with all it had asked for.
    const asked = `/projects/${seed.projectKey}/backlog?item=${seed.projectKey}-1`;
    await spare.page.goto(asked);
    await spare.page.waitForURL("**/login**", { timeout: 30_000 });
    expect(new URL(spare.page.url()).searchParams.get("next")).toBe(asked);
    await here.page.goto("/home");
    await expect(here.page).toHaveURL(/\/home/);
  } finally {
    await Promise.all(opened.map((context) => context.close()));
  }
});

test("a link pressed in a tab left open after signing out in another leads to the form, and from there to its page", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await signedIn(browser);
  try {
    const beside = await context.newPage();
    await beside.goto("/home");
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.waitForURL("**/login");

    // Fetched by the page itself, which took the form for the page it had asked
    // for: after the right password, the form went on standing there.
    await beside.getByRole("navigation").getByRole("link", { name: "Tasks", exact: true }).first().click();
    await beside.waitForURL("**/login**", { timeout: 30_000 });
    expect(new URL(beside.url()).searchParams.get("next")).toBe("/tasks");
    await signIn(beside, "/tasks");
    await expect(beside.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("a note half-written when somebody signs out is not there for whoever signs in next in the same tab", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await signedIn(browser);
  try {
    // By links alone from here on: a page loaded again remembers nothing, and
    // the marker says at the end that none was.
    await page.evaluate(() => Object.assign(window, { sameTab: true }));
    const peek = page.getByTestId("item-peek");
    const note = peek.getByTestId("comment-editor");
    const go = (name: string) =>
      page.getByRole("navigation").getByRole("link", { name, exact: true }).first().click();
    const openFirstTask = async () => {
      await go("Tasks");
      await page.getByTestId("tasks-row").first().getByRole("link").click();
      await expect(note).toBeVisible({ timeout: 20_000 * SLOW });
    };
    const closeTask = async () => {
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0, { timeout: 20_000 * SLOW });
    };

    await openFirstTask();
    await note.click();
    await page.keyboard.type("Half a note");
    await closeTask();
    await go("Home");
    await page.waitForURL("**/home");
    await openFirstTask();
    await expect(note).toContainText("Half a note");
    await closeTask();

    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.waitForURL("**/login");
    await signIn(page);
    await openFirstTask();
    await expect(note).toHaveText("");
    expect(await page.evaluate(() => "sameTab" in window)).toBe(true);
  } finally {
    await context.close();
  }
});
