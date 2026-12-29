import { createBigProject, dropProject, requireSeed } from "./fixtures/tenant";
import { expect, test } from "./fixtures/test";

/**
 * A BUTTON THAT SAYS "ADD" LEADS INTO ITS FORM, at every press (slice 158; UI.md §10.15):
 * the form is in view, and what is typed next lands in its first field. A plain link did
 * neither at the second press, and left the keyboard up at the button.
 */

const seed = requireSeed();
/** A project with no task in it: its list's button leads to the line that becomes a field at a press. */
let empty: { projectId: string; key: string } | undefined;

test.beforeAll(async () => {
  empty = await createBigProject(seed.tenantId, 0);
});
test.afterAll(async () => {
  if (empty) await dropProject(empty.projectId);
});

test("every page's button to its form brings the keyboard to the first field, each time it is pressed", async ({ page }) => {
  for (const path of [
    "/clients",
    "/projects",
    "/files",
    "/invoices",
    "/members",
    "/settings/rates",
    "/settings/roles",
    "/settings/time",
    // Where there is nothing yet, the button stands in the place of the list.
    `/clients/${seed.longClientId}/contacts`,
    `/clients/${seed.longClientId}/assets`,
    `/clients/${seed.longClientId}/files`,
    `/projects/${empty!.key}/backlog`,
  ]) {
    await page.goto(path);
    const button = page.locator('main a[href^="#new-"]').first();
    const place = page.locator((await button.getAttribute("href"))!);
    for (const press of [1, 2]) {
      await button.click();
      const where = `${path}, press ${press}`;
      await expect(place.locator("input, select, textarea").and(page.locator(":focus")), where).toHaveCount(1);
      // A file's own field is not drawn: the box around it stands for it.
      await expect(place.locator(":focus, [data-slot=file-drop]:has(:focus)").first(), where).toBeInViewport();
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    }
  }
});
