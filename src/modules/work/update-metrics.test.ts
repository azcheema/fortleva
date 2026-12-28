import { describe, expect, it } from "vitest";

import {
  PORTAL_SNAPSHOT_KEYS,
  foreignPortalSnapshotKeys,
  metricsWindowFor,
  redactHoursFor,
  type PortalSnapshot,
} from "./update-snapshot";

/**
 * THE FORBIDDEN-KEYS WALK OVER `portalSnapshot` (SECURITY.md §T9 —
 * "forbidden-columns grep covers portalSnapshot"). Two halves:
 *
 *  · the allow-list itself is pinned, and every name on the portal
 *    projection's never-list is asserted ABSENT from it — so a key like
 *    `cost` or `assigneeMemberId` cannot be added to the shape without
 *    this test naming it;
 *  · a snapshot shaped the way `computePortalSnapshot` writes one walks
 *    clean, and one carrying a member key or a margin does not.
 *
 * The database half — a REAL snapshot, serialised and searched for the
 * fixture's sentinel strings — is `updates.dbtest.ts`.
 */
describe("the portal snapshot's allow-list", () => {
  it("is pinned", () => {
    expect([...PORTAL_SNAPSHOT_KEYS]).toEqual([
      "version",
      "computedAt",
      "window",
      "from",
      "to",
      "tasks",
      "done",
      "total",
      "doneInPeriod",
      "milestones",
      "hitInPeriod",
      "versions",
      "shippedInPeriod",
      "title",
      "requests",
      "open",
      "acceptedInPeriod",
      "hours",
      "mode",
      "inPeriod",
      "toDate",
      "seconds",
      "billableSeconds",
      "amount",
      "budgetSeconds",
      "budgetAmount",
      "budgetPeriod",
      "currency",
    ]);
  });

  it("shares no name with the projection's forbidden columns", () => {
    // The names `portal-projections.test.ts` pins (not imported: importing
    // a test module would register its suites here a second time), plus
    // the keys the internal twin is made of.
    const allowed = new Set<string>(PORTAL_SNAPSHOT_KEYS);
    for (const col of [
      "internalNotes",
      "repoUrl",
      "hostingNotes",
      "leadMemberId",
      "billRate",
      "cost",
      "assigneeMemberId",
      "assigneeContactName",
      "stateId",
      "stateName",
      "priority",
      "estimateMinutes",
      "remainingMinutes",
      "labelId",
      "labels",
      "actorMemberId",
      "authorMemberId",
      "createdByMemberId",
      "invitedById",
      "changesSinceLast",
      "publishedByMemberId",
      "internalSnapshot",
      "byMember",
      "memberId",
      "member",
      "margin",
      "costRateCardId",
      "name",
      "email",
    ]) {
      expect(allowed.has(col), col).toBe(false);
    }
  });

  it("walks a snapshot of the written shape clean, and names any other key", () => {
    const snapshot: PortalSnapshot = {
      version: 1,
      computedAt: "2026-09-25T10:00:00.000Z",
      window: { from: "2026-09-11T00:00:00.000Z", to: "2026-09-25T00:00:00.000Z" },
      tasks: { done: 3, total: 8, doneInPeriod: 2 },
      milestones: { done: 1, total: 2, hitInPeriod: ["Design review"] },
      versions: { shippedInPeriod: [{ version: "1.2.0", title: null }] },
      requests: { open: 1, acceptedInPeriod: 0 },
      hours: {
        mode: "BILLABLE_AMOUNT",
        inPeriod: { seconds: 7200, billableSeconds: 3600, amount: "950.00", currency: "SEK" },
        toDate: { seconds: 36_000, billableSeconds: 30_000, amount: null, currency: null },
        budgetSeconds: 144_000,
        budgetAmount: "40000.00",
        budgetPeriod: "MONTHLY",
        currency: "SEK",
      },
    };
    expect(foreignPortalSnapshotKeys(snapshot)).toEqual([]);
    expect(
      foreignPortalSnapshotKeys({ ...snapshot, byMember: [{ memberId: "m1", seconds: 1 }], cost: { margin: "1" } }).sort(),
    ).toEqual(["byMember", "cost", "margin", "memberId"]);
  });
});

describe("redactHoursFor", () => {
  const priced: PortalSnapshot = {
    version: 1,
    computedAt: "2026-12-25T10:00:00.000Z",
    window: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z" },
    hours: {
      mode: "BILLABLE_AMOUNT",
      inPeriod: { seconds: 3600, billableSeconds: 3600, amount: "900.00", currency: "SEK" },
      toDate: { seconds: 7200, billableSeconds: 7200, amount: null, currency: null },
      budgetSeconds: null,
      budgetAmount: "5000.00",
      currency: "EUR",
    },
  };

  it("without the right to see prices, neither an amount nor what it was in is left", () => {
    const seen = redactHoursFor(priced, { team: true, budget: true, bill: false }).hours!;
    expect(seen.inPeriod).toEqual({ seconds: 3600, billableSeconds: 3600, amount: null, currency: null });
    expect([seen.budgetAmount, seen.currency]).toEqual([null, null]);
  });

  it("with it, each amount keeps its own currency", () => {
    expect(redactHoursFor(priced, { team: true, budget: true, bill: true })).toEqual(priced);
  });

  it("what a budget is for stays with its figure, and goes with it (slice 154)", () => {
    const monthly: PortalSnapshot = { ...priced, hours: { ...priced.hours!, budgetPeriod: "MONTHLY" } };
    expect(redactHoursFor(monthly, { team: true, budget: true, bill: true })).toEqual(monthly);
    for (const access of [
      { team: true, budget: false, bill: true },
      { team: true, budget: true, bill: false }, // a budget in money, for somebody who may not see money
    ]) {
      expect(Object.keys(redactHoursFor(monthly, access).hours!)).not.toContain("budgetPeriod");
    }
    // An hours budget has a figure left without the prices.
    const hours: PortalSnapshot = { ...monthly, hours: { ...monthly.hours!, budgetSeconds: 72_000, budgetAmount: null } };
    expect(redactHoursFor(hours, { team: true, budget: true, bill: false }).hours).toMatchObject({ budgetSeconds: 72_000, budgetPeriod: "MONTHLY" });
  });
});

describe("metricsWindowFor", () => {
  const zone = "Europe/Stockholm";
  const now = new Date("2026-09-25T12:00:00.000Z");
  const created = new Date("2026-08-01T08:00:00.000Z");

  it("uses the author's dates as whole local days, the end day inclusive", () => {
    const w = metricsWindowFor(
      { periodStart: "2026-09-11", periodEnd: "2026-09-24", previous: null, projectCreatedAt: created },
      zone,
      now,
    );
    // CEST: local midnight is 22:00 UTC the evening before.
    expect(w.from.toISOString()).toBe("2026-09-10T22:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-09-24T22:00:00.000Z");
  });

  it("without dates, runs from the previous post — the day after its period, else its publishing — to now", () => {
    const afterPeriod = metricsWindowFor(
      {
        periodStart: null,
        periodEnd: null,
        previous: { periodEnd: "2026-09-10", publishedAt: new Date("2026-09-11T09:00:00.000Z") },
        projectCreatedAt: created,
      },
      zone,
      now,
    );
    expect(afterPeriod.from.toISOString()).toBe("2026-09-10T22:00:00.000Z");
    expect(afterPeriod.to).toBe(now);
    const afterPublish = metricsWindowFor(
      {
        periodStart: null,
        periodEnd: null,
        previous: { periodEnd: null, publishedAt: new Date("2026-09-11T09:00:00.000Z") },
        projectCreatedAt: created,
      },
      zone,
      now,
    );
    expect(afterPublish.from.toISOString()).toBe("2026-09-11T09:00:00.000Z");
  });

  it("the first post of a project counts from the project's creation, and a window never runs backwards", () => {
    const first = metricsWindowFor({ periodStart: null, periodEnd: null, previous: null, projectCreatedAt: created }, zone, now);
    expect(first.from).toBe(created);
    const backwards = metricsWindowFor(
      { periodStart: "2026-09-20", periodEnd: null, previous: null, projectCreatedAt: created },
      zone,
      new Date("2026-09-01T00:00:00.000Z"),
    );
    expect(backwards.to.getTime()).toBe(backwards.from.getTime());
  });
});
