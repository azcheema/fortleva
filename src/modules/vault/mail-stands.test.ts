import { describe, expect, it } from "vitest";

import type { TenantDb } from "@/db";
import { DAY_MS, HOUR_MS, scheduledByApproval, scheduledByConfirmation, type AskWaitStamps } from "@/lib/ask-and-wait";
import { SEALED_CONTACT_MAIL, SEALED_MEMBER_MAIL } from "@/notify/sealed-mail-keys";

import { sealedMailsStillTrue, stillAskedForALogin } from "./mail-stands";
import { SEALED_RULES } from "./sealed-rules";

/**
 * WHEN A MAIL ABOUT SEALED LOGINS IS STILL TRUE (slice 146): every mail against
 * every state an ask can be in. The guard lets nobody plant an ask that lies in
 * the past, so the stamps are handed over here, with the clock; the read itself
 * is `src/notify/late-mail.dbtest.ts`'.
 */
const NOW = new Date("2026-12-26T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const asked = (over: Partial<AskWaitStamps>): AskWaitStamps => ({
  askedAt: ago(DAY_MS),
  waitDays: 7,
  confirmedAt: null,
  approvedAt: null,
  deniedAt: null,
  withdrawnAt: null,
  opensAt: null,
  openUntil: null,
  ...over,
});
const confirmed = (at: Date) => asked({ askedAt: ago(20 * DAY_MS), confirmedAt: at, ...scheduledByConfirmation(at, SEALED_RULES) });
const approved = (at: Date) => asked({ askedAt: ago(20 * DAY_MS), approvedAt: at, ...scheduledByApproval(at, SEALED_RULES) });

const STATES = {
  waiting: asked({}),
  confirmable: asked({ askedAt: ago(8 * DAY_MS) }),
  opening: confirmed(ago(47 * HOUR_MS)),
  open: confirmed(ago(49 * HOUR_MS)),
  "open, approved": approved(ago(HOUR_MS)),
  closed: approved(ago(8 * DAY_MS)),
  denied: asked({ deniedAt: ago(HOUR_MS) }),
  withdrawn: asked({ withdrawnAt: ago(HOUR_MS) }),
  lapsed: asked({ askedAt: ago(38 * DAY_MS) }),
} satisfies Record<string, AskWaitStamps>;
const EVERY = Object.keys(STATES);

const TRUE_IN: Record<string, readonly string[]> = {
  [SEALED_MEMBER_MAIL.asked]: ["waiting"],
  [SEALED_MEMBER_MAIL.reminder]: ["waiting"],
  [SEALED_MEMBER_MAIL.confirmable]: ["confirmable"],
  [SEALED_MEMBER_MAIL.confirmed]: ["opening"],
  [SEALED_MEMBER_MAIL.opening]: ["opening"],
  // What has happened stays so, and news is news.
  [SEALED_MEMBER_MAIL.opened]: EVERY,
  [SEALED_CONTACT_MAIL]: EVERY,
};

/** The one read and the clock. */
const reading = (rows: readonly (AskWaitStamps & { id: string })[]) =>
  ({ sealedOpenRequest: { findMany: async () => rows }, $queryRaw: async () => [{ now: NOW }] }) as unknown as TenantDb;

describe("sealedMailsStillTrue", () => {
  it.each(Object.entries(TRUE_IN))("%s", async (kind, states) => {
    const rows = Object.entries(STATES).map(([id, stamps]) => ({ id, ...stamps }));
    const still = await sealedMailsStillTrue(reading(rows), "t", EVERY.map((state) => ({ id: `mail in ${state}`, kind, requestId: state })));
    expect([...still]).toEqual(states.map((state) => `mail in ${state}`));
  });

  it("not when the ask is gone, or the mail names none", async () => {
    const mails = [
      { id: "a", kind: SEALED_MEMBER_MAIL.opened, requestId: "deleted" },
      { id: "b", kind: SEALED_MEMBER_MAIL.opened, requestId: null },
    ];
    expect(await sealedMailsStillTrue(reading([]), "t", mails)).toEqual(new Set());
  });
});

describe("nothing asked, nothing read", () => {
  const unread = new Proxy({} as TenantDb, {
    get: () => {
      throw new Error("the database was asked");
    },
  });
  it("answers an empty list", async () => {
    expect(await sealedMailsStillTrue(unread, "t", [])).toEqual(new Set());
    expect(await stillAskedForALogin(unread, "t", [])).toEqual(new Set());
  });
});
