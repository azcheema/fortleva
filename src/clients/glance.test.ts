import { describe, expect, it, vi } from "vitest";

// The read itself is proven against the database (`glance.dbtest.ts`).
vi.mock("@/db", () => ({ withTenant: vi.fn() }));
vi.mock("@/authz/authorize", () => ({ assertInScope: vi.fn(), scopeWhere: vi.fn() }));
vi.mock("@/entitlements/resolver", () => ({ accessibleCodes: vi.fn(), moduleOpenForMember: vi.fn(), requireAccess: vi.fn() }));
vi.mock("@/modules/contracts", () => ({ readClientContracts: vi.fn() }));
vi.mock("@/modules/invoicing", () => ({ readClientInvoices: vi.fn() }));
vi.mock("@/modules/vault", () => ({ openLoginAsks: vi.fn(), sealedAsksToAnswer: vi.fn() }));
vi.mock("@/modules/work/triage-lane", () => ({ triageWaitingWhere: vi.fn() }));
vi.mock("@/modules/work/update-reminders", () => ({ readUpdateSchedules: vi.fn() }));
vi.mock("@/preferences/service", () => ({ readPreferences: vi.fn() }));
vi.mock("@/projects/glance", () => ({}));
vi.mock("./service", () => ({ inScope: vi.fn() }));

import { agreementGlance } from "./glance";

const TODAY = "2027-03-10";
const day = (iso: string | null) => (iso === null ? null : new Date(`${iso}T00:00:00Z`));
const agreement = (name: string, over: { status?: string; renews?: string; ends?: string } = {}) => ({
  name,
  status: over.status ?? "ACTIVE",
  renewsAt: day(over.renews ?? null),
  endsAt: day(over.ends ?? null),
});

describe("agreementGlance", () => {
  it("tells a client who buys nothing from one whose agreements are over", () => {
    expect(agreementGlance([], TODAY)).toEqual({ any: false, active: 0, next: null });
    expect(agreementGlance([agreement("Hosting", { status: "ENDED", renews: "2027-04-01" })], TODAY)).toEqual({ any: true, active: 0, next: null });
  });

  it("counts one that runs without any day, and one on its last day, and no more after it", () => {
    expect(agreementGlance([agreement("Care")], TODAY)).toEqual({ any: true, active: 1, next: null });
    expect(agreementGlance([agreement("Care", { ends: TODAY })], TODAY)).toEqual({ any: true, active: 1, next: { name: "Care", what: "ends", on: TODAY } });
    expect(agreementGlance([agreement("Care", { ends: "2027-03-09" })], TODAY)).toEqual({ any: true, active: 0, next: null });
  });

  it("names the nearest day from today on, whichever agreement has it", () => {
    const three = [agreement("Hosting", { renews: "2027-05-01" }), agreement("Care", { ends: "2027-04-02" }), agreement("Domain", { renews: "2027-04-01" })];
    expect(agreementGlance(three, TODAY)).toEqual({ any: true, active: 3, next: { name: "Domain", what: "renews", on: "2027-04-01" } });
  });

  it("never names a renewal that has passed, or one that its own end comes before", () => {
    expect(agreementGlance([agreement("Hosting", { renews: "2027-03-09" })], TODAY).next).toBeNull();
    expect(agreementGlance([agreement("Hosting", { renews: "2027-05-01", ends: "2027-04-15" })], TODAY).next).toEqual({ name: "Hosting", what: "ends", on: "2027-04-15" });
  });
});
