import { describe, expect, it } from "vitest";

import { freeKey, KEY_MAX, keyFromName } from "./project-key";
// `PROJECT_KEY_RE` to the letter (task-list-plan.test.ts holds the two together).
import { TASKS_PROJECT_KEY_RE } from "./task-list-plan";

describe("a short name made from a project's name", () => {
  it.each([
    ["Acme website", "ACME"],
    ["acme.se", "ACME"],
    ["Naxdor", "NAXDOR"],
    ["Bergströms bageri", "BERG"],
    ["Åre skidskola", "ARE"],
    ["  Webbplats 2027", "WEBB"],
    ["Ørsted kampanj", "ORSTED"],
    ["Æblehaven", "AEBL"],
    ["Łódź portal", "LODZ"],
    ["3D-visning", "VISN"],
    ["2027 års kampanj", "ARS"],
    ["R&D", "R"],
    ["東京", "P"],
    ["2027", "P"],
    ["", ""],
    ["   ", ""],
  ])("%s gives %s", (name, key) => {
    expect(keyFromName(name)).toBe(key);
  });

  it("is always one a project can have", () => {
    for (const name of ["Acme", "x", "ÅÄÖ åäö", "!!!", "123 abc", "ﬁnal", "a".repeat(5000), "ß", "İstanbul", "ⅷ", "ß-ö"]) {
      expect(keyFromName(name), name).toMatch(TASKS_PROJECT_KEY_RE);
    }
  });

  it("takes the first number that is free, within the length", () => {
    expect(freeKey("ACME", new Set())).toBe("ACME");
    expect(freeKey("ACME", new Set(["ACME"]))).toBe("ACME2");
    expect(freeKey("ACME", new Set(["ACME", "ACME2", "ACME4"]))).toBe("ACME3");
    const taken = new Set(["WEBBSIDA", ...Array.from({ length: 98 }, (_, i) => (i + 2 < 10 ? `WEBBSID${i + 2}` : `WEBBSI${i + 2}`))]);
    const next = freeKey("WEBBSIDA", taken);
    expect(next).toBe("WEBBS100");
    expect(next).toMatch(TASKS_PROJECT_KEY_RE);
    expect(next.length).toBeLessThanOrEqual(KEY_MAX);
  });
});
