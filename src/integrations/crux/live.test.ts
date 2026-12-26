import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WHAT GOOGLE'S REFUSALS MEAN (slice 146). A key it does not accept is answered
 * with the same 400 as a bad website address, and was read as one: every site
 * said its address was wrong, for a week at a time, and nobody that the key was.
 * The answers below are Google's own, asked with a made-up key on 2026-12-26.
 */
const { cruxApiKey } = vi.hoisted(() => ({ cruxApiKey: vi.fn<() => string | null>() }));
vi.mock("@/config", async (real) => ({ ...(await real<typeof import("@/config")>()), cruxApiKey }));

const { liveCrux } = await import("./live");

const KEY = "the-key-of-this-test";
const asked = () => liveCrux.history("https://www.example.test", "PHONE", Date.now() + 60_000);
const refusal = (status: number, error: object) => new Response(JSON.stringify({ error: { code: status, ...error } }, null, 2), { status });
const google = vi.fn<(url: URL | string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  cruxApiKey.mockReturnValue(KEY);
  vi.stubGlobal("fetch", google);
});
afterEach(() => {
  vi.unstubAllGlobals();
  google.mockReset();
});

describe("a refusal", () => {
  it.each(["API_KEY_INVALID", "API_KEY_EXPIRED"])("400 with the reason %s is the key's", async (reason) => {
    google.mockResolvedValue(
      refusal(400, {
        message: "API key not valid. Please pass a valid API key.",
        status: "INVALID_ARGUMENT",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com", metadata: { service: "chromeuxreport.googleapis.com" } }],
      }),
    );
    await expect(asked()).rejects.toMatchObject({ kind: "key", status: 400 });
  });

  it("any other 400 is the website address's, also one whose answer cannot be read", async () => {
    google.mockResolvedValue(refusal(400, { message: "Request contains an invalid argument.", status: "INVALID_ARGUMENT" }));
    await expect(asked()).rejects.toMatchObject({ kind: "refused", status: 400 });
    google.mockResolvedValue(
      new Response(
        new ReadableStream({
          start: (c) => c.error(new Error("the line dropped")),
        }),
        { status: 400 },
      ),
    );
    await expect(asked()).rejects.toMatchObject({ kind: "refused", status: 400 });
  });

  it.each([
    [403, "key"],
    [429, "rate"],
    [500, "unknown"],
    [503, "unknown"],
    [418, "shape"],
  ])("%i is `%s`", async (status, kind) => {
    google.mockResolvedValue(refusal(status, { status: "PERMISSION_DENIED" }));
    await expect(asked()).rejects.toMatchObject({ kind, status });
  });

  it("404 is no refusal: Google has no data for the site", async () => {
    google.mockResolvedValue(refusal(404, { message: "chrome ux report data not found", status: "NOT_FOUND" }));
    expect(await asked()).toBeNull();
  });
});

describe("the key", () => {
  it("missing, is the key's trouble, and nothing is asked", async () => {
    cruxApiKey.mockReturnValue(null);
    await expect(asked()).rejects.toMatchObject({ kind: "key", status: null });
    expect(google).not.toHaveBeenCalled();
  });

  it("goes in a header, never in the address or in what is thrown", async () => {
    google.mockResolvedValue(refusal(400, { details: [{ reason: "API_KEY_INVALID" }] }));
    const thrown = await asked().then(
      () => null,
      (e: unknown) => e as Error,
    );
    const [url, init] = google.mock.calls[0]!;
    expect(new Headers(init.headers).get("X-Goog-Api-Key")).toBe(KEY);
    expect(String(url)).not.toContain(KEY);
    expect(`${thrown?.message} ${JSON.stringify(thrown)}`).not.toContain(KEY);
  });
});
