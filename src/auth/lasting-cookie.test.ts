import { describe, expect, it } from "vitest";

import { COOKIE_KEPT_SECONDS, keepCookie } from "./lasting-cookie";

const NAME = "__Host-flv.member";

/** What the browser is sent, once the ages have been gone over. */
function kept(...entries: string[]): string[] {
  const headers = new Headers({ "x-other": "stays" });
  for (const entry of entries) headers.append("set-cookie", entry);
  keepCookie(headers, NAME);
  expect(headers.get("x-other")).toBe("stays");
  return headers.getSetCookie();
}

describe("the session cookie is written to last", () => {
  it("only its age changes, and only on the session's own cookie", () => {
    expect(
      kept(
        "__Host-flv.member.two_factor=abc; Max-Age=600; Path=/; HttpOnly",
        `${NAME}=a%2Fb%3D.c; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax`,
        "other=1; Max-Age=60",
      ),
    ).toEqual([
      "__Host-flv.member.two_factor=abc; Max-Age=600; Path=/; HttpOnly",
      `${NAME}=a%2Fb%3D.c; Max-Age=${COOKIE_KEPT_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Lax`,
      "other=1; Max-Age=60",
    ]);
  });

  it("wherever the age stands in the entry", () => {
    expect(kept(`${NAME}=v; Path=/; max-age=172800`)).toEqual([`${NAME}=v; Path=/; Max-Age=${COOKIE_KEPT_SECONDS}`]);
  });

  it("one that ends the cookie still ends it, and one with no age is dropped when the browser closes", () => {
    const entries = [`${NAME}=; Max-Age=0; Path=/`, `${NAME}=v; Path=/; HttpOnly`];
    expect(kept(...entries)).toEqual(entries);
  });

  it("400 days, the most a browser agrees to, and the most the library will write", () => {
    expect(COOKIE_KEPT_SECONDS).toBe(34_560_000);
  });
});
