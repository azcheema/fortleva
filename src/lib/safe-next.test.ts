import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { safeNext } from "./safe-next";

/**
 * The redirect target every sign-in form takes from its query string.
 * Each case below is a way somebody has actually escaped one of these in
 * the wild, so the list is the point of the file.
 */
describe("safeNext", () => {
  it("passes the ordinary case — a path the proxy wrote itself", () => {
    expect(safeNext("/projects/ACME/board", "/home")).toBe("/projects/ACME/board");
    expect(safeNext("/portal", "/portal", "/portal")).toBe("/portal");
    expect(safeNext("/portal/requests/new", "/portal", "/portal")).toBe("/portal/requests/new");
    expect(safeNext("/home?tab=week", "/home")).toBe("/home?tab=week");
  });

  it("falls back when there is nothing to go on", () => {
    expect(safeNext(null, "/home")).toBe("/home");
    expect(safeNext(undefined, "/home")).toBe("/home");
    expect(safeNext("", "/home")).toBe("/home");
  });

  it("refuses another origin, in every shape that reaches one", () => {
    expect(safeNext("https://evil.example/x", "/home")).toBe("/home");
    expect(safeNext("//evil.example/x", "/home")).toBe("/home");
    // A browser normalises a backslash to a slash, so this IS
    // protocol-relative even though it does not look it.
    expect(safeNext("/\\evil.example", "/home")).toBe("/home");
    expect(safeNext("\\\\evil.example", "/home")).toBe("/home");
    expect(safeNext("javascript:alert(1)", "/home")).toBe("/home");
    expect(safeNext("data:text/html,x", "/home")).toBe("/home");
    // Not absolute: resolved against the CURRENT path, which is not a
    // target anybody meant to offer.
    expect(safeNext("evil.example", "/home")).toBe("/home");
  });

  it("refuses a value carrying control characters or whitespace", () => {
    expect(safeNext("/home\n/x", "/home")).toBe("/home");
    expect(safeNext("\t/home", "/home")).toBe("/home");
    expect(safeNext(" //evil.example", "/home")).toBe("/home");
    expect(safeNext("/home\u0000", "/home")).toBe("/home");
  });

  it("refuses a `..` segment, which is what makes the prefix a real guard", () => {
    // The case that matters: it passes a naive startsWith("/portal") and
    // the browser then resolves it to /home, out of the plane entirely.
    expect(safeNext("/portal/../home", "/portal", "/portal")).toBe("/portal");
    expect(safeNext("/portal/a/../../home", "/portal", "/portal")).toBe("/portal");
    expect(safeNext("/..", "/home")).toBe("/home");
    // ...while a dotted path that is NOT a traversal still works.
    expect(safeNext("/files/report..v2", "/home")).toBe("/files/report..v2");
    expect(safeNext("/portal/..foo", "/portal", "/portal")).toBe("/portal/..foo");
  });

  it("reads an address as a browser does: a dot is a step, and `%2e` is a dot", () => {
    // Next keeps the PATH of where it goes, and sends the browser to that alone
    // when it cannot fetch the page: `//evil.example/x`, another origin.
    for (const smuggled of [
      "/.//evil.example/x",
      "/././/evil.example",
      "/%2e//evil.example/x",
      "/%2E%2E//evil.example/x",
      "/portal/%2e%2e//evil.example/x",
      "/portal/.%2e//evil.example/x",
    ]) {
      expect(safeNext(smuggled, "/home"), smuggled).toBe("/home");
      expect(safeNext(smuggled, "/portal", "/portal"), smuggled).toBe("/portal");
    }
    expect(safeNext("/portal/%2e%2e/home", "/portal", "/portal")).toBe("/portal");
    // Nothing is rewritten on the way through, and nothing ordinary is refused.
    for (const plain of [
      "/projects/WEB/backlog?item=WEB-12",
      "/files/./x",
      "/search?q=a//b&at=%2e%2e#top",
      "/clients/%C3%A5",
      "/clients/å",
      "/files/100%",
    ]) {
      expect(safeNext(plain, "/home"), plain).toBe(plain);
    }
  });

  it("anchors the prefix on a segment boundary", () => {
    expect(safeNext("/portalfoo", "/portal", "/portal")).toBe("/portal");
    expect(safeNext("/portal-admin", "/portal", "/portal")).toBe("/portal");
    expect(safeNext("/home", "/portal", "/portal")).toBe("/portal");
    // A query or fragment must not smuggle the path check either.
    expect(safeNext("/home?next=/portal", "/portal", "/portal")).toBe("/portal");
    expect(safeNext("/portal?x=1", "/portal", "/portal")).toBe("/portal?x=1");
    expect(safeNext("/portal#top", "/portal", "/portal")).toBe("/portal#top");
  });

  it("does not confine when no prefix is asked for", () => {
    expect(safeNext("/anything/at/all", "/home")).toBe("/anything/at/all");
  });

  it("brings nobody to a file, but to the page its link stands on", () => {
    expect(safeNext("/time/export?kind=statement&month=2026-12", "/home")).toBe("/time");
    expect(safeNext("/contracts/0198-ab/preview", "/home")).toBe("/contracts/0198-ab");
    expect(safeNext("/invoices/bookkeeping/0198-ab/sie", "/home")).toBe("/invoices/bookkeeping");
    // A project has two such links, each on a tab of its own; both keep the dates.
    expect(safeNext("/projects/WEB/time/export?from=2026-12-01&to=2026-12-31", "/home")).toBe(
      "/projects/WEB/time?from=2026-12-01&to=2026-12-31",
    );
    expect(safeNext("/projects/WEB/time/export?kind=rollup&from=2026-12-01&to=2026-12-31&cost=1", "/home")).toBe(
      "/projects/WEB/money?kind=rollup&from=2026-12-01&to=2026-12-31&cost=1",
    );
    // However it is spelt: to Next or to Vercel, each of these is the file.
    for (const spelt of ["/time/export/?kind=entries", "/time//export", "/time/%65xport", "/time/./export", "/%74ime%2Fexport//", "/Time/Export"]) {
      expect(safeNext(spelt, "/home"), spelt).toBe("/time");
    }
    for (const spelt of ["/contracts/0198-ab/preview/", "/Contracts/0198-ab/Preview"]) {
      expect(safeNext(spelt, "/home"), spelt).toBe("/contracts/0198-ab");
    }
    for (const spelt of ["/projects/%57EB/time/export/?from=2026-12-01", "/Projects/WEB/Time/%45xport?from=2026-12-01"]) {
      expect(safeNext(spelt, "/home"), spelt).toBe("/projects/WEB/time?from=2026-12-01");
    }
    expect(safeNext("/Invoices/Bookkeeping/0198-ab/SIE", "/home")).toBe("/invoices/bookkeeping");
    // The pages themselves are places to go.
    for (const page of ["/time", "/time/statement?month=2026-12", "/projects/WEB/money", "/invoices/bookkeeping?before=12"]) {
      expect(safeNext(page, "/home")).toBe(page);
    }
  });

  it("knows every route outside /api that hands over a file, and a page for each", () => {
    /** Neither has a file to give: the worker script, and the two that send the browser on to a page. */
    const NO_FILE = ["/sw.js", "/settings/invoicing/fortnox/callback", "/settings/invoicing/fortnox/fake-consent"];
    const addresses = (file: string) =>
      readdirSync("src/app", { recursive: true, encoding: "utf8" })
        .map((path) => `/${path.replaceAll("\\", "/")}`)
        .filter((path) => path.endsWith(`/${file}`) && !path.startsWith("/api/"))
        .map((path) => path.slice(0, -file.length - 1).replace(/\/\([^)]+\)/g, ""));
    const pages = addresses("page.tsx").map((page) => new RegExp(`^${page.replace(/\[[^\]]+\]/g, "[^/]+")}$`));
    const files = addresses("route.ts").filter((address) => !NO_FILE.includes(address));
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      const address = file.replace(/\[([^\]]+)\]/g, "some-$1");
      const page = safeNext(address, "/home");
      expect(page, address).not.toBe(address);
      expect(page, address).not.toBe("/home");
      expect(pages.some((known) => known.test(page)), `${address} → ${page}`).toBe(true);
    }
  });
});
