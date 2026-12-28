import type { AppLocale } from "./config";

/**
 * THE AGENCY'S NAME IN THE PORTAL'S SENTENCES (slice 151; founder decision
 * C119 (a): "your company name everywhere").
 *
 * A sentence of the `portal` namespace that speaks of the agency says
 * `{agency}`, and the workspace's name is put there in ONE place, where a
 * request's sentences are handed out (`./request.ts`): for the server's and the
 * browser's alike. No page passes the name, so none can forget to, and a new
 * sentence needs nothing but the word. `./agency.test.ts` holds the rules:
 * no sentence says "your agency" by itself, and `{agency}` never stands inside
 * a plural's branch, where a `#` in a name would be read as the number.
 *
 * With nobody signed in there is no workspace to name, and the sentence reads
 * "your agency" as it always has.
 */
const NOBODY: Readonly<Record<AppLocale, { readonly start: string; readonly within: string }>> = {
  en: { start: "Your agency", within: "your agency" },
  sv: { start: "Din byrå", within: "din byrå" },
};

/**
 * The name as a sentence can carry it, or null when nothing is left of it. The
 * braces and angle brackets are a message's own grammar (ICU), and so is a
 * straight apostrophe, which becomes the typographic one: "Kalle's Webb" would
 * otherwise be read as the start of a quotation, or not, by whether the sentence
 * has other values.
 */
export function nameInSentences(name: string | null): string | null {
  if (name === null) return null;
  const clean = name.replace(/[{}<>]/g, "").replace(/'/g, "’").replace(/\s+/g, " ").trim();
  return clean === "" ? null : clean;
}

type Sentences = { readonly [key: string]: string | Sentences };

/** The same sentences with the agency's name in them. The catalogue itself is shared by every request and is never changed. */
export function nameTheAgency<T extends object>(sentences: T, name: string | null, locale: AppLocale): T {
  const said = nameInSentences(name);
  const fill = (text: string): string => {
    if (!text.includes("{agency}")) return text;
    if (said !== null) return text.replace(/\{agency\}/g, () => said);
    return text.replace(/\{agency\}/g, (_, at: number) => NOBODY[locale][/(?:^|[.!?] )$/.test(text.slice(0, at)) ? "start" : "within"]);
  };
  const walk = (tree: Sentences): Sentences =>
    Object.fromEntries(Object.entries(tree).map(([key, value]) => [key, typeof value === "string" ? fill(value) : walk(value)]));
  return walk(sentences as Sentences) as T;
}
