import { expect, test, type Page } from "./fixtures/test";

import { auditPage, lostWords, offscreenRowActions, tableLines, tableOverflow, type TableOverflow } from "./audit";
import { SLOW } from "./fixtures/keys";
import { driftFor, VOLATILE_STOPS } from "./fixtures/overflow";
import { settle } from "./fixtures/settle";
import { MARKED_WEEK, RUNG_WIDTHS, stops, VIEWPORTS } from "./fixtures/stops";
import { clearHours, plantMarkedWeek, requireSeed } from "./fixtures/tenant";
import { acknowledgeNoticeIfShown, pill, stopIfRunning } from "./fixtures/timer";

/**
 * THE SWEDISH WIDTH WALK — PLAN §0's owed (c), and slice 17's owed (d)
 * before it: "the harness cannot see Swedish or a scrollbar at all".
 *
 * Swedish is this product's FIRST locale and the wider one in almost
 * every string a table shows ("Ingen prioritet", "Uppskattad tid",
 * "Fakturerbart", "Överlappar"), yet every width this harness has ever
 * measured was English. The gap was not theoretical: the task list was 0 px
 * over its box in English and ~30 px over in Swedish at the box its widest
 * step started at, measured by hand with a throwaway probe on 2026-09-18 and
 * recorded in UI.md §10.12 as a settled TRADE — a trade nothing could
 * check, and which therefore could not tell "as designed" from "worse
 * than we thought" on any later change. (Slice 155 ended it: a value
 * edited in place takes no more room in a table than its words.)
 *
 * WHY THIS FILE IS CALLED `zz-`, and it is load-bearing rather than
 * lazy. Switching the language writes `User.locale` on the ONE member
 * every spec shares, through Better Auth so the session cache sees it
 * (`switchLocaleAction` — a direct database write would not be seen).
 * Playwright runs files alphabetically with `workers: 1`, so any spec
 * sorting after this one would read its English copy out of a Swedish
 * page if a restore ever failed. `work.spec.ts` is the one that would.
 * The prefix puts this last; the restore below is belt and braces.
 *
 * WHAT IT MEASURES, and what it deliberately does not. Tables:
 * `tableOverflow`, `offscreenRowActions` and `tableLines`, at 390 px, every
 * rung width and the desktop's. And THE PAGE ITSELF at 390 px, table or not,
 * since 2026-12-26: a row of buttons that fits a phone in English need not fit
 * it in Swedish, and `/time/team`'s ran 16 px off the screen from August to
 * December. A chip or a control that a card cuts off is seen at 390 and 1440
 * (`cutOff`); other words that a card hides are not: the Time and Money tabs'
 * tiles and the budget form are held, in English, by `money.spec.ts`. Words that
 * shorten themselves to nothing are seen on every page, at `LIST_WIDTHS` (`lostWords`).
 * No screenshots, and nothing asserted of the craft audit that comes with
 * the page's probe — those are language-blind (a contrast ratio and a
 * row's height do not read Swedish), and doubling them would buy nothing
 * the eye does not already get from the English shots.
 */

/**
 * THE SWEDISH RATCHET, keyed `<stop>@<width>` exactly as
 * `KNOWN_OVERFLOW` is, and held to the pixel: an UNLISTED key is 0,
 * which is what makes this a ratchet rather than a report.
 *
 * IT LANDED EMPTY AND ASSERTED NOTHING FOR EXACTLY ONE COMMIT, which
 * is over. There was briefly a flag here that skipped every overflow
 * assertion while the map was empty, and a review caught what it
 * would become: once these twelve keys are FIXED and deleted, an
 * empty map would have turned the whole walk green and silent — a
 * kill switch disguised as a milestone. An empty map now means every
 * table fits, and the walk says so by passing at 0.
 *
 * Every number here is CI's own, off run 35443979863, and landing the
 * map empty first was not ceremony — the platforms really do disagree.
 * Local runs of this walk measured `Filer` at 11px and `project-files`
 * at 2px where CI says 14 and 7, and gave the backlog 28, 29 and 30 on
 * three consecutive runs. A map calibrated on Windows would have been
 * wrong on the runner from its first line. The standing rule in
 * `visual.spec.ts` says the same thing in as many words: re-calibrate
 * from a CI log, never from a local visual-only run. The walk still
 * PRINTS every number it finds (`[swedish] …`, the shape that made the
 * exempt stops legible in slice 31), which is what the next
 * re-calibration will read.
 *
 * What belongs here when it is filled: the settled TRADES of UI.md
 * §10.12 — a rung may carry a little scroll at its very edge, since the
 * actions column is pinned and a row's verbs never scroll — labelled as
 * trades. A number that is NOT a trade is a defect and belongs in a fix.
 *
 * TWO CARVE-OUTS COME FROM THE ENGLISH WALK, shared rather than
 * re-invented (`fixtures/overflow.ts`), and this walk needs BOTH more
 * than that one does because it runs LAST — after `time.spec.ts` has
 * written every entry, split and shift it is going to write:
 *   • `VOLATILE_STOPS` is exempt, printed and never asserted. Those five
 *     stops' tables are sized by rows earlier specs leave behind, and
 *     the same `project-money` cell has measured 4, 9, 15, 16 and 21px
 *     across five runs.
 *   • `driftFor` gives every listed number the same proportional 1-4px
 *     of CI-to-CI slack the English ratchet gets. These are TEXT-metric
 *     numbers, the class this repo records as moving 2-8px between
 *     platforms, so zero tolerance would turn an unrelated change red.
 */
const KNOWN_OVERFLOW_SV: Record<string, number> = {
  // THE TASK LIST USED TO BE HERE, twelve keys of 29 and 27 px: its ten Swedish
  // columns did not fit the box they started at (1136px), a trade the pinned
  // actions column made bearable. With the plain words of slice 155 ("Vem kan se
  // den", "Uppskattad tid") it came to 32, and the English ten ran 25 px over too.
  // Then the box round a value edited in place stopped adding 22px to each of six
  // columns (`cellReach`), and every number is gone.

  // THE FOUR DOCUMENTS TABLES USED TO BE HERE at 14/14/14/7 — the
  // numbers this walk was built to find, and the ones that made them
  // worth a slice: they had sat at 6/6/6/4 in English since slice 27,
  // small enough to look like rounding. Swedish more than doubled the
  // three `Filer` tables and that is what showed the cause. FIXED
  // 2026-09-20, the same day they were first measured: the name cell's
  // per-viewport `max-w-28 sm:max-w-64` was a FLOOR in Chromium, so the
  // column could not go below 112px while "Privat för teamet" needed
  // 178. Deleted here and from `KNOWN_OVERFLOW` in the same commit,
  // which is the rule — a ratchet that keeps a fixed number is a
  // licence to regress back to it.
};

/** Asserted from the first run: the pin is language-blind, so it must hold everywhere. */
const SV_WIDTHS = [VIEWPORTS.mobile.width, ...RUNG_WIDTHS] as const;

/**
 * What EVERY page is asked at for words that lost their room, with a table or without: a phone,
 * then the widths between it and a whole window. At 768 the menu has just taken its 224px; the
 * others are half a large screen and a small laptop's. A list has fewer steps than a table's
 * columns, so it needs fewer widths.
 */
const LIST_WIDTHS = [VIEWPORTS.mobile.width, 640, 768, 900, 1024, 1280] as const;

/**
 * Switch the shared member's UI language and WAIT FOR THE SERVER to
 * agree — `<html lang>` is rendered from the resolved locale (ARC-14),
 * so it is the one signal that cannot be the client's local state.
 *
 * The option labels are endonyms in both catalogues ("Svenska",
 * "English"), which is what makes one helper work in both directions.
 */
async function setLanguage(page: Page, name: "Svenska" | "English", lang: "sv" | "en") {
  await page.goto("/account");
  const trigger = page.locator("#locale");
  await expect(trigger).toBeVisible({ timeout: 30_000 * SLOW });
  await trigger.click();
  await page.getByRole("option", { name, exact: true }).click();
  await expect
    .poll(() => page.locator("html").getAttribute("lang"), { timeout: 30_000 * SLOW })
    .toBe(lang);
}

/**
 * Run a page probe, settling and retrying ONCE if the page moved under
 * it. A route that redirects from inside a streamed render destroys the
 * execution context mid-evaluate — the first version of this walk died
 * that way — and settling before every one of the 480 measurements cost
 * more than the whole walk's budget. This pays only where it happens.
 */
async function measure<T>(page: Page, probe: () => T): Promise<T> {
  try {
    return await page.evaluate(probe);
  } catch {
    await settle(page);
    return await page.evaluate(probe);
  }
}

/**
 * NAME ROT, the same guard `KNOWN_OVERFLOW` carries (review). A ratchet
 * entry keyed on a stop that has been renamed, or at a width this walk
 * never visits, is INERT — it asserts nothing and looks like coverage.
 * Empty today, which is the point: the guard has to exist before the
 * numbers do, or the commit that adds them is the one that gets it
 * wrong. Runs in-process, with no browser and no page.
 */
test("every KNOWN_OVERFLOW_SV key is a real stop at a width this walk measures", () => {
  const names = new Set(stops(requireSeed()).map((s) => s.name));
  const keys = Object.keys(KNOWN_OVERFLOW_SV);
  expect(
    keys.filter((k) => !names.has(k.slice(0, k.lastIndexOf("@")))),
    "KNOWN_OVERFLOW_SV keys naming no stop",
  ).toEqual([]);
  expect(
    keys.filter(
      (k) => !SV_WIDTHS.includes(Number(k.slice(k.lastIndexOf("@") + 1)) as (typeof SV_WIDTHS)[number]),
    ),
    "KNOWN_OVERFLOW_SV keys at a width this walk never visits",
  ).toEqual([]);
  // And that an exempt stop is never ALSO ratcheted — two answers to the
  // same question, of which the ratchet's would silently never be asked.
  expect(
    keys.filter((k) => VOLATILE_STOPS.has(k.slice(0, k.lastIndexOf("@")))),
    "KNOWN_OVERFLOW_SV keys on a stop that is exempt anyway",
  ).toEqual([]);
});

test.describe("swedish · widths", () => {
  test.use({ viewport: VIEWPORTS.desktop });

  // The hours of the stop `time-marked-week`: the week this walk measures is its own.
  let markedHours: string[] = [];
  test.beforeAll(async () => {
    markedHours = await plantMarkedWeek(requireSeed(), MARKED_WEEK);
  });
  test.afterAll(async () => {
    if (markedHours.length > 0) await clearHours(requireSeed().tenantId, markedHours);
  });

  test("every member stop fits a phone in Swedish, every table its box, and every row's verbs stay in view", async ({
    page,
  }) => {
    // MEASURED ON BOTH, and they are nothing alike. CI run 35443979863
    // walked this in about half a minute — the whole e2e suite went from
    // 8.9 to 8.4 min with it added, which is inside the run-to-run noise
    // — because that job's Postgres is a container on the runner. The
    // same walk takes 4.3 min locally against Neon, where every query
    // crosses a network. The first local run took 5.1 min and a 300 s
    // budget killed it mid-walk, which then ran the restore against a
    // page Playwright had already closed and turned one timeout into two
    // failures.
    //
    // ONE BUDGET FOR BOTH since slice 158, which asks every stop at six more
    // widths: 2.7 min beside a Postgres on the same machine, too near to the
    // 240 s CI had for a hang guard.
    test.setTimeout(600_000);
    const seed = requireSeed();
    // Signed-out stops have no member whose language could be switched,
    // so they are not this walk's business.
    //
    // NOR IS `expectsFailure`: the error boundary is reached by breaking the
    // page on purpose, and is a sentence and its buttons. Every `drive`
    // in the list is locale-agnostic (a keystroke, a test id): one that names
    // a control in ENGLISH waits here for something that does not exist, and
    // takes the whole walk's budget with it — measured, 600 s.
    // `session` stops are skipped for a THIRD reason, added with the
    // portal (2026-09-21): `setLanguage` below switches the MEMBER's
    // language, and a contact's comes from `Contact.locale`, so walking
    // /portal here would measure an English page and call it Swedish.
    // Stops.ts records what closing that needs.
    const all = stops(seed).filter((s) => !s.anon && !s.expectsFailure && !s.session);

    const describe = (r: TableOverflow) => `"${r.label}" (${r.box}px box): ${r.px}px`;
    const findings: string[] = [];

    // INSIDE the try, not before it: the switch writes `User.locale` and
    // then polls `<html lang>`, so a failure BETWEEN those two leaves the
    // member in Swedish with no restore — the one case the restore
    // exists for (review).
    try {
      await setLanguage(page, "Svenska", "sv");
      for (const stop of all) {
        await page.setViewportSize(VIEWPORTS.desktop);
        await page.goto(stop.path, { waitUntil: "domcontentloaded" });
        // The English walk's own `settle`, shared rather than copied: a
        // route that redirects from inside a streamed render destroys the
        // execution context mid-measurement, which is exactly how this
        // walk failed on its first run. The two walks must also agree on
        // what "settled" means, or their numbers are not comparable.
        await settle(page);
        // A stop that only exists after an interaction reaches it the
        // same way the English walk does — one list, one set of states.
        if (stop.drive) {
          await stop.drive(page);
          await page.mouse.move(0, 0);
        }
        await settle(page);

        // TEN RESIZES ARE NOT FREE, so a stop with no table at all skips
        // them: both table probes read `[data-slot=data-table]` and have
        // nothing to say without one. Asked at BOTH ENDS of the range
        // rather than at the desktop width alone — the first draft asked
        // only at 1440 and would have skipped a surface that renders a
        // table only on a phone (review). Column priority drops COLUMNS
        // and reads the table's own box, so a table is not expected to
        // come and go with width; two cheap probes are what makes that an
        // observation rather than an assumption.
        const hasTable = async () =>
          (await page.locator("[data-slot=data-table]").count()) > 0;
        const tableOnDesktop = await hasTable();
        // On a wide screen first: most of a table's columns are only there.
        const wide = [
          ...(await measure(page, auditPage)).craft.cutOff,
          ...(await measure(page, tableLines)),
          ...(await measure(page, lostWords)),
        ];
        for (const wrong of wide) findings.push(`${stop.name} at ${VIEWPORTS.desktop.width}px: ${wrong}`);
        await page.setViewportSize({ width: SV_WIDTHS[0], height: VIEWPORTS.desktop.height });

        // THE PAGE, before its tables, and on every stop: the English walk
        // asks the same of the same probe, with the same pixel of rounding.
        const { overflow, craft } = await measure(page, auditPage);
        if (overflow.scrollWidth > overflow.clientWidth + 1) {
          findings.push(
            `${stop.name} at ${SV_WIDTHS[0]}px: the page is ${overflow.scrollWidth - overflow.clientWidth}px wider than the screen — ${overflow.offenders.join(", ") || "no element named: text runs past its own box, or an open layer locks the page's scroll"}`,
          );
        }

        // A chip or a control cut off by its box: "Privat för teamet" is the longest chip there is.
        for (const cut of craft.cutOff) findings.push(`${stop.name} at ${SV_WIDTHS[0]}px: ${cut}`);

        const tables = tableOnDesktop || (await hasTable());
        for (const width of LIST_WIDTHS) {
          await page.setViewportSize({ width, height: VIEWPORTS.desktop.height });
          for (const lost of await measure(page, lostWords)) findings.push(`${stop.name} at ${width}px: ${lost}`);
        }

        if (!tables) continue;

        for (const width of SV_WIDTHS) {
          await page.setViewportSize({ width, height: VIEWPORTS.desktop.height });
          const at = `${stop.name} at ${width}px`;

          // THE PIN IS LANGUAGE-BLIND, so this is asserted from the very
          // first run: a row's verbs are `position: sticky` at the box's
          // right edge, and no amount of Swedish can push them out. If
          // this ever fails it is a real defect, not a calibration.
          expect
            .soft(await measure(page, offscreenRowActions), `${at}: row actions outside the box`)
            .toEqual([]);

          for (const wrong of await measure(page, tableLines)) findings.push(`${at}: ${wrong}`);

          const over = await measure(page, tableOverflow);
          const volatile_ = VOLATILE_STOPS.has(stop.name);
          for (const row of over) {
            // EVERY number is printed, listed or not: the map above was
            // calibrated from these lines in a CI log, and the next
            // re-calibration will be too. For an exempt stop's tables,
            // printing is all this walk will ever do.
            console.log(`[swedish]${volatile_ ? " [volatile]" : ""} ${at}: ${describe(row)}`);
            if (volatile_) continue;
            const known = KNOWN_OVERFLOW_SV[`${stop.name}@${width}`] ?? 0;
            const ceiling = known + driftFor(known);
            if (row.px > ceiling) {
              findings.push(
                `${at}: ${describe(row)} of scroll, allowed ${ceiling}px (known ${known}px)`,
              );
            }
          }
        }
      }

      // THE TOP BAR WITH A TIMER RUNNING, as somebody at work has it all day. No stop has one, and for
      // as long as one ran the page was 132px wider than a window of 768px, and up to 1100px its own
      // name and the workspace's were gone (slice 158). Once on a page of the menu, and once behind
      // Settings on the page with the longest name. A retry finds the timer its first try left running.
      await page.setViewportSize(VIEWPORTS.desktop);
      await page.goto("/time");
      await acknowledgeNoticeIfShown(page);
      await stopIfRunning(page);
      await page.goto("/home");
      await settle(page);
      await page.getByTestId("home-queue-row-start").first().click();
      await expect(pill(page)).toBeVisible({ timeout: 30_000 * SLOW });
      for (const path of ["/home", "/settings/updates"]) {
        await page.setViewportSize(VIEWPORTS.desktop);
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect(pill(page)).toBeVisible({ timeout: 30_000 * SLOW });
        await settle(page);
        for (const width of [...LIST_WIDTHS, VIEWPORTS.desktop.width]) {
          await page.setViewportSize({ width, height: VIEWPORTS.desktop.height });
          for (const lost of await measure(page, lostWords)) findings.push(`${path} at ${width}px while a timer runs: ${lost}`);
        }
      }
    } finally {
      // Belt and braces — this file sorts last and the throwaway tenant
      // is torn down after every run, so nothing downstream can actually
      // read a Swedish page. It runs anyway: the next person to add a
      // spec should not have to know why the name starts with `zz`.
      // Guarded AND swallowed. A timeout closes the page before this
      // runs — that is how the 300 s budget announced itself — and on a
      // page that is broken but still open the restore's own failure
      // would REPLACE the real one in the report, after spending up to
      // three minutes of budget on it. The tenant is torn down at the
      // end of every run and this file sorts last, so a missed restore
      // costs nothing; a lost diagnostic costs the next session.
      if (!page.isClosed()) {
        try {
          await page.setViewportSize(VIEWPORTS.desktop);
          await stopIfRunning(page);
          await setLanguage(page, "English", "en");
        } catch {
          /* the real failure is the one worth reporting */
        }
      }
    }

    expect(findings, "a page or a table runs over in Swedish, beyond its ratchet").toEqual([]);
  });
});
