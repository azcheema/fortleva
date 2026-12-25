import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";

import { isActionPost } from "./fixtures/actions";
import { SLOW, createOwnTask, deleteOwnTasks, openOwnTaskPeek, shareOpenTask } from "./fixtures/keys";
import { requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * THE COMMENTS SECTION IN A REAL BROWSER (UI.md §5.4 / §5.6, slice 10).
 *
 * The service's rules are `comments.dbtest.ts`'s; what only a browser
 * can see is the round trip: words typed into the composer become a
 * comment with the author, the chip and the count on the refresh the
 * post causes (⌘Enter / Ctrl+Enter posts, and the editor clears), the
 * task's history gains a "commented" row, an edit in place replaces
 * the body and marks it edited, and the row's delete behind the §5.9
 * question removes it. On a private task there is no mode toggle — a
 * note follows the task, and the hint says so. And words not yet posted
 * outlive the panel: closed and opened again, they are where they were.
 *
 * The task is the test's own and is removed in `afterEach`, pass or
 * fail; its thread goes with it (the cascade).
 */

let seed!: E2ESeed;
let created: string[] = [];

test.beforeAll(() => {
  seed = requireSeed();
});

test.afterEach(async ({ page }) => {
  const titles = created;
  created = [];
  await deleteOwnTasks(page, seed, titles);
});

test("post an internal note from the peek; edit it in place; delete it", async ({ page }) => {
  await createOwnTask(page, seed, "Comments task", created);
  const peek = page.getByTestId("item-peek");
  const section = peek.getByTestId("item-comments");
  await expect(section).toBeVisible();
  await expect(section.getByTestId("item-comment")).toHaveCount(0);

  // A private task: no mode toggle, and the hint names the task.
  const composer = section.getByTestId("comment-composer");
  await expect(composer).toBeVisible();
  await expect(composer.getByTestId("comment-mode-INTERNAL")).toHaveCount(0);
  await expect(composer).toContainText("Follows");

  // Type into the editor (loaded on demand) and post with the key.
  const editor = composer.getByTestId("comment-editor");
  await expect(editor).toBeVisible({ timeout: 20_000 * SLOW });
  const words = `Needs a repro ${Date.now()}`;
  await editor.click();
  await page.keyboard.type(words);
  await expect(composer.getByTestId("comment-editor-submit")).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+Enter");

  const row = section.getByTestId("item-comment");
  await expect(row).toHaveCount(1, { timeout: 20_000 * SLOW });
  await expect(row.getByTestId("item-comment-body")).toContainText(words);
  // A comment is a class-B row: its own chip, INTERNAL under a private task.
  await expect(row.locator('[data-slot="visibility-badge"]')).toHaveAttribute("data-visibility", "INTERNAL");
  // The count lives in the card's header slot, beside the body the section testid wraps.
  await expect(peek.getByTestId("item-comment-count")).toHaveText("1 comment");
  // The editor cleared, and the live region spoke.
  await expect(editor).not.toContainText(words);
  await expect(composer.locator('[role="status"]')).toContainText("Note posted");
  // The task's history says so.
  await expect(peek.getByTestId("item-activity").locator('[data-field="comment"]')).toHaveCount(1, {
    timeout: 20_000 * SLOW,
  });

  // Edit in place: the row's menu, then the editor seeded with the words.
  await row.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const edit = row.getByTestId("comment-edit-editor");
  await expect(edit).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(edit).toContainText(words);
  await edit.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" — fixed in staging");
  await row.getByTestId("comment-edit-editor-submit").click();
  await expect(row.getByTestId("item-comment-body")).toContainText("fixed in staging", { timeout: 20_000 * SLOW });
  await expect(row).toContainText("(edited)");
  await expect(row.getByTestId("comment-edit-editor")).toHaveCount(0);

  // Delete behind the in-place question, whose Escape is its own: the panel stays.
  const yes = row.getByRole("button", { name: "Yes" });
  await row.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(yes).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(yes).toHaveCount(0);
  await expect(peek).toBeVisible();
  await row.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await yes.click();
  await expect(section.getByTestId("item-comment")).toHaveCount(0, { timeout: 20_000 * SLOW });
  await expect(section).toContainText("No comments yet");
});

test("a note half-written when the panel closes is there when it opens again — and so is an edit", async ({ page }) => {
  const task = await createOwnTask(page, seed, "Half-written note", created);
  const peek = page.getByTestId("item-peek");
  const composer = peek.getByTestId("comment-composer");
  const editor = composer.getByTestId("comment-editor");
  const reopen = async () => {
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0, { timeout: 20_000 * SLOW });
    await openOwnTaskPeek(page, seed, task.title);
    await expect(editor).toBeVisible({ timeout: 20_000 * SLOW });
  };

  await expect(editor).toBeVisible({ timeout: 20_000 * SLOW });
  await editor.click();
  await page.keyboard.type("Ask the client about");
  await reopen();
  await expect(editor).toContainText("Ask the client about");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" the domain");
  await page.keyboard.press("ControlOrMeta+Enter");
  const row = peek.getByTestId("item-comment");
  await expect(row.getByTestId("item-comment-body")).toContainText("Ask the client about the domain", {
    timeout: 20_000 * SLOW,
  });
  // Posted, so nothing is waiting any more.
  await expect(composer.getByTestId("comment-editor-submit")).toBeDisabled();
  await reopen();
  await expect(composer.getByTestId("comment-editor-submit")).toBeDisabled();

  // An edit in place, the same: open where it was left — until it is given up.
  await row.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const edit = row.getByTestId("comment-edit-editor");
  await expect(edit).toBeVisible({ timeout: 20_000 * SLOW });
  await edit.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" and the mail");
  // Outside the edit, where Escape is the panel's and not "cancel".
  await peek.getByTestId("item-comment-count").click();
  await reopen();
  await expect(edit).toContainText("the domain and the mail", { timeout: 20_000 * SLOW });
  await row.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(row.getByTestId("item-comment-body")).toHaveText("Ask the client about the domain");
  await reopen();
  await expect(row.getByTestId("item-comment-body")).toBeVisible();
  await expect(edit).toHaveCount(0);
});

test("a note nobody answered comes back as a note, whatever was chosen while it was on its way", async ({ page }) => {
  await createOwnTask(page, seed, "Note on its way", created);
  await shareOpenTask(page);
  const peek = page.getByTestId("item-peek");
  const composer = peek.getByTestId("comment-composer");
  const editor = composer.getByTestId("comment-editor");
  const words = "They can pay twice that";

  // Posted as an internal note; the answer is held, and then lost.
  let lose: () => void = () => {};
  const lost = new Promise<void>((resolve) => {
    lose = resolve;
  });
  const isThePost = (r: Request) => isActionPost(r) && (r.postData() ?? "").includes(words);
  await page.route("**/*", async (route) => {
    if (!isThePost(route.request())) return route.fallback();
    await lost;
    await route.abort();
  });
  await expect(composer.getByTestId("comment-mode-INTERNAL")).toBeChecked({ timeout: 20_000 * SLOW });
  await editor.click();
  await page.keyboard.type(words);
  const onItsWay = page.waitForRequest(isThePost);
  await page.keyboard.press("ControlOrMeta+Enter");
  await onItsWay;
  // The next one is to be for the client.
  await composer.getByTestId("comment-mode-CLIENT_VISIBLE").click();
  await expect(composer.getByTestId("comment-mode-CLIENT_VISIBLE")).toBeChecked();
  lose();

  await expect(page.getByText(/The connection failed before we heard back/).first()).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(editor).toHaveText(words);
  await expect(composer.getByTestId("comment-mode-INTERNAL")).toBeChecked();
  await page.unroute("**/*");
  await composer.getByTestId("comment-editor-submit").click();
  const row = peek.getByTestId("item-comment");
  await expect(row.getByTestId("item-comment-body")).toHaveText(words, { timeout: 20_000 * SLOW });
  await expect(row).toHaveAttribute("data-visibility", "INTERNAL");
});

/** The task's one comment, in its panel. */
const parts = (p: Page) => {
  const peek = p.getByTestId("item-peek");
  const row = peek.getByTestId("item-comment");
  return { peek, row, body: row.getByTestId("item-comment-body"), edit: row.getByTestId("comment-edit-editor") };
};

async function startEdit(p: Page): Promise<void> {
  const { row, edit } = parts(p);
  await row.getByRole("button", { name: /Actions for/ }).click();
  await p.getByRole("menuitem", { name: "Edit" }).click();
  await expect(edit).toBeVisible({ timeout: 20_000 * SLOW });
  await edit.click();
  await p.keyboard.press("ControlOrMeta+End");
}

/** "The logo is blue", with an edit of it (" and round") left half-written: the panel is closed. */
async function leaveAnEdit(page: Page): Promise<void> {
  const { peek, body } = parts(page);
  const composer = peek.getByTestId("comment-editor");
  await expect(composer).toBeVisible({ timeout: 20_000 * SLOW });
  await composer.click();
  await page.keyboard.type("The logo is blue");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(body).toContainText("The logo is blue", { timeout: 20_000 * SLOW });
  await startEdit(page);
  await page.keyboard.type(" and round");
  // Outside the edit, where Escape is the panel's and not "cancel".
  await peek.getByTestId("item-comment-count").click();
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0, { timeout: 20_000 * SLOW });
}

/** Somebody else adds to the comment, or the same person in another tab. */
async function editElsewhere(context: BrowserContext, title: string, words: string): Promise<void> {
  const elsewhere = await context.newPage();
  await elsewhere.goto(`/projects/${seed.projectKey}/backlog`);
  await openOwnTaskPeek(elsewhere, seed, title);
  await startEdit(elsewhere);
  await elsewhere.keyboard.type(words);
  await parts(elsewhere).row.getByTestId("comment-edit-editor-submit").click();
  await expect(parts(elsewhere).body).toContainText(words, { timeout: 20_000 * SLOW });
  await elsewhere.close();
}

test("an edit left half-written over a comment somebody has changed since is offered, never put in its place", async ({
  page,
  context,
}) => {
  const task = await createOwnTask(page, seed, "Edited twice", created);
  const { row, body, edit } = parts(page);
  await leaveAnEdit(page);
  await editElsewhere(context, task.title, ", says the client");

  await openOwnTaskPeek(page, seed, task.title);
  await expect(body).toHaveText("The logo is blue, says the client", { timeout: 20_000 * SLOW });
  await expect(edit).toHaveCount(0);
  const question = row.getByTestId("kept-text-notice");
  await expect(question).toHaveAttribute("data-is", "offered");
  await question.getByRole("button", { name: "Put my text back" }).click();
  await expect(edit).toHaveText("The logo is blue and round", { timeout: 20_000 * SLOW });
  await expect(question).toHaveCount(0);
  // Given up, it is gone, and the comment is what the other one made it.
  await row.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(body).toHaveText("The logo is blue, says the client");
  await expect(question).toHaveCount(0);

  // The same under an edit that is OPEN: the save is refused, never put over
  // what the other one wrote, and asks in the same way.
  await startEdit(page);
  await page.keyboard.type(" and square");
  await editElsewhere(context, task.title, ", in writing");
  await row.getByTestId("comment-edit-editor-submit").click();
  await expect(page.getByText(/This comment has changed since you began to edit it/)).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(body).toHaveText("The logo is blue, says the client, in writing", { timeout: 20_000 * SLOW });
  await question.getByRole("button", { name: "Put my text back" }).click();
  await expect(edit).toHaveText("The logo is blue, says the client and square", { timeout: 20_000 * SLOW });
  await row.getByTestId("comment-edit-editor-submit").click();
  await expect(body).toHaveText("The logo is blue, says the client and square", { timeout: 20_000 * SLOW });
  await expect(question).toHaveCount(0);
});

test("\"Throw your text away?\" is about the words it was asked over, when others take their place before the answer", async ({
  page,
  context,
}) => {
  const task = await createOwnTask(page, seed, "Asked about", created);
  const { row, edit } = parts(page);
  await leaveAnEdit(page);
  await editElsewhere(context, task.title, ", says the client");
  await openOwnTaskPeek(page, seed, task.title);
  const question = row.getByTestId("kept-text-notice");
  await expect(question).toHaveAttribute("data-is", "offered", { timeout: 20_000 * SLOW });

  // Beside it a second edit, whose save is on its way when the question about
  // the first is opened, and is refused before it is answered.
  await startEdit(page);
  await page.keyboard.type(" and square");
  await editElsewhere(context, task.title, ", in writing");
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/*", async (route) => {
    if (isActionPost(route.request())) await answered;
    await route.fallback();
  });
  await row.getByTestId("comment-edit-editor-submit").click();
  await question.getByRole("button", { name: "Throw it away" }).click();
  await expect(question).toContainText("Throw your text away?");
  answer();
  await expect(page.getByText(/This comment has changed since you began to edit it/)).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(edit).toHaveCount(0);
  await question.getByRole("button", { name: "Yes" }).click();
  await page.unroute("**/*");

  // The first words are gone; the second, the only copy there is, are not.
  await question.getByRole("button", { name: "Put my text back" }).click();
  await expect(edit).toHaveText("The logo is blue, says the client and square", { timeout: 20_000 * SLOW });
  await expect(question).toHaveCount(0);
});
