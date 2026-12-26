import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { SIGNED_OUT } from "@/lib/action-failure";
import { safeNext } from "@/lib/safe-next";

/**
 * WHERE SOMEBODY IS SENT WHOSE SIGN-IN IS OVER (`signedOut`): their cookie is
 * still there, since it outlives the session (`./lasting-cookie.ts`), and no
 * row is behind it. The proxy's half, which names the address, is in
 * `src/proxy.test.ts`; `e2e/portal-invite.spec.ts` drives the two together.
 */

let request = new Headers();

vi.mock("next/headers", () => ({ headers: async () => request }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
  notFound: () => {
    throw new Error("nothing here");
  },
}));
const nobody = { api: { getSession: async () => null } };
vi.mock("./index", () => ({ auth: nobody }));
vi.mock("./platform", () => ({ platformAuth: nobody }));
vi.mock("./portal", () => ({ portalAuth: nobody }));

const { requireMemberSession, requirePlatformAdmin, requirePortalContact } = await import("./session");

/** The address the guard sends them to. */
const sentTo = async (guard: () => Promise<unknown>): Promise<URL> => {
  const refused = await guard().then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(refused?.message).toMatch(/^to \//);
  return new URL(refused!.message.slice("to ".length), "https://app.example.test");
};

beforeEach(() => {
  request = new Headers();
});

describe("a page nobody is signed in to", () => {
  it("goes to its own side's sign-in form, with the page that was asked for", async () => {
    request = new Headers({ "x-flv-asked-for": "/portal/contracts/abc" });
    const portal = await sentTo(requirePortalContact);
    expect(portal.pathname).toBe("/portal/login");
    expect(portal.searchParams.get("next")).toBe("/portal/contracts/abc");

    request = new Headers({ "x-flv-asked-for": "/projects/WEB/backlog?item=WEB-12&view=a%20b" });
    const member = await sentTo(requireMemberSession);
    expect(member.pathname).toBe("/login");
    // Exactly as it was asked for, and the form takes it as it is.
    const next = member.searchParams.get("next");
    expect(next).toBe("/projects/WEB/backlog?item=WEB-12&view=a%20b");
    expect(safeNext(next, "/home")).toBe(next);
  });

  it("a link that is a download is refused, or the form would be saved under the file's name", async () => {
    request = new Headers({
      "x-flv-asked-for": "/invoices/bookkeeping/0198/sie",
      "sec-fetch-dest": "empty",
      "sec-fetch-mode": "navigate",
    });
    await expect(requireMemberSession()).rejects.toThrow("nothing here");
    // Next's router, asking for a page: it is led to the form.
    request.set("sec-fetch-mode", "cors");
    expect((await sentTo(requireMemberSession)).pathname).toBe("/login");
  });

  it("goes to the plain form when the proxy named no page", async () => {
    expect((await sentTo(requireMemberSession)).href).toBe("https://app.example.test/login");
    expect((await sentTo(requirePlatformAdmin)).href).toBe("https://app.example.test/ops/login");
  });

  it("a server action answers and redirects nowhere, whatever was asked for", async () => {
    request = new Headers({ "next-action": "0123abcd", "x-flv-asked-for": "/portal/requests/new" });
    for (const guard of [requireMemberSession, requirePortalContact, requirePlatformAdmin]) {
      await expect(guard()).rejects.toMatchObject({ digest: SIGNED_OUT });
    }
  });
});

describe("a server action whose check found nobody signed in", () => {
  it("answers through `signedOut`, and none sends the page to a sign-in form itself", () => {
    const actions = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((path) => /\.tsx?$/.test(path))
      .map((path) => ({ path, source: readFileSync(join("src", path), "utf8") }))
      .filter(({ source }) => source.startsWith('"use server";'));
    expect(actions.length).toBeGreaterThan(40);
    const leaves = actions.filter(({ source }) => /redirect\(\s*["'`]\/(?:portal\/|ops\/)?login\b/.test(source));
    expect(leaves.map(({ path }) => path)).toEqual([]);
    // Each place that checks a code has the answer to give.
    const checks = actions.flatMap(({ path, source }) =>
      source
        .split('"no_session"')
        .slice(1)
        .map((after) => ({ path, says: /^(?:\)|:)\s*(.*)/.exec(after)?.[1] })),
    );
    expect(checks.length).toBeGreaterThan(9);
    for (const { path, says } of checks) expect(says, path).toBe('return signedOut("/login");');
  });
});
