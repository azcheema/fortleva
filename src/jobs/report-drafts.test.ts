import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * WHAT A KICK OF THE REPORTS' DRAFTER PASSES ON (slice 146): one workspace's
 * failure is its own, and a storage that is full is counted, for the hourly run
 * tells whoever runs Fortleva of both, and only the log says whose. What a
 * workspace itself does is `src/documents/report-drafts.dbtest.ts`'s.
 */
const { draftMonthlyReports } = vi.hoisted(() => ({ draftMonthlyReports: vi.fn() }));
vi.mock("@/db", () => ({ withPlatform: async () => ["workspace-a", "workspace-b", "workspace-c"] }));
vi.mock("@/documents/report-drafts", () => ({ draftMonthlyReports }));

const { runReportDrafts } = await import("./report-drafts");

const done = { considered: 1, drafted: 1, byOutcome: { FAILED: 0 }, full: false, outOfTime: false };

afterEach(() => {
  vi.restoreAllMocks();
  draftMonthlyReports.mockReset();
});

describe("runReportDrafts", () => {
  it("asks every workspace, and says what failed and whose storage is full", async () => {
    const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const full = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    draftMonthlyReports
      .mockRejectedValueOnce(new Error("where: { email: 'anna@kund.se' }"))
      .mockResolvedValueOnce({ ...done, considered: 3, byOutcome: { FAILED: 2 } })
      .mockResolvedValueOnce({ ...done, drafted: 0, full: true });
    expect(await runReportDrafts()).toEqual({ tenants: 3, considered: 4, drafted: 1, failed: 3, full: 1, outOfTime: false });
    // The workspaces come in another order each time.
    const [first, , last] = draftMonthlyReports.mock.calls.map(([tenantId]) => String(tenantId));
    expect(failed.mock.calls).toEqual([[`report-drafts: tenant ${first} failed: Error`]]);
    expect(full.mock.calls).toEqual([[`report-drafts: tenant ${last}: its storage is full, so its reports wait`]]);
  });

  it("has nothing to say when all went well", async () => {
    const said = [vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    draftMonthlyReports.mockResolvedValue(done);
    expect(await runReportDrafts()).toMatchObject({ failed: 0, full: 0 });
    for (const spy of said) expect(spy).not.toHaveBeenCalled();
  });
});
