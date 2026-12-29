import { normalized } from "./unicode";

/** As long as a short name may be (`PROJECT_KEY_RE`, src/projects/service.ts). */
export const KEY_MAX = 8;

/** Letters of our neighbours' that do not come apart into a letter and a mark. */
const NOT_MARKS: Readonly<Record<string, string>> = { Ø: "O", Æ: "AE", Œ: "OE", Ł: "L", Đ: "D", Þ: "TH" };

/**
 * A SHORT NAME MADE FROM A PROJECT'S NAME, for a form that does not ask for one (slice 158): the
 * first word when it is short, else its first four letters. "Acme website" gives ACME, "Bergströms
 * bageri" BERG. Accents go, digits before a word's first letter too, and a word of one letter
 * waits for a better one. A name without a Latin letter gives P; an empty one gives nothing.
 */
export function keyFromName(name: string): string {
  // A long name is read as far as a first word can matter, never whole.
  const words = normalized(name.slice(0, 200), "NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[ØÆŒŁĐÞ]/g, (letter) => NOT_MARKS[letter] ?? "")
    .split(/[^A-Z0-9]+/)
    .map((word) => word.replace(/^[0-9]+/, ""))
    .filter((word) => word !== "");
  const word = words.find((w) => w.length > 1) ?? words[0];
  if (word === undefined) return name.trim() === "" ? "" : "P";
  return word.length <= 6 ? word : word.slice(0, 4);
}

/** The first of ACME, ACME2, ACME3 … that no project has. */
export function freeKey(wanted: string, taken: ReadonlySet<string>): string {
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n++) {
    const number = String(n);
    const next = wanted.slice(0, KEY_MAX - number.length) + number;
    if (!taken.has(next)) return next;
  }
}
