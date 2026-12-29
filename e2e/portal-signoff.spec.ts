import { expect, test, type Browser, type Page } from "./fixtures/test";

import { SLOW } from "./fixtures/keys";
import {
  CONTACT_STORAGE_STATE,
  STORAGE_STATE,
  readNotifications,
  requireSeed,
  resetNotifications,
  resetSignoffs,
} from "./fixtures/tenant";

/**
 * THE CLIENT'S APPROVAL, THROUGH BOTH PLANES (Phase 3, decision #7 v1-lite;
 * before the launch since slice 152, C119): the client approves a version and
 * asks for changes to a deliverable in a real portal session, and the agency
 * reads both answers in a real member session — two cookies, two tables, one row
 * each. Then the whole way: a version nobody has launched, asked about with a page
 * to look at, sent back, hidden, asked about again, approved, and launched.
 *
 * WHAT ONLY A BROWSER CAN SAY. `src/portal/signoff.dbtest.ts` proves
 * the census write, the audit row and the inbox row; `portal-project.
 * spec.ts` and `portal-files.spec.ts` read the OFFER of the control.
 * This drives the control: that a click on the home's card lands on the
 * very place where the decision is made, that "Approve" asks once more before it
 * counts, which a key held down does not answer, that "Ask for changes" refuses to
 * send with nothing written and sends with a note, that the island
 * adopts the server's answer in place with no toast, that the rail
 * gains the decision as an event, and that the member's Timeline tab
 * names the contact who signed while the Files tab shows the client's
 * words and offers to ask again.
 *
 * THE SEEDED ASKS ARE DECIDED HERE AND PUT BACK IN `afterAll`
 * (`resetSignoffs`): a contact cannot undo a decision and the member's
 * re-ask refuses an approved version by design, so the fixture reaches
 * into the database. The walks that follow this file alphabetically
 * (`view-as`, `visual`) therefore photograph the SEEDED state whether or
 * not this file ran — the rule `contact-tasks.spec.ts` records for its
 * own rows.
 *
 * It sorts after `portal-project.spec.ts` (workers: 1, alphabetical),
 * which pins the rail's order with the ask still open.
 */

const seed = requireSeed();
const HAS_R2 = Boolean(process.env["R2_BUCKET"]);
const NOTE = `Gör logotypen större ${seed.tenantSlug.slice("e2e-".length)}`;

/** As a keyboard does it: one press, and the same key again and again until it is let go. */
async function holdEnter(page: Page): Promise<void> {
  for (let i = 0; i < 4; i += 1) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
}

async function contactPage(browser: Browser) {
  const context = await browser.newContext({ storageState: CONTACT_STORAGE_STATE, locale: "en-US" });
  return { context, page: await context.newPage() };
}

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await resetSignoffs(seed.tenantId);
  await resetNotifications(seed.tenantId);
});

test.describe("portal sign-off", () => {
  test("the home lists what is waiting, and leads to the page", async ({ browser }) => {
    const { context, page } = await contactPage(browser);
    try {
      await page.goto("/portal");
      await expect(page.locator("[data-portal-surface]")).toBeVisible({ timeout: 30_000 * SLOW });
      const card = page.locator('[data-slot="section-card"]', { hasText: "Waiting on you" });
      await expect(card).toBeVisible();
      // THE ASKS, not every row: since slice 76 the card also lists "Your
      // agency replied" rows (C45), and the seed's shared spec task carries
      // an agency comment as its newest — a real reply row, not this spec's.
      const items = card.locator(
        '[data-slot="portal-action-item"][data-kind="version"], [data-slot="portal-action-item"][data-kind="deliverable"]',
      );
      await expect(items).toHaveCount(2);
      await expect(card.locator('[data-slot="portal-action-item"][data-kind="version"]')).toContainText(
        `Approve version ${seed.pendingVersion}`,
      );
      await expect(card.locator('[data-slot="portal-action-item"][data-kind="deliverable"]')).toContainText(
        `Approve ${seed.deliverableDocName} (version 2)`,
      );
      // "Review" leads to where the control is: a file's row, and a version's place on its project's rail.
      await card.locator('[data-slot="portal-action-item"][data-kind="deliverable"]').getByRole("link", { name: "Review" }).click();
      await expect(page).toHaveURL(/\/portal\/files#file-/, { timeout: 30_000 * SLOW });
      await expect(page.locator(`[id="${new URL(page.url()).hash.slice(1)}"]`).getByTestId("portal-signoff-approve")).toBeInViewport({
        timeout: 30_000 * SLOW,
      });
      await page.goBack();
      await card.locator('[data-slot="portal-action-item"][data-kind="version"]').getByRole("link", { name: "Review" }).click();
      await expect(page).toHaveURL(new RegExp(`/portal/projects/${seed.projectKey}#version-`), { timeout: 30_000 * SLOW });
      await expect(page.locator(`[id="${new URL(page.url()).hash.slice(1)}"]`).getByTestId("portal-signoff-approve")).toBeInViewport({
        timeout: 30_000 * SLOW,
      });
    } finally {
      await context.close();
    }
  });

  test("the client approves the version and asks for changes to the deliverable", async ({ browser }) => {
    const { context, page } = await contactPage(browser);
    try {
      await page.goto(`/portal/projects/${seed.projectKey}`);
      await expect(page.locator("[data-portal-surface]")).toBeVisible({ timeout: 30_000 * SLOW });
      const card = page.locator('[data-slot="section-card"]', { hasText: "Waiting on you" });
      const versionAsk = card.locator('[data-slot="portal-action-item"][data-kind="version"]');
      const deliverableAsk = card.locator('[data-slot="portal-action-item"][data-kind="deliverable"]');
      await expect(versionAsk).toBeVisible();
      await expect(deliverableAsk).toBeVisible();

      // ── The file first, on the page it is answered on: a saved file left
      //    every action after it going to the storage's address, and nothing
      //    could be signed off before a reload (`toDownload`). Without a
      //    bucket nobody mints the address, and the row says so. ─────────
      const row = page.locator('[data-slot="portal-project-files"] [data-slot="portal-file"]', {
        hasText: seed.deliverableDocName,
      });
      const saved = HAS_R2 ? page.waitForEvent("download") : null;
      await row.getByRole("button", { name: `Download ${seed.deliverableDocName}` }).click();
      if (saved) await saved;
      else await expect(row.getByRole("alert")).toBeVisible({ timeout: 30_000 * SLOW });

      // The card LINKS to the control (one per subject, on an element
      // that stays); "Review" jumps to the rail entry.
      await versionAsk.getByRole("link", { name: "Review" }).click();
      await expect(page).toHaveURL(/#version-/);
      const rail = page.locator('[data-slot="portal-timeline"]');
      const shipped = rail.locator('[data-kind="version_shipped"]', { hasText: `Version ${seed.pendingVersion}` });
      const shippedControl = shipped.locator('[data-slot="portal-signoff"]');

      // ── Approve the version, in place. The first press only asks, and
      //    whoever thinks better of it is back at the button. ──────────
      const question = shippedControl.getByText("You approve it as it is now");
      await shipped.getByTestId("portal-signoff-approve").click();
      await expect(question).toBeFocused();
      await shippedControl.getByRole("button", { name: "Cancel" }).click();
      await expect(shipped.getByTestId("portal-signoff-approve")).toBeFocused();
      // The Enter that asks goes on repeating while it is held down, and answers nothing.
      await holdEnter(page);
      await expect(question).toBeFocused();
      await expect(shippedControl).toHaveAttribute("data-status", "PENDING");
      // The second press answers: the control becomes the decision — a status
      // region that takes focus — with no toast and no navigation.
      await shipped.getByTestId("portal-signoff-approve-yes").click();
      await expect(shippedControl).toHaveAttribute("data-status", "APPROVED", { timeout: 30_000 * SLOW });
      await expect(shippedControl).toContainText(/Approved \w+ \d+, \d{4}/);
      await expect(shippedControl).toHaveAttribute("role", "status");
      // The page to look at was for the question, and goes with it.
      await expect(shipped.getByRole("link", { name: "Look at it" })).toHaveCount(0, { timeout: 30_000 * SLOW });
      // FOCUS IS ASSERTED AFTER THE REVALIDATION HAS LANDED — the card's
      // version row vanishing is the signal — because the revalidated
      // tree re-keys the island and React remounts it: an assertion made
      // before that would pass in the window between the action's answer
      // and the transition's commit and prove nothing about where the
      // reader ends up (the fix-pass review traced it).
      await expect(versionAsk).toHaveCount(0, { timeout: 30_000 * SLOW });
      await expect(shippedControl).toBeFocused();
      await expect(page).toHaveURL(new RegExp(`/portal/projects/${seed.projectKey}(#.*)?$`));

      // ── Ask for changes to the deliverable, on its file row: the
      //    words first. Cancel returns focus to the button; the send
      //    button is dead until something is written. ─────────────────
      await row.getByTestId("portal-signoff-changes").click();
      const note = row.getByLabel("What should change?");
      await expect(note).toBeFocused();
      await expect(row.getByTestId("portal-signoff-send")).toBeDisabled();
      await row.getByRole("button", { name: "Cancel" }).click();
      await expect(row.getByTestId("portal-signoff-changes")).toBeFocused();
      await row.getByTestId("portal-signoff-changes").click();
      await row.getByLabel("What should change?").fill(NOTE);
      // LEFT BY A LINK, NOT SENT, it is there, and open, on the way back.
      await page.locator('[data-slot="page-header"]').getByRole("link").first().click();
      await expect(page).toHaveURL(/\/portal$/, { timeout: 30_000 * SLOW });
      await page.goBack();
      await expect(row.getByLabel("What should change?")).toHaveValue(NOTE, { timeout: 30_000 * SLOW });
      await row.getByTestId("portal-signoff-send").click();
      await expect(row.locator('[data-slot="portal-signoff"]')).toHaveAttribute("data-status", "CHANGES_REQUESTED", {
        timeout: 30_000 * SLOW,
      });
      await expect(row).toContainText(NOTE);

      // ── After the revalidation, the page says so everywhere: the rail
      //    has both decisions as events, the version's own entry stands
      //    approved with no control, the file row carries the words, and
      //    no ASK is left on the card (nothing waits for a decision). The
      //    card itself may stay since slice 76: a "Your agency replied"
      //    row on another task of the project is not this spec's (C45). ─
      await page.reload();
      await expect(page.locator("[data-portal-surface]")).toBeVisible({ timeout: 30_000 * SLOW });
      await expect(
        page.locator('[data-slot="portal-action-item"][data-kind="version"], [data-slot="portal-action-item"][data-kind="deliverable"]'),
      ).toHaveCount(0);
      const decided = rail.locator('[data-slot="portal-event"][data-kind="approval_decided"]');
      await expect(decided).toHaveCount(2);
      const versionDecided = rail.locator('[data-kind="approval_decided"][data-subject="version"]');
      await expect(versionDecided).toHaveAttribute("data-outcome", "APPROVED");
      await expect(versionDecided).toContainText(`Version ${seed.pendingVersion} approved`);
      const deliverableDecided = rail.locator('[data-kind="approval_decided"][data-subject="deliverable"]');
      await expect(deliverableDecided).toHaveAttribute("data-outcome", "CHANGES_REQUESTED");
      await expect(deliverableDecided).toContainText(`Changes requested on ${seed.deliverableDocName} (version 2)`);
      await expect(deliverableDecided).toContainText(NOTE);
      // The decisions sit at the top: they are today's newest events.
      await expect(rail.locator('[data-slot="portal-event"]').first()).toHaveAttribute("data-kind", "milestone_due");
      await expect(rail.locator('[data-slot="portal-event"]').nth(1)).toHaveAttribute("data-kind", "approval_decided");
      await expect(shippedControl).toHaveAttribute("data-status", "APPROVED");
      await expect(shipped.getByTestId("portal-signoff-approve")).toHaveCount(0);
      await expect(row.locator('[data-slot="portal-signoff"]')).toHaveAttribute("data-status", "CHANGES_REQUESTED");
      await expect(row).toContainText(NOTE);
    } finally {
      await context.close();
    }
  });

  test("the agency reads both answers, and can ask again about the deliverable", async ({ browser }) => {
    const member = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    try {
      const page = await member.newPage();
      // The Timeline tab: the version's approval, by name.
      await page.goto(`/projects/${seed.projectKey}/timeline`);
      const version = page.locator('[data-slot="version-signoff"]');
      await expect(version).toHaveCount(1, { timeout: 30_000 * SLOW });
      await expect(version).toHaveAttribute("data-status", "APPROVED");
      await expect(version).toContainText(`Approved by ${seed.contactName}`);
      // …and no "Ask for approval" on an approved version, whose words now
      // stand as they are. The other one offers it: nobody has been asked.
      await expect(page.getByRole("button", { name: "Ask for approval" })).toHaveCount(1);
      await expect(page.getByText("The client approved this as it is.")).toHaveCount(1);

      // The Files tab: the deliverable's answer, the client's words, and
      // the way to ask again.
      await page.goto(`/projects/${seed.projectKey}/files`);
      const row = page.locator("tr", { hasText: seed.deliverableDocName });
      await expect(row.locator('[data-slot="document-signoff"]')).toHaveAttribute("data-status", "CHANGES_REQUESTED", {
        timeout: 30_000 * SLOW,
      });
      // Pointed at, it says what they answered and not only who and when: until the table is wide it is an icon.
      await expect(row.locator('[data-slot="document-signoff"]')).toHaveAttribute(
        "title",
        new RegExp(`^Wants changes · ${seed.contactName}, `),
      );
      await expect(row).toContainText(`The client wrote: ${NOTE}`);
      await row.getByRole("button", { name: `Actions for ${seed.deliverableDocName}` }).click();
      await page.getByRole("menuitem", { name: "Ask for approval" }).click();
      await expect(row.locator('[data-slot="document-signoff"]')).toHaveAttribute("data-status", "PENDING", {
        timeout: 30_000 * SLOW,
      });
      await expect(row).not.toContainText(NOTE);
      // The agency was told of both answers (`signoff-announce.ts`): nobody
      // has been put on this project, so whoever looks after the client was —
      // never the owner, who hears only when there is nobody nearer (C117).
      const told = (await readNotifications(seed.tenantId)).filter((n) => n.kind === "approval.decided");
      expect(new Set(told.map((n) => n.entityId)).size).toBe(2);
      expect([...new Set(told.map((n) => n.reason))]).toEqual(["CLIENT_MEMBER"]);
    } finally {
      await member.close();
    }
  });

  test("the client is asked before the launch, with a page to look at, and it is launched once they have said yes", async ({ browser }) => {
    test.slow();
    const member = await browser.newContext({ storageState: STORAGE_STATE, locale: "en-US" });
    const { context, page: client } = await contactPage(browser);
    try {
      const page = await member.newPage();
      await page.goto(`/projects/${seed.projectKey}/timeline`);
      await page.locator("#v-version").fill("2.0");
      await page.locator("#v-title").fill("New start page");
      await page.getByRole("button", { name: "Add version" }).click();
      const entry = page.locator('[data-slot="timeline-item"]', { hasText: "New start page" });
      await expect(entry).toBeVisible({ timeout: 30_000 * SLOW });

      // The team's own until the client is asked.
      await client.goto(`/portal/projects/${seed.projectKey}`);
      const rail = client.locator('[data-slot="portal-timeline"]');
      await expect(rail).toBeVisible({ timeout: 30_000 * SLOW });
      await expect(rail).not.toContainText("New start page");

      // ── Asking says what they will see, and who can answer. An address
      //    with a password in it is no page to send anybody to. ────────
      const askButton = entry.getByRole("button", { name: "Ask for approval" });
      const dialog = page.getByTestId("ask-approval");
      // Held down, the key that opens the dialog does not send what is in it.
      await askButton.focus();
      await holdEnter(page);
      await expect(dialog.locator('[data-slot="ask-preview"]')).toHaveText("Version 2.0 · New start page");
      await expect(dialog.getByTestId("ask-who")).toContainText(`${seed.contactName} can answer.`);
      const link = dialog.getByLabel("Page to look at");
      await link.fill("https://anna:hemligt@staging.example.com/");
      await dialog.getByRole("button", { name: "Ask for approval" }).click();
      await expect(dialog.getByRole("alert")).toContainText("without a name or a password in it", { timeout: 30_000 * SLOW });
      await expect(link).toBeFocused();

      // ── A colleague renames it meanwhile. What goes out is what was read
      //    here, so it is refused, and the new words are there to read. ──
      const other = await member.newPage();
      await other.goto(`/projects/${seed.projectKey}/timeline`);
      const theirs = other.locator('[data-slot="timeline-item"]', { hasText: "New start page" });
      await theirs.getByRole("button", { name: /^Edit Title, currently/ }).click();
      await other.keyboard.press("ControlOrMeta+a");
      await other.keyboard.type("New start page, in blue");
      await other.keyboard.press("Enter");
      await expect(async () => {
        await other.reload();
        await expect(theirs).toContainText("New start page, in blue", { timeout: 2_000 });
      }).toPass({ timeout: 30_000 * SLOW });
      await other.close();
      await link.fill("staging.example.com/new-start");
      await dialog.getByRole("button", { name: "Ask for approval" }).click();
      await expect(dialog.getByRole("alert")).toContainText("This page was not up to date.", { timeout: 30_000 * SLOW });
      await expect(dialog.locator('[data-slot="ask-preview"]')).toHaveText("Version 2.0 · New start page, in blue", { timeout: 30_000 * SLOW });
      await dialog.getByRole("button", { name: "Ask for approval" }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 * SLOW });
      const signoff = entry.locator('[data-slot="version-signoff"]');
      await expect(signoff).toHaveAttribute("data-status", "PENDING", { timeout: 30_000 * SLOW });
      // The button that asked is gone from the row, and the focus is still in it.
      await expect(entry.locator('[data-slot="version-outcome"]')).toBeFocused();
      // What the client is reading does not change under them.
      await expect(entry).toContainText("The client is reading this as it is.");

      // ── The client finds it from the front page, and sends it back. ─────
      await client.goto("/portal");
      const ask = client.locator('[data-slot="portal-action-item"][data-kind="version"]', { hasText: "Approve version 2.0" });
      await ask.getByRole("link", { name: "Review" }).click();
      const asked = rail.locator('[data-slot="portal-event"][data-kind="version_asked"]');
      await expect(asked).toHaveCount(1, { timeout: 30_000 * SLOW });
      await expect(asked).toContainText("Not launched yet");
      await asked.getByTestId("portal-signoff-changes").click();
      await asked.getByLabel("What should change?").fill("In green, please");
      await asked.getByTestId("portal-signoff-send").click();
      const answer = asked.locator('[data-slot="portal-signoff"]');
      await expect(answer).toHaveAttribute("data-status", "CHANGES_REQUESTED", { timeout: 30_000 * SLOW });

      // ── The agency reads it. The name stands; the version can be hidden,
      //    and is then the team's own again until the next question. ─────
      await page.reload();
      await expect(signoff).toHaveAttribute("data-status", "CHANGES_REQUESTED", { timeout: 30_000 * SLOW });
      await expect(entry).toContainText("In green, please");
      await expect(entry).toContainText("The client does not see your changes until you ask again or mark the version as launched.");
      await expect(entry.getByRole("button", { name: /^Edit Title, currently/ })).toBeVisible();
      await expect(entry.getByRole("button", { name: /^Edit Version, currently/ })).toHaveCount(0);
      const confirm = entry.locator('[data-slot="inline-confirm"]');
      await entry.getByRole("button", { name: "Hide from the client" }).click();
      await expect(confirm).toContainText("what they wrote about it is gone");
      await confirm.getByRole("button", { name: "Yes" }).click();
      await expect(signoff).toHaveCount(0, { timeout: 30_000 * SLOW });
      await client.reload();
      await expect(rail).toBeVisible({ timeout: 30_000 * SLOW });
      await expect(rail).not.toContainText("Version 2.0");

      // ── Asked again: the client looks, and approves. ───────────────────
      await askButton.click();
      await link.fill("staging.example.com/new-start");
      await dialog.getByRole("button", { name: "Ask for approval" }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 * SLOW });
      await client.reload();
      await expect(asked).toContainText("New start page, in blue", { timeout: 30_000 * SLOW });
      const look = asked.getByRole("link", { name: "Look at it" });
      await expect(look).toHaveAttribute("href", "https://staging.example.com/new-start");
      await expect(look).toHaveAttribute("target", "_blank");
      await asked.getByTestId("portal-signoff-approve").click();
      await asked.getByTestId("portal-signoff-approve-yes").click();
      await expect(answer).toHaveAttribute("data-status", "APPROVED", { timeout: 30_000 * SLOW });

      // ── And the agency launches it: the client then reads that it is live. ─
      await page.reload();
      await expect(signoff).toContainText(`Approved by ${seed.contactName}`, { timeout: 30_000 * SLOW });
      // Here "Yes" has the focus at once, and a key held down still answers nothing.
      await entry.getByRole("button", { name: "Mark as launched" }).focus();
      await holdEnter(page);
      await expect(confirm.getByRole("button", { name: "Yes" })).toBeFocused();
      await confirm.getByRole("button", { name: "Yes" }).click();
      await expect(entry).toContainText(/Launched \w+ \d+, \d{4}/, { timeout: 30_000 * SLOW });
      await client.reload();
      const launched = rail.locator('[data-slot="portal-event"][data-kind="version_shipped"]', { hasText: "New start page" });
      await expect(launched).toContainText(/Launched \w+ \d+, \d{4}/, { timeout: 30_000 * SLOW });
      await expect(asked).toHaveCount(0);
    } finally {
      await context.close();
      await member.close();
    }
  });
});
