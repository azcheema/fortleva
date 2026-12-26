import { describe, expect, it, vi } from "vitest";

import { failureMail, finishedOf, toTell, type FinishedRun } from "./job-alarm";

/**
 * When whoever runs Fortleva is mailed about the hourly run (slice 146): at a
 * part's second failure within a day, once a day. What it reads and writes in
 * the database is `job-alarm.dbtest.ts`'.
 */

vi.mock("@/db/client", () => ({
  runtimeClient: {},
  getPlatformClient: () => {
    throw new Error("a unit test reached the database");
  },
}));

const run = (failed: string[], told: string[] = []): FinishedRun => ({ failed, told });
const failure = (job: string, why = "Error") => ({ job, why });

describe("toTell", () => {
  it("one failed hour is not told", () => {
    expect(toTell([failure("digests")], [run([])])).toEqual([]);
    expect(toTell([failure("digests")], [])).toEqual([]);
  });

  it("the second within the day is, in a row or with good hours between: some parts try again every six", () => {
    expect(toTell([failure("digests")], [run(["digests"]), run([])])).toEqual([failure("digests")]);
    expect(toTell([failure("websiteSpeed")], [run([]), run([]), run(["budgets"]), run(["websiteSpeed"])])).toEqual([failure("websiteSpeed")]);
  });

  it("what was told within the day is not told again, however often it fails", () => {
    expect(toTell([failure("digests")], [run(["digests"]), run(["digests"], ["digests"]), run(["digests"])])).toEqual([]);
  });

  it("each part is counted by itself", () => {
    const before = [run(["digests", "budgets"]), run(["digests"], ["digests"])];
    expect(toTell([failure("digests"), failure("budgets"), failure("pushes")], before)).toEqual([failure("budgets")]);
  });
});

describe("finishedOf", () => {
  it("reads back what a run wrote down", () => {
    expect(finishedOf({ failed: ["a", "b"], told: ["a"] })).toEqual({ failed: ["a", "b"], told: ["a"] });
  });

  it("takes nothing for granted: the row is Json", () => {
    for (const odd of [null, undefined, "x", 3, [], {}, { failed: "a", told: 1 }]) expect(finishedOf(odd)).toEqual({ failed: [], told: [] });
    expect(finishedOf({ failed: ["a", 2, null], told: [{}] })).toEqual({ failed: ["a"], told: [] });
  });
});

describe("failureMail", () => {
  it("names each part with its error's name or its count, and says where the rest stands", () => {
    const mail = failureMail([failure("digests", "PrismaClientKnownRequestError (P2024)"), failure("fortnoxSend", "2 failed")], new Date("2026-12-26T07:04:30Z"));
    expect(mail.subject).toBe("Fortleva: the hourly run needs a look");
    // What was found without failing is told in the same words (`JobsRun.notices`).
    expect(mail.text).toContain("have failed or found something that needs you:");
    expect(mail.text).toContain("- digests: PrismaClientKnownRequestError (P2024)");
    expect(mail.text).toContain("- fortnoxSend: 2 failed");
    expect(mail.text).toContain("in the quarter of an hour before 2026-12-26 07:04 UTC");
    // It promises nothing about tomorrow: no mail may also mean that mail is broken.
    expect(mail.text).not.toMatch(/tomorrow|works again/);
    // Nor an hour that is not every part's.
    expect(mail.text).toContain("tried again by itself, most of them every hour");
  });
});
