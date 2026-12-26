import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Vitals } from "@/db";

import { failingOf, watch } from "./health";

/**
 * What `/api/health` answers (slice 146). What the database itself is asked is
 * `src/db/health.dbtest.ts`'.
 */

const NOW = new Date("2026-12-26T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const well: Vitals = { lastRunAt: hoursAgo(0.5), mailStuck: false };

describe("failingOf", () => {
  it("says nothing when all is well", () => {
    expect(failingOf(well, NOW, true)).toBeNull();
  });

  it("names the database when it did not answer, on timers or not", () => {
    expect(failingOf(null, NOW, true)).toBe("database");
    expect(failingOf(null, NOW, false)).toBe("database");
  });

  it("names the jobs when the hourly run has not finished for three hours, or never", () => {
    expect(failingOf({ ...well, lastRunAt: hoursAgo(2.9) }, NOW, true)).toBeNull();
    expect(failingOf({ ...well, lastRunAt: hoursAgo(3.1) }, NOW, true)).toBe("jobs");
    expect(failingOf({ ...well, lastRunAt: null }, NOW, true)).toBe("jobs");
  });

  it("names the mail when none goes out, after the jobs, which carry it", () => {
    expect(failingOf({ ...well, mailStuck: true }, NOW, true)).toBe("mail");
    expect(failingOf({ lastRunAt: null, mailStuck: true }, NOW, true)).toBe("jobs");
  });

  it("where nobody starts the jobs, only the database counts", () => {
    expect(failingOf({ lastRunAt: null, mailStuck: true }, NOW, false)).toBeNull();
  });
});

describe("watch", () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    log.mockRestore();
    vi.useRealTimers();
  });

  it("asks the database at most once in ten seconds, however many ask here", async () => {
    const read = vi.fn(async () => well);
    const ask = watch(read, true);
    expect(await Promise.all([ask(), ask(), ask()])).toEqual([null, null, null]);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_000);
    await ask();
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await ask();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("a database that refuses is the answer, and the next question asks it anew", async () => {
    let up = false;
    const read = vi.fn(async () => {
      if (!up) throw Object.assign(new Error("password authentication failed for user x"), { code: "P1000" });
      return well;
    });
    const ask = watch(read, true);
    expect(await ask()).toBe("database");
    expect(read).toHaveBeenCalledTimes(2);
    // Its name and code in the log, both times, never the message.
    const said = log.mock.calls.flat().join("\n");
    expect(said.match(/P1000/g)).toHaveLength(2);
    expect(said).not.toContain("password");
    up = true;
    expect(await ask()).toBe("database"); // the answer is kept for its ten seconds
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await ask()).toBeNull();
  });

  it("one question that fails is asked once more, and the second answer counts", async () => {
    const read = vi.fn(async () => well).mockRejectedValueOnce(new Error("the connection had died"));
    const ask = watch(read, true);
    expect(await ask()).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("one that throws on the spot is caught as well", async () => {
    const ask = watch(() => {
      throw new Error("no client");
    }, true);
    expect(await ask()).toBe("database");
  });

  it("one that hangs is waited for five seconds, and is not asked again beside itself", async () => {
    let answer: (v: Vitals) => void = () => undefined;
    const read = vi.fn(() => new Promise<Vitals>((resolve) => (answer = resolve)));
    const ask = watch(read, true);
    const first = ask();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toBe("database");
    // A minute on, the same question is still out: it is the one waited for.
    await vi.advanceTimersByTimeAsync(60_000);
    const second = ask();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await second).toBe("database");
    expect(read).toHaveBeenCalledTimes(1);
    // It answers at last, and that answer serves whoever waits.
    const third = ask();
    answer({ lastRunAt: new Date(Date.now()), mailStuck: false });
    expect(await third).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
