import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

/**
 * The hourly run's list (slice 146). Every workspace's reminders, drafts,
 * copies and deletions hang on it, so nothing may fall off it, and its order
 * carries reasons (`hourly-run.ts` gives them). A job of this list is never
 * started by a test: the seven whose answer is worded here are stand-ins.
 */

// The jobs reach the database when they RUN. Should one ever be started from
// here, it must not get there.
vi.mock("@/db/client", () => ({
  runtimeClient: {},
  getPlatformClient: () => {
    throw new Error("a unit test reached the database");
  },
}));

const { answers, runJobs, finishRun } = vi.hoisted(() => ({
  answers: { outbox: {}, stuckMail: {}, backupOverdue: {}, agreementRenewals: {}, websiteSpeed: {}, reportDrafts: {}, pushes: {} } as Record<string, object>,
  runJobs: vi.fn(),
  finishRun: vi.fn(),
}));
vi.mock("./outbox-kick", () => ({ drainOutboxKick: async () => answers["outbox"], countStuckMail: async () => answers["stuckMail"] }));
vi.mock("./backup-overdue", async (real) => ({ ...(await real<typeof import("./backup-overdue")>()), runBackupOverdue: async () => answers["backupOverdue"] }));
vi.mock("./agreement-renewals", () => ({ runAgreementRenewals: async () => answers["agreementRenewals"] }));
vi.mock("./website-speed", () => ({ runWebsiteSpeed: async () => answers["websiteSpeed"] }));
vi.mock("./report-drafts", async (real) => ({ ...(await real<typeof import("./report-drafts")>()), runReportDrafts: async () => answers["reportDrafts"] }));
vi.mock("./push-sweep", async (real) => ({ ...(await real<typeof import("./push-sweep")>()), runPushes: async () => answers["pushes"] }));
vi.mock("./run-jobs", async (real) => ({ ...(await real<typeof import("./run-jobs")>()), runJobs }));
vi.mock("./job-alarm", () => ({ finishRun }));

const { HOURLY_JOBS, runHourly } = await import("./hourly-run");
const names = HOURLY_JOBS.map((j) => j.name);

describe("the hourly run's list", () => {
  it("holds these, each once, in this order", () => {
    expect(names).toEqual([
      "clientNews",
      "outbox",
      "stuckMail",
      "givenUpNotices",
      "backupOverdue",
      "scheduledUpdates",
      "timeSweep",
      "budgets",
      "weeklyReminders",
      "expirationReminders",
      "sealedAsks",
      "vaultRetention",
      "digests",
      "clientDigests",
      "updateReminders",
      "invoicePdfs",
      "contractPdfs",
      "agreementRenewals",
      "fortnoxSend",
      "websiteSpeed",
      "expiredUploads",
      "reportDrafts",
      "repeatingTasks",
      "pushes",
      "notificationRetention",
    ]);
  });

  it("has every `run…` a file of this folder exports: a job written and not listed never runs", () => {
    const here = join(process.cwd(), "src", "jobs");
    const list = readFileSync(join(here, "hourly-run.ts"), "utf8");
    const jobs = readdirSync(here)
      .filter((f) => f.endsWith(".ts") && !f.endsWith("test.ts"))
      .flatMap((f) => [...readFileSync(join(here, f), "utf8").matchAll(/^export async function (run[A-Z]\w*)/gm)].map((m) => m[1]!))
      .filter((name) => name !== "runHourly" && name !== "runJobs");
    expect(jobs.length).toBeGreaterThan(15);
    for (const name of jobs) expect(list, name).toMatch(new RegExp(`\\b${name}\\(`));
  });
});

describe("what counts as trouble, where it is more or less than `failed`", () => {
  it.each([
    // A mail that failed is tried again by itself; the drain that broke is not.
    ["outbox", { failed: 3, broke: null }, null],
    ["outbox", { failed: 0, broke: "Error (P1001)" }, "Error (P1001)"],
    ["stuckMail", { stuck: 0 }, null],
    ["stuckMail", { stuck: 2 }, "2 not sent after two hours of trying"],
    ["agreementRenewals", { failed: 1, agreementsFailed: 2 }, "3 failed"],
    ["agreementRenewals", { failed: 0, agreementsFailed: 0 }, null],
    ["websiteSpeed", { off: true }, null],
    ["websiteSpeed", { failed: 2, keyRefused: false }, "2 failed"],
    ["websiteSpeed", { failed: 0, keyRefused: true }, "Google refused the key"],
    // A phone's service that refuses a push is the phone's; our own signature refused is ours.
    ["pushes", { failed: 5, workspacesFailed: 0, refusedBy: [] }, null],
    ["pushes", { failed: 0, workspacesFailed: 1, refusedBy: [] }, "1 failed"],
    ["pushes", { failed: 5, workspacesFailed: 0, refusedBy: ["web.push.apple.com"] }, "our signature is refused by web.push.apple.com"],
    ["pushes", { failed: 5, workspacesFailed: 2, refusedBy: ["a.test", "b.test"] }, "2 failed; our signature is refused by a.test, b.test"],
  ] as const)("%s, %j: %s", async (name, answer, trouble) => {
    answers[name] = answer;
    expect(await HOURLY_JOBS.find((j) => j.name === name)!.run()).toEqual({ result: answer, trouble, notice: null });
  });

  // Nothing broke when nobody made a backup: it is told of, and the run stays green.
  it.each([
    [{ days: 5, overdue: false }, null],
    [{ days: 41, overdue: true }, { job: "backupOverdue", why: "the last backup on your own disk is 41 days old (RUNBOOK, chapter 4)" }],
  ])("backupOverdue, %j: no trouble, and beside it %j", async (answer, notice) => {
    answers["backupOverdue"] = answer;
    expect(await HOURLY_JOBS.find((j) => j.name === "backupOverdue")!.run()).toEqual({ result: answer, trouble: null, notice });
  });

  // A storage can stay full for months: it must not stand for the job's own failure.
  it.each([
    [{ failed: 0, full: 0, outOfTime: true }, null, null],
    [{ failed: 2, full: 0 }, "2 failed", null],
    [{ failed: 0, full: 1 }, null, { job: "storageFull", why: "no room for the monthly reports of 1 workspace" }],
    [{ failed: 1, full: 2 }, "1 failed", { job: "storageFull", why: "no room for the monthly reports of 2 workspaces" }],
  ])("reportDrafts, %j: %s, and beside it %j", async (answer, trouble, notice) => {
    answers["reportDrafts"] = answer;
    expect(await HOURLY_JOBS.find((j) => j.name === "reportDrafts")!.run()).toEqual({ result: answer, trouble, notice });
  });
});

describe("runHourly", () => {
  it("runs the list, writes the run down with what failed and what was found, and answers it", async () => {
    const ended = { results: {}, failures: [{ job: "digests", why: "2 failed" }], notices: [{ job: "storageFull", why: "no room" }] };
    runJobs.mockReset().mockResolvedValue(ended);
    finishRun.mockClear();
    expect(await runHourly()).toBe(ended);
    expect(runJobs).toHaveBeenCalledTimes(1);
    expect(runJobs.mock.calls[0]![0]).toBe(HOURLY_JOBS);
    expect(finishRun.mock.calls).toEqual([[[...ended.failures, ...ended.notices]]]);
  });

  it("ends with time to spare for that, before the hosting would end it", async () => {
    runJobs.mockResolvedValue({ results: {}, failures: [], notices: [] });
    await runHourly();
    const route = readFileSync(join(process.cwd(), "src", "app", "api", "jobs", "run", "route.ts"), "utf8");
    const lifetime = Number(/^export const maxDuration = (\d+);/m.exec(route)?.[1]) * 1_000;
    const { jobMs, runMs } = runJobs.mock.lastCall![1] as { jobMs: number; runMs: number };
    expect(lifetime - runMs).toBeGreaterThanOrEqual(45_000);
    // One that hangs leaves the others theirs.
    expect(jobMs * 2).toBeLessThan(runMs);
  });
});
