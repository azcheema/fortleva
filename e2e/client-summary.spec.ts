import { expect, test, type Page } from "./fixtures/test";

import { CONTACT_STORAGE_STATE, clientSummaryLink, requireSeed } from "./fixtures/tenant";

/**
 * WHICH EMAILS A CLIENT'S PERSON GETS — the Monday summary (Phase 5 slice 101;
 * founder decision C69) and the mail of the same day (slice 152; C119 (c)): the link
 * in the mail, the same choice inside the portal, and the workspace's two switches.
 *
 * The link is the fixture contact's own, minted by the fixture CLI with the
 * server's key (`client-summary-link`, which also sets both mails back on).
 * Stopping takes the link alone — signed in as nobody, or by a mail
 * provider's RFC 8058 POST; starting again takes the person's own portal
 * session, because the mail carries the agency's reply address and a quoted
 * link could reach the agency's mailbox (C69: nobody at the agency may start
 * it for them). The mails themselves are the dbtests' (`client-digests.dbtest.ts`,
 * `client-news.dbtest.ts`): one is due only on a Monday morning, the other half an
 * hour after the agency's last act.
 */

const seed = requireSeed();

type Mail = "news" | "summary";
const NAMES: Readonly<Record<Mail, string>> = { news: "News the same day", summary: "A summary every Monday" };

/** The page is there, with both mails on it. */
const opened = async (page: Page): Promise<void> => {
  await expect(page.getByRole("heading", { name: "Which emails do you want?", level: 1 })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-slot="mail-choices"] > li')).toHaveCount(2);
};
const says = async (page: Page, mail: Mail, on: boolean): Promise<void> => {
  const row = page.locator(`[data-slot="mail-choices"] > li[data-mail="${mail}"]`);
  await expect(row).toHaveAttribute("data-on", String(on), { timeout: 30_000 });
  await expect(row.getByText("You don't get this email.")).toHaveCount(on ? 0 : 1);
};
const press = (page: Page, what: "Stop" | "Start again", mail: Mail): Promise<void> =>
  page.getByRole("button", { name: `${what}: ${NAMES[mail]}`, exact: true }).click();

test.describe.serial("the emails a client's person gets (C69, C119)", () => {
  let token = "";

  test.beforeAll(async () => {
    token = await clientSummaryLink(seed.tenantId, seed.contactEmail);
  });

  test.afterAll(async () => {
    await clientSummaryLink(seed.tenantId, seed.contactEmail);
  });

  test.describe("signed in as nobody", () => {
    test.use({ storageState: { cookies: [], origins: [] }, locale: "en-US" });

    test("the link names nobody and stops one mail in one press; starting it again sends the reader to sign in", async ({ page }) => {
      await page.goto(`/portal/unsubscribe/${token}`);
      await opened(page);
      await expect(page.locator("body")).not.toContainText(seed.contactName);
      await expect(page.locator("body")).not.toContainText(seed.contactEmail);
      await press(page, "Stop", "summary");
      await says(page, "summary", false);
      await says(page, "news", true);

      await press(page, "Start again", "summary");
      // On the page, and in the line a screen reader hears.
      const told = page.getByText("Only you can start it again");
      await expect(told.first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("status").filter({ hasText: "Only you can start it again" })).toHaveCount(1);
      await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
        "href",
        `/portal/login?next=${encodeURIComponent(`/portal/unsubscribe/${token}`)}`,
      );
      await page.reload();
      await opened(page);
      await says(page, "summary", false);
      await says(page, "news", true);
    });

    test("a mail provider's one-click POST stops the mail it came with and no other; its GET only leads to the page; a stray POST does nothing", async ({
      page,
      request,
    }) => {
      await clientSummaryLink(seed.tenantId, seed.contactEmail);
      const address = `/api/client-summary/unsubscribe/${token}`;
      expect((await request.post(address, { form: { other: "x" } })).status()).toBe(400);
      // One short line is all a provider sends: a long body is not read to its end.
      expect((await request.post(address, { form: { "List-Unsubscribe": "One-Click", more: "x".repeat(5_000) } })).status()).toBe(400);
      const get = await request.get(address, { maxRedirects: 0 });
      expect(get.status()).toBe(303);
      expect(get.headers()["location"]).toContain(`/portal/unsubscribe/${token}`);
      await page.goto(`/portal/unsubscribe/${token}`);
      await opened(page);
      await says(page, "summary", true);

      expect((await request.post(address, { form: { "List-Unsubscribe": "One-Click" } })).status()).toBe(200);
      // Again: idempotent, and still a 200.
      expect((await request.post(address, { form: { "List-Unsubscribe": "One-Click" } })).status()).toBe(200);
      await page.reload();
      await opened(page);
      await says(page, "summary", false);
      await says(page, "news", true);
    });

    test("a forged link opens nothing", async ({ page, request }) => {
      const forged = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
      await page.goto(`/portal/unsubscribe/${forged}`);
      await expect(page.getByRole("heading", { name: "This link doesn't work", level: 1 })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByRole("button")).toHaveCount(0);
      const post = await request.post(`/api/client-summary/unsubscribe/${forged}`, {
        form: { "List-Unsubscribe": "One-Click" },
      });
      expect(post.status()).toBe(404);
    });
  });

  test.describe("signed in as the person", () => {
    test.use({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });

    test("the link stops a mail and starts it again", async ({ page }) => {
      await clientSummaryLink(seed.tenantId, seed.contactEmail);
      await page.goto(`/portal/unsubscribe/${token}`);
      await opened(page);
      await press(page, "Stop", "summary");
      await says(page, "summary", false);
      await press(page, "Start again", "summary");
      await says(page, "summary", true);
      await page.reload();
      await opened(page);
      await says(page, "summary", true);
    });

    test("the portal has the same choice, from the foot of any page of it, for whoever has no mail with a link any more", async ({ page }) => {
      await clientSummaryLink(seed.tenantId, seed.contactEmail);
      await page.goto("/portal/files");
      await page.getByRole("contentinfo").getByRole("link", { name: "Emails you get" }).click();
      await page.waitForURL("**/portal/emails");
      await opened(page);
      await press(page, "Stop", "news");
      await says(page, "news", false);
      await press(page, "Stop", "summary");
      await says(page, "summary", false);
      await page.reload();
      await opened(page);
      await says(page, "news", false);
      await press(page, "Start again", "news");
      await says(page, "news", true);
      await says(page, "summary", false);
    });
  });

  test.describe("the workspace's switches", () => {
    test.use({ locale: "en-US" });

    const SWITCHES = ["Email your clients the same day", "Send a weekly summary every Monday morning"] as const;
    /**
     * Set the box and wait until a fresh page agrees. `AutoForm`'s success is
     * its quiet inline "Saved", never a toast (the code review's medium), and a
     * reload before the action lands would cancel it — so the reload is the
     * poll, as `settings.spec.ts`'s `savedWeekly` does.
     */
    const saved = async (page: Page, name: string, on: boolean) => {
      await page.getByLabel(name).setChecked(on);
      await expect
        .poll(
          async () => {
            await page.reload();
            return page.getByLabel(name).isChecked();
          },
          { timeout: 30_000 },
        )
        .toBe(on);
    };

    test.afterEach(async ({ page }) => {
      // On again, pass or fail: both are, until a workspace says otherwise (C69 (d), C119 (c)).
      await page.goto("/settings/preferences");
      for (const name of SWITCHES) if (!(await page.getByLabel(name).isChecked())) await saved(page, name, true);
    });

    test("an owner switches either off and on again in Settings, and the other stays as it is", async ({ page }) => {
      const [news, summary] = SWITCHES;
      await page.goto("/settings/preferences");
      await expect(page.getByLabel(news)).toBeChecked({ timeout: 30_000 });
      await expect(page.getByLabel(summary)).toBeChecked();
      await saved(page, news, false);
      await expect(page.getByLabel(summary)).toBeChecked();
      await saved(page, summary, false);
      await saved(page, news, true);
      await expect(page.getByLabel(summary)).not.toBeChecked();
      await saved(page, summary, true);
    });
  });
});
