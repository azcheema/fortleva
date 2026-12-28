import { beforeEach, describe, expect, it, vi } from "vitest";

/** ONE KICK'S DRAIN (`outbox-kick.ts`): when it goes on, and when it ends. The passes are stand-ins: a real one mails. */
const { drainOutbox } = vi.hoisted(() => ({ drainOutbox: vi.fn() }));
vi.mock("./outbox", () => ({ drainOutbox }));
vi.mock("@/db", () => ({
  withPlatform: () => {
    throw new Error("a unit test reached the database");
  },
}));

const { drainOutboxKick } = await import("./outbox-kick");

const none = { sent: 0, skipped: 0, suppressed: 0, failed: 0, dead: 0, held: 0, released: 0 };

beforeEach(() => {
  drainOutbox.mockReset();
});

describe("one kick's drain of the mail", () => {
  it("goes on for as long as a pass had a full batch, what it handed back for want of time among it", async () => {
    drainOutbox
      .mockResolvedValueOnce({ ...none, sent: 45, held: 5 })
      .mockResolvedValueOnce({ ...none, sent: 10, released: 40 })
      .mockResolvedValueOnce({ ...none, sent: 12, skipped: 1 });
    expect(await drainOutboxKick()).toEqual({ ...none, sent: 67, held: 5, released: 40, skipped: 1, broke: null });
    expect(drainOutbox).toHaveBeenCalledTimes(3);
  });

  it("ends with a pass that threw, says what, and keeps what the others did", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    drainOutbox.mockResolvedValueOnce({ ...none, sent: 50 }).mockRejectedValueOnce(new TypeError("no"));
    expect(await drainOutboxKick()).toEqual({ ...none, sent: 50, broke: "TypeError" });
    expect(drainOutbox).toHaveBeenCalledTimes(2);
  });
});
