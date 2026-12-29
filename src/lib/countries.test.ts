import { describe, expect, it } from "vitest";

import { COUNTRY_CODES, countryName, countryOptions } from "./countries";

describe("the countries", () => {
  it("are 250 different codes of two capitals, each with a name in both languages", () => {
    expect(new Set(COUNTRY_CODES).size).toBe(250);
    expect(COUNTRY_CODES).toHaveLength(250);
    for (const code of COUNTRY_CODES) {
      expect(code).toMatch(/^[A-Z]{2}$/);
      for (const locale of ["en", "sv"]) expect([code, countryName(code, locale) === code]).toEqual([code, false]);
    }
  });

  it("are named in the reader's language, and what is no code stands as it was written", () => {
    expect([countryName("SE", "en"), countryName("SE", "sv")]).toEqual(["Sweden", "Sverige"]);
    expect(countryName("DE", "sv")).toBe("Tyskland");
    expect(countryName("Sverige", "sv")).toBe("Sverige");
    expect(countryName("", "en")).toBe("");
  });

  it("stand in the reader's own alphabet", () => {
    const sv = countryOptions("sv", null).map((o) => o.label);
    expect(sv).toHaveLength(250);
    expect(sv[0]).toBe("Afghanistan");
    // Å and Ö come after Z in Swedish, and among A and O in English.
    const after = (a: string, b: string) => expect(sv.indexOf(a), a).toBeGreaterThan(sv.indexOf(b));
    after("Åland", "Zimbabwe");
    after("Österrike", "Åland");
    const en = countryOptions("en", null).map((o) => o.label);
    expect(en.indexOf("Åland Islands")).toBeLessThan(en.indexOf("Belgium"));
  });

  it("keep the stored one under the name the server gave it, whatever this runtime calls it", () => {
    const options = countryOptions("en", { code: "TR", name: "The server's name" });
    expect(options.filter((o) => o.value === "TR")).toEqual([{ value: "TR", label: "The server's name" }]);
    expect(options).toHaveLength(250);
  });

  it("keep a stored text that is no code as a choice of its own", () => {
    const options = countryOptions("sv", { code: "SVERIGE", name: "SVERIGE" });
    expect(options).toHaveLength(251);
    expect(options.find((o) => o.value === "SVERIGE")).toEqual({ value: "SVERIGE", label: "SVERIGE" });
  });
});
