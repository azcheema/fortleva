import { expect, test, type Locator, type Page, type Route } from "./fixtures/test";

import { actionAnswered, isActionPost } from "./fixtures/actions";
import { SLOW, createOwnTask, deleteOwnTasks, openFold, openOwnTaskPeek, picker, pressUntil, rail } from "./fixtures/keys";
import { requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * WHAT SOMEBODY TYPED IS STILL THERE WHEN A SAVE DOES NOT GO THROUGH.
 *
 * Three things used to throw it away, and only a browser shows any of them:
 * React empties a `<form action>` after every action, a refused one included; a
 * server action nobody answers (no connection, a session that ended) rejects,
 * and in a transition that puts the error screen in the page's place; and a
 * task's panel takes a half-written comment with it when it closes.
 *
 * The agreement form stands for every form on `<ActionForm>`; the description
 * for a field that saves itself. That no form is left out is not this file's to
 * prove: `src/lib/action-calls-guard.test.ts` and the lint rule read them all.
 */

let seed!: E2ESeed;
let created: string[] = [];
/** An agreement a test has asked for, whether or not it got as far as removing it. */
let agreement: string | null = null;

test.beforeAll(() => {
  seed = requireSeed();
});

// The seed's other client, for `agreements.spec.ts`'s reason: the main one's
// agreements are counted elsewhere.
const agreementsPath = () => `/clients/${seed.longClientId}/agreements`;
const agreementRow = (page: Page, name: string): Locator =>
  page.locator(`[data-testid="agreement-item"][data-name="${name}"]`);

async function deleteAgreement(page: Page, name: string): Promise<void> {
  const row = agreementRow(page, name);
  await row.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Delete agreement" }).click();
  await row.getByRole("button", { name: "Yes" }).click();
  await expect(row).toHaveCount(0, { timeout: 20_000 * SLOW });
}

test.afterEach(async ({ page, context }) => {
  // Whatever a failed test left in the way of the clearing up.
  await context.setOffline(false);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const titles = created;
  const name = agreement;
  created = [];
  agreement = null;
  if (titles.length > 0) await deleteOwnTasks(page, seed, titles);
  if (name === null) return;
  await page.goto(agreementsPath());
  await expect(page.locator("#s-name")).toBeAttached({ timeout: 20_000 * SLOW });
  if ((await agreementRow(page, name).count()) > 0) await deleteAgreement(page, name);
});

test("a form that was refused, had no connection and was signed out keeps every field, and then saves them", async ({
  page,
  context,
}) => {
  await page.goto(agreementsPath());
  await openFold(page.locator("#new-service"), "Add agreement");
  const name = `E2E logotype ${Date.now()}`;
  const howOften = page.locator("#s-how-often");
  const price = page.locator("#s-price");
  const add = page.getByRole("button", { name: "Add agreement" });
  const expectKept = async (typedPrice: string) => {
    await expect(page.locator("#s-name")).toHaveValue(name);
    await expect(price).toHaveValue(typedPrice);
    // THE LIST IS THE ONE THAT MATTERED: it fell back to its first choice while
    // the page still looked right, and a one-off job was saved as a monthly one.
    await expect(howOften).toHaveValue("ONCE");
    await expect(page.locator("#s-renews")).toBeDisabled();
  };

  await page.locator("#s-name").fill(name);
  await howOften.selectOption("ONCE");
  await price.fill("twelve thousand");
  await add.click();
  await expect(page.getByText("Invalid input.").first()).toBeVisible({ timeout: 20_000 * SLOW });
  await expectKept("twelve thousand");

  await price.fill("12000");
  await context.setOffline(true);
  await add.click();
  await expect(page.getByText(/The connection failed before we heard back/).first()).toBeVisible({ timeout: 20_000 * SLOW });
  await expectKept("12000");
  await context.setOffline(false);

  // Signed out somewhere else: the page is still here, and says what to do.
  const cookies = await context.cookies();
  await context.clearCookies();
  await add.click();
  await expect(page.getByText(/You have been signed out/).first()).toBeVisible({ timeout: 20_000 * SLOW });
  await expectKept("12000");
  await context.addCookies(cookies);

  agreement = name;
  await add.click();
  await expect(page.getByText(`Added ${name}`)).toBeVisible({ timeout: 20_000 * SLOW });
  // Saved, so the form is ready for the next one — and shows what it would post.
  await expect(page.locator("#s-name")).toHaveValue("");
  await expect(howOften).toHaveValue("MONTHLY");
  await expect(page.locator("#s-renews")).toBeEnabled();
  const row = agreementRow(page, name);
  await expect(row.getByText("Once", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: /^Edit Price ex\. VAT, currently / })).toContainText("12,000");

  await deleteAgreement(page, name);
  agreement = null;
});

/** Only the description's own saves: the panel closes through a navigation that must go through. */
const isDescriptionSave = (route: Route): boolean =>
  isActionPost(route.request()) && (route.request().postData() ?? "").includes('"baseToken"');

const closePeek = async (page: Page): Promise<void> => {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("item-peek")).toHaveCount(0, { timeout: 20_000 * SLOW });
};

test("a description being saved does not hold its panel, saves what was typed since, and keeps what the last save could not deliver", async ({
  page,
}) => {
  const task = await createOwnTask(page, seed, "Unsaved description", created);
  const peek = page.getByTestId("item-peek");
  const editor = peek.getByTestId("description-editor");
  await expect(editor).toBeVisible({ timeout: 20_000 * SLOW });

  // 1. The panel closes at once, with one save on its way and more typed since:
  //    in a transition that save would hold the closing until it was answered.
  let letGo: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  let first = true;
  await page.route("**/*", async (route) => {
    if (first && isDescriptionSave(route)) {
      first = false;
      await held;
    }
    await route.fallback();
  });
  await editor.click();
  await page.keyboard.type("Call the printer");
  const onItsWay = page.waitForRequest((r) => isActionPost(r) && (r.postData() ?? "").includes('"baseToken"'));
  await editor.blur();
  await onItsWay;
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" before noon");
  await closePeek(page);
  const second = actionAnswered(page, { contains: "before noon" });
  letGo();
  await second;
  await page.unroute("**/*");
  await page.reload();
  await openOwnTaskPeek(page, seed, task.title);
  await expect(editor).toContainText("Call the printer before noon", { timeout: 20_000 * SLOW });

  // 2. The save made as the panel closes is never answered.
  await page.route("**/*", (route) => (isDescriptionSave(route) ? route.abort() : route.fallback()));
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(", and ask about the paper");
  await closePeek(page);
  await expect(page.getByText(`The description of ${task.key} may not have been saved`)).toBeVisible({ timeout: 20_000 * SLOW });
  await page.unroute("**/*");
  // Opened again, it is there — and saves itself, like anything typed there.
  const saved = actionAnswered(page, { contains: "ask about the paper" });
  await openOwnTaskPeek(page, seed, task.title);
  await expect(editor).toContainText("before noon, and ask about the paper", { timeout: 20_000 * SLOW });
  await saved;
  await expect(peek.getByTestId("description").getByText("Saved", { exact: true })).toBeVisible({ timeout: 20_000 * SLOW });
  await page.reload();
  await expect(editor).toContainText("before noon, and ask about the paper", { timeout: 20_000 * SLOW });
});

test("a description somebody else has saved since is never written over: the words stay, and are offered when the task is opened again", async ({
  page,
  context,
}) => {
  const task = await createOwnTask(page, seed, "Described twice", created);
  const editorOf = (p: Page) => p.getByTestId("item-peek").getByTestId("description-editor");
  const editor = editorOf(page);
  await expect(editor).toBeVisible({ timeout: 20_000 * SLOW });

  // Somebody else, or the same person in another tab.
  const elsewhere = await context.newPage();
  await elsewhere.goto(`/projects/${seed.projectKey}/backlog`);
  await openOwnTaskPeek(elsewhere, seed, task.title);
  const theirs = actionAnswered(elsewhere, { contains: ['"baseToken"', "closed on Mondays"] });
  await editorOf(elsewhere).click();
  await elsewhere.keyboard.type("The printer is closed on Mondays");
  await editorOf(elsewhere).blur();
  await theirs;
  await elsewhere.close();

  await editor.click();
  await page.keyboard.type("Ask about the paper");
  await editor.blur();
  await expect(page.getByText(/Someone else saved this description while you were editing/)).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(editor).toHaveText("Ask about the paper");
  await closePeek(page);
  await expect(page.getByText(`Someone else has saved a newer description of ${task.key}`)).toBeVisible({ timeout: 20_000 * SLOW });

  await openOwnTaskPeek(page, seed, task.title);
  await expect(editor).toHaveText("The printer is closed on Mondays", { timeout: 20_000 * SLOW });
  const question = page.getByTestId("item-peek").getByTestId("kept-text-notice");
  await expect(question).toHaveAttribute("data-is", "offered");
  // Asked for with theirs in view, so now it saves itself over it.
  const mine = actionAnswered(page, { contains: ['"baseToken"', "Ask about the paper"] });
  await question.getByRole("button", { name: "Put my text back" }).click();
  await expect(editor).toHaveText("Ask about the paper");
  await mine;
  await expect(question).toHaveCount(0);
  await page.reload();
  await expect(editor).toHaveText("Ask about the paper", { timeout: 20_000 * SLOW });
});

test("a task the client can see never goes on reading \"Private to team\" because the answer was lost", async ({ page }) => {
  await createOwnTask(page, seed, "Answer lost", created);
  const chip = rail(page).getByTestId("item-visibility").locator('[data-slot="visibility-badge"]');
  await expect(chip).toHaveAttribute("data-visibility", "INTERNAL", { timeout: 20_000 * SLOW });

  // The server does as it is asked, and its answer never arrives.
  let asked = 0;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (!isActionPost(request) || !(request.postData() ?? "").includes('"visibility"')) return route.fallback();
    asked += 1;
    await route.fetch();
    await route.abort("failed");
  });
  await pressUntil(page, "v", picker(page));
  await picker(page).getByTestId("item-visibility-CLIENT_VISIBLE").click();
  await expect(page.getByText(/The connection failed before we heard back/).first()).toBeVisible({ timeout: 20_000 * SLOW });
  // Nobody presses anything: the page reads itself again (`<ReadAgain>`).
  await expect(chip).toHaveAttribute("data-visibility", "CLIENT_VISIBLE", { timeout: 20_000 * SLOW });
  expect(asked).toBe(1);
  await page.unroute("**/*");
});

/** From here on every answer about the version comes from the one after this page's. */
const deploy = (page: Page): Promise<unknown> =>
  page.route("**/api/version?**", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), build: "the-next-one" } });
  });

/**
 * The pages asked for from here on. A refresh counts too, which the real version
 * after this one answers with a whole page load: here it would look like any
 * other. What Next fetches ahead for a link does not.
 */
function pageLoads(page: Page): string[] {
  const loads: string[] = [];
  page.on("request", (r) => {
    const asks = r.headers();
    const prefetch = "next-router-prefetch" in asks || "next-router-segment-prefetch" in asks;
    if (r.isNavigationRequest() || ("rsc" in asks && !prefetch)) loads.push(r.url());
  });
  return loads;
}

test("a page from before a deploy is told so, and never loaded again under what is being typed", async ({ page }) => {
  await createOwnTask(page, seed, "Older page", created);
  const note = page.getByTestId("item-peek").getByTestId("comment-editor");
  await expect(note).toBeVisible({ timeout: 20_000 * SLOW });

  await deploy(page);
  // A change whose answer is lost is what has the page read again by itself.
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (!isActionPost(request) || !(request.postData() ?? "").includes('"visibility"')) return route.fallback();
    await route.abort("failed");
  });
  await pressUntil(page, "v", picker(page));
  await picker(page).getByTestId("item-visibility-CLIENT_VISIBLE").click();
  await expect(page.getByText(/The connection failed before we heard back/).first()).toBeVisible({ timeout: 20_000 * SLOW });
  const loads = pageLoads(page);
  await note.click();
  await page.keyboard.type("Ask about the paper");
  await expect(page.getByText(/This page has been updated since you opened it/)).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(note).toHaveText("Ask about the paper");
  expect(loads).toEqual([]);
});

test("Home reads itself again for somebody who comes back to it, but not after a deploy, under a task half typed", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/home");
  const projects = page.getByTestId("quick-create-projects");
  await pressUntil(page, "c", projects);
  await projects.getByRole("option", { name: new RegExp(seed.projectKey) }).first().click();
  const title = page.getByTestId("quick-create-title");
  await title.fill("Ask about the paper");
  const loads = pageLoads(page);
  /** Another tab, for a little more than the minute that counts as having been away. */
  const goAndComeBack = async () => {
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.fastForward("01:01");
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };

  await deploy(page);
  // Once more where the strip's own script was not there yet.
  await expect(async () => {
    await goAndComeBack();
    await expect(page.getByText(/This page has been updated since you opened it/)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 20_000 * SLOW });
  await expect(title).toHaveValue("Ask about the paper");
  expect(loads).toEqual([]);

  // The same with nothing put online: read again.
  await page.unroute("**/api/version?**");
  await goAndComeBack();
  await expect.poll(() => loads.length, { timeout: 20_000 * SLOW }).toBeGreaterThan(0);
});

test("a task's panel closes without a connection, and the note nobody answered is in it when it opens again", async ({
  page,
  context,
}) => {
  const task = await createOwnTask(page, seed, "Unsent note", created);
  const peek = page.getByTestId("item-peek");
  const note = peek.getByTestId("comment-editor");
  await expect(note).toBeVisible({ timeout: 20_000 * SLOW });

  await context.setOffline(true);
  await note.click();
  await page.keyboard.type("Ask about the paper");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByText(/The connection failed before we heard back/).first()).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(note).toContainText("Ask about the paper");
  // Closing it is not a page to fetch: the list is still behind it, where the
  // browser's own error page used to be.
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]item=/);
  await expect(page.locator('[data-slot="table-row"]', { hasText: task.title })).toBeVisible();
  // Back is the panel again, and still nothing is asked of a server.
  await page.goBack();
  await expect(note).toContainText("Ask about the paper");
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  await context.setOffline(false);

  await openOwnTaskPeek(page, seed, task.title);
  await expect(note).toContainText("Ask about the paper", { timeout: 20_000 * SLOW });
  await peek.getByTestId("comment-editor-submit").click();
  await expect(peek.getByTestId("item-comment-body")).toContainText("Ask about the paper", { timeout: 20_000 * SLOW });
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  // No server action, but Better Auth's own client, which THROWS when nobody
  // answers: uncaught, the button stands on "Signing in…" for good.
  test("a sign-in nobody answered, or that failed on our side, says so, keeps what was typed and can be pressed again", async ({
    page,
    context,
  }) => {
    const email = page.locator('input[type="email"]');
    const password = page.locator('input[type="password"]');
    const button = page.getByRole("button", { name: "Sign in", exact: true });
    const allStillThere = async () => {
      await expect(button).toBeEnabled();
      await expect(email).toHaveValue("nobody@test.invalid");
      await expect(password).toHaveValue("not a password");
    };
    // Not the console's page, which has the same guard: it is served on a host of
    // its own, and this harness has only the app's (`src/proxy.ts`).
    for (const path of ["/login", "/portal/login"]) {
      // All of it again when the press came before the page's script.
      await expect(async () => {
        await context.setOffline(false);
        await page.goto(path);
        expect(new URL(page.url()).pathname).toBe(path);
        await email.fill("nobody@test.invalid");
        await password.fill("not a password");
        await context.setOffline(true);
        await button.click();
        await expect(page.getByText(/The connection failed before we heard back/)).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 20_000 * SLOW });
      await allStillThere();

      // What the server answers when its database does not. It read as a wrong password, and
      // sent people with the right one off to make a new one.
      await context.setOffline(false);
      await page.route("**/sign-in/email", (route) => route.fulfill({ status: 500 }));
      await button.click();
      await expect(page.getByText(/Something went wrong on our side/)).toBeVisible({ timeout: 10_000 * SLOW });
      await expect(page.getByText(/could not sign you in/)).toHaveCount(0);
      await allStillThere();
      await page.unroute("**/sign-in/email");
    }
  });
});
