import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WHAT THE TIMERS GET FOR AN ANSWER (slice 146). The hosting's list of runs goes
 * by the STATUS alone, so a run a part of which failed answers 500, with the
 * part's name and why; and nothing runs for a caller without the secret. The
 * jobs are stand-ins: a test must never start the real ones, which mail and
 * delete in every workspace.
 */
const { runHourly, runClientNews, drainOutboxKick, runPushes } = vi.hoisted(() => ({
  runHourly: vi.fn(),
  runClientNews: vi.fn(),
  drainOutboxKick: vi.fn(),
  runPushes: vi.fn(),
}));
vi.mock("@/jobs/hourly-run", () => ({ runHourly }));
vi.mock("@/jobs/client-news", () => ({ runClientNews }));
vi.mock("@/jobs/outbox-kick", () => ({ drainOutboxKick }));
vi.mock("@/jobs/push-sweep", async (real) => ({ ...(await real<typeof import("@/jobs/push-sweep")>()), runPushes }));
// What the real one's file imports must not reach a database from here.
vi.mock("@/db/client", () => ({
  runtimeClient: {},
  getPlatformClient: () => {
    throw new Error("a unit test reached the database");
  },
}));
vi.mock("@/config", () => ({ isProduction: true }));

const outbox = await import("./outbox/route");
const run = await import("./run/route");

const SECRET = "a-secret-of-this-test";
const asked = (secret: string | null) => new Request("https://os.example.test/api/jobs", { headers: secret === null ? {} : { authorization: `Bearer ${secret}` } });
const answered = async (answer: Promise<Response>) => {
  const r = await answer;
  return { status: r.status, says: (await r.json()) as unknown };
};

const news = { tenants: 1, enqueued: 1, failed: 0 };
const drained = { sent: 2, skipped: 0, suppressed: 0, failed: 0, dead: 0, held: 0, released: 0, broke: null as string | null };
const pushed = { sent: 1, failed: 0, workspacesFailed: 0, refusedBy: [] as string[] };

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  runClientNews.mockResolvedValue(news);
  drainOutboxKick.mockResolvedValue(drained);
  runPushes.mockResolvedValue(pushed);
  runHourly.mockResolvedValue({ results: { outbox: drained }, failures: [], notices: [] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const fn of [runHourly, runClientNews, drainOutboxKick, runPushes]) fn.mockReset();
});

describe("every five minutes: /api/jobs/outbox", () => {
  it("200 with what was done", async () => {
    expect(await answered(outbox.GET(asked(SECRET)))).toEqual({ status: 200, says: { clientNews: news, outbox: drained, pushes: pushed, failures: [] } });
  });

  it("makes the clients' mail of the day before the mail goes, and sends the rest when a workspace's could not be made", async () => {
    runClientNews.mockResolvedValue({ ...news, failed: 1 });
    expect(await answered(outbox.GET(asked(SECRET)))).toMatchObject({ status: 500, says: { outbox: drained, failures: [{ job: "clientNews", why: "1 failed" }] } });
    const at = (fn: typeof runClientNews) => fn.mock.invocationCallOrder[0]!;
    expect(at(runClientNews)).toBeLessThan(at(drainOutboxKick));
  });

  it("500 when the drain broke, and the pushes went all the same", async () => {
    drainOutboxKick.mockResolvedValue({ ...drained, broke: "Error (P1001)" });
    expect(await answered(outbox.GET(asked(SECRET)))).toMatchObject({ status: 500, says: { failures: [{ job: "outbox", why: "Error (P1001)" }] } });
    expect(runPushes).toHaveBeenCalledTimes(1);
  });

  it("500 when a workspace's pushes broke or our own signature was refused, not when a phone's service refused one", async () => {
    runPushes.mockResolvedValue({ ...pushed, failed: 3 });
    expect((await answered(outbox.GET(asked(SECRET)))).status).toBe(200);
    runPushes.mockResolvedValue({ ...pushed, workspacesFailed: 1 });
    expect(await answered(outbox.GET(asked(SECRET)))).toMatchObject({ status: 500, says: { failures: [{ job: "pushes", why: "1 failed" }] } });
    runPushes.mockResolvedValue({ ...pushed, failed: 2, refusedBy: ["web.push.apple.com"] });
    expect(await answered(outbox.GET(asked(SECRET)))).toMatchObject({
      status: 500,
      says: { failures: [{ job: "pushes", why: "our signature is refused by web.push.apple.com" }] },
    });
  });

  it("is over before the hosting would end it, however long a part of it hangs", async () => {
    vi.useFakeTimers();
    try {
      for (const fn of [runClientNews, drainOutboxKick, runPushes]) fn.mockReturnValue(new Promise(() => undefined));
      const answer = answered(outbox.GET(asked(SECRET)));
      await vi.advanceTimersByTimeAsync((outbox.maxDuration - 30) * 1_000);
      expect(await answer).toMatchObject({ status: 500, says: { clientNews: { failed: "unfinished" }, outbox: { failed: "unfinished" }, pushes: { failed: "unfinished" } } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("every hour: /api/jobs/run", () => {
  it("200 when all of it was done, 500 when a part was not", async () => {
    expect(await answered(run.GET(asked(SECRET)))).toEqual({ status: 200, says: { outbox: drained, failures: [], notices: [] } });
    // A storage that is full can stay so for months: a run that did its work is no broken one.
    const notices = [{ job: "storageFull", why: "no room" }];
    runHourly.mockResolvedValue({ results: {}, failures: [], notices });
    expect(await answered(run.GET(asked(SECRET)))).toEqual({ status: 200, says: { failures: [], notices } });
    const failures = [{ job: "digests", why: "2 failed" }];
    runHourly.mockResolvedValue({ results: { digests: { failed: 2 } }, failures, notices: [] });
    expect(await answered(run.GET(asked(SECRET)))).toEqual({ status: 500, says: { digests: { failed: 2 }, failures, notices: [] } });
  });
});

describe("a caller without the secret", () => {
  it("starts nothing and is told nothing", async () => {
    for (const secret of [null, "", "another"]) {
      expect((await outbox.GET(asked(secret))).status).toBe(404);
      expect((await run.GET(asked(secret))).status).toBe(404);
      expect((await run.POST(asked(secret))).status).toBe(404);
    }
    // Nor with one, where the deployment has none.
    vi.stubEnv("CRON_SECRET", "");
    expect((await run.GET(asked(""))).status).toBe(404);
    for (const fn of [runHourly, runClientNews, drainOutboxKick, runPushes]) expect(fn).not.toHaveBeenCalled();
  });
});
