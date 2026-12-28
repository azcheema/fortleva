import { describe, expect, it, vi } from "vitest";

import { AuthzError } from "@/authz/errors";
import { DomainError } from "@/lib/domain-error";
import type { SignoffResult } from "@/portal/signoff";

/**
 * A CLIENT'S ANSWER THAT IS NOT THE ONE THAT STANDS (slice 152). Which answer the
 * database keeps is `src/portal/signoff.dbtest.ts`'s; here, what the reader is told
 * of it: theirs is said to be there, and nobody else's is shown as if it were.
 */

const { stands, refused } = vi.hoisted(() => ({ stands: vi.fn<() => Promise<SignoffResult>>(), refused: { with: null as unknown } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/portal/context", () => ({ requirePortalContext: async () => ({ principal: {} }) }));
vi.mock("@/documents/portal-signoff", () => ({ decidePortalDeliverable: stands }));
vi.mock("@/projects/portal-signoff", () => ({ decidePortalVersion: stands }));
vi.mock("@/documents/upload-portal-writes", () => ({ startPortalUpload: vi.fn() }));
vi.mock("@/modules/work", () => ({ createPortalComment: vi.fn(), replyWithPortalFiles: vi.fn(), setPortalTaskDone: vi.fn() }));
// What it says to whom is `action.test.ts`'s: here, which refusal reaches it.
vi.mock("@/portal/action", () => ({
  runPortalAction: async (_label: string, fn: () => Promise<unknown>) => {
    try {
      return { ok: true, value: await fn() };
    } catch (e) {
      refused.with = e;
      return { ok: false, message: "refused" };
    }
  },
}));

const { decideDeliverableAction, decideVersionAction } = await import("./actions");

const ASKED = "2026-12-28T09:00:00.000Z";
const decidedAt = new Date("2026-12-28T10:00:00.000Z");
const both = [
  ["a version", decideVersionAction],
  ["a file", decideDeliverableAction],
] as const;

describe.each(both)("the answer about %s", (_what, decide) => {
  it("is what they sent, also when a second press finds it there already", async () => {
    for (const changed of [true, false]) {
      stands.mockResolvedValueOnce({ status: "APPROVED", decidedAt, note: null, changed });
      expect(await decide("v1", "APPROVED", null, ASKED)).toEqual({ ok: true, status: "APPROVED", decidedAt: decidedAt.toISOString(), note: null, changed });
      // As it is kept: without the blanks around it.
      stands.mockResolvedValueOnce({ status: "CHANGES_REQUESTED", decidedAt, note: "The logo", changed });
      expect(await decide("v1", "CHANGES_REQUESTED", " The logo ", ASKED)).toMatchObject({ ok: true, note: "The logo" });
    }
  });

  it("is refused when a colleague of theirs has answered otherwise, so that what they wrote stays with them", async () => {
    for (const colleague of [
      { status: "APPROVED", note: null },
      { status: "CHANGES_REQUESTED", note: "The colours" },
    ] as const) {
      stands.mockResolvedValueOnce({ ...colleague, decidedAt, changed: false });
      expect(await decide("v1", "CHANGES_REQUESTED", "The logo", ASKED)).toEqual({ ok: false, message: "refused" });
      expect(refused.with).toBeInstanceOf(DomainError);
      expect(refused.with).toMatchObject({ code: "SIGNOFF_CHANGED" });
    }
  });

  it("is refused in the same words when the question is no longer there", async () => {
    stands.mockRejectedValueOnce(new AuthzError("NOT_FOUND"));
    expect(await decide("v1", "APPROVED", null, ASKED)).toEqual({ ok: false, message: "refused" });
    expect(refused.with).toMatchObject({ code: "SIGNOFF_CHANGED" });
    // Every other refusal keeps its own.
    const paused = new AuthzError("FORBIDDEN");
    stands.mockRejectedValueOnce(paused);
    await decide("v1", "APPROVED", null, ASKED);
    expect(refused.with).toBe(paused);
  });
});
