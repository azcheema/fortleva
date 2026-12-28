import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

import { nameInSentences, nameTheAgency } from "./agency";

/**
 * THE AGENCY'S NAME IN THE PORTAL'S SENTENCES (slice 151; founder decision C119
 * (a)): every sentence a client is shown says who it is about by name, whatever
 * that name is made of.
 */
type Tree = { readonly [key: string]: string | Tree };
const flat = (tree: Tree, path = ""): [string, string][] =>
  Object.entries(tree).flatMap(([key, value]) => (typeof value === "string" ? [[path + key, value] as [string, string]] : flat(value, `${path}${key}.`)));

const CATALOGUES = { en, sv } as const;
const portalOf = (locale: "en" | "sv") => flat(CATALOGUES[locale].portal as Tree);
/** The one place the product says its own name to a client: the small print at the foot of the page. */
const SMALL_PRINT = ["foot.by"];

describe("the portal's sentences", () => {
  it("say the agency's name, and never 'your agency' or Fortleva", () => {
    for (const locale of ["en", "sv"] as const) {
      const anonymous = portalOf(locale).filter(([key, text]) => !SMALL_PRINT.includes(key) && /\bagency\b(?!\})|byrå|fortleva/i.test(text));
      expect(anonymous, locale).toEqual([]);
      expect(portalOf(locale).filter(([, text]) => /fortleva/i.test(text)).map(([key]) => key), locale).toEqual(SMALL_PRINT);
    }
  });

  it("name it in the same sentences in both languages", () => {
    const named = (locale: "en" | "sv") => portalOf(locale).filter(([, text]) => text.includes("{agency}")).map(([key]) => key);
    expect(named("en").length).toBeGreaterThan(40);
    expect(named("sv")).toEqual(named("en"));
  });

  it("never name it inside a plural's branch, where a # in the name would be read as the number", () => {
    for (const locale of ["en", "sv"] as const) {
      for (const [key, text] of portalOf(locale)) {
        let depth = 0;
        for (let i = 0; i < text.length; i += 1) {
          if (text[i] === "{") {
            if (text.startsWith("{agency}", i)) expect(depth, `${locale} ${key}`).toBe(0);
            depth += 1;
          } else if (text[i] === "}") depth -= 1;
        }
      }
    }
  });

  it("read right with any name in them, and leave the catalogue as it was", () => {
    const before = JSON.stringify(CATALOGUES);
    for (const locale of ["en", "sv"] as const) {
      for (const name of ["Naxdor", "Kalle's {Webb} <AB> #1", "$& Co", "'Quoted' {n, plural, other {x}}"]) {
        const messages = { portal: nameTheAgency(CATALOGUES[locale].portal, name, locale) };
        const faults: string[] = [];
        const t = createTranslator({ locale, messages: messages as never, onError: (e) => void faults.push(e.message), getMessageFallback: ({ key }) => key });
        for (const [key, text] of portalOf(locale)) {
          if (!text.includes("{agency}")) continue;
          // Every other value the sentence takes: a number does for a plural, a date or a word.
          const values = Object.fromEntries([...text.matchAll(/\{(\w+)/g)].map(([, arg]) => [arg, 2]));
          const tags = Object.fromEntries([...text.matchAll(/<(\w+)>/g)].map(([, tag]) => [tag, (c: unknown) => c]));
          const said = String((t as unknown as { rich: (k: string, v: object) => unknown }).rich(`portal.${key}`, { ...values, ...tags }));
          expect(said, `${locale} ${key}`).toContain(nameInSentences(name));
          expect(said, `${locale} ${key}`).not.toContain("{agency}");
        }
        expect(faults, `${locale} ${name}`).toEqual([]);
      }
    }
    expect(JSON.stringify(CATALOGUES)).toBe(before);
  });

  it("say 'your agency' while nobody is signed in, with a capital where the sentence begins", () => {
    const sentences = { a: "{agency} has answered.", b: "Ask {agency}. {agency} knows.", c: "Nothing to name.", d: { e: "By {agency}" } };
    expect(nameTheAgency(sentences, null, "en")).toEqual({ a: "Your agency has answered.", b: "Ask your agency. Your agency knows.", c: "Nothing to name.", d: { e: "By your agency" } });
    // A name nothing is left of names nobody.
    expect(nameTheAgency(sentences, " {} <> ", "sv").a).toBe("Din byrå has answered.");
  });
});

describe("a name as a sentence can carry it", () => {
  it("keeps what is a name's, and loses what is a message's grammar", () => {
    expect(nameInSentences("  Kalle's   {Webb} <AB> #1 ")).toBe("Kalle’s Webb AB #1");
    expect(nameInSentences("Göteborgs Byrå & Co")).toBe("Göteborgs Byrå & Co");
    for (const nobody of [null, "", "  ", "{}", "<>"]) expect(nameInSentences(nobody)).toBeNull();
  });
});
