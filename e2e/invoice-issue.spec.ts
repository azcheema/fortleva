import { readFileSync } from "node:fs";

import { expect, test, type Locator, type Page } from "./fixtures/test";

import { auditPage, tableLines } from "./audit";
import { VIEWPORTS } from "./fixtures/stops";
import { STORAGE_STATE, readyInvoicing, requireSeed, resetInvoiceDetails, setInvoiceSeries, type E2ESeed } from "./fixtures/tenant";

/**
 * ISSUING AN INVOICE IN A BROWSER (Phase 4 slice 108; founder decision C76).
 *
 *   - The workspace made ready through the fixture CLI (company details, a
 *     real encrypted Bankgiro, the client's address) — no authenticator code
 *     spent; the numbering's ✦ save is the dbtests' (`issue.dbtest.ts`), and
 *     the series is set through the CLI here too.
 *   - A draft's Issue invoice… first lists what is missing — the first
 *     invoice number — with a link to Settings and no confirm.
 *   - With the series set: the dialog names the number, the dates and the
 *     total; confirming issues it — the toast names the number, the page
 *     becomes the issued invoice (read-only, from its frozen record), and —
 *     with a bucket — Download PDF downloads `faktura-<n>.pdf` (the client is
 *     Swedish); without one (this harness, by default) the issue says its PDF
 *     waits and Download refuses with a sentence.
 *   - Settings → Invoicing then shows the NEXT number, fixed.
 *   - Credit… (slice 108b; C77): the whole invoice with a corrected copy — the
 *     credit note issued (its PDF waits here, as the invoice's), the copy
 *     opened as a plain draft, the invoice Credited with its credit note
 *     listed, and the credit note's page: what it credits, why, minus signs.
 *     Part credits, the over-credit rule and the races are the dbtests'
 *     (`credit.dbtest.ts`).
 *   - The copy, issued and marked paid, then credited with a copy of its own
 *     (slice 140; C116): that one says the client has paid already, is issued
 *     as paid with the same payment, and the two invoices name each other. The
 *     money's side — the bookkeeping file, a copy that comes to more or less,
 *     the ways back — is `correction.dbtest.ts`'s. Credited in its turn before
 *     it is marked paid, that copy's own copy names the invoice the payment
 *     stands on, whose page says how the money is moved.
 *
 * Runs before `invoices.spec.ts` (one worker, alphabetical), which resets the
 * company details afterwards; the issued invoice stays — it can never be
 * deleted — and nothing later counts invoices.
 */

const seed: E2ESeed = requireSeed();

/**
 * The PDF's bytes need a bucket: the harness runs the production build, where
 * the local-disk transport refuses (`attachments.spec.ts`'s gate, the same
 * env). Without R2 the spec drives the honest failure instead; the drawing
 * itself is the unit suite's (`print.test.ts`) and the storing the dbtests'
 * (`issue.dbtest.ts`, a local-disk transport in a temp dir).
 */
const HAS_R2 = Boolean(process.env["R2_BUCKET"]);

const toast = (page: Page, text: string | RegExp): Locator => page.locator("[data-sonner-toast]", { hasText: text });

/** Open an InlineEdit by its label, type, and commit with Enter; waits for the action's answer (`invoices.spec.ts`'s). */
async function editInline(page: Page, scope: Locator, label: string, value: string): Promise<void> {
  await scope.getByRole("button", { name: new RegExp(`^Edit ${label}, currently`) }).click();
  const answered = page.waitForResponse((r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(value);
  await page.keyboard.press("Enter");
  await answered;
}

/** Mark as unpaid, from the page's own menu; its question holds together at any width. */
async function markUnpaid(page: Page, statusAfter: string): Promise<void> {
  await page.getByRole("button", { name: "Payment actions" }).click();
  await page.getByRole("menuitem", { name: "Mark as unpaid" }).click();
  const question = page.getByRole("group").filter({ hasText: "Mark this invoice as unpaid?" });
  await expect(question).toBeVisible();
  // Longer than the line it is asked on: it wraps, and never widens the page.
  const { overflow } = await page.evaluate(auditPage);
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  await question.getByRole("button", { name: "Yes" }).click();
  // The first: the one before it may still be on the screen.
  await expect(toast(page, "Marked as unpaid.").first()).toBeVisible();
  await expect(page.getByTestId("invoice-status")).toHaveText(statusAfter);
}

test.describe.serial("issuing an invoice", () => {
  test.use({ storageState: STORAGE_STATE, locale: "en-US" });

  let draftUrl = "";
  let copyUrl = "";
  let secondCopyUrl = "";
  let first = 0;

  test.beforeAll(async () => {
    await readyInvoicing(seed.tenantId, seed.clientId);
  });
  // `invoices.spec.ts` (next, alphabetically) expects the workspace's details
  // unset — its first test looks for the "before you can issue" caution.
  test.afterAll(async () => {
    await resetInvoiceDetails(seed.tenantId);
  });

  test("a draft says what issuing still needs: the first invoice number", async ({ page }) => {
    await page.goto("/invoices");
    const create = page.getByTestId("new-invoice");
    await create.getByLabel("Client").selectOption({ label: seed.clientName });
    await create.getByRole("button", { name: "Create draft" }).click();
    await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    draftUrl = page.url();
    const newLine = page.getByLabel("New line");
    await newLine.fill("Consulting, September");
    await newLine.press("Enter");
    await expect(toast(page, "Line added.")).toBeVisible();
    const line = page.getByTestId("invoice-line").filter({ has: page.getByRole("button", { name: /currently Consulting, September$/ }) });
    await editInline(page, line, "Price", "1000");
    await expect(page.getByTestId("invoice-total")).toContainText("1,250.00");

    await page.getByTestId("issue-open").click();
    const dialog = page.getByTestId("issue-dialog");
    const heading = dialog.getByRole("heading");
    await expect(heading).toBeVisible();
    // A RETRY (CI retries a failed serial group once, from this test) finds the
    // series a first attempt already set — it can never be unset — so the
    // dialog then names a number instead of the blocker. Assert the state FOUND,
    // or a flake in a later test could never go green on its retry.
    const firstAttempt = (await heading.textContent()) === "Issue this invoice?";
    if (firstAttempt) {
      await expect(dialog.getByTestId("issue-blocker-seller")).toHaveText("Settings → Invoicing still needs a first invoice number.");
      await expect(dialog.getByRole("link", { name: "Open Settings → Invoicing" })).toHaveAttribute("href", "/settings/invoicing");
      await expect(dialog.getByTestId("issue-confirm")).toHaveCount(0);
    } else {
      await expect(heading).toHaveText(/^Issue invoice \d+\?$/);
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    // Focus goes back to the button that opened it (a Radix trigger).
    await expect(page.getByTestId("issue-open")).toBeFocused();

    // Settings: the first number, not set yet (first attempt) — or already fixed (a retry).
    await page.goto("/settings/invoicing");
    if (firstAttempt) {
      await expect(page.getByTestId("invoice-numbering")).toContainText("Not set");
      await expect(page.getByTestId("invoice-missing")).toContainText("a first invoice number");
    } else {
      await expect(page.getByTestId("invoice-numbering")).toBeVisible();
    }
  });

  test("issued: the number, the dates, the total — then read-only, with its PDF", async ({ page }) => {
    first = await setInvoiceSeries(seed.tenantId, 10001);
    await page.goto(draftUrl);
    await page.getByTestId("issue-open").click();
    const dialog = page.getByTestId("issue-dialog");
    await expect(dialog.getByRole("heading", { name: `Issue invoice ${first}?` })).toBeVisible();
    await expect(dialog).toContainText("Once issued it can't be changed or deleted.");
    await expect(dialog.getByTestId("issue-no-period")).toBeVisible();
    await expect(dialog).toContainText("Written in Swedish.");
    await expect(dialog.getByTestId("issue-total")).toContainText("1,250.00");
    await dialog.getByTestId("issue-confirm").click();
    // With a bucket the PDF is made at once; the harness's production build has
    // none (local disk is dev-only), so the issue stands and SAYS its PDF waits
    // — a caution, never a revert-looking error.
    await expect(
      toast(page, HAS_R2 ? `Invoice ${first} issued.` : `Invoice ${first} is issued. Its PDF couldn't be made yet.`),
    ).toBeVisible();

    await expect(page.getByRole("heading", { name: `Invoice ${first}`, level: 1 })).toBeVisible();
    await expect(page.getByTestId("invoice-status")).toHaveText("Not sent");
    await expect(page.getByTestId("bill-to")).toContainText("Kundvägen 2");
    await expect(page.getByTestId("bill-to")).toContainText("As it was when the invoice was issued.");
    // Nothing on it is editable any more.
    await expect(page.getByLabel("New line")).toHaveCount(0);
    await expect(page.getByTestId("issue-open")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Draft invoice actions" })).toHaveCount(0);
    // Its numbers still stand under their headings: what can no longer be edited is drawn another way.
    expect(await page.evaluate(tableLines)).toEqual([]);

    if (HAS_R2) {
      const downloading = page.waitForEvent("download");
      await page.getByTestId("invoice-download").click();
      const download = await downloading;
      expect(download.suggestedFilename()).toBe(`faktura-${first}.pdf`);
      const path = await download.path();
      expect(readFileSync(path).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    } else {
      await expect(page.getByTestId("invoice-pdf-missing")).toBeVisible();
      await page.getByTestId("invoice-download").click();
      await expect(toast(page, "The invoice's PDF couldn't be made just now.")).toBeVisible();
      // The button is back for another try, the page unchanged.
      await expect(page.getByTestId("invoice-download")).toBeEnabled();
    }

    // On the list, with its number.
    await page.goto("/invoices");
    const id = new URL(draftUrl).pathname.split("/").pop()!;
    const row = page.locator(`[data-testid="invoice-row"][data-invoice-id="${id}"]`);
    await expect(row).toHaveAttribute("data-status", "ISSUED");
    await expect(row).toContainText(String(first));

    // Settings: the next number, fixed.
    await page.goto("/settings/invoicing");
    await expect(page.getByTestId("invoice-next-number")).toHaveText(String(first + 1));
    await expect(page.getByTestId("invoice-numbering")).toContainText("Fixed now that an invoice has been issued.");
  });

  test("credited in full with a corrected copy (slice 108b; C77): a credit note, the invoice Credited, a new draft", async ({ page }) => {
    await page.goto(draftUrl);
    await expect(page.getByRole("heading", { name: `Invoice ${first}`, level: 1 })).toBeVisible();
    await page.getByTestId("credit-open").click();
    const dialog = page.getByTestId("credit-dialog");
    await expect(dialog.getByRole("heading", { name: `Credit invoice ${first}` })).toBeVisible();
    // A reason is required: nothing to confirm until there is one.
    await expect(dialog.getByTestId("credit-confirm")).toBeDisabled();
    await dialog.getByLabel("Reason").fill("Wrong hours on the September line");
    // The whole invoice, with a corrected copy — the defaults.
    await expect(dialog.getByTestId("credit-whole")).toBeChecked();
    await expect(dialog.getByTestId("credit-copy")).toBeChecked();
    await dialog.getByTestId("credit-confirm").click();
    const credit = first + 1;
    await expect(
      toast(
        page,
        HAS_R2
          ? `Credit note ${credit} issued. Here is a copy of the invoice to fix and issue.`
          : `Credit note ${credit} is issued, and here is the corrected copy. The credit note's PDF couldn't be made yet: open the credit note from the invoice list and use Download PDF.`,
      ),
    ).toBeVisible();

    // The corrected copy: a plain draft with the same line, ready to fix and issue.
    await page.waitForURL((url) => /\/invoices\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== draftUrl, { timeout: 15_000 });
    copyUrl = page.url();
    await expect(page.getByRole("heading", { name: "Draft invoice", level: 1 })).toBeVisible();
    await expect(page.getByTestId("invoice-line")).toHaveCount(1);
    await expect(page.getByTestId("invoice-total")).toContainText("1,250.00");

    // The invoice: Credited, its credit note listed with a minus sign, nothing more to credit.
    await page.goto(draftUrl);
    await expect(page.getByTestId("invoice-status")).toHaveText("Credited");
    const row = page.getByTestId("credit-note-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(String(credit));
    // The amount itself carries the minus sign (the code review's nit: the row's ISO date always has a "-").
    await expect(row.getByTestId("credit-note-amount")).toHaveText(/^-.*1,250\.00$/);
    await expect(page.getByTestId("credit-open")).toHaveCount(0);

    // The credit note: what it credits, why, and its amounts with a minus sign.
    await row.getByRole("link").click();
    await expect(page.getByRole("heading", { name: `Credit note ${credit}`, level: 1 })).toBeVisible();
    await expect(page.getByTestId("credit-note-original")).toHaveText(`Invoice ${first}`);
    await expect(page.getByTestId("credit-reason")).toContainText("Wrong hours on the September line");
    await expect(page.getByTestId("invoice-total")).toHaveText(/^-.*1,250\.00$/);
    await expect(page.getByTestId("invoice-download")).toBeVisible();
    expect(await page.evaluate(tableLines)).toEqual([]);

    // …and it holds together on a phone.
    await page.setViewportSize(VIEWPORTS.mobile);
    const audit = await page.evaluate(auditPage);
    expect(audit.h1.count).toBe(1);
    expect(audit.rawKeys).toEqual([]);
    expect(audit.invisibleText).toEqual([]);
    expect(audit.overflow.offenders).toEqual([]);
    expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.clientWidth);
  });

  test("a paid invoice credited with a corrected copy (slice 140; C116): the copy is issued as paid with the same payment", async ({ page }) => {
    // The copy made above corrects an invoice nobody had paid: nothing to count.
    await page.goto(copyUrl);
    await expect(page.getByTestId("invoice-corrects")).toHaveText(`Corrected copy of invoice ${first}.`);
    await expect(page.getByTestId("invoice-payment-waits")).toHaveCount(0);
    const issue = page.getByTestId("issue-dialog");
    await page.getByTestId("issue-open").click();
    await expect(issue.getByTestId("issue-confirm")).toBeVisible();
    await expect(issue.getByTestId("issue-count-payment")).toHaveCount(0);
    await issue.getByTestId("issue-confirm").click();
    const paid = first + 2;
    await expect(page.getByRole("heading", { name: `Invoice ${paid}`, level: 1 })).toBeVisible();
    await page.getByTestId("paid-open").click();
    await page.getByTestId("paid-dialog").getByTestId("paid-confirm").click();
    await expect(toast(page, "Marked as paid.")).toBeVisible();
    await expect(page.getByTestId("invoice-status")).toHaveText("Paid");

    // Crediting it says what becomes of the money — with a copy, and without one.
    await page.getByTestId("credit-open").click();
    const credit = page.getByTestId("credit-dialog");
    await expect(credit.getByTestId("credit-paid")).toContainText("The payment can be used for the corrected copy");
    await credit.getByTestId("credit-copy").uncheck();
    await expect(credit.getByTestId("credit-paid")).toContainText("Remember to pay back what you credit.");
    await credit.getByTestId("credit-copy").check();
    await credit.getByLabel("Reason").fill("The client's reference was missing");
    await credit.getByTestId("credit-confirm").click();
    await page.waitForURL((url) => /\/invoices\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== copyUrl, { timeout: 15_000 });

    // Its copy knows the client has paid — counted unless someone says otherwise.
    await expect(page.getByTestId("invoice-corrects")).toHaveText(`Corrected copy of invoice ${paid}.`);
    await expect(page.getByTestId("invoice-payment-waits")).toContainText(`1,250.00 for invoice ${paid}`);
    // Deleted, it takes the one place that payment could be used with it: the question says so.
    await page.getByRole("button", { name: "Draft invoice actions" }).click();
    await page.getByRole("menuitem", { name: "Delete draft" }).click();
    const gone = page.getByRole("group").filter({ hasText: "Delete this draft and its lines?" });
    await expect(gone).toContainText(`The client's payment of invoice ${paid} can then no longer be used`);
    await gone.getByRole("button", { name: "No" }).click();
    await page.getByTestId("issue-open").click();
    await expect(issue.getByTestId("issue-count-payment")).toBeChecked();
    await issue.getByTestId("issue-confirm").click();
    const last = paid + 2;
    await expect(
      toast(page, HAS_R2 ? `Invoice ${last} issued and marked as paid.` : `Invoice ${last} is issued and marked as paid. Its PDF couldn't be made yet.`),
    ).toBeVisible();
    await expect(page.getByTestId("invoice-status")).toHaveText("Paid");
    await expect(page.getByTestId("invoice-paid-with")).toContainText(`With the payment of invoice ${paid}`);
    await expect(page.getByTestId("invoice-payment-waits")).toHaveCount(0);

    // The credited one names its copy and keeps the payment: it is taken off the copy first.
    await page.goto(copyUrl);
    await expect(page.getByTestId("invoice-status")).toHaveText("Credited");
    await expect(page.getByTestId("invoice-corrected-by")).toHaveText(`Corrected by invoice ${last}.`);
    await expect(page.getByTestId("invoice-payment-counts-for")).toHaveText(`Used for invoice ${last}, which corrects this one.`);
    await expect(page.getByRole("button", { name: "Payment actions" })).toHaveCount(0);

    // …and both hold together on a phone.
    await page.setViewportSize(VIEWPORTS.mobile);
    for (const next of [null, page.getByTestId("invoice-corrected-by").getByRole("link")]) {
      if (next) {
        await next.click();
        await expect(page.getByRole("heading", { name: `Invoice ${last}`, level: 1 })).toBeVisible();
      }
      const audit = await page.evaluate(auditPage);
      expect(audit.h1.count).toBe(1);
      expect(audit.rawKeys).toEqual([]);
      expect(audit.invisibleText).toEqual([]);
      expect(audit.overflow.offenders).toEqual([]);
      expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.clientWidth);
    }

    // The way back: off the copy first, then off the original, which stays credited.
    await page.setViewportSize(VIEWPORTS.desktop);
    await markUnpaid(page, "Not sent");
    await expect(page.getByTestId("invoice-payment-waits")).toContainText("That payment covers this invoice.");
    // Sending it now would ask the client to pay again: the dialog says so.
    await page.getByTestId("send-open").click();
    const send = page.getByTestId("send-dialog");
    await expect(send.getByTestId("send-paid-before")).toContainText(`The client's payment of invoice ${paid}`);
    await send.getByRole("button", { name: "Cancel" }).click();
    await expect(send).toHaveCount(0);
    // Marked as paid again: that payment is what the dialog starts from, so it asks for no day.
    await page.getByTestId("paid-open").click();
    const pay = page.getByTestId("paid-dialog");
    await expect(pay.getByTestId("paid-count-payment")).toBeChecked();
    await expect(pay.getByTestId("paid-on")).toHaveCount(0);
    await pay.getByTestId("paid-count-payment").uncheck();
    await expect(pay.getByTestId("paid-on")).toBeVisible();
    await pay.getByTestId("paid-count-payment").check();
    await pay.getByTestId("paid-confirm").click();
    await expect(toast(page, "Marked as paid.")).toBeVisible();
    await expect(page.getByTestId("invoice-paid-with")).toContainText(`With the payment of invoice ${paid}`);
    await markUnpaid(page, "Not sent");
    secondCopyUrl = page.url();
    await page.goto(copyUrl);
    await expect(page.getByTestId("invoice-payment-counts-for")).toHaveCount(0);
  });

  test("a payment two copies back (slice 140): the newest copy names it, and the invoice it stands on says how to move it", async ({ page }) => {
    const paid = first + 2;
    // The copy, not marked as paid, credited with a copy of its own.
    await page.goto(secondCopyUrl);
    await expect(page.getByTestId("invoice-status")).toHaveText("Not sent");
    await page.getByTestId("credit-open").click();
    const credit = page.getByTestId("credit-dialog");
    await credit.getByLabel("Reason").fill("The reference was still wrong");
    await credit.getByTestId("credit-confirm").click();
    await page.waitForURL((url) => /\/invoices\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== secondCopyUrl, { timeout: 15_000 });

    // The first one keeps its payment, and sends to the newest copy for what to do with it.
    const thirdCopyUrl = page.url();
    const free = page.getByTestId("invoice-payment-free");
    await page.goto(copyUrl);
    await expect(free).toHaveText("The newest corrected copy is a draft. Once it's issued, its page says what to do with this payment.");
    await free.getByRole("link", { name: "a draft" }).click();
    await page.waitForURL(thirdCopyUrl);

    // It can't be paid with that payment: nothing to tick as it is issued, and, once it is, the same caution where it is marked as paid.
    const waits = page.getByTestId("invoice-payment-earlier");
    await expect(waits).toContainText(
      "That payment can't be used for this invoice. Unless you have paid it back, write in the note what the client has already paid: the PDF, the email and the client's portal all ask for the whole amount. Once this invoice is issued, this page says what to do with the payment.",
    );
    const way = `That payment can't be used for this invoice. Unless you have paid it back, mark invoice ${paid} as unpaid, then come back and mark this one as paid with today's date, not the day the money arrived. Otherwise the same payment is recorded twice.`;
    await expect(page.getByTestId("invoice-payment-waits")).toHaveCount(0);
    await page.getByTestId("issue-open").click();
    const issue = page.getByTestId("issue-dialog");
    await expect(issue.getByTestId("issue-confirm")).toBeVisible();
    await expect(issue.getByTestId("issue-count-payment")).toHaveCount(0);
    await issue.getByTestId("issue-confirm").click();
    await expect(page.getByTestId("invoice-status")).toHaveText("Not sent");
    await expect(waits).toContainText(way);
    await page.getByTestId("paid-open").click();
    const pay = page.getByTestId("paid-dialog");
    await expect(pay.getByTestId("paid-earlier")).toContainText(way);
    await expect(pay.getByTestId("paid-count-payment")).toHaveCount(0);
    // The way there, from inside the dialog.
    await pay.getByRole("link", { name: `invoice ${paid}` }).click();
    await expect(page.getByRole("heading", { name: `Invoice ${paid}`, level: 1 })).toBeVisible();
    // The second copy's credit note, then this one: two numbers on.
    await expect(free).toHaveText(`The newest corrected copy is invoice ${paid + 4}. Its page says what to do with this payment.`);
    await markUnpaid(page, "Credited");
    await expect(page.getByRole("button", { name: "Payment actions" })).toHaveCount(0);
    await expect(free).toHaveCount(0);
    // Back on the newest copy, as it said: nothing stands behind it now, and the day it starts from is today's.
    await page.goto(thirdCopyUrl);
    await expect(page.getByTestId("invoice-status")).toHaveText("Not sent");
    await expect(waits).toHaveCount(0);
    await page.getByTestId("paid-open").click();
    await expect(pay.getByTestId("paid-on")).toHaveValue(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" }).format(new Date()));
    await expect(pay.getByTestId("paid-earlier")).toHaveCount(0);
    await pay.getByTestId("paid-confirm").click();
    await expect(page.getByTestId("invoice-status")).toHaveText("Paid");

    // Credited without a copy: its payment is free, and no other page says how it is moved.
    await page.getByTestId("credit-open").click();
    await credit.getByTestId("credit-copy").uncheck();
    await credit.getByLabel("Reason").fill("The work was called off");
    await credit.getByTestId("credit-confirm").click();
    await page.waitForURL((url) => /\/invoices\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== thirdCopyUrl, { timeout: 15_000 });
    await page.goto(thirdCopyUrl);
    await expect(page.getByTestId("invoice-status")).toHaveText("Credited");
    await expect(free).toHaveText(
      "If this money now pays for another invoice, issue that one first. Then mark this one as unpaid, and the other one as paid with today's date, not the day the money arrived. Otherwise the same payment is recorded twice.",
    );
  });

  test("the issued invoice holds together on a phone (the visual walk's audit, on this page)", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.goto(draftUrl);
    await expect(page.getByRole("heading", { name: `Invoice ${first}`, level: 1 })).toBeVisible();
    const audit = await page.evaluate(auditPage);
    expect(audit.h1.count).toBe(1);
    expect(audit.rawKeys).toEqual([]);
    expect(audit.invisibleText).toEqual([]);
    expect(audit.overflow.offenders).toEqual([]);
    expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.clientWidth);
    expect(audit.craft.unpinnedRowActions).toEqual([]);
    expect(audit.craft.badInlineEdits).toEqual([]);
  });
});
