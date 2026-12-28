import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { AUTH_BODY_MAX, withSmallBody } from "./small-body";

const ADDRESS = "http://localhost:3000/api/auth/sign-in/email";

/** A door, and what came through it. */
function door() {
  const through: Request[] = [];
  const open = withSmallBody(async (request) => {
    through.push(request);
    return new Response("in");
  });
  return { open, through };
}

/** A body sent in pieces, with no length declared. */
const inPieces = (pieces: readonly string[]): Request =>
  new Request(ADDRESS, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit);

describe("a sign-in's door", () => {
  it("hands on what people send, as they sent it", async () => {
    const { open, through } = door();
    const body = JSON.stringify({ email: "åsa@example.se", password: "smörgås", callbackURL: "/projects/ACME" });
    const headers = { "content-type": "application/json", cookie: "a=b", origin: "http://localhost:3000", "x-forwarded-for": "192.0.2.1" };
    expect((await open(new Request(ADDRESS, { method: "POST", headers, body }))).status).toBe(200);
    expect(through).toHaveLength(1);
    const got = through[0]!;
    expect([got.url, got.method]).toEqual([ADDRESS, "POST"]);
    for (const [name, value] of Object.entries(headers)) expect(got.headers.get(name)).toBe(value);
    expect(await got.text()).toBe(body);
  });

  it("does not open for a body that is too big, whatever it says of its length", async () => {
    const { open, through } = door();
    expect(AUTH_BODY_MAX).toBe(8192);
    const big = JSON.stringify({ callbackURL: "a".repeat(AUTH_BODY_MAX) });
    expect((await open(new Request(ADDRESS, { method: "POST", body: big }))).status).toBe(413);
    // Said to be small, and said to be big: neither is believed for more than it is worth.
    const saying = (length: string, body: string) =>
      open(new Request(ADDRESS, { method: "POST", headers: { "content-length": length }, body }));
    expect((await saying("2", big)).status).toBe(413);
    expect((await saying(String(AUTH_BODY_MAX + 1), "{}")).status).toBe(413);
    expect((await open(inPieces([big.slice(0, 5000), big.slice(5000)]))).status).toBe(413);
    expect(through).toHaveLength(0);
    // Counted in bytes, and the last one still fits.
    expect((await open(inPieces(["å".repeat(AUTH_BODY_MAX / 2)]))).status).toBe(200);
    expect((await open(inPieces(["å".repeat(AUTH_BODY_MAX / 2), "a"]))).status).toBe(413);
    expect(through).toHaveLength(1);
  });

  it("leaves a request without a body without one, and gives an empty one no type of its own", async () => {
    const { open, through } = door();
    const bare = new Request(ADDRESS, { method: "POST" });
    await open(bare);
    expect(through[0]).toBe(bare);
    const empty = inPieces([]);
    empty.headers.delete("content-type");
    await open(empty);
    expect(through[1]!.headers.get("content-type")).toBeNull();
    // What the library looks at when no type is named: whether anything comes at all.
    expect((await through[1]!.body!.getReader().read()).done).toBe(true);
  });

  // The routes build the sign-ins themselves and so reach the database: their
  // source is read, as `response-floor.test.ts` does.
  it.each(["auth", "portal-auth", "platform-auth"])("stands before every POST of /api/%s", (plane) => {
    const route = readFileSync(`src/app/api/${plane}/[...all]/route.ts`, "utf8");
    expect(route.match(/handlers\.POST/g)).toHaveLength(1);
    // Outermost, whatever else a door does (`response-floor.test.ts`).
    expect(route).toMatch(/export const POST = withSmallBody\(/);
    expect(route.match(/export\s+(?:const|let|var|async\s+function|function)\s+(?:POST|PUT|PATCH|DELETE)\b/g)).toHaveLength(1);
    expect(route).not.toMatch(/export\s+const\s*\{/);
  });
});
