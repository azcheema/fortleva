import { expect, test, type Page } from "./fixtures/test";

import { SLOW } from "./fixtures/keys";
import { requireSeed, type E2ESeed } from "./fixtures/tenant";
import { totpNow } from "./fixtures/vault-session";

/**
 * SWITCHING TWO-FACTOR ON, by somebody who was sent to Account to do it
 * (slice 139). The backup codes are shown once, and the page draws itself again
 * as soon as the code is taken. The two-factor card used to move down the page
 * at that moment, which made it a new card: the only copy of the codes was gone
 * a second after it had appeared.
 *
 * AND WHAT THE CODES ARE FOR: the phone is gone, one of them signs in and
 * another sets up the new phone. No page would take one until 2026-12-26.
 *
 * THE LAST FILE OF THE RUN, which is what its name is for: other specs sign the
 * fixture's employee in with a password alone, and from here on they would be
 * asked for a code.
 */

let seed!: E2ESeed;
/** The codes the first test was shown, for the second. */
let backupCodes: string[] = [];
/** The new phone's, for the third. */
let secret = "";

// No second try: it would begin with an account that has two-factor on already,
// and fail there, over what went wrong the first time.
test.describe.configure({ mode: "serial", retries: 0 });

test.use({ storageState: { cookies: [], origins: [] }, locale: "en-US" });

test.beforeAll(() => {
  seed = requireSeed();
});

/** The secret in the address an authenticator app scans, as the server holds it (`totpNow`). */
function secretIn(uri: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const text = (new URL(uri).searchParams.get("secret") ?? "").replaceAll("=", "");
  const bits = Array.from(text, (c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2))).toString("utf8");
}

/** A code as many apps show it, and as it is then pasted. */
const asShown = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;

async function enterPassword(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(seed.employeeEmail);
  await page.locator("#password").fill(seed.employeePassword);
  await page.locator('form button[type="submit"]').click();
}

/**
 * The password, until the page goes on. Better Auth's own limiter refuses the
 * fourth in a row, as in `devices.spec.ts`, and the harness's own sign-ins
 * count: run by itself on a fast machine, this file met it in its second test.
 */
async function passwordUntil(page: Page, goneOn: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await enterPassword(page);
    await goneOn();
  }).toPass({ timeout: 90_000 * SLOW, intervals: [4_000, 6_000, 8_000] });
}

const askedForCode = (page: Page): Promise<void> =>
  passwordUntil(page, () => expect(page.locator("#totp")).toBeFocused({ timeout: 5_000 * SLOW }));

/** The address an authenticator app is set up from, as the page writes it out for typing in. */
async function appSecret(page: Page): Promise<string> {
  await page.getByText("Can't scan? Show the key").click();
  return secretIn((await page.locator("code", { hasText: "otpauth://" }).innerText()).trim());
}

test("the backup codes are still there once the page has caught up", async ({ page }) => {
  test.setTimeout(120_000 * SLOW);
  await passwordUntil(page, () => page.waitForURL("**/home", { timeout: 15_000 * SLOW }));

  await page.goto("/account?notice=mfa_required&next=%2Fvault");
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText("Two-factor authentication");
  // Refused in our own words, not in the library's.
  await page.locator("#totp-password").fill("not the password");
  await page.getByRole("button", { name: "Set it up" }).click();
  await expect(page.getByText("That password is not right.", { exact: false })).toBeVisible({ timeout: 20_000 * SLOW });
  await page.locator("#totp-password").fill(seed.employeePassword);
  await page.getByRole("button", { name: "Set it up" }).click();
  const code = page.locator("#totp-code");
  await expect(code).toBeVisible({ timeout: 20_000 * SLOW });
  const codes = page.locator("ul.num-id li");
  backupCodes = await codes.allInnerTexts();
  expect(backupCodes.length).toBe(10);

  await code.fill(asShown(totpNow(await appSecret(page))));
  await page.getByRole("button", { name: "Check the code and switch on" }).click();

  // Offered once the page has been drawn again with two-factor on.
  await expect(page.getByRole("button", { name: "Reissue backup codes" })).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(page.getByText("Two-factor authentication is active.", { exact: false })).toBeVisible();
  // A yes or no: a failed comparison would print them into the public log.
  expect((await codes.allInnerTexts()).join(" ") === backupCodes.join(" ")).toBe(true);
});

test("without the phone: one backup code signs in, another sets up the new phone", async ({ page, context }) => {
  test.setTimeout(180_000 * SLOW);
  const field = page.getByLabel("Backup code");
  const verify = page.getByRole("button", { name: "Verify" });

  await askedForCode(page);
  await page.getByRole("button", { name: "Use a backup code instead" }).click();
  await expect(field).toBeFocused();
  // As somebody copies it from paper: the hyphen left out.
  await field.fill(backupCodes[0]!.replace("-", ""));
  await verify.click();

  // Said before the page goes on, and the way to a new phone with it.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You are signed in", { timeout: 20_000 * SLOW });
  // The browser keeps the cookie as long as it keeps any: what ends a sign-in
  // is the session's own row (src/auth/lasting-cookie.ts).
  const cookie = (await context.cookies()).find((c) => c.name.endsWith("flv.member"));
  expect((cookie?.expires ?? 0) - Date.now() / 1000).toBeGreaterThan(390 * 24 * 60 * 60);
  await page.getByRole("link", { name: "Set up a new phone" }).click();

  // The form is open already, above everything else on the page.
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText("Two-factor authentication", {
    timeout: 20_000 * SLOW,
  });
  await page.locator("#replace-code").fill(backupCodes[1]!);
  await page.locator("#replace-password").fill(seed.employeePassword);
  await page.getByRole("button", { name: "Replace authenticator" }).click();
  await expect(page.getByTestId("replace-factor-scan")).toBeVisible({ timeout: 20_000 * SLOW });
  secret = await appSecret(page);
  await page.locator("#replace-new-code").fill(asShown(totpNow(secret)));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page.getByText("Your new authenticator works.")).toBeVisible({ timeout: 20_000 * SLOW });

  // From here on: the old codes open nothing, and the new phone's does.
  await context.clearCookies();
  await askedForCode(page);
  await page.getByRole("button", { name: "Use a backup code instead" }).click();
  await field.fill(backupCodes[2]!);
  await verify.click();
  await expect(page.getByText("That backup code didn't work.", { exact: false })).toBeVisible({ timeout: 20_000 * SLOW });
  await page.getByRole("button", { name: "Use your authenticator app instead" }).click();
  await page.locator("#totp").fill(totpNow(secret));
  await verify.click();
  await page.waitForURL("**/home", { timeout: 30_000 * SLOW });
});

test("asked for the code in two tabs: finished in one, the other goes on as well", async ({ page, context }) => {
  test.setTimeout(120_000 * SLOW);
  const verify = (at: Page) => at.getByRole("button", { name: "Verify" }).click();

  await askedForCode(page);
  const other = await context.newPage();
  await askedForCode(other);

  // Nobody answers: the field has the cursor again, and the code is still in it.
  const code = totpNow(secret);
  await page.route("**/two-factor/verify-totp", (route) => route.abort());
  await page.keyboard.insertText(asShown(code));
  await verify(page);
  await expect(page.getByText("The connection failed before we heard back.", { exact: false })).toBeVisible({
    timeout: 20_000 * SLOW,
  });
  await expect(page.locator("#totp")).toBeFocused();
  expect((await page.locator("#totp").inputValue()) === code).toBe(true);
  await page.unroute("**/two-factor/verify-totp");
  await page.locator("#totp").fill(totpNow(secret));
  await verify(page);
  await page.waitForURL("**/home", { timeout: 30_000 * SLOW });

  // This browser is signed in: whatever is typed here is not even looked at.
  await other.locator("#totp").fill("000000");
  await verify(other);
  await other.waitForURL("**/home", { timeout: 30_000 * SLOW });
  await page.reload();
  await expect(page).toHaveURL(/\/home/);
});
