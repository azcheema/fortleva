import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the service outside gets to read (slice 146). It goes by the STATUS: an
 * answer that said "not well" with a 200 would never wake anybody. When Fortleva
 * is well is `src/lib/health.test.ts`' and `src/db/health.dbtest.ts`'.
 */
const { readVitals } = vi.hoisted(() => ({ readVitals: vi.fn() }));
vi.mock("@/db", () => ({ readVitals }));
vi.mock("@/config", () => ({ runsOnTimers: true }));

/** Asked of a server that has just started: the answer is kept there for some seconds. */
async function ask() {
  vi.resetModules();
  const { GET } = await import("./route");
  const answer = await GET();
  return { status: answer.status, kept: answer.headers.get("cache-control"), says: (await answer.json()) as unknown };
}

describe("GET /api/health", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
  afterEach(() => void vi.restoreAllMocks());

  it("answers 200 when all is well, and nothing on the way keeps the answer", async () => {
    readVitals.mockResolvedValue({ lastRunAt: new Date(), mailStuck: false });
    expect(await ask()).toEqual({ status: 200, kept: "no-store", says: { ok: true, failing: null } });
  });

  it("answers 503 when it is not, with one word for what", async () => {
    readVitals.mockResolvedValue({ lastRunAt: new Date(), mailStuck: true });
    expect(await ask()).toEqual({ status: 503, kept: "no-store", says: { ok: false, failing: "mail" } });
    readVitals.mockResolvedValue({ lastRunAt: null, mailStuck: false });
    expect(await ask()).toMatchObject({ status: 503, says: { ok: false, failing: "jobs" } });
    readVitals.mockRejectedValue(new Error("password authentication failed for user x"));
    expect(await ask()).toEqual({ status: 503, kept: "no-store", says: { ok: false, failing: "database" } });
  });
});
