import type { Page } from "@playwright/test";

/**
 * The pages asked for from here on. A refresh counts too, which the real version
 * after this one answers with a whole page load: here it would look like any
 * other. What Next fetches ahead for a link does not.
 */
export function pageLoads(page: Page): string[] {
  const loads: string[] = [];
  page.on("request", (r) => {
    const asks = r.headers();
    const prefetch = "next-router-prefetch" in asks || "next-router-segment-prefetch" in asks;
    if (r.isNavigationRequest() || ("rsc" in asks && !prefetch)) loads.push(r.url());
  });
  return loads;
}

/**
 * Another tab, for a little more than the minute that counts as having been away
 * (`src/components/use-fresh-on-return.ts`). The page's clock has to be ours: call
 * `page.clock.install()` before the page is opened.
 */
export async function goAndComeBack(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward("01:01");
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
