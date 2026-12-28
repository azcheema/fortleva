/**
 * WHAT SOMEBODY TYPED, AS PARTS OF WORDS (slice 154; founder decision C119). The
 * search looked for whole words, so "Nax" did not find Naxdor, nor "granskning"
 * Designgranskning, and a list that is asked at every letter stood empty until the
 * last one. Every typed word has now to be found somewhere in what a thing is CALLED:
 * one of three letters or more anywhere in a word, a shorter one where a word begins,
 * or it would be in nearly all of them.
 *
 * The text a thing HOLDS (a description, a comment) is searched by whole words
 * still, each in all its forms, with the member's own quotes, minus signs and "or":
 * a text with one of those in it is asked that way alone.
 */

/** More of them only narrow an answer that is narrow already. */
const MAX_WORDS = 10;
/** Letters enough to be looked for in the middle of a word. */
const INSIDE_FROM = 3;

/** `websearch_to_tsquery`'s own signs, where it reads them as such: a quote, a word to leave out, "or" between two words. */
const ASKED_EXACTLY = /"|(?:^| )-\S|\S or \S/iu;
/** Nobody's word, and in every address there is: found as a whole word only. */
const EVERYWHERE: ReadonlySet<string> = new Set(["http", "https", "www"]);
/** What a name may write as a sign ("Terms & conditions"): not looked for beside another word. */
const JOINING: ReadonlySet<string> = new Set(["and", "och"]);

/**
 * The typed text with one space between its words. A dash by itself is punctuation
 * ("Acme - Webb"), and the database would read it as "leave out the next word".
 */
export const typedWords = (text: string): string =>
  text
    .split(/\s+/)
    .filter((word) => !/^-*$/.test(word))
    .join(" ");

export type WordParts = {
  /** Patterns (Postgres's, for `~`) that hold where each typed word begins a word… */
  readonly begins: readonly string[];
  /** …and where each is found at all. None of either: nothing is to be looked for this way. */
  readonly found: readonly string[];
};

/**
 * `typed`: as it was written, which is where the signs are ("Ör" is no "or").
 * `plain`: the same as the database writes both sides, without accents, in small
 * letters, an underscore as a space. Only letters and digits leave here, so no pattern
 * can hold anything but itself.
 *
 * `onlyCommon`: nothing but words that every other text has in it ("the", "och"). Then
 * what counts is a longer word that begins with one, or "the" would be answered with
 * every title that has a "the" in it: "vid" finds Vidar, and "och" says that it needs
 * a word to go on.
 */
export function wordParts(typed: string, plain: string, onlyCommon: boolean): WordParts {
  const all = ASKED_EXACTLY.test(typed) ? [] : (plain.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !EVERYWHERE.has(word));
  const telling = all.filter((word) => !JOINING.has(word));
  const words = (telling.length > 0 ? telling : all).slice(0, MAX_WORDS);
  const begins = words.map((word) => (onlyCommon ? `\\m${word}\\w` : `\\m${word}`));
  return { begins, found: onlyCommon ? begins : words.map((word, i) => ([...word].length < INSIDE_FROM ? begins[i]! : word)) };
}
