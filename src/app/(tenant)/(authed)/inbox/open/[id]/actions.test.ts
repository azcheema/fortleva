import { beforeEach, describe, expect, it, vi } from "vitest";

import { openNotificationAction } from "./actions";

/**
 * WHERE A NOTIFICATION LEADS WHEN IT IS OPENED FROM OUTSIDE THE APP: from its mail, or by
 * a tap on a phone. Which rows are whose is the database's (`src/notify/inbox.dbtest.ts`).
 */

const { notificationTarget, markOpened } = vi.hoisted(() => ({ notificationTarget: vi.fn(), markOpened: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/auth/active-tenant", () => ({ switchActiveTenant: vi.fn() }));
vi.mock("@/auth/session", () => ({ requireMemberSession: vi.fn() }));
vi.mock("@/notify/inbox", () => ({ notificationTarget, markOpened }));
vi.mock("@/members/tenant-context", () => {
  const membership = { tenantId: "t1", memberId: "m1", status: "ACTIVE" };
  return {
    requireTenantContext: vi.fn(async () => ({
      membership,
      memberships: [membership],
      userId: "u1",
      actor: { memberId: "m1", impersonated: false },
    })),
  };
});

const ID = "0192f3a4-5b6c-7d8e-9f01-23456789abcf";
const TASK = "/projects/ACME/backlog?item=ACME-12";

beforeEach(() => {
  notificationTarget.mockReset();
  markOpened.mockReset();
});

describe("a notification opened from its mail", () => {
  it("that is theirs leads where their own inbox does, and is read", async () => {
    notificationTarget.mockResolvedValue({ href: TASK });
    expect(await openNotificationAction(ID, "/projects/ACME/files")).toEqual({ href: TASK, switched: false });
    expect(markOpened).toHaveBeenCalledTimes(1);
  });

  it("that is somebody else's leads to the page the mail is about: they had it forwarded", async () => {
    notificationTarget.mockResolvedValue(null);
    expect(await openNotificationAction(ID, TASK)).toEqual({ href: TASK, switched: false });
    expect(markOpened).not.toHaveBeenCalled();
  });

  it("never leads out of the app, whatever the address says", async () => {
    notificationTarget.mockResolvedValue(null);
    for (const to of ["https://evil.example/", "//evil.example", "/projects/../../x", "javascript:alert(1)", "", null, { href: TASK }]) {
      expect(await openNotificationAction(ID, to)).toEqual({ href: "/inbox", switched: false });
    }
    expect(await openNotificationAction("not an id", TASK)).toEqual({ href: "/inbox", switched: false });
  });
});
