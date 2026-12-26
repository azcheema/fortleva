import { describe, expect, it } from "vitest";

import enMessages from "@/messages/en.json";
import svMessages from "@/messages/sv.json";

import { SIGN_IN_WINDOW_MONTHS, signInState, signInWindowStart } from "./sign-in-window";

const NOW = new Date("2026-09-29T10:00:00Z");
const SINCE = signInWindowStart(NOW);

describe("the Contacts tab's sign-in window", () => {
  it("is twelve calendar months, which is what the copy says", () => {
    // SECURITY.md §7 keeps auth events 12 months, and both catalogues
    // say "a year". Change one and this fails until the others follow.
    expect(SIGN_IN_WINDOW_MONTHS).toBe(12);
    expect(enMessages.clients.contacts.signIn.notWithinYear).toBe("Not signed in for a year");
    expect(svMessages.clients.contacts.signIn.notWithinYear).toBe("Inte inloggad på ett år");
    expect(SINCE.toISOString()).toBe("2025-09-29T10:00:00.000Z");
  });
});

describe("signInState", () => {
  const recent = new Date("2026-03-01T00:00:00Z");
  const old = new Date("2025-01-01T00:00:00Z");
  const contact = (createdAt: Date, activatedAt: Date | null, portalStatus: string) => ({
    createdAt,
    activatedAt,
    portalStatus,
  });

  it("shows the newest sign-in whenever there is one, whatever the status", () => {
    const at = new Date("2026-09-12T08:00:00Z");
    for (const portalStatus of ["ACTIVE", "SUSPENDED", "REVOKED", "NO_ACCESS"]) {
      expect(signInState(contact(old, old, portalStatus), { signIn: at }, SINCE)).toEqual({ kind: "at", at });
    }
  });

  it("asked in: says whether the link still opens, whatever happened before", () => {
    const at = new Date("2026-09-12T08:00:00Z");
    const until = new Date("2026-10-01T10:00:00Z");
    for (const [created, activated] of [[old, null], [old, old], [recent, recent]] as const) {
      const invited = contact(created, activated, "INVITED");
      expect(signInState(invited, { signIn: at, visit: at, invitedUntil: until }, SINCE)).toEqual({ kind: "invited", until });
      expect(signInState(invited, { signIn: at, visit: at }, SINCE)).toEqual({ kind: "inviteOver" });
    }
    // Only theirs: nobody else is waiting for one.
    expect(signInState(contact(old, old, "ACTIVE"), { signIn: at, invitedUntil: until }, SINCE)).toEqual({ kind: "at", at });
  });

  it("says Last visit once they have come back without signing in, and names the later of the two", () => {
    const signIn = new Date("2026-04-02T08:00:00Z");
    const visit = new Date("2026-09-12T08:00:00Z");
    const active = contact(old, old, "ACTIVE");
    expect(signInState(active, { signIn, visit }, SINCE)).toEqual({ kind: "visit", at: visit });
    // The sign-in itself, written a moment apart by two clocks, either way round.
    for (const ms of [-900, 0, 900]) {
      const session = new Date(signIn.getTime() + ms);
      expect(signInState(active, { signIn, visit: session }, SINCE)).toEqual({ kind: "at", at: signIn });
    }
    // Signed in again since: the older session on another device says nothing.
    expect(signInState(active, { signIn: visit, visit: signIn }, SINCE)).toEqual({ kind: "at", at: visit });
    // Signed in more than a year ago, and here last week.
    expect(signInState(active, { visit }, SINCE)).toEqual({ kind: "visit", at: visit });
  });

  it("says nothing for a contact who was never given access", () => {
    expect(signInState(contact(old, null, "NO_ACCESS"), {}, SINCE)).toEqual({ kind: "none" });
    expect(signInState(contact(recent, null, "NO_ACCESS"), {}, SINCE)).toEqual({ kind: "none" });
  });

  it("says Never for anybody who never accepted an invitation, however old the record", () => {
    expect(signInState(contact(old, null, "REVOKED"), {}, SINCE)).toEqual({ kind: "never" });
  });

  it("says Never for an accepted contact only when their whole life is inside the window", () => {
    expect(signInState(contact(recent, recent, "ACTIVE"), {}, SINCE)).toEqual({ kind: "never" });
    // The boundary itself is inside: `>=`.
    expect(signInState(contact(SINCE, SINCE, "ACTIVE"), {}, SINCE)).toEqual({ kind: "never" });
  });

  it("says 'not for a year' when the log can no longer prove Never", () => {
    for (const portalStatus of ["ACTIVE", "SUSPENDED", "REVOKED"]) {
      expect(signInState(contact(old, old, portalStatus), {}, SINCE)).toEqual({ kind: "notWithin" });
    }
    // A re-invite's acceptance stamps `activatedAt` afresh, so a RECENT
    // `activatedAt` on an old record proves nothing about the first spell.
    expect(signInState(contact(old, recent, "ACTIVE"), {}, SINCE)).toEqual({ kind: "notWithin" });
  });
});
