import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WHAT ENDS THE WEEKLY SPEED RUN, AND WHAT IT PASSES ON (slice 146). The key and
 * the per-minute quota are one for every workspace: the first to meet either is
 * the last asked, and the hourly run hears of the key (`hourly-run.ts`). What a
 * workspace itself does is `website-speed.dbtest.ts`'s.
 */
const { fetchWebsiteSpeed, cruxTransport } = vi.hoisted(() => ({ fetchWebsiteSpeed: vi.fn(), cruxTransport: vi.fn() }));
vi.mock("@/db", () => ({ withPlatform: async () => ["workspace-a", "workspace-b", "workspace-c"] }));
vi.mock("@/integrations/crux", () => ({ cruxTransport }));
vi.mock("@/modules/reports/speed-fetch", () => ({ fetchWebsiteSpeed }));

const { runWebsiteSpeed } = await import("./website-speed");

const done = { skipped: null, projects: 1, weeks: 4, noData: 0, refused: 0, failed: 0, outOfTime: false, outOfQuota: false, keyRefused: false };

beforeEach(() => {
  cruxTransport.mockReturnValue({ kind: "fake" });
  fetchWebsiteSpeed.mockResolvedValue(done);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  fetchWebsiteSpeed.mockReset();
});

describe("runWebsiteSpeed", () => {
  it("asks nothing while the charts are off", async () => {
    cruxTransport.mockReturnValue(null);
    expect(await runWebsiteSpeed()).toEqual({ off: true });
    expect(fetchWebsiteSpeed).not.toHaveBeenCalled();
  });

  it("asks for every workspace, and one's failure is its own", async () => {
    fetchWebsiteSpeed.mockRejectedValueOnce(new Error("no connection"));
    expect(await runWebsiteSpeed()).toMatchObject({ tenants: 3, projects: 2, weeks: 8, failed: 1, outOfQuota: false, keyRefused: false });
    expect(fetchWebsiteSpeed).toHaveBeenCalledTimes(3);
  });

  it("a key Google refuses ends the run for everybody, and is said", async () => {
    fetchWebsiteSpeed.mockResolvedValue({ ...done, projects: 1, weeks: 0, refused: 1, keyRefused: true });
    expect(await runWebsiteSpeed()).toMatchObject({ keyRefused: true, outOfQuota: false, refused: 1 });
    expect(fetchWebsiteSpeed).toHaveBeenCalledTimes(1);
  });

  it("so does the quota, which passes by itself", async () => {
    fetchWebsiteSpeed.mockResolvedValueOnce(done).mockResolvedValueOnce({ ...done, outOfQuota: true });
    expect(await runWebsiteSpeed()).toMatchObject({ keyRefused: false, outOfQuota: true, projects: 2 });
    expect(fetchWebsiteSpeed).toHaveBeenCalledTimes(2);
  });
});
