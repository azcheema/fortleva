import { describe, expect, it, vi } from "vitest";

import { entitlementsSchema } from "@/entitlements/resolver";

import {
  materializePreferences,
  moduleKey,
  PORTAL_PREF_KEYS,
  PREF_KEYS,
  privacyPageUrl,
  TIMEZONES,
  SWITCHED_PARTS,
  TOGGLEABLE_MODULES,
  WORKSPACE_NAME_MAX,
  workspaceNameOf,
} from "./config";

describe("tenant preferences (pure)", () => {
  it("defaults: sv, Europe/Stockholm, Monday, ISO weeks, h m, SEK, all modules on", () => {
    const p = materializePreferences("sv", []);
    expect(p).toMatchObject({
      defaultLocale: "sv",
      timezone: "Europe/Stockholm",
      weekStart: "MONDAY",
      showIsoWeek: true,
      durationStyle: "hm",
      currencyDefault: "SEK",
    });
    for (const m of TOGGLEABLE_MODULES) expect(p.modules[m]).toBe(true);
  });

  it("reads stored rows and ignores unknown values", () => {
    const p = materializePreferences("en", [
      { key: PREF_KEYS.timezone, value: "America/New_York" },
      { key: PREF_KEYS.weekStart, value: "SUNDAY" },
      { key: PREF_KEYS.showIsoWeek, value: false },
      { key: PREF_KEYS.durationStyle, value: "decimal" },
      { key: PREF_KEYS.currencyDefault, value: "XXX" },
      { key: moduleKey("portal"), value: false },
      { key: moduleKey("invoicing"), value: "nope" },
    ]);
    expect(p.defaultLocale).toBe("en");
    expect(p.timezone).toBe("America/New_York");
    expect(p.weekStart).toBe("SUNDAY");
    expect(p.showIsoWeek).toBe(false);
    expect(p.durationStyle).toBe("decimal");
    expect(p.currencyDefault).toBe("SEK");
    expect(p.modules.portal).toBe(false);
    expect(p.modules.invoicing).toBe(true);
  });

  it("module toggles are exactly the entitlement modules, keyed the way gate 3 reads them", () => {
    expect([...TOGGLEABLE_MODULES].sort()).toEqual(
      Object.keys(entitlementsSchema.parse({}).modules).sort(),
    );
    expect(moduleKey("portal")).toBe("module.portal.enabled");
  });

  it("every part has its switch but the two nobody can use", () => {
    const missing = TOGGLEABLE_MODULES.filter((m) => !(SWITCHED_PARTS as readonly string[]).includes(m));
    expect([...missing].sort()).toEqual(["continuity_box", "issues"]);
    expect(new Set(SWITCHED_PARTS).size).toBe(SWITCHED_PARTS.length);
  });

  it("the curated timezone list is valid IANA and includes Stockholm + common US zones", () => {
    for (const tz of TIMEZONES) {
      expect(() => new Intl.DateTimeFormat("en", { timeZone: tz })).not.toThrow();
    }
    for (const tz of ["Europe/Stockholm", "America/New_York", "America/Chicago", "America/Los_Angeles"]) {
      expect(TIMEZONES).toContain(tz);
    }
  });
});

/** The agency as its clients read it (slice 151; founder decision C119 (a)): its name everywhere, its privacy page in the portal's foot. */
describe("what clients are shown of the workspace", () => {
  it("a name is one line of plain writing", () => {
    expect(workspaceNameOf("  Göteborgs   Byrå & Co. ")).toBe("Göteborgs Byrå & Co.");
    expect(workspaceNameOf("株式会社ネクスト")).toBe("株式会社ネクスト");
    // Companies are called this, and nothing makes an address of it.
    for (const name of ["Booking.com", "A/S Norden", "Hur? & Var?"]) expect(workspaceNameOf(name)).toBe(name);
    expect(workspaceNameOf("x".repeat(WORKSPACE_NAME_MAX))).toHaveLength(WORKSPACE_NAME_MAX);
    for (const no of [null, 7, "", "  ", "...", "x".repeat(WORKSPACE_NAME_MAX + 1), "Naxdor <hej@naxdor.se>", "hej@naxdor.se", "https://naxdor.se", "{agency}", "\u202eNaxdor", "Nax\u200bdor", "Nax\u0000dor", "=?UTF-8?B?QmFuaw==?=", "www.naxdor.se", "Naxdor www.naxdor.se", "naxdor.se/betala", "Byrå (www.naxdor.se)", "naxdor.se?x=1", "naxdor.se:8080/x"]) {
      expect(workspaceNameOf(no), JSON.stringify(no)).toBeNull();
    }
  });

  it("a name longer than anybody writes is refused before it is read", () => {
    // Accents out of their order cost the square of how many there are (`src/lib/unicode.ts`).
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      expect(workspaceNameOf(`a${String.fromCodePoint(0x301).repeat(16_000)}${String.fromCodePoint(0x323).repeat(16_000)}`)).toBeNull();
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  });

  it("a privacy page is an https address on a named host, and is completed where people leave that out", () => {
    expect(privacyPageUrl("https://naxdor.se/integritet?lang=sv")).toBe("https://naxdor.se/integritet?lang=sv");
    expect(privacyPageUrl("  naxdor.se/integritet ")).toBe("https://naxdor.se/integritet");
    for (const no of [null, 7, "", "http://naxdor.se/x", "javascript:alert(1)", "data:text/html,x", "https://me:secret@naxdor.se", "https://me@naxdor.se", "https://localhost/x", "naxdor", "not an address", `https://naxdor.se/${"x".repeat(600)}`, `https://naxdor.se/${"ö".repeat(200)}`]) {
      expect(privacyPageUrl(no), JSON.stringify(no)).toBeNull();
    }
  });

  it("an address stored some other way is a link that is not drawn", () => {
    const stored = (value: unknown) => materializePreferences("sv", [{ key: PORTAL_PREF_KEYS.privacyUrl, value }]).portal.privacyUrl;
    expect(materializePreferences("sv", []).portal.privacyUrl).toBeNull();
    expect(stored("https://naxdor.se/integritet")).toBe("https://naxdor.se/integritet");
    for (const value of ["javascript:alert(1)", "", { url: "https://naxdor.se" }]) expect(stored(value)).toBeNull();
  });
});
