import { describe, expect, it } from "vitest";

import { typedWords, wordParts as partsOf } from "./words";

/** The database's half, for what these tests type: small letters, an underscore as a space. */
const wordParts = (typed: string, onlyCommon: boolean, plain = typed.toLowerCase().replaceAll("_", " ")) => partsOf(typed, plain, onlyCommon);

describe("what somebody typed, as parts of words", () => {
  it("looks for a word of three letters or more anywhere, and for a shorter one where a word begins", () => {
    expect(wordParts("nax", false)).toEqual({ begins: ["\\mnax"], found: ["nax"] });
    expect(wordParts("ab", false)).toEqual({ begins: ["\\mab"], found: ["\\mab"] });
    expect(wordParts("nya webb", false)).toEqual({ begins: ["\\mnya", "\\mwebb"], found: ["nya", "webb"] });
  });

  it("takes only a longer word for one that is in every other text", () => {
    expect(wordParts("vid", true)).toEqual({ begins: ["\\mvid\\w"], found: ["\\mvid\\w"] });
    expect(wordParts("and", true)).toEqual({ begins: ["\\mand\\w"], found: ["\\mand\\w"] });
  });

  it("splits a key, an address, a mail address and a file's name into their words", () => {
    expect(wordParts("acme-12", false).found).toEqual(["acme", "\\m12"]);
    expect(wordParts("anna@acme.se", false).found).toEqual(["anna", "acme", "\\mse"]);
    expect(wordParts("logo_v2.png", false).found).toEqual(["logo", "\\mv2", "png"]);
    // The beginning of an address stands in every other one, and says nothing.
    expect(wordParts("https://www.acme.se", false).found).toEqual(["acme", "\\mse"]);
    expect(wordParts("https", false)).toEqual({ begins: [], found: [] });
  });

  it("does not look for the word between two others that a name may write as a sign", () => {
    expect(wordParts("terms and cond", false).found).toEqual(["terms", "cond"]);
    expect(wordParts("bygg och mont", false).found).toEqual(["bygg", "mont"]);
    // By itself it is the beginning of a name.
    expect(wordParts("and", false).found).toEqual(["and"]);
  });

  it("lets nothing out but letters and digits: no typed sign is a pattern's", () => {
    for (const typed of ["a.*b", "(x+)+$", "\\d{9}", "[^a]", "***=x", "$1", "a|b", "'; --"]) {
      const { begins, found } = wordParts(typed, false);
      for (const pattern of [...begins, ...found]) expect(pattern, typed).toMatch(/^(?:\\m)?[\p{L}\p{N}]+$/u);
    }
    expect(wordParts("…!?", false)).toEqual({ begins: [], found: [] });
  });

  it("leaves the search's own signs to the search by whole words", () => {
    for (const typed of ['"new page"', "design -logo", "-logo", "logo or page", "logo OR page"]) {
      expect(wordParts(typed, false), typed).toEqual({ begins: [], found: [] });
    }
    // A dash inside a word, a word that begins with "or", and "or" with a word on one side only are none of them.
    expect(wordParts("acme-se order", false).found).toEqual(["acme", "\\mse", "order"]);
    expect(wordParts("or", false).found).toEqual(["\\mor"]);
    expect(wordParts("webb or", false).found).toEqual(["webb", "\\mor"]);
    // The first two letters of Örebro are "or" to the database, which writes them without the dots.
    expect(wordParts("Ör", false, "or").found).toEqual(["\\mor"]);
    expect(wordParts("webb ör logga", false, "webb or logga").found).toEqual(["webb", "\\mor", "logga"]);
  });

  it("stops at ten words", () => {
    expect(wordParts("aaa ".repeat(500), false).found).toHaveLength(10);
  });
});

describe("the typed text", () => {
  it("has one space between its words, and no dash by itself: that is no word to leave out", () => {
    expect(typedWords("  Acme  -  Webb ")).toBe("Acme Webb");
    expect(typedWords("Acme -- Webb -")).toBe("Acme Webb");
    expect(typedWords("Acme -Webb")).toBe("Acme -Webb");
    expect(typedWords("Acme – Webb")).toBe("Acme – Webb");
    expect(typedWords(" - ")).toBe("");
  });
});
