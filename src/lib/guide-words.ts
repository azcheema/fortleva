/** The words of the screen in a guide's text (slice 157): its placeholder → the message that draws them. */
export type Says = Readonly<Record<string, string>>;

/** A name as it is said in a sentence: a button that asks something more ends in dots, and the sentence goes on. */
export const inASentence = (words: string): string => words.replace(/(?:\u2026|\.\.\.)$/u, "");

/** Each placeholder with the words that stand on the screen today, in the reader's language. */
export const quoted = (says: Says, draw: (path: string) => string): Record<string, string> =>
  Object.fromEntries(Object.entries(says).map(([name, path]) => [name, inASentence(draw(path))]));
