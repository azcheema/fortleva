/**
 * A BACKUP CODE AS IT WAS SAVED, from what somebody typed or pasted.
 *
 * Better Auth's codes are ten letters and digits with a hyphen in the middle,
 * and its check compares the whole text. So a space copied along with a code,
 * the hyphen left out, or the longer dash a text program had made of it all
 * read as a wrong code, to somebody who has nothing else to sign in with.
 *
 * Capitals are left as they are: they are part of the code, and two codes may
 * differ in nothing else.
 */
export function asBackupCode(typed: string): string {
  const code = typed.replace(/\s/g, "").replace(/\p{Pd}/gu, "-");
  return /^[a-z0-9]{10}$/i.test(code) ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}
