import { mailFrom } from "@/config";
import { normalized } from "@/lib/unicode";

/**
 * WHOSE NAME A MAIL COMES FROM (slice 151; founder decision C119 (a)). A mail to
 * a client's person is from the agency, and its name stands where every mailbox
 * shows it first. The ADDRESS stays ours, the only one we may send as (RUNBOOK
 * §9), and the mail's last line says who sent it for them (`./client-mail.ts`).
 *
 * THE NAME IS THE WORKSPACE'S OWN CHOICE, so it reaches the header in pieces of
 * known shape and nothing else: no line break, nothing invisible, none of the
 * signs an address is written with, and no longer than a mailbox shows. Then it
 * is either a quoted string of plain letters, or RFC 2047's encoded words, which
 * is how a header says "ö". A name that itself holds the mark such a word begins
 * with goes encoded too: some mailboxes read one inside a quoted string.
 */
const LONGEST = 64;
/** An encoded word may be 75 signs long: 45 bytes make 60, and what stands around them 12. */
const BYTES_IN_A_WORD = 45;

/** The name as a header can carry it; empty when nothing is left of it. */
export function senderName(name: string): string {
  const plain = normalized(name, "NFC")
    .replace(/[\p{C}\p{Z}"\\<>@]+/gu, " ")
    .trim();
  return [...plain].slice(0, LONGEST).join("").trim();
}

/** The From header: the agency's name, or ours, before our own address. */
export function fromHeader(name?: string): string {
  const said = name === undefined ? "" : senderName(name);
  if (said === "") return mailFrom.header;
  if (/^[\x20-\x7e]*$/.test(said) && !said.includes("=?")) return `"${said}" <${mailFrom.address}>`;
  const words = [""];
  for (const sign of said) {
    if (Buffer.byteLength(words.at(-1)! + sign) > BYTES_IN_A_WORD) words.push("");
    words[words.length - 1] += sign;
  }
  return `${words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join(" ")} <${mailFrom.address}>`;
}
