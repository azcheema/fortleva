import { expect, test } from "@playwright/test";

import { isActionPost } from "./fixtures/actions";
import { pageHears } from "./fixtures/keys";
import { requireSeed, type E2ESeed } from "./fixtures/tenant";

/**
 * The item side-peek + work-item attachments (2W-A/B).
 *
 * The UI half always runs: the backlog key opens the peek, the header
 * and properties render, and an INTERNAL task locks the visibility
 * select with the "follows the task" hint.
 *
 * The BYTE half (presign → PUT → commit → download) is gated on the R2
 * env: the harness runs the production build, where the local-disk
 * transport refuses by design — exactly the pinned decision in the
 * work-management plan's provisioning table ("local-disk
 * StorageTransport; integration test skipped without env"). The same
 * three hops run with real bytes in documents.dbtest.ts under the test
 * transport; when the founder provisions R2 for CI, this test arms
 * itself.
 */

let seed!: E2ESeed;
const SLOW = process.env["CI"] ? 3 : 1;
const HAS_R2 = Boolean(process.env["R2_BUCKET"]);
let uploadedName: string | null = null;
/** Nobody's document. */
const NO_FILE = "00000000-0000-7000-8000-000000000000";

test.beforeAll(() => {
  seed = requireSeed();
});

test.afterEach(async ({ page }) => {
  if (!uploadedName) return;
  const name = uploadedName;
  uploadedName = null;
  await page.goto(`/projects/${seed.projectKey}/backlog?item=${seed.projectKey}-1`);
  const peek = page.getByTestId("item-peek");
  await expect(peek).toBeVisible();
  const row = peek.locator('[data-slot="table-row"]', { hasText: name });
  if ((await row.count()) === 0) return;
  await row.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Yes" }).click();
  await expect(peek.locator('[data-slot="table-row"]', { hasText: name })).toHaveCount(0, {
    timeout: 20_000 * SLOW,
  });
});

test("the backlog key opens the item peek; an INTERNAL task locks the upload's visibility to itself", async ({
  page,
}) => {
  await page.goto(`/projects/${seed.projectKey}/backlog`);
  await page.getByRole("link", { name: `${seed.projectKey}-1` }).click();
  const peek = page.getByTestId("item-peek");
  await expect(peek).toBeVisible();

  // Header + read-only properties come from the same list the table
  // renders — one truth, two surfaces.
  await expect(peek.getByRole("heading", { level: 2 }).first()).toContainText("Sätt upp staging-miljö");
  await expect(peek.getByText(`${seed.projectKey}-1`, { exact: true })).toBeVisible();

  // The INTERNAL task locks the select and says why.
  const visibility = peek.locator("#upload-visibility");
  await expect(visibility).toBeDisabled();
  await expect(visibility).toHaveValue("INTERNAL");
  // The UPLOAD's hint by its id: since slice 10 the comment composer's
  // private-task hint says "Follows KEY-1" too, and a text locator that
  // matched both is a strict-mode violation (CI run 34957615490).
  await expect(peek.locator("#upload-visibility-hint")).toContainText(`Follows ${seed.projectKey}-1`);

  // Closing lands back on the clean list URL.
  await peek.getByRole("button", { name: "Close" }).click();
  await expect(peek).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/projects/${seed.projectKey}/backlog$`));
});

test("a refused download is said on the page it was asked for on", async ({ page }) => {
  await page.goto("/files");
  await pageHears(page);
  const form = page.locator("form", { has: page.getByRole("button", { name: /^Download / }) }).first();
  // The page's script has this form in hand once a key reaches it: hydrated
  // later, React would put the real file's id back.
  await form.getByRole("button").press("Shift");
  // No such file: refused before any storage is touched.
  await form.locator('input[name="documentId"]').evaluate((el, id) => {
    (el as HTMLInputElement).value = id;
  }, NO_FILE);
  await form.getByRole("button").click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "File not found." })).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(page).toHaveURL(/\/files$/);
});

test("a refused delete is said where it was pressed, and the file chosen for upload is still chosen", async ({ page }) => {
  await page.goto("/files");
  const row = page
    .locator('[data-slot="table-row"]', { has: page.getByRole("button", { name: /^Download / }) })
    .first();
  const id = await row.locator('input[name="documentId"]').inputValue();
  const chosen = page.locator('[data-slot="file-drop"]');
  // Until the field names it: one set before the page's script is there is lost.
  await expect(async () => {
    await page
      .locator("#upload-file")
      .setInputFiles({ name: "chosen.txt", mimeType: "text/plain", buffer: Buffer.from("not sent yet\n") });
    await expect(chosen).toContainText("chosen.txt", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });

  // Somebody else has deleted it meanwhile, as far as the server can tell.
  await page.route("**/*", async (route) => {
    const body = isActionPost(route.request()) ? route.request().postData() : null;
    await route.fallback(body?.includes(id) ? { postData: body.replaceAll(id, NO_FILE) } : {});
  });
  await row.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  // On the page: the question stands where the row's Download was.
  await page.getByRole("button", { name: "Yes" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "File not found." })).toBeVisible({ timeout: 20_000 * SLOW });
  await page.unroute("**/*");
  await expect(page).toHaveURL(/\/files$/);
  await expect(chosen).toContainText("chosen.txt");
  expect(await page.locator("#upload-file").evaluate((el) => (el as HTMLInputElement).files?.length)).toBe(1);
});

test("upload from the peek follows the task's visibility, downloads back, and the paperclip counts it", async ({
  page,
}) => {
  test.skip(
    !HAS_R2,
    "byte round-trip needs the R2 env (the production harness refuses the dev transport by design — provisioning item); the same hops run in documents.dbtest.ts",
  );
  await page.goto(`/projects/${seed.projectKey}/backlog`);
  await page.getByRole("link", { name: `${seed.projectKey}-1` }).click();
  const peek = page.getByTestId("item-peek");
  await expect(peek).toBeVisible();

  const name = `leverans-${Date.now()}.txt`;
  uploadedName = name; // afterEach removes it, pass or fail
  await peek
    .locator("#upload-file")
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from("delivered work\n") });
  await peek.getByRole("button", { name: "Upload" }).click();

  const row = peek.locator('[data-slot="table-row"]', { hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 * SLOW });
  await expect(row).toHaveAttribute("data-visibility", "INTERNAL");

  // The action answers with a presigned address, which the browser saves.
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 * SLOW }),
    row.getByRole("button", { name: `Download ${name}` }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(name);

  // One list, one truth: the backlog row now wears the paperclip.
  await page.goto(`/projects/${seed.projectKey}/backlog`);
  const backlogRow = page.locator('[data-slot="table-row"]', {
    has: page.getByRole("link", { name: `${seed.projectKey}-1` }),
  });
  await expect(backlogRow.getByTestId("attachment-count")).toContainText("1");
});
