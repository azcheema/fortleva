import { createHash } from "node:crypto";

/**
 * ARE THE TWO KEYS SET UP SO THAT WHAT THEY LOCK CAN BE OPENED AGAIN, AND BY
 * NOBODY ELSE? (SECURITY.md §6.1.) Asked when the server starts (`src/config`),
 * because nothing else would ask in time: the encryption key is first used when
 * somebody saves a login, and by then a page has failed in their hands, or the
 * login is locked under a key whose name nobody wrote down.
 *
 * Pure, and no value it reads is ever part of what it says.
 */
const KEY_BYTES = 32;
/** The name stands inside every locked value, between dots, and before a colon in the PREVIOUS setting. */
const KEY_NAME = /^[A-Za-z0-9_-]{1,32}$/;

const isKey = (raw: string | undefined): boolean => Buffer.from(raw ?? "", "base64").length === KEY_BYTES;

/** What is wrong with the settings, or null. */
export function rootKeySettingsFault(env: Readonly<Record<string, string | undefined>>): string | null {
  const key = env["FIELD_ENCRYPTION_KEY"];
  const name = env["FIELD_ENCRYPTION_KEY_ID"];
  const previous = env["FIELD_ENCRYPTION_KEY_PREVIOUS"];
  if (!key) return "FIELD_ENCRYPTION_KEY is not set: nothing in the vault could be saved or opened";
  if (!isKey(key)) return "FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded";
  if (!name) {
    return "FIELD_ENCRYPTION_KEY_ID is not set: it is the key's name, and everything the key locks is marked with it";
  }
  if (!KEY_NAME.test(name)) return "FIELD_ENCRYPTION_KEY_ID may hold letters, digits, - and _, 32 at most";
  if (previous) {
    const [previousName = "", previousKey, ...more] = previous.split(":");
    if (!KEY_NAME.test(previousName) || !isKey(previousKey) || more.length > 0) {
      return "FIELD_ENCRYPTION_KEY_PREVIOUS must read <name>:<key>, the key 32 bytes in base64: unset it when no old key is needed";
    }
    if (previousName === name) return "FIELD_ENCRYPTION_KEY_PREVIOUS has the same name as the key that replaced it";
  }
  return null;
}

/**
 * The two throwaway values in this repository's own workflows, as SHA-256. The
 * repository is public, so whatever is locked with them is locked for nobody. The
 * key by its 32 BYTES, which are what locks: they are the same without the `=` at
 * its end. The secret by its text, which is what it is;
 * and so the key's text as well, for the line that is pasted under the other name.
 */
const PUBLIC_VALUES: ReadonlySet<string> = new Set([
  "26a698a01841df0d521decc693f11045ce787ee7c45c063e063946079f454e91",
  "941f3ab2b2fd73da9ff3451341c0b8aa6defb95dd03c509fe37efff72e349809",
  "43068f540b4a765110a2470edacbb7c70673d136fa6c0843e1fbab9fe024090c",
]);
/** 32 random bytes hold some thirty different ones; a row of zeroes, or one key held down, holds one. */
const DIFFERENT_BYTES = 16;
/** What the sign-in library itself asks for, and only warns about. */
const SECRET_CHARACTERS = 32;
/** What a machine makes has a dozen different ones, written in hexadecimal too; two keys held down one after the other have two. */
const DIFFERENT_CHARACTERS = 6;

/** The same few characters typed over and over until there were enough of them. */
const repeats = (value: string): boolean =>
  Array.from({ length: Math.floor(value.length / 2) }, (_, i) => i + 1).some((step) => value.startsWith(value.slice(step)));

/**
 * Could somebody else have these two? Both would work perfectly until the day it
 * is tried: a line copied out of a workflow, or zeroes put in "to be filled in
 * later". And neither may hold a space or a quotation mark, at its end or in the
 * middle: the secret would be another one than the copy that is typed without it. A
 * sentence somebody thought up is not found out: that it is a machine that makes them
 * is RUNBOOK §11's to say.
 */
export function guessableKeysFault(env: Readonly<Record<string, string | undefined>>): string | null {
  const [keyText, secret] = [env["FIELD_ENCRYPTION_KEY"] ?? "", env["BETTER_AUTH_SECRET"] ?? ""];
  const key = Buffer.from(keyText, "base64");
  for (const [name, value, locks] of [
    ["FIELD_ENCRYPTION_KEY", keyText, key],
    ["BETTER_AUTH_SECRET", secret, secret],
  ] as const) {
    if (/[\s"']/.test(value)) return `${name} has a space, a quotation mark or a line break in it`;
    if (PUBLIC_VALUES.has(createHash("sha256").update(locks).digest("hex"))) {
      return `${name} is the throwaway one of this repository's own tests, which anybody can read on GitHub: make one of your own`;
    }
  }
  if (new Set(key).size < DIFFERENT_BYTES || repeats(key.toString("latin1"))) {
    return "FIELD_ENCRYPTION_KEY is not random: it must be made by a machine";
  }
  if (secret.length < SECRET_CHARACTERS) {
    return `BETTER_AUTH_SECRET must be ${SECRET_CHARACTERS} characters at least, made by a machine`;
  }
  // Its beginning alone too: a word four times with a 1 behind it is that word.
  const typed = new Set(secret).size < DIFFERENT_CHARACTERS || repeats(secret) || repeats(secret.slice(0, 24));
  return typed ? "BETTER_AUTH_SECRET is not random: it must be made by a machine" : null;
}
