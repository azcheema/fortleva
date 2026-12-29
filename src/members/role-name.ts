import { normalized } from "@/lib/unicode";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * A role's name AS SOMEBODY READS IT: without what is not seen (a joiner, the braille sign
 * with no dots, which Unicode counts among the seen ones), an accent put
 * as a sign of its own made one with its letter, a letter from another set of the same
 * alphabet (full width, bold) made the plain one, and capitals as small ones. A copy of
 * Admin called "Employee" with something invisible in it stood on Members as an Employee
 * (slice 158). Letters of another alphabet that look like ours are not told apart.
 */
export const asRead = (name: string): string =>
  normalized(name.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, ""), "NFKD").trim().toLowerCase();

/** What the four that come with Fortleva are called on the pages (`role-words.ts`), in either language. */
const BUILT_IN = new Set([en, sv].flatMap((words) => Object.values(words.roles.builtIn).map((role) => asRead(role.name))));

/** A second "Owner" would pass for the first. */
export const isBuiltInName = (name: string): boolean => BUILT_IN.has(asRead(name));
