import { appUrl } from "@/config";
import { isUuid } from "@/db/context";

import { CONTACT_DIGEST_MAIL, contactDigestSubject } from "./client-digest";
import { CLIENT_NEWS_MAIL, clientNewsSubject } from "./client-news";
import { CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL } from "./contract-mail-keys";
import { DOOR_ALARM_CONTACT_MAIL } from "./door-alarm-mail-keys";
import { LOGIN_ASK_MAIL } from "./login-ask-mail-key";
import { REPORT_PUBLISHED_MAIL } from "./report-mail";
import { SEALED_CONTACT_MAIL } from "./sealed-mail-keys";

/**
 * WHAT THE WORKER MAILS TO A CLIENT'S PEOPLE (slice 151; founder decision C119
 * (a)). It is from the agency, so its words name the agency; the greeting, the
 * look and the small print are added as it goes (`src/mailer/client-mail.ts`).
 * The team's own mail is `./templates.ts`.
 *
 * LINKS, NOT DATA, as ever (ARC-09): beside the agency's name and the reader's
 * own first name, a mail says what KIND of thing there is and how many, never
 * which. No project, task, file, contract or login is named in one; the page it
 * opens says it, to the one person signed in. A mailbox is read by more people
 * than a portal is, and is forwarded.
 */

/** Letters with words of their own here. */
type LetterKey =
  | typeof LOGIN_ASK_MAIL
  | typeof SEALED_CONTACT_MAIL
  | typeof DOOR_ALARM_CONTACT_MAIL
  | typeof CONTRACT_SENT_MAIL
  | typeof CONTRACT_SIGNED_MAIL;

/** …and the three the worker asks about, as the person, just before they go (`renderContactDigest`, `renderClientNews`, `renderReportMail`). */
export type ClientTemplateKey = LetterKey | typeof CONTACT_DIGEST_MAIL | typeof CLIENT_NEWS_MAIL | typeof REPORT_PUBLISHED_MAIL;

type Letter = {
  readonly subject: string;
  readonly body: string;
  /** What its link is for: the button's words. */
  readonly go: string;
};
type InBoth = Readonly<Record<"en" | "sv", (agency: string) => Letter>>;

const COPY: Readonly<Record<LetterKey, InBoth>> = {
  // To the ONE person asked (C66 (b); `login-ask-mail-key.ts`), at most once in
  // twelve hours. The portal page says what the agency needs.
  [LOGIN_ASK_MAIL]: {
    en: (a) => ({
      subject: `${a} asked you for a login`,
      body: `${a} has asked you to send them a login. Open your client portal to see what they need, and send it there. Never send a password by email.`,
      go: "Send the login",
    }),
    sv: (a) => ({
      subject: `${a} ber dig om en inloggning`,
      body: `${a} har bett dig att skicka en inloggning. Öppna kundportalen för att se vad de behöver och skicka den där. Skicka aldrig ett lösenord i ett mejl.`,
      go: "Skicka inloggningen",
    }),
  },
  [SEALED_CONTACT_MAIL]: {
    en: (a) => ({
      subject: `${a}: news about your request to open your sealed logins`,
      body: `There is news about your request to open the logins ${a} keeps sealed for you. Open your client portal to see it.`,
      go: "Open the portal",
    }),
    sv: (a) => ({
      subject: `${a}: nytt om din begäran att öppna dina förseglade inloggningar`,
      body: `Det finns nytt om din begäran att öppna de inloggningar som ${a} håller förseglade åt dig. Öppna kundportalen för att se det.`,
      go: "Öppna kundportalen",
    }),
  },
  // The client's door's alarm, to the person whose account it is (C67 (b), (c)).
  // Since slice 159 a password got wrong while signing a contract counts too, also
  // where the agency keeps no logins: it names none that they may not have.
  [DOOR_ALARM_CONTACT_MAIL]: {
    en: (a) => ({
      subject: `Was this you? Failed attempts on your account at ${a}`,
      body: `Someone signed in to your client portal account kept getting the password or the emailed code wrong when opening logins or signing a contract.\n\nIf this wasn't you, choose a new password. That also signs everyone else out of your account.`,
      go: "Choose a new password",
    }),
    sv: (a) => ({
      subject: `Var det du? Misslyckade försök på ditt konto hos ${a}`,
      body: `Någon som är inloggad på ditt konto i kundportalen har upprepade gånger angett fel lösenord eller fel kod för att öppna inloggningar eller skriva under ett kontrakt.\n\nOm det inte var du, välj ett nytt lösenord. Då loggas också alla andra ut från ditt konto.`,
      go: "Välj ett nytt lösenord",
    }),
  },
  // To the contract's signer (C85 (b); `contract-mail-keys.ts`).
  [CONTRACT_SENT_MAIL]: {
    en: (a) => ({
      subject: `${a} sent you a contract to sign`,
      body: `${a} has sent you a contract to read and sign. Read it in your client portal, then sign it or decline it there.`,
      go: "Read the contract",
    }),
    sv: (a) => ({
      subject: `${a} har skickat ett kontrakt som du ska skriva under`,
      body: `${a} har skickat ett kontrakt som du ska läsa och skriva under. Läs det i kundportalen, och skriv sedan under eller tacka nej där.`,
      go: "Läs kontraktet",
    }),
  },
  [CONTRACT_SIGNED_MAIL]: {
    en: (a) => ({
      subject: `Your contract with ${a} is signed`,
      body: `Your contract with ${a} is now signed by both sides. Your signed copy is in your client portal, where you can download it.`,
      go: "Open the contract",
    }),
    sv: (a) => ({
      subject: `Ditt kontrakt med ${a} är undertecknat`,
      body: `Kontraktet med ${a} är nu undertecknat av båda parter. Ditt undertecknade exemplar finns i kundportalen, där du kan ladda ner det.`,
      go: "Öppna kontraktet",
    }),
  },
};

/**
 * "Was this you?" to a person whose access has been paused meanwhile, or
 * everybody's with it when the portal was closed (slice 146): the link brings them
 * nothing until it is open again. `params.paused` is the worker's own flag.
 */
const DOOR_ALARM_WHILE_PAUSED: Readonly<Record<"en" | "sv", (agency: string) => Pick<Letter, "body" | "go">>> = {
  en: (a) => ({
    body: `Someone signed in to your client portal account kept getting the password or the emailed code wrong when opening logins or signing a contract.\n\nIf this wasn't you, tell ${a}. Your access is paused just now.`,
    go: "Once it is open again, choose a new password here",
  }),
  sv: (a) => ({
    body: `Någon som är inloggad på ditt konto i kundportalen har upprepade gånger angett fel lösenord eller fel kod för att öppna inloggningar eller skriva under ett kontrakt.\n\nOm det inte var du, säg till ${a}. Din tillgång är pausad just nu.`,
    go: "När den är öppen igen, välj ett nytt lösenord här",
  }),
};

const TEMPLATES: ReadonlySet<string> = new Set<ClientTemplateKey>([
  LOGIN_ASK_MAIL,
  SEALED_CONTACT_MAIL,
  DOOR_ALARM_CONTACT_MAIL,
  CONTRACT_SENT_MAIL,
  CONTRACT_SIGNED_MAIL,
  CONTACT_DIGEST_MAIL,
  CLIENT_NEWS_MAIL,
  REPORT_PUBLISHED_MAIL,
]);

/** Is a mail of this kind a client's person's, and so from the agency? */
export const isClientTemplate = (key: string): key is ClientTemplateKey => TEMPLATES.has(key);

type Params = Readonly<Record<string, unknown>> | null;

/** An id the mail's writer put into its params, held to its shape before it reaches an address, or null. */
export const uuidParam = (params: Params, key: string): string | null => {
  const v = params?.[key];
  return typeof v === "string" && isUuid(v) ? v : null;
};

/** The page of the portal each letter opens. */
function pageOf(key: LetterKey, params: Params): string {
  switch (key) {
    case LOGIN_ASK_MAIL: {
      // Answers only to the one person asked.
      const askId = uuidParam(params, "askId");
      return askId ? `/portal/send-login?ask=${askId}` : "/portal";
    }
    case SEALED_CONTACT_MAIL:
      return "/portal/logins";
    case DOOR_ALARM_CONTACT_MAIL:
      // A reset there signs every other session out.
      return "/portal/reset-password";
    case CONTRACT_SENT_MAIL:
    case CONTRACT_SIGNED_MAIL: {
      const contractId = uuidParam(params, "contractId");
      return contractId ? `/portal/contracts/${contractId}` : "/portal";
    }
  }
}

const langOf = (locale: string): "en" | "sv" => (locale === "sv" ? "sv" : "en");

export function renderClientEmail(key: LetterKey, locale: string, agency: string, params: Params): { subject: string; text: string } {
  const lang = langOf(locale);
  const letter = COPY[key][lang](agency);
  const isPaused = key === DOOR_ALARM_CONTACT_MAIL && params?.["paused"] === "1";
  const { body, go } = isPaused ? DOOR_ALARM_WHILE_PAUSED[lang](agency) : letter;
  return { subject: letter.subject, text: `${body}\n\n${go}:\n${new URL(pageOf(key, params), appUrl).toString()}` };
}

/** What such a mail was about, in its own subject's words, for a colleague who reads the list of mail that was given up. */
export function clientMailSubject(key: ClientTemplateKey, locale: string, agency: string): string {
  if (key === CONTACT_DIGEST_MAIL) return contactDigestSubject(locale, agency);
  if (key === CLIENT_NEWS_MAIL) return clientNewsSubject(locale, agency);
  // Its month is read as it goes; here there is none to say.
  if (key === REPORT_PUBLISHED_MAIL) return langOf(locale) === "sv" ? `En ny rapport från ${agency}` : `A new report from ${agency}`;
  return COPY[key][langOf(locale)](agency).subject;
}
