import type { Locator, Page } from "@playwright/test";

import { SLOW } from "./fixtures/keys";
import {
  clearPortalRequests,
  CONTACT_STORAGE_STATE,
  readNotifications,
  requireSeed,
  STORAGE_STATE,
} from "./fixtures/tenant";
import { expect, test } from "./fixtures/test";

/**
 * FILES FROM A CLIENT, AND A NEW VERSION FROM THE AGENCY, through real sessions on
 * both sides (slice 153; founder decision C119 (b)).
 *
 * `src/documents/client-files.dbtest.ts` proves what may be sent, by whom and to
 * where. This drives what only a browser has: the list that is chosen and changed
 * before anything leaves the computer, what a person reads when a file cannot go or
 * did not get through, and the same file seen from the other side a moment later.
 *
 * THE BYTES NEED STORAGE, which the production build has only with the R2 values
 * (`attachments.spec.ts` has the long form), so the tests that really send are run
 * where those are. The others run everywhere: a storage that refuses is what a
 * dropped line looks like to the page.
 */

const seed = requireSeed();
const HAS_R2 = Boolean(process.env["R2_BUCKET"]);
const NO_STORAGE = "the bytes need the R2 env; the same hops run in src/documents/client-files.dbtest.ts";

const text = (name: string, words = `${name}\n`) => ({ name, mimeType: "text/plain", buffer: Buffer.from(words) });
const table = (page: Page, name: string): Locator => page.locator('[data-slot="table-row"]', { hasText: name });

/** The bucket's own address, for a line that drops while the bytes are on their way. */
const dropTheLine = (page: Page) => page.route(/r2\.cloudflarestorage\.com/, (route) => route.abort());

/** What goes to the bucket waits on the line until it is let through. */
async function holdTheLine(page: Page): Promise<() => void> {
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  await page.route(/r2\.cloudflarestorage\.com/, async (route) => {
    await held;
    // One that was stopped meanwhile has nobody waiting for it.
    await route.continue().catch(() => undefined);
  });
  return letThrough;
}

/** Gone again, as the member who may: what a test sent is on no page of the next one. */
async function removeFiles(page: Page, names: readonly string[]): Promise<void> {
  await page.goto("/files");
  for (const name of names) {
    const rows = table(page, name);
    for (let left = await rows.count(); left > 0; left -= 1) {
      await rows.first().getByRole("button", { name: /Actions for/ }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await page.getByRole("button", { name: "Yes" }).click();
      await expect(rows).toHaveCount(left - 1, { timeout: 20_000 * SLOW });
    }
  }
}

test.describe("a client sends files", () => {
  test.use({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });

  test("what cannot go is said at once, the list is theirs to change, and it waits while they look elsewhere", async ({
    page,
  }) => {
    await page.goto("/portal/files");
    await page.getByRole("link", { name: "Send files" }).click();
    await page.waitForURL((url) => url.pathname === "/portal/files/send");
    const form = page.locator('[data-slot="send-files"]');
    const send = form.getByRole("button", { name: "Send files" });
    const rows = form.locator('[data-slot="file-to-send"]');
    await expect(send).toBeDisabled();

    await form
      .locator("#send-files")
      .setInputFiles([
        text("texts.txt"),
        { name: "page.html", mimeType: "text/html", buffer: Buffer.from("<p>no</p>") },
        { name: "empty.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) },
        text("staff.txt"),
      ]);
    await expect(rows).toHaveCount(2);
    const refused = form.locator('[data-slot="files-refused"]');
    await expect(refused).toContainText("page.html can't be sent here. Put it in a zip file and send that instead.");
    await expect(refused).toContainText("empty.pdf is empty.");

    // A second pick adds to the first, and one is taken out again: the focus goes on to the next.
    await form.locator("#send-files").setInputFiles([text("logo.txt")]);
    await expect(rows).toHaveCount(3);
    await expect(refused).toHaveCount(0);
    await form.getByRole("button", { name: "Remove staff.txt" }).click();
    await expect(rows).toHaveCount(2);
    await expect(form.getByRole("button", { name: "Remove logo.txt" })).toBeFocused();
    const about = form.getByLabel("What are they for?");
    // The one project that is open to them, after "No particular project".
    await about.selectOption({ index: 1 });
    const project = await about.inputValue();
    expect(project).not.toBe("none");

    // Left by a link and come back to, they are still there: nothing was sent.
    await page.getByRole("link", { name: "Back to your files" }).click();
    await page.waitForURL((url) => url.pathname === "/portal/files");
    await page.getByRole("link", { name: "Send files" }).click();
    await page.waitForURL((url) => url.pathname === "/portal/files/send");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("texts.txt");
    // And so is the project: without it they would go to the company.
    await expect(about).toHaveValue(project);
  });

  test("a request left half-written is there again with its files, and they are thrown away together", async ({ page }) => {
    const title = page.getByLabel("What do you need?");
    const rows = page.locator('[data-slot="file-to-send"]');
    const notice = page.getByTestId("kept-text-notice");
    await page.goto("/portal/requests/new");
    await title.fill("A page for the summer");
    await page.locator("#request-files").setInputFiles([text("summer.txt")]);
    await expect(rows).toHaveCount(1);
    await page.getByRole("link", { name: "Back to your projects" }).click();
    await page.waitForURL((url) => url.pathname === "/portal");
    await page.getByRole("link", { name: "Ask for something" }).click();
    await expect(notice).toHaveAttribute("data-is", "restored", { timeout: 30_000 });
    await expect(title).toHaveValue("A page for the summer");
    await expect(rows).toHaveCount(1);

    await notice.getByRole("button", { name: "Throw it away" }).click();
    await notice.getByRole("button", { name: "Yes" }).click();
    await expect(notice).toHaveCount(0);
    await expect(title).toHaveValue("");
    await expect(rows).toHaveCount(0);
  });

  test("a file that does not get through says so in its own row, and nothing is sent", async ({ page }) => {
    await dropTheLine(page);
    await page.goto("/portal/files/send");
    const form = page.locator('[data-slot="send-files"]');
    const row = form.locator('[data-slot="file-to-send"]');
    await form.locator("#send-files").setInputFiles([text("photo.txt")]);
    await expect(row).toHaveCount(1);
    await form.getByRole("button", { name: "Send files" }).click();
    await expect(row.getByRole("alert")).toBeVisible({ timeout: 30_000 * SLOW });
    // The form stands as it was, and the press can be made again.
    await expect(form.getByRole("button", { name: "Send files" })).toBeEnabled();
    await expect(page).toHaveURL(/\/portal\/files\/send$/);
  });

  test("two files for a project: they stand on the client's own page, and the agency is told whose they are", async ({
    page,
    browser,
  }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const names = [`menu-${Date.now()}.txt`, `opening-hours-${Date.now()}.txt`];
    const member = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    const agency = await member.newPage();
    try {
      // From the project's own page, which is then chosen already.
      await page.goto(`/portal/projects/${seed.projectKey}`);
      await page.getByRole("link", { name: "Send files" }).click();
      await page.waitForURL((url) => url.pathname === "/portal/files/send");
      const form = page.locator('[data-slot="send-files"]');
      await expect(form.getByLabel("What are they for?")).not.toHaveValue("none");
      await form.locator("#send-files").setInputFiles(names.map((name) => text(name)));
      await form.getByRole("button", { name: "Send files" }).click();

      await page.waitForURL((url) => url.pathname === "/portal/files", { timeout: 60_000 * SLOW });
      await expect(page.getByRole("status")).toContainText("Your files have been sent");
      const project = page.locator('[data-slot="section-card"]', { hasText: "E2E Project" });
      const sent = project.locator('[data-slot="portal-file-group"][data-kind="SENT"]');
      for (const name of names) await expect(sent.locator('[data-slot="portal-file"]', { hasText: name })).toContainText("Sent by you");

      // The agency's list: a mark of its own, the person's name, and whose it is.
      await agency.goto("/files");
      const row = table(agency, names[0]!);
      await expect(row.locator('[data-slot="document-from"]')).toHaveText(`From ${seed.contactName}`);
      await expect(row.locator('[data-slot="document-place"]')).toContainText("E2E Project");
      await expect(row).toHaveAttribute("data-visibility", "CLIENT_VISIBLE");
      const told = (await readNotifications(seed.tenantId)).filter((n) => n.kind === "file.client_sent");
      expect(told.length).toBeGreaterThan(0);

      // And what the client sent is a download there like any other.
      const arriving = agency.waitForEvent("download");
      await row.getByRole("button", { name: `Download ${names[0]!}` }).click();
      expect((await arriving).suggestedFilename()).toBe(names[0]);
    } finally {
      await removeFiles(agency, names);
      await member.close();
    }
  });

  test("a request and a reply take files along, and the agency has them where it answers", async ({ page, browser }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const stamp = Date.now();
    const [sketch, reply] = [`sketch-${stamp}.txt`, `reply-${stamp}.txt`];
    const title = `A new menu ${stamp}`;
    const member = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    const agency = await member.newPage();
    try {
      await page.goto("/portal/requests/new");
      await page.getByLabel("What do you need?").fill(title);
      await page.locator("#request-files").setInputFiles([text(sketch)]);
      await page.getByRole("button", { name: "Send request" }).click();
      await page.waitForURL((url) => url.pathname === "/portal", { timeout: 60_000 * SLOW });

      // Where the member says yes or no to it, the picture is a press away.
      await agency.goto(`/projects/${seed.projectKey}/triage`);
      const request = agency.locator('[data-slot="request-files"]', { hasText: sketch });
      const arriving = agency.waitForEvent("download");
      await request.getByRole("button", { name: `Download ${sketch}` }).click();
      expect((await arriving).suggestedFilename()).toBe(sketch);

      // A file alone, in answer: no words are needed, and the box says that it went.
      await page.goto(`/portal/tasks/${seed.sharedTaskId}`);
      const composer = page.locator('[data-slot="portal-comment-composer"]');
      await composer.locator('input[type="file"]').setInputFiles([text(reply)]);
      await page.getByTestId("portal-comment-send").click();
      await expect(composer.getByRole("status")).toHaveText("Your files have been sent.", { timeout: 60_000 * SLOW });
      await expect(page.locator('[data-slot="portal-file"]', { hasText: reply })).toBeVisible();
      await expect(composer.locator('[data-slot="file-to-send"]')).toHaveCount(0);
    } finally {
      await removeFiles(agency, [sketch, reply]);
      await clearPortalRequests(seed.tenantId, seed.contactEmail);
      await member.close();
    }
  });
});

test.describe("an answer that was lost", () => {
  test.use({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });

  test("the same press again is the one request, and with other words its file goes with those", async ({ page, browser }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const stamp = Date.now();
    const [once, twice] = [`once-${stamp}.txt`, `twice-${stamp}.txt`];
    const [first, second, instead] = [`The summer menu ${stamp}`, `The winter menu ${stamp}`, `The autumn menu ${stamp}`];
    const words = page.getByLabel("What do you need?");
    const press = page.getByRole("button", { name: "Send request" });
    const arrived = page.locator('[data-slot="file-arrived"]');

    /** Asks for `title` with a file: the server does it, and the answer does not come back. */
    const askInVain = async (title: string, file: string) => {
      const asks = "**/portal/requests/new";
      await page.goto("/portal/requests/new");
      await words.fill(title);
      await page.locator("#request-files").setInputFiles([text(file)]);
      await page.route(asks, async (route) => {
        // The form's own press. The file's address was asked for before it, by its name.
        if (!(route.request().postData() ?? "").includes(title)) return route.fallback();
        await route.fetch({ maxRedirects: 0 });
        await route.abort("failed");
      });
      await press.click();
      await expect(page.getByText(/The connection failed before we heard back/)).toBeVisible({ timeout: 60_000 * SLOW });
      await page.unroute(asks);
      // All of it stands as it was, and the file is not sent up again.
      await expect(words).toHaveValue(title);
      await expect(arrived).toHaveCount(1);
    };
    const went = () => page.waitForURL((url) => url.pathname === "/portal", { timeout: 60_000 * SLOW });

    const member = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    const agency = await member.newPage();
    try {
      await askInVain(first, once);
      await press.click();
      await went();

      await askInVain(second, twice);
      await words.fill(instead);
      await press.click();
      await expect(page.getByRole("alert").filter({ hasText: "or were already sent with something else" })).toBeVisible({
        timeout: 60_000 * SLOW,
      });
      // As the sentence says: from the start.
      await expect(arrived).toHaveCount(0);
      await press.click();
      await went();

      await agency.goto(`/projects/${seed.projectKey}/triage`);
      for (const [title, file] of [[first, once], [second, twice], [instead, twice]] as const) {
        const request = agency.getByTestId("triage-row").filter({ hasText: title });
        await expect(request).toHaveCount(1);
        await expect(request.getByRole("button", { name: `Download ${file}` })).toHaveCount(1);
      }
    } finally {
      await removeFiles(agency, [once, twice]);
      await clearPortalRequests(seed.tenantId, seed.contactEmail);
      await member.close();
    }
  });
});

test.describe("while a file is on its way", () => {
  test.use({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });

  test("a picture pasted meanwhile waits for the next press", async ({ page, browser }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const stamp = Date.now();
    const [first, pasted] = [`first-${stamp}.txt`, `pasted-${stamp}.png`];
    const letThrough = await holdTheLine(page);
    try {
      await page.goto(`/portal/tasks/${seed.sharedTaskId}`);
      const composer = page.locator('[data-slot="portal-comment-composer"]');
      const rows = composer.locator('[data-slot="file-to-send"]');
      const underway = composer.locator('[data-slot="files-on-their-way"]');
      const send = page.getByTestId("portal-comment-send");
      await composer.locator('input[type="file"]').setInputFiles([text(first)]);
      await send.click();
      await expect(underway).toContainText("File 1 of 1", { timeout: 20_000 * SLOW });
      await page.getByTestId("portal-comment-input").evaluate((box, name) => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" }));
        box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }, pasted);
      await expect(rows).toHaveCount(2);
      await expect(underway).toContainText("File 1 of 1");

      letThrough();
      await expect(composer.getByRole("status")).toHaveText("Your files have been sent.", { timeout: 60_000 * SLOW });
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(pasted);
      await send.click();
      await expect(rows).toHaveCount(0, { timeout: 60_000 * SLOW });
      for (const name of [first, pasted]) await expect(page.locator('[data-slot="portal-file"]', { hasText: name })).toBeVisible();
    } finally {
      const member = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
      await removeFiles(await member.newPage(), [first, pasted]);
      await member.close();
    }
  });

  test("a request thrown away meanwhile is not sent", async ({ page }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const title = `Not after all ${Date.now()}`;
    const rows = page.locator('[data-slot="file-to-send"]');
    const underway = page.locator('[data-slot="files-on-their-way"]');
    const notice = page.getByTestId("kept-text-notice");
    const letThrough = await holdTheLine(page);
    await page.goto("/portal/requests/new");
    await page.getByLabel("What do you need?").fill(title);
    await page.locator("#request-files").setInputFiles([text("not-after-all.txt")]);
    await expect(rows).toHaveCount(1);
    // The way to throw it away stands there for whoever comes back to it.
    await page.getByRole("link", { name: "Back to your projects" }).click();
    await page.waitForURL((url) => url.pathname === "/portal");
    await page.getByRole("link", { name: "Ask for something" }).click();
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(underway).toBeVisible({ timeout: 20_000 * SLOW });

    // Stopped while its file is still held on the line: there is nothing left that could be sent.
    await notice.getByRole("button", { name: "Throw it away" }).click();
    await notice.getByRole("button", { name: "Yes" }).click();
    await expect(underway).toHaveCount(0);
    await expect(rows).toHaveCount(0);
    letThrough();
    // The form is ready for another, on the same page.
    await expect(page.getByRole("button", { name: "Send request" })).toBeEnabled();
    await expect(page.getByLabel("What do you need?")).toHaveValue("");
    await page.goto("/portal");
    await expect(page.getByRole("link", { name: "Ask for something" })).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
  });
});

test.describe("a new version from the agency", () => {
  test.use({ storageState: STORAGE_STATE, locale: "en-US" });

  const openFor = async (page: Page, name: string): Promise<Locator> => {
    const actions = table(page, name).getByRole("button", { name: /Actions for/ });
    await actions.click();
    await page.getByRole("menuitem", { name: "Upload a new version" }).click();
    const dialog = page.getByTestId("new-version");
    await expect(dialog).toBeVisible();
    return dialog;
  };

  test("the dialog says who gets it before it goes; what cannot go is said in it, and Escape leads back", async ({ page }) => {
    await dropTheLine(page);
    await page.goto("/files");
    const dialog = await openFor(page, seed.deliverableDocName);
    await expect(dialog).toContainText(`Version 3 of ${seed.deliverableDocName}.`);
    await expect(dialog).toContainText("The client sees the new version as soon as it is uploaded.");
    // The client is being asked about version 2, so asking about the new one is proposed.
    await expect(dialog).toContainText("The client has been asked to approve version 2.");
    await expect(dialog.getByRole("checkbox", { name: "Ask the client to approve the new version" })).toBeChecked();

    const file = dialog.locator('input[type="file"]');
    const upload = dialog.getByRole("button", { name: "Upload version 3" });
    await file.setInputFiles({ name: "page.html", mimeType: "text/html", buffer: Buffer.from("<p>no</p>") });
    await upload.click();
    await expect(dialog.getByRole("alert")).toContainText("page.html can't be sent here.");
    // One that does not get through: said in here as well, and the file is still chosen.
    await file.setInputFiles(text("plan.txt"));
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await upload.click();
    await expect(dialog.getByRole("alert")).toBeVisible({ timeout: 30_000 * SLOW });
    await expect(dialog).toContainText("plan.txt");
    // Stop is Cancel again, and it is where the focus was the whole time.
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(table(page, seed.deliverableDocName).getByRole("button", { name: /Actions for/ })).toBeFocused();
  });

  test("on a phone a file's name is what its row shows, whatever else there is to say about it", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/files");
    // A deliverable the client has been asked about: two chips beside its name, and they left it no room.
    const row = table(page, seed.deliverableDocName);
    const name = row.getByText(seed.deliverableDocName, { exact: true });
    await expect(name).toBeVisible();
    expect((await name.boundingBox())!.width).toBeGreaterThan(40);
    // The question is an icon there, and still read out.
    await expect(row.locator('[data-slot="document-signoff"]')).toBeVisible();
    await expect(row.locator('[data-slot="document-signoff"]')).toContainText("Waiting for the client");
  });

  test("a private file says that it stays private, and nobody is asked anything", async ({ page }) => {
    await page.goto("/files");
    const dialog = await openFor(page, seed.internalDocName);
    await expect(dialog).toContainText("The file is private to your team, and so is the new version.");
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("a file a colleague has shared meanwhile: no new version goes, the page says so and shows it", async ({ page, browser }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const name = `plan-${Date.now()}.txt`;
    const colleague = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    const theirs = await colleague.newPage();
    try {
      await page.goto(`/projects/${seed.projectKey}/files`);
      await page.locator("#upload-file").setInputFiles(text(name));
      await page.getByRole("button", { name: "Upload", exact: true }).click();
      await expect(table(page, name)).toBeVisible({ timeout: 60_000 * SLOW });
      const dialog = await openFor(page, name);
      await expect(dialog).toContainText("The file is private to your team, and so is the new version.");
      await dialog.locator('input[type="file"]').setInputFiles(text(name, "The second one\n"));

      await theirs.goto(`/projects/${seed.projectKey}/files`);
      await table(theirs, name).locator('[data-slot="inline-edit"]').click();
      await table(theirs, name).locator('select[name="visibility"]').selectOption("CLIENT_VISIBLE");
      await expect(table(theirs, name)).toHaveAttribute("data-visibility", "CLIENT_VISIBLE", { timeout: 20_000 * SLOW });

      const upload = dialog.getByRole("button", { name: "Upload version 2" });
      await upload.click();
      const no = "This page was not up to date. Now it shows the file as it is. Look at it, then try again.";
      await expect(page.locator("[data-sonner-toast]", { hasText: no })).toBeVisible({ timeout: 60_000 * SLOW });
      // The dialog is still there, and says who would get it now: the next press is made knowing that.
      await expect(dialog).toContainText("The client sees the new version as soon as it is uploaded.", { timeout: 20_000 * SLOW });
      await upload.click();
      await expect(dialog).toHaveCount(0, { timeout: 60_000 * SLOW });
      await expect(table(page, name)).toHaveAttribute("data-visibility", "CLIENT_VISIBLE");
    } finally {
      await removeFiles(theirs, [name]);
      await colleague.close();
    }
  });

  test("uploaded, it is what the client opens, with the question about it", async ({ page, browser }) => {
    test.skip(!HAS_R2, NO_STORAGE);
    const name = `offer-${Date.now()}.txt`;
    const visitor = await browser.newContext({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });
    const client = await visitor.newPage();
    try {
      await page.goto(`/projects/${seed.projectKey}/files`);
      await page.locator("#upload-file").setInputFiles(text(name));
      await page.locator("#upload-visibility").selectOption("CLIENT_VISIBLE");
      await page.getByTestId("upload-deliverable").click();
      await page.getByRole("button", { name: "Upload", exact: true }).click();
      await expect(table(page, name)).toBeVisible({ timeout: 60_000 * SLOW });

      const dialog = await openFor(page, name);
      await expect(dialog.getByRole("checkbox")).not.toBeChecked();
      await dialog.getByRole("checkbox").click();
      await dialog.locator('input[type="file"]').setInputFiles({
        name: "offer final.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.7\n"),
      });
      await dialog.getByRole("button", { name: "Upload version 2" }).click();
      await expect(dialog).toHaveCount(0, { timeout: 60_000 * SLOW });
      // The name it had, with the ending of what it is now.
      const renamed = name.replace(".txt", ".pdf");
      await expect(table(page, renamed)).toBeVisible({ timeout: 20_000 * SLOW });

      await client.goto("/portal/files");
      const shown = client.locator('[data-slot="portal-file"]', { hasText: renamed });
      await expect(shown).toContainText("Version 2");
      await expect(shown.locator('[data-slot="portal-signoff"]')).toHaveAttribute("data-status", "PENDING");
    } finally {
      await removeFiles(page, [name, name.replace(".txt", ".pdf")]);
      await visitor.close();
    }
  });
});
