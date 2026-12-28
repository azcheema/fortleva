/**
 * UNICODE'S NORMAL FORMS, IN A TIME THAT GROWS WITH THE TEXT. The built-in
 * `normalize` sorts the marks that stand on one letter, and puts together the
 * signs that join to the one before them. What either takes grows with the
 * SQUARE of how many there are in a row: 100,000 crafted ones take two seconds and
 * twice as many nine, in which the server answers nobody (measured, slice 151).
 *
 * The cure is Unicode's own, the Stream-Safe Text Process (UAX #15, §13): after
 * thirty in a row comes a sign that nobody sees, and that nothing passes or joins.
 * No language puts more than a handful on a letter, so what people write comes out
 * exactly as it did. Everything in `src` that normalises a text does it here
 * (`unicode.test.ts`).
 */
const JOINER = "\u{34F}";

/**
 * What can stand in a row like that: marks; the Korean vowels and endings and the
 * two of Kirat Rai's, which are letters and join all the same; and two Japanese
 * signs that become marks when a text is taken apart (NFKD). NFKC is not offered:
 * there many more would (the Korean letters for keyboards).
 */
const ONE = "[\\p{M}\\u{1161}-\\u{1175}\\u{11A8}-\\u{11C2}\\u{16D67}\\u{16D68}\\u{FF9E}\\u{FF9F}]";
/** A row as `normalize` sees it: the sign ends it. */
const ROW = new RegExp(`(?:(?!${JOINER})${ONE})+`, "gu");
/**
 * …and as a font does. To it that sign is one mark more, and so is whatever the font
 * itself says is one: ours do of eleven signs from the private area, which Unicode
 * leaves to whoever draws them.
 */
const DRAWN_ROW = new RegExp(`(?:${ONE}|\\p{Co})+`, "gu");

const inThirties = (row: string, sign: string): string =>
  row.length <= 30 ? row : row.replace(/.{30}(?=.)/gu, `$&${sign}`);

export const normalized = (text: string, form: "NFC" | "NFD" | "NFKD"): string =>
  text.replace(ROW, (row) => inThirties(row, JOINER)).normalize(form);

/** A space without width. It stands between two marks as a letter would, for a font too. */
const NO_WIDTH = "\u{200B}";

/**
 * Every text in a plain value with a sign in its long rows and nothing else changed:
 * for what does the slow work by itself. The library that draws the PDFs normalises
 * some scripts, and its font package looks back over the whole row from every mark
 * in it (a contract of 100,000 accents took eighteen seconds, and takes about one).
 * Comparing two names is the same work as normalising them.
 */
export function streamSafe<T>(value: T): T {
  if (typeof value === "string") return value.replace(DRAWN_ROW, (row) => inThirties(row, NO_WIDTH)) as T;
  if (Array.isArray(value)) return value.map((one) => streamSafe(one)) as T;
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, streamSafe(one)])) as T;
}
