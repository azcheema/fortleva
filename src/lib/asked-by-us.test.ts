import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { askedByUs, nextByItself } from "./asked-by-us";

const SRC = resolve(__dirname, "..");

/** The files of `src` that `wanted` picks by their path from there, each with its source. */
const read = (wanted: (path: string) => boolean) =>
  (readdirSync(SRC, { recursive: true, encoding: "utf8" }) as string[])
    .map((f) => relative(SRC, join(SRC, f)).split(sep).join("/"))
    .filter(wanted)
    .map((f) => [f, readFileSync(join(SRC, f), "utf8")] as const);

/** Every page and route handler. */
const drawn = read((f) => /^app\/(.*\/)?(page\.tsx|route\.ts)$/.test(f));

describe("askedByUs — whose page asked for this", () => {
  const says = (site?: string) => askedByUs(new Headers(site === undefined ? {} : { "sec-fetch-site": site }));

  it("our own page, an address typed, and a browser that does not say", () => {
    expect([says("same-origin"), says("none"), says()]).toEqual([true, true, true]);
  });

  it("nobody else: another site, a website on our own registered domain, and whatever comes later", () => {
    for (const site of ["cross-site", "same-site", "", "Same-Origin", "same-origin, none", "something-new"]) {
      expect([site, says(site)]).toEqual([site, false]);
    }
  });
});

describe("nextByItself — an address somebody else may have written, for a page of ours that goes there by itself", () => {
  const next = (to: string | null) => nextByItself(to, "/inbox");

  it("loses the ask, however it is spelt, and keeps the rest", () => {
    const written = [
      "/settings/rates?cost=1",
      "/settings/rates?%63ost=1",
      "/settings/rates?cost=1&cost=1#rates",
      "/projects/WEB/money?from=2026-12-01&cost=1&to=2026-12-31",
    ];
    expect(written.map(next)).toEqual([
      "/settings/rates",
      "/settings/rates",
      "/settings/rates#rates",
      "/projects/WEB/money?from=2026-12-01&to=2026-12-31",
    ]);
  });

  it("is left letter for letter as it was when there is none", () => {
    for (const href of ["/home", "/projects/ACME/backlog?item=ACME-12", "/search?q=what%20does%20it%20cost#x"]) {
      expect(next(href)).toBe(href);
    }
  });

  it("is a page's, spelt as ours are, or none at all", () => {
    expect(["/time/export?kind=entries", "/time/export/?kind=entries", "/time//export"].map(next)).toEqual(["/time", "/time", "/time"]);
    expect(next("/Projects/WEB/Time/Export?kind=rollup&cost=1")).toBe("/projects/WEB/money?kind=rollup");
    const unheardOf = ["/time/export.rsc", "/time/export;x", "/time/export%252f", "/_next/data/x/time/export.json", "/settings/rates/?cost=1", "/"];
    // Capitals anywhere but in a project's key: nothing to `next start`, and our page to Vercel.
    unheardOf.push("/Settings/rates?cost=1", "/projects/WEB/Money", "/Projects/WEB/money", "/clients/0198-AB");
    for (const to of [...unheardOf, "https://evil.example/", "//evil.example", "", null]) expect([to, next(to)]).toEqual([to, "/inbox"]);
  });
});

describe("nextByItself — an address nobody would write", () => {
  it("is not taken apart: a megabyte of asks kept a computer busy for over a minute", () => {
    const asks = (n: number) => `/settings/rates?${"cost&".repeat(n)}`;
    expect(nextByItself(asks(390), "/inbox")).toBe("/settings/rates");
    expect(nextByItself(asks(400), "/inbox")).toBe("/inbox");
  });
});

/**
 * A GET IS ASKED FOR BY ANY PAGE THE MEMBER HAS OPEN, with their cookie, when
 * that page stands on our own registered domain. So one that writes in their
 * name asks whose page it was. A TRIPWIRE, NOT A PROOF: it knows the two kinds
 * there are by how they are written, a cost shown on `?cost=1` and a file.
 * `e2e/asked-by-us.spec.ts` asks a real browser.
 */
describe("a GET that writes in the member's name asks whose page it was", () => {
  it("what an hour costs, on every page that shows it because the address says so", () => {
    const shows = drawn.filter(([f, src]) => f.endsWith("page.tsx") && /revealCost|\bcost === "1"/.test(src));
    expect(shows.map(([f]) => f).sort()).toEqual([
      "app/(tenant)/(authed)/projects/[key]/money/page.tsx",
      "app/(tenant)/(authed)/settings/rates/page.tsx",
    ]);
    // Turned away, and out of the address, on the first line that reads the ask: before anything is shown for it.
    const TURNED_AWAY = /^if \(sp\.cost === "1" && !askedByUs\(await headers\(\)\)\) redirect\(\S.*\);$/;
    for (const [f, src] of shows) {
      const first = src.split("\n").find((line) => /\bcost === "1"/.test(line))?.trim();
      expect([f, first]).toEqual([f, expect.stringMatching(TURNED_AWAY)]);
    }
  });

  it("and the one page that goes on by itself to where an address tells it to goes to a page, without the ask", () => {
    const told = (by: RegExp) =>
      read((f) => /\.tsx?$/.test(f) && !/\.(test|dbtest)\.|^generated\/|^lib\/(safe-next|asked-by-us)\.ts$/.test(f))
        .filter(([, src]) => by.test(src))
        .map(([f]) => f)
        .sort();
    expect(told(/\bnextByItself\(/)).toEqual(["app/(tenant)/(authed)/inbox/open/[id]/actions.ts"]);
    // A new one here: does somebody type or press something on it first, as on every other? If not, `nextByItself`.
    expect(told(/\bsafeNext\(/)).toEqual([
      "app/(portal)/portal/login/login-form.tsx",
      "app/(tenant)/(authed)/files/actions.ts",
      "app/(tenant)/confirm-email/[token]/page.tsx",
      "app/(tenant)/login/login-form.tsx",
      "app/(tenant)/signup/page.tsx",
      "auth/member-recovery.ts",
      "authz/redirects.ts",
    ]);
  });

  it("every file the signed-in app hands out, before anything is read", () => {
    // Fortnox's own page sends the member to the first of these, with a `state` of ours that is spent
    // by it; the second stands in for that page in the tests, and only there.
    const NOT_OURS_TO_START = new Set([
      "app/(tenant)/(authed)/settings/invoicing/fortnox/callback/route.ts",
      "app/(tenant)/(authed)/settings/invoicing/fortnox/fake-consent/route.ts",
    ]);
    const files = drawn.filter(([f]) => f.startsWith("app/(tenant)/(authed)/") && f.endsWith("route.ts") && !NOT_OURS_TO_START.has(f));
    expect(files.length).toBeGreaterThanOrEqual(4);
    const FIRST =
      /export async function GET\([^\n]*\): Promise<Response> \{\r?\n\s*const refused = crossSiteRefusal\(request\);\r?\n\s*if \(refused\) return refused;/;
    expect(files.filter(([, src]) => !FIRST.test(src)).map(([f]) => f)).toEqual([]);
  });
});
