import { describe, expect, it, vi } from "vitest";

// The read's own gates are proven against the database (`glance.dbtest.ts`).
vi.mock("@/db", () => ({ withTenant: vi.fn() }));
vi.mock("@/authz/authorize", () => ({ assertInScope: vi.fn() }));
vi.mock("@/entitlements/resolver", () => ({ accessibleCodes: vi.fn(), moduleOpenForMember: vi.fn(), requireAccess: vi.fn() }));
vi.mock("@/modules/time/budgets", () => ({ activeBudgetBurns: vi.fn() }));
vi.mock("@/modules/vault", () => ({ openLoginAsks: vi.fn() }));

import { milestoneGlance, nobodyLeads, planGlance, seesAllThatWaits, versionGlance, type ProjectGlance } from "./glance";

const TODAY = "2026-12-28";
const milestone = (name: string, status: string, due: string | null) => ({
  name,
  status,
  dueAt: due === null ? null : new Date(`${due}T00:00:00Z`),
});

describe("milestoneGlance", () => {
  it("has nothing to say of a project without milestones", () => {
    expect(milestoneGlance([], TODAY)).toEqual({ next: null, reached: 0, total: 0, late: [] });
  });

  it("names the nearest day ahead, today's included, whatever the project's order", () => {
    const design = milestone("Design", "DONE", "2026-11-01");
    const launch = milestone("Launch", "PLANNED", "2027-02-01");
    const texts = milestone("Texts", "IN_PROGRESS", TODAY);
    const g = milestoneGlance([design, launch, texts], TODAY);
    expect(g.next).toBe(texts);
    expect([g.reached, g.total]).toEqual([1, 3]);
    expect(g.late).toEqual([]);
  });

  it("keeps the project's order between two on one day", () => {
    const a = milestone("A", "PLANNED", "2027-01-10");
    const b = milestone("B", "PLANNED", "2027-01-10");
    expect(milestoneGlance([b, a], TODAY).next).toBe(b);
  });

  it("falls back on the first one still open when no day is ahead", () => {
    const passed = milestone("Design", "IN_PROGRESS", "2026-12-01");
    const undated = milestone("Build", "PLANNED", null);
    expect(milestoneGlance([passed, undated], TODAY).next).toBe(passed);
    expect(milestoneGlance([undated, passed], TODAY).next).toBe(undated);
    // One with a day ahead goes before both.
    const ahead = milestone("Launch", "PLANNED", "2027-03-01");
    expect(milestoneGlance([passed, undated, ahead], TODAY).next).toBe(ahead);
  });

  it("counts a cancelled one nowhere, and one on hold as open but never as late", () => {
    const cancelled = milestone("Old", "CANCELLED", "2026-12-01");
    const paused = milestone("Shop", "PAUSED", "2026-12-01");
    const late = milestone("Texts", "PLANNED", "2026-12-27");
    const g = milestoneGlance([cancelled, paused, late], TODAY);
    expect([g.reached, g.total]).toEqual([0, 2]);
    expect(g.late).toEqual([late]);
  });

  it("is all reached when nothing is open", () => {
    const g = milestoneGlance([milestone("Design", "DONE", null), milestone("Old", "CANCELLED", null)], TODAY);
    expect(g).toEqual({ next: null, reached: 1, total: 1, late: [] });
  });
});

/** Paused, or over: such a project owes nobody anything by its own plan. */
const AT_REST = ["PAUSED", "COMPLETED", "CANCELLED", "ARCHIVED"];

describe("planGlance", () => {
  const late = milestone("Texts", "PLANNED", "2026-12-27");
  const plan = (status: string, launch: string | null) =>
    planGlance({ status, launchDate: launch === null ? null : new Date(`${launch}T00:00:00Z`), milestones: [late] }, TODAY);

  it("says that the launch day has passed, from the day after it on", () => {
    expect(plan("ACTIVE", "2026-12-27").launch).toBe("2026-12-27");
    expect(plan("PLANNED", "2026-12-27").launch).toBe("2026-12-27");
    for (const launch of [TODAY, "2027-01-10", null]) expect([launch, plan("ACTIVE", launch).launch]).toEqual([launch, null]);
  });

  it("lists the milestones past their day, and says none of a project that is paused or over", () => {
    expect(plan("ACTIVE", null).milestones).toEqual([late]);
    for (const status of AT_REST) expect([status, plan(status, "2026-12-01")]).toEqual([status, { launch: null, milestones: [] }]);
  });
});

describe("seesAllThatWaits", () => {
  const none = { count: 0, named: [] };
  const seen: Pick<ProjectGlance, "tasks" | "files" | "logins" | "updates"> = {
    tasks: { open: 0, doing: 0, done: 0, late: 0, withClient: 0, handedBack: none, mayAdd: false },
    files: { asked: none, sentBack: none },
    logins: { waiting: 0, stuck: 0 },
    updates: { mayWrite: false },
  };
  const project = { status: "ACTIVE", waitingRequests: 0, leadMemberId: "somebody", caps: { edit: false } };

  it("is so only for a reader from whom no kind is left out", () => {
    expect(seesAllThatWaits(project, seen)).toBe(true);
    for (const kind of ["tasks", "files", "logins", "updates"] as const) {
      expect([kind, seesAllThatWaits(project, { ...seen, [kind]: null })]).toEqual([kind, false]);
    }
    expect(seesAllThatWaits({ ...project, waitingRequests: null }, seen)).toBe(false);
  });

  it("is not so for somebody who is not told that nobody leads the project", () => {
    const nobody = { ...project, leadMemberId: null };
    expect(seesAllThatWaits(nobody, seen)).toBe(false);
    // Whoever can choose a lead is told. Of a project that is paused or over nobody is.
    expect(seesAllThatWaits({ ...nobody, caps: { edit: true } }, seen)).toBe(true);
    for (const status of AT_REST) {
      expect([status, nobodyLeads({ status, leadMemberId: null }), seesAllThatWaits({ ...nobody, status }, seen)]).toEqual([status, false, true]);
    }
  });
});

describe("versionGlance", () => {
  const version = (name: string, approvalStatus: string, over: Partial<{ status: string; decided: string; created: string }> = {}) => ({
    name,
    approvalStatus,
    status: over.status ?? "DRAFT",
    approvalDecidedAt: over.decided ? new Date(over.decided) : null,
    createdAt: new Date(over.created ?? "2026-12-01T09:00:00Z"),
  });

  it("tells what waits for the client's answer from what they sent back", () => {
    const asked = version("1.1", "PENDING");
    const back = version("1.0", "CHANGES_REQUESTED", { decided: "2026-12-10T09:00:00Z" });
    const all = [asked, back, version("0.9", "APPROVED", { decided: "2026-11-10T09:00:00Z" }), version("2.0", "NOT_REQUESTED")];
    // 2.0 and 1.1 were made before the answer: the changes are still to be made.
    expect(versionGlance(all, true)).toEqual({ asked: [asked], sentBack: [back] });
    // With the portal off the client sees no question, and what they said before is still to be done.
    expect(versionGlance(all, false)).toEqual({ asked: [], sentBack: [back] });
  });

  it("is done with a sent-back one once it is launched, or a newer one is made", () => {
    const back = version("1.0", "CHANGES_REQUESTED", { decided: "2026-12-10T09:00:00Z" });
    expect(versionGlance([{ ...back, status: "SHIPPED" }], true).sentBack).toEqual([]);
    expect(versionGlance([back, version("1.1", "NOT_REQUESTED", { created: "2026-12-11T09:00:00Z" })], true).sentBack).toEqual([]);
  });
});
