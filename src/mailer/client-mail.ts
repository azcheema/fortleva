import { appUrl } from "@/config";
import { ACCENT_LIGHT } from "@/lib/theme";
import { normalized } from "@/lib/unicode";

import { send, type MailMessage, type SendOutcome } from "./index";

/**
 * A MAIL TO A CLIENT'S PERSON IS FROM THE AGENCY (slice 151; founder decision
 * C119 (a)): its name is the sender's, its name stands at the top and in the
 * words, and Fortleva is named once, in small print at the bottom. Before this
 * they were all from "Fortleva", which no client has ever heard of, about "your
 * agency".
 *
 * EVERY SUCH MAIL GOES THROUGH HERE, and `who-mails.test.ts` keeps the list of
 * the files that mail anybody by the plain `send()`: mail to the workspace's own
 * people, which is from Fortleva. A new sender has to choose.
 *
 * The caller writes the words, as plain text in the reader's language. This adds
 * "Hi Anna," and the last line, and makes the same words into a page: a line that
 * is `Label: address`, or an address alone under a line that ends in a colon,
 * becomes a button (the first of them) or a link. ONLY FOR AN ADDRESS OF OUR OWN,
 * or the one the caller names (an invoice's Pay now link): the words may carry a
 * name somebody typed, and nothing typed there becomes something to press.
 * Nothing in it is fetched from anywhere, so opening a mail tells nobody that it
 * was opened.
 */
export type FromAgency = {
  /** What the workspace calls itself. */
  readonly agency: string;
  /** The language the words are in. */
  readonly locale: string;
  /** Who is written to, by the name on their record; null for a mailbox that is nobody's in particular. */
  readonly person: string | null;
  /** One address outside Fortleva that may be pressed. */
  readonly alsoLink?: string | null;
};

/** What the caller writes. */
export type ClientLetter = Omit<MailMessage, "html" | "fromName">;

const WORDS = {
  en: { hi: "Hi", by: "Sent with Fortleva", open: "Open" },
  sv: { hi: "Hej", by: "Skickat med Fortleva", open: "Öppna" },
} as const;

const wordsIn = (locale: string) => (locale === "sv" ? WORDS.sv : WORDS.en);

const TITLES = /^(?:dr|prof|mr|mrs|ms|miss|herr|fru|fröken)$/i;

/** What to call somebody by: the first word of their name, or null where that is a title, an initial or no name at all. */
export function firstName(recorded: string): string | null {
  const [first = ""] = normalized(recorded, "NFC").trim().split(/\s+/);
  return /^\p{L}[\p{L}\p{M}'’-]{1,39}$/u.test(first) && !TITLES.test(first) ? first : null;
}

function greeted({ person, locale }: FromAgency, text: string): string {
  if (person === null) return text;
  const name = firstName(person);
  return `${wordsIn(locale).hi}${name === null ? "" : ` ${name}`},\n\n${text}`;
}

const LINK = /^(?:([^\n]{1,120}): )?(https?:\/\/\S{1,2000})$/;

const FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
/** No colour for the words or the page: a mailbox in the dark has its own, and turns ours unreadable. */
const BUTTON = `display:inline-block;margin:8px 0;padding:12px 20px;border-radius:6px;background-color:${ACCENT_LIGHT};color:#ffffff;font-weight:600;text-decoration:none`;

const escaped = (text: string): string => text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** An address that may be pressed, spelled as the parser that vouched for it reads it; null for any other. */
function pressable(address: string, alsoLink: string | null | undefined): string | null {
  if (!URL.canParse(address)) return null;
  const { origin, href } = new URL(address);
  return origin === appUrl.origin || address === alsoLink ? href : null;
}

function page(text: string, { agency, locale, alsoLink }: FromAgency): string {
  const words = wordsIn(locale);
  let isFirst = true;
  const press = (address: string, label: string): string => {
    const style = isFirst ? ` style="${BUTTON}"` : "";
    isFirst = false;
    return `<a href="${escaped(address)}"${style}>${escaped(label)}</a>`;
  };
  const paragraph = (block: string): string => {
    const lines: string[] = [];
    let above = "";
    for (const line of block.split("\n")) {
      const [, label, written = ""] = LINK.exec(line) ?? [];
      const address = pressable(written, alsoLink);
      if (address === null) lines.push(escaped(line));
      else if (label === undefined && above.endsWith(":")) lines.splice(-1, 1, press(address, above.slice(0, -1)));
      else lines.push(press(address, label ?? words.open));
      above = line;
    }
    return `<p style="margin:0 0 16px">${lines.join("<br>")}</p>`;
  };
  return [
    `<!doctype html><html lang="${words === WORDS.sv ? "sv" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"></head>`,
    `<body style="margin:0;padding:24px 16px"><div style="max-width:560px;margin:0 auto;${FONT};font-size:16px;line-height:1.5">`,
    `<p style="margin:0 0 24px;font-size:18px;font-weight:600">${escaped(agency)}</p>`,
    ...text.split("\n\n").map(paragraph),
    `<p style="margin:32px 0 0;font-size:12px;opacity:0.7">${words.by}</p>`,
    `</div></body></html>`,
  ].join("\n");
}

/** The whole message, the sender's name included. Pure: `sendToClient` sends it. */
export function clientMail(from: FromAgency, letter: ClientLetter): MailMessage {
  const text = greeted(from, letter.text);
  return {
    ...letter,
    fromName: from.agency,
    // "-- " and a line break: what a mailbox knows as the end of the letter.
    text: `${text}\n\n-- \n${wordsIn(from.locale).by}`,
    html: page(text, from),
  };
}

export const sendToClient = (from: FromAgency, letter: ClientLetter): Promise<SendOutcome> => send(clientMail(from, letter));
