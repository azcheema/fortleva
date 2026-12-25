import { expect, test } from "@playwright/test";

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
 * THE LAST FILE OF THE RUN, which is what its name is for: other specs sign the
 * fixture's employee in with a password alone, and from here on they would be
 * asked for a code.
 */

let seed!: E2ESeed;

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

test("the backup codes are still there once the page has caught up", async ({ page }) => {
  await page.goto("/login");
  await page.locator("#email").fill(seed.employeeEmail);
  await page.locator("#password").fill(seed.employeePassword);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL("**/home", { timeout: 30_000 * SLOW });

  await page.goto("/account?notice=mfa_required&next=%2Fvault");
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText("Two-factor authentication");
  await page.locator("#totp-password").fill(seed.employeePassword);
  await page.getByRole("button", { name: "Enrol TOTP" }).click();
  const code = page.locator("#totp-code");
  await expect(code).toBeVisible({ timeout: 20_000 * SLOW });
  const codes = page.locator("ul.num-id li");
  const shown = (await codes.allInnerTexts()).join(" ");
  expect(await codes.count()).toBe(10);

  await page.getByText("Can't scan? Show the URI").click();
  const uri = await page.locator("code", { hasText: "otpauth://" }).innerText();
  await code.fill(totpNow(secretIn(uri.trim())));
  await page.getByRole("button", { name: "Verify & activate" }).click();

  // Offered once the page has been drawn again with two-factor on.
  await expect(page.getByRole("button", { name: "Reissue backup codes" })).toBeVisible({ timeout: 20_000 * SLOW });
  await expect(page.getByText("Two-factor authentication is active.", { exact: false })).toBeVisible();
  // A yes or no: a failed comparison would print them into the public log.
  expect((await codes.allInnerTexts()).join(" ") === shown).toBe(true);
});
