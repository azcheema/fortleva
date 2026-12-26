import { test as base, type Page } from "@playwright/test";

export * from "@playwright/test";

/**
 * EVERY SPEC'S `test`: a page can be used as soon as it has loaded.
 *
 * Playwright's `goto`, `reload` and the like (`LOADS`) return at the page's
 * load event, and React starts a moment after it (some 60 ms on CI). A key, a
 * click, a choice or a file given in between is lost, and nothing says so: CI
 * went red on it twice, another test each time (38712393591, 51792833888). So
 * the wait stands here, once, for every page of every context, the ones a test
 * opens itself included. ESLint refuses `@playwright/test`'s own `test` in this
 * folder.
 *
 * What it does not do: a press that loads another page is waited for with
 * `waitForURL`, as seeing the new address or a heading is not enough; a page's
 * own KEYS (`C` on the board) are put in place by effects, later still (runs
 * 34713766519 and 35357881001), so they go through `pressUntil` (./keys.ts);
 * and a clock stopped before a load (`clock.pauseAt`) stops the look as well.
 */
export const test = base.extend<object, object>({
  browser: [
    async ({ browser }, use) => {
      browser.on("context", (context) => context.on("page", waitForReactOn));
      await use(browser);
    },
    { scope: "worker" },
  ],
});

const LOADS = ["goto", "reload", "goBack", "goForward", "waitForURL", "waitForLoadState"] as const;

/** From now on, each of these returns when React has the page. */
export function waitForReactOn(page: Page): void {
  for (const name of LOADS) {
    const load = (page[name] as (...args: unknown[]) => Promise<unknown>).bind(page);
    Object.assign(page, {
      [name]: async (...args: unknown[]): Promise<unknown> => {
        const answer = await load(...args);
        await reactHasIt(page);
        return answer;
      },
    });
  }
}

/** Far more than any page needs: past it, something on the page never becomes React's. */
const PATIENCE = 15_000;

async function reactHasIt(page: Page): Promise<void> {
  // The look has its own end, by the page's clock. This one is for a page whose
  // clock stands still, or that goes on sending itself elsewhere.
  let end: NodeJS.Timeout | undefined;
  const over = new Promise<never>((_, refuse) => {
    end = setTimeout(() => {
      refuse(new Error(`No answer from ${page.url()} in time: is its clock stopped, or does it go on sending itself elsewhere?`));
    }, PATIENCE + 5_000);
  });
  try {
    let left: string[] | null = null;
    while (left === null) {
      const look = page.evaluate(controlsReactHasNot, PATIENCE).catch((e: unknown) => {
        // The page went somewhere else by itself meanwhile: that one is looked at instead.
        if (/context was destroyed|navigat/i.test(String(e))) return null;
        throw e;
      });
      left = await Promise.race([look, over]);
    }
    if (left.length > 0) throw new Error(`React never took these controls on ${page.url()}:\n${left.join("\n")}`);
  } finally {
    clearTimeout(end);
  }
}

/**
 * Runs in the page. A page is taken over part by part, and what is typed into
 * a part React has not reached is put back to what the server drew: so it is
 * every control that is asked, not whether React has started; and `<html>`,
 * for a page the browser draws from nothing, or one without a control. Next's
 * note that the page is about to send itself elsewhere is asked with them: it
 * is never React's, and is gone when the page is. Answers with the first few
 * left when `patience` is over; none, when all is well.
 */
function controlsReactHasNot(patience: number): string[] | Promise<string[]> {
  // Its scripts are off: nobody will take them.
  if (matchMedia("(scripting: none)").matches) return [];
  const until = Date.now() + patience;
  return new Promise((answer) => {
    const look = () => {
      // A page that is not the app's has no React to wait for.
      const ours = document.querySelector('script[src*="/_next/"]') !== null;
      const controls = 'html, button, select, textarea, input:not([type="hidden"]), a[href], #__next-page-redirect';
      const left = [...(ours ? document.querySelectorAll(controls) : [])].filter(
        // What an editor draws in its own text is never React's.
        (control) => !control.closest(".ProseMirror") && !Object.keys(control).some((key) => key.startsWith("__reactProps$")),
      );
      // One that came while another was looked at is asked before it has all arrived.
      const arriving = document.readyState === "loading";
      if ((left.length > 0 || arriving) && Date.now() < until) return void setTimeout(look, 10);
      const said = left.slice(0, 3).map((control) => control.outerHTML.slice(0, 160));
      if (arriving) said.push("(the page itself had not all arrived)");
      // When the page has nothing left to do: its effects run just after React has it.
      requestIdleCallback(() => answer(said), { timeout: 1_000 });
    };
    look();
  });
}
