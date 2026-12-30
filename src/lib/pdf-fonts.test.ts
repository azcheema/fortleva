import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * A LINE'S HEIGHT STANDS BESIDE ITS SIZE, in every style of every PDF (slice 159).
 * react-pdf works `lineHeight: 1.45` out as it reads the style, against the size
 * in that very style, and against 18 where it names none. With the size on the
 * page alone, the text of each contract and monthly report stood at 26 points a
 * line and not at 14.5, and nothing said so but the paper.
 */
describe("the PDFs' styles", () => {
  const sheets = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".tsx") && !file.startsWith("generated/"))
    .map((file) => ({ file, text: readFileSync(`src/${file}`, "utf8") }))
    .filter(({ text }) => text.includes("StyleSheet.create("));

  it("are found: the invoice, the contract, the monthly report and its texts", () => {
    expect(sheets.length).toBeGreaterThanOrEqual(4);
  });

  it.each(sheets)("$file names a size wherever it sets a line's height", ({ text }) => {
    const styles = text.match(/\{[^{}]*\blineHeight\s*:[^{}]*\}/g) ?? [];
    expect(styles.length).toBeGreaterThan(0);
    expect(styles.filter((style) => !/\bfontSize\s*:/.test(style))).toEqual([]);
  });
});
