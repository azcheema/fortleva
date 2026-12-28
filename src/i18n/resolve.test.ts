import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WHOSE PORTAL A REQUEST DRAWS (slice 151; founder decision C119 (a)). Somebody
 * who works at one agency and is the client of another has both sign-ins in the
 * same browser, and a page that named the wrong one would tell a client that they
 * belong to somebody else's customers.
 */
const now = vi.hoisted(() => ({
  askedFor: null as string | null,
  member: null as { user: object } | null,
  contact: null as { user: { tenantId: string } } | null,
  lookedThrough: null as { tenantId: string } | null,
}));
const AGENCIES: Readonly<Record<string, string>> = { theirs: "Byrån de är kund hos", viewed: "Byrån man ser igenom" };

vi.mock("next/headers", () => ({ headers: async () => new Headers(now.askedFor === null ? {} : { "x-flv-asked-for": now.askedFor }) }));
vi.mock("@/auth/session", () => ({ getMemberSession: async () => now.member, getPortalSession: async () => now.contact }));
vi.mock("@/members/tenant-context", () => ({ getActiveMembership: async () => ({ tenantName: "Byrån de jobbar på" }) }));
vi.mock("@/clients/view-as-context", () => ({
  isViewAsRequest: async () => now.lookedThrough !== null,
  resolveViewAsTarget: async () => now.lookedThrough,
}));
vi.mock("@/portal/agency", () => ({
  agencyFace: async (tenantId: string) => {
    if (!(tenantId in AGENCIES)) throw new Error("no such workspace");
    return { name: AGENCIES[tenantId], replyTo: null, privacyUrl: null };
  },
}));
vi.mock("@/preferences/service", () => ({ isTimezone: () => false, readPreferences: async () => null }));
vi.mock("@/db", () => ({ withTenant: async () => null }));

import { resolveAgencyName } from "./resolve";

beforeEach(() => {
  Object.assign(now, { askedFor: null, member: { user: {} }, contact: { user: { tenantId: "theirs" } }, lookedThrough: null });
});

describe("the agency a page is named after, with two sign-ins in one browser", () => {
  it("is the one they are a client of on the portal's pages, and the one they work at on every other", async () => {
    for (const page of ["/portal", "/portal/files", "/portal?x=1"]) {
      now.askedFor = page;
      expect(await resolveAgencyName(), page).toBe("Byrån de är kund hos");
    }
    for (const page of ["/projects/WEB/portal", "/home", "/portals"]) {
      now.askedFor = page;
      expect(await resolveAgencyName(), page).toBe("Byrån de jobbar på");
    }
  });

  it("is the looked-through client's agency under View-as, whatever else is signed in", async () => {
    now.askedFor = "/view-as";
    now.lookedThrough = { tenantId: "viewed" };
    expect(await resolveAgencyName()).toBe("Byrån man ser igenom");
  });

  it("is nobody's with nobody signed in, nor when it cannot be read", async () => {
    Object.assign(now, { askedFor: "/portal/files", member: null, contact: null });
    expect(await resolveAgencyName()).toBeNull();
    now.askedFor = "/home";
    expect(await resolveAgencyName()).toBeNull();
    Object.assign(now, { askedFor: "/portal/files", contact: { user: { tenantId: "gone" } } });
    expect(await resolveAgencyName()).toBeNull();
  });
});
