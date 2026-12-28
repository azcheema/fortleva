import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { normalized, streamSafe } from "./unicode";

const sign = (...points: number[]): string => String.fromCodePoint(...points);
const FORMS = ["NFC", "NFD", "NFKD"] as const;
const WRITTEN = "Förfrågan från Åsa: naïve café, Łódź, Việt Nam, Ἀθῆναι, हिन्दी, ประเทศไทย, 한국어, ﾊﾞﾅﾅ";

/** The longest stretch without the sign, in letters and marks. */
const longest = (text: string, between = 0x34f): number =>
  Math.max(...text.split(sign(between)).map((part) => [...part].length));

/** What is asked of a font here, in the names its own file has for it. */
type OpenFont = {
  readonly characterSet: readonly number[];
  readonly glyphForCodePoint: (point: number) => { readonly id: number };
  readonly GDEF: {
    readonly glyphClassDef: {
      readonly classRangeRecord: readonly { readonly start: number; readonly end: number; readonly class: number }[];
    };
  };
};

/** Every source file that is no test, with its text. */
const sources = (): readonly { file: string; text: string }[] =>
  readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.tsx?$/.test(file) && !/\.(?:db)?test\.tsx?$/.test(file) && !file.startsWith("generated/"))
    .map((file) => ({ file, text: readFileSync(`src/${file}`, "utf8") }));

describe("a text in one of Unicode's normal forms", () => {
  it("is what the built-in gives, for what people write", () => {
    for (const form of FORMS) {
      for (const text of [WRITTEN, WRITTEN.normalize("NFD")]) expect(normalized(text, form)).toBe(text.normalize(form));
    }
  });

  it.each([
    // Two marks that have to change places, 50,000 times: two seconds with the built-in alone, nine for twice as many.
    ["marks", [0x315, 0x327]],
    ["a Japanese sign that becomes a mark", [0x315, 0xff9e]],
    // Letters that join to the one before them: seconds for a megabyte.
    ["Kirat Rai vowels", [0x16d67, 0x16d67]],
    ["Korean vowels between marks that join", [0x1161, 0x113c2, 0x113c2]],
    ["Korean endings", [0x11a8, 0x113c2, 0x113c2]],
  ])("takes no longer for a text made to be slow: %s", (_, points) => {
    const crafted = `a${sign(...points).repeat(50_000)}`;
    for (const form of FORMS) {
      const once = normalized(crafted, form);
      expect(longest(once)).toBeLessThanOrEqual(31);
      expect(normalized(once, form)).toBe(once);
    }
  });

  it("knows every sign that joins to the one before it, or is moved past it", () => {
    // The list in `unicode.ts` is typed by hand, and Unicode grows.
    const back = new Set<string>();
    const inParts: [string, readonly string[]][] = [];
    for (let point = 0; point <= 0x10ffff; point += 1) {
      if (point >= 0xd800 && point <= 0xdfff) continue;
      const one = sign(point);
      if (/^\p{M}+$/u.test(one.normalize("NFKD"))) back.add(one);
      const apart = [...one.normalize("NFD")];
      if (apart.length > 1) {
        back.add(apart.at(-1)!);
        inParts.push([one, apart]);
      }
    }
    // …and what comes apart into nothing but such.
    for (const [one, apart] of inParts) if (apart.every((part) => back.has(part))) back.add(one);
    expect(back.size).toBeGreaterThan(2000);
    const missed = [...back].filter((one) => !normalized(one.repeat(31), "NFC").includes(sign(0x34f)));
    expect(missed.map((one) => one.codePointAt(0)!.toString(16))).toEqual([]);
  });

  it("is made here and nowhere else in the source", () => {
    expect(sources().filter(({ text }) => /\.normalize\(/.test(text)).map(({ file }) => file)).toEqual(["lib/unicode.ts"]);
  });
});

describe("a value for a library that normalises by itself", () => {
  it("is as it was, for what people write", () => {
    const day = new Date(0);
    const print = { title: WRITTEN, total: 125_000n, day, note: null, lines: [{ text: "Åsa", count: 2, sold: true }, "한국어"] };
    const safe = streamSafe(print);
    expect(safe).toEqual(print);
    expect(safe.day).toBe(day);
  });

  it("has the sign in every long row, however deep the text lies", () => {
    const row = `a${sign(0xf82, 0xf84).repeat(1000)}`;
    // One that was normalised before it was stored has the other sign already, which a font reads on over.
    const stored = normalized(row, "NFC");
    const safe = streamSafe({ body: { content: [{ text: row }] }, names: [stored] });
    for (const [text, was] of [[safe.body.content[0]!.text, row], [safe.names[0]!, stored]] as const) {
      expect(longest(text, 0x200b)).toBe(31);
      expect(text.replaceAll(sign(0x200b), "")).toBe(was);
      expect(streamSafe(text)).toBe(text);
    }
  });

  it("makes two long names quick to compare, and a client's and a project's are stored so", () => {
    const accents = sign(0x315, 0x327).repeat(50_000);
    const [one, other] = [`x${accents}`, `x${sign(0x301)}${accents}`].map((name) => streamSafe(name));
    const began = performance.now();
    expect(one!.localeCompare(other!)).not.toBe(0);
    // Some milliseconds, and seconds for the built-in alone.
    expect(performance.now() - began).toBeLessThan(1500);
    expect(readFileSync("src/clients/service.ts", "utf8")).toContain("const s = streamSafe(v).trim();");
    // A client's, a client person's and a project's: where one is made, and where it is changed.
    const cleaned = (file: string) => readFileSync(file, "utf8").match(/\bclean\((?:input|patch)\.name\)/g)?.length;
    expect([cleaned("src/clients/service.ts"), cleaned("src/projects/service.ts")]).toEqual([4, 2]);
  });

  it("knows every sign that our PDFs' own fonts count as a mark", () => {
    // Asked of the font package that the PDF library itself uses.
    const library = createRequire(createRequire(import.meta.url).resolve("@react-pdf/renderer"));
    const { create } = createRequire(library.resolve("@react-pdf/font"))("fontkit") as { create: (file: Buffer) => OpenFont };
    const folder = "src/modules/invoicing/pdf/fonts";
    const files = readdirSync(folder).filter((file) => file.endsWith(".ttf"));
    expect(files).toHaveLength(4);
    for (const file of files) {
      const font = create(readFileSync(`${folder}/${file}`));
      const marks = font.GDEF.glyphClassDef.classRangeRecord.filter((range) => range.class === 3);
      const counted = font.characterSet.filter((point) => {
        const { id } = font.glyphForCodePoint(point);
        return marks.some(({ start, end }) => start <= id && id <= end);
      });
      expect(counted.length, file).toBeGreaterThan(100);
      // The sign that parts a row must be none itself, or it would only make the row longer.
      expect(counted, file).not.toContain(0x200b);
      const missed = counted.filter((point) => !streamSafe(sign(point).repeat(31)).includes(sign(0x200b)));
      expect(missed.map((point) => point.toString(16)), file).toEqual([]);
    }
  });

  it("is what every PDF is drawn from", () => {
    // Whoever takes more from the library than the pieces of a page: a document, or a way of drawing one.
    const PIECES = ["Font", "Link", "Page", "StyleSheet", "Text", "View"];
    const taken = sources().flatMap(({ file, text }) => {
      const list = /import \{([^}]*)\} from "@react-pdf\/renderer"/.exec(text)?.[1];
      const names = list?.split(",").map((name) => name.trim()).filter(Boolean);
      return names ? [{ file, text, more: names.filter((name) => !PIECES.includes(name)) }] : [];
    });
    // Nobody takes it in another way, nor in a second one: every way to it counts, not every file.
    const ways = sources().flatMap(({ file, text }) =>
      [...text.matchAll(/(?:from|import\(|require\()\s*["'`]@react-pdf\//g)].map(() => file),
    );
    expect(ways).toEqual(taken.map(({ file }) => file));
    const drawn = taken.filter(({ more }) => more.length > 0);
    expect(drawn.map(({ file }) => file).sort()).toEqual([
      "documents/pdf/made-report-pdf.tsx",
      "modules/contracts/pdf/contract-pdf.tsx",
      "modules/invoicing/pdf/invoice-pdf.tsx",
    ]);
    for (const { text, more } of drawn) {
      expect(more).toEqual(["Document", "renderToBuffer"]);
      expect(text.match(/renderToBuffer\(/g)).toHaveLength(1);
      expect(text).toMatch(/renderToBuffer\(<\w+ \w+=\{streamSafe\(\w+\)\} \/>\)/);
    }
  });
});
