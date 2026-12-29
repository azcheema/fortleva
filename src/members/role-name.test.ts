import { describe, expect, it } from "vitest";

import { asRead, isBuiltInName } from "./role-name";

const joined = (at: number, sign: number, word: string) => word.slice(0, at) + String.fromCodePoint(sign) + word.slice(at);

describe("a role's name, as it is read", () => {
  it("is a built-in one's in either language, whatever its capitals, its accents' signs and what nobody sees", () => {
    for (const name of [
      "Owner", "owner", "Manager", "Admin", "Employee", "\u00C4gare", "\u00E4gare", "Chef", "Administrat\u00F6r", "Medarbetare",
      "A\u0308gare", // the two dots as a sign of their own
      joined(3, 0x200d, "Employee"), // a joiner
      joined(5, 0xad, "Owner"), // a soft hyphen
      joined(2, 0x2800, "Owner"), // braille with no dots, which Unicode counts among what is seen
      joined(0, 0x2800, " Owner"),
      joined(3, 0xfff9, "Admin"), // a sign that only steers the text
      "\uFF2F\uFF57\uFF4E\uFF45\uFF52", // full width
    ]) {
      expect(isBuiltInName(name), name).toBe(true);
    }
  });

  it("is its own with another letter in it", () => {
    for (const name of ["Agare", "Co-owner", "Employees", "Projektledare", "Bokf\u00F6ring"]) expect(isBuiltInName(name), name).toBe(false);
    expect(asRead("Bookkeeper")).toBe(asRead("bookKeeper"));
    expect(asRead("Book keeper")).not.toBe(asRead("Bookkeeper"));
    expect(asRead(String.fromCodePoint(0x2800, 0x2800))).toBe("");
  });
});
