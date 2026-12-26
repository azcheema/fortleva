import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { failedOf, job, runJobs as run, type Job } from "./run-jobs";

/**
 * One run of the timers' jobs (slice 146): each caught alone and waited for only
 * so long, and what failed said by name, never by an error's message, which can
 * carry a query's values.
 */

const MINUTE = 60_000;
const runJobs = (jobs: readonly Job[]) => run(jobs, { jobMs: 5 * MINUTE, runMs: 12.5 * MINUTE });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => log.mockRestore());

const said = () => log.mock.calls.flat().join("\n");

describe("runJobs", () => {
  it("goes on after a job that threw, in the list's order", async () => {
    const ran: string[] = [];
    const run = await runJobs([
      job("one", async () => (ran.push("one"), { done: 1 })),
      job("two", async () => {
        ran.push("two");
        throw Object.assign(new Error("where: { email: 'anna@kund.se' }"), { name: "PrismaClientKnownRequestError", code: "P2024" });
      }),
      job("three", async () => (ran.push("three"), { done: 3 })),
    ]);
    expect(ran).toEqual(["one", "two", "three"]);
    expect(run.results).toEqual({ one: { done: 1 }, two: { failed: "discovery" }, three: { done: 3 } });
    expect(run.failures).toEqual([{ job: "two", why: "PrismaClientKnownRequestError (P2024)" }]);
    // Named in the log, in one line and without the message.
    expect(said()).toBe("jobs: two: PrismaClientKnownRequestError (P2024)");
  });

  it("a job that throws before its first await is caught too", async () => {
    const run = await runJobs([
      job("sync", () => {
        throw new TypeError("no");
      }),
      job("after", async () => ({ done: 1 })),
    ]);
    expect(run.failures).toEqual([{ job: "sync", why: "TypeError" }]);
    expect(run.results["after"]).toEqual({ done: 1 });
  });

  it("a job that did a part of its work has failed as well", async () => {
    const run = await runJobs([job("part", async () => ({ done: 4, failed: 2 })), job("whole", async () => ({ done: 4, failed: 0 }))]);
    expect(run.failures).toEqual([{ job: "part", why: "2 failed" }]);
    expect(run.results).toEqual({ part: { done: 4, failed: 2 }, whole: { done: 4, failed: 0 } });
    // A line of its own, which the operator's mail sends its reader to.
    expect(said()).toBe("jobs: part: 2 failed");
  });

  it("a job may say itself what trouble is: its `failed` may mean something else", async () => {
    const run = await runJobs([
      job("mails", async () => ({ failed: 3, broke: null as string | null }), (r) => r.broke),
      job("broken", async () => ({ failed: 0, broke: "Error" as string | null }), (r) => r.broke),
    ]);
    expect(run.failures).toEqual([{ job: "broken", why: "Error" }]);
  });

  it("answers an empty list with nothing", async () => {
    expect(await runJobs([])).toEqual({ results: {}, failures: [], notices: [] });
  });

  it("a job may have found something though nothing failed: said and passed on under a name of its own", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const drafts = (failed: number) =>
      job("drafts", async () => ({ failed, full: 2 }), undefined, (r) => ({ job: "storage", why: `full in ${r.full}` }));
    try {
      expect(await runJobs([drafts(0)])).toEqual({ results: { drafts: { failed: 0, full: 2 } }, failures: [], notices: [{ job: "storage", why: "full in 2" }] });
      expect(said()).toBe("");
      expect(warned.mock.calls).toEqual([["jobs: storage: full in 2"]]);
      expect(await runJobs([drafts(1)])).toMatchObject({ failures: [{ job: "drafts", why: "1 failed" }], notices: [{ job: "storage", why: "full in 2" }] });
    } finally {
      warned.mockRestore();
    }
  });
});

describe("a job that does not end", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const hangs = (name: string) => job(name, () => new Promise<{ done: number }>(() => undefined));

  it("is given up after its time, and the ones below it run", async () => {
    const ended = runJobs([hangs("stuck"), job("after", async () => ({ done: 1 }))]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(said()).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    expect(await ended).toEqual({
      results: { stuck: { failed: "unfinished" }, after: { done: 1 } },
      failures: [{ job: "stuck", why: "not done after 5 min" }],
      notices: [],
    });
    expect(said()).toBe("jobs: stuck: not done after 5 min");
  });

  it("one that ends in time leaves no timer behind", async () => {
    await runJobs([job("quick", async () => ({ done: 1 }))]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("may still say why, long after: in the log, and it breaks nothing", async () => {
    let fail: (why: Error) => void = () => undefined;
    const slow = job("slow", () => new Promise<{ done: number }>((_, reject) => (fail = reject)));
    const ended = runJobs([slow]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await ended;
    fail(Object.assign(new Error("anna@kund.se"), { code: "P1017" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(said()).toContain("jobs: slow: given up by then, and failed: Error (P1017)");
    expect(said()).not.toContain("anna@kund.se");
  });

  it("when several hang, the run ends by its own time and names the ones it did not begin", async () => {
    const begun: string[] = [];
    const last = job("last", async () => (begun.push("last"), { done: 1 }));
    const ended = runJobs([hangs("a"), hangs("b"), hangs("c"), last]);
    await vi.advanceTimersByTimeAsync(12.5 * MINUTE);
    expect(await ended).toEqual({
      results: { a: { failed: "unfinished" }, b: { failed: "unfinished" }, c: { failed: "unfinished" }, last: { failed: "not started" } },
      failures: [
        { job: "a", why: "not done after 5 min" },
        { job: "b", why: "not done after 5 min" },
        { job: "c", why: "not done after 3 min" },
        { job: "last", why: "not started, the run had no time left" },
      ],
      notices: [],
    });
    expect(begun).toEqual([]);
  });
});

describe("failedOf", () => {
  it("counts only a number above nought", () => {
    expect(failedOf({ failed: 1 })).toBe("1 failed");
    for (const r of [{ failed: 0 }, { failed: "discovery" }, { failed: null }, { done: 2 }]) expect(failedOf(r)).toBeNull();
  });
});
