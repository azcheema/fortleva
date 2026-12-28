import { localClock, localDateString, localTimeInstant } from "@/lib/duration";
import { addDays } from "@/lib/week";

import { CLIENT_DIGEST_HOUR } from "./client-digest";
import { DIGEST_CATCH_UP_HOURS } from "./digest";

/**
 * WHAT HAPPENED TODAY, IN ONE MAIL TO A CLIENT'S PERSON — its PURE half (slice
 * 152; founder decision C119 (c); DATA_MODEL.md §6.18 item 19).
 *
 * The agency answers, asks, shares. About half an hour after it has stopped,
 * the client's person gets ONE mail about all of it, so that five answers in a
 * row are one mail. The Monday summary (`./client-digest.ts`) stays what it was:
 * the week, and everything that still waits. This one tells only what is NEW,
 * and tells each thing once.
 *
 * It says what KIND of thing there is and how many, and links (ARC-09): no task,
 * project or file is named in it.
 *
 * WHAT HAS A MAIL OF ITS OWN IS NOT COUNTED HERE: a contract to sign, an
 * invoice, a monthly report, a login the agency asks for.
 */

/** The outbox TEMPLATE key (not a notification kind). */
export const CLIENT_NEWS_MAIL = "portal.news";
/** Why one that waited was not sent (`lastError`): the week's summary, made since, has told them all of it. */
export const CLIENT_NEWS_TOLD = "news:told_by_summary";

/** The agency's last act is this long ago: nothing more seems to be coming. */
const SETTLED_MS = 30 * 60_000;
/** …and its first one no longer ago than this, however busy it still is. */
const AT_LATEST_MS = 2 * 60 * 60_000;
/** What is older is the Monday summary's: a mail about yesterday morning is no news. */
export const NEWS_LASTS_MS = 24 * 60 * 60_000;

/** The hours a client is written to in, on the workspace's clock: from the first, and before the second. */
const FROM = "07:00";
const UNTIL = "21:00";
/** On a Monday the week's summary comes first, and until this hour it may still be made: each would tell them the same. */
const MONDAY_FROM = `${String(CLIENT_DIGEST_HOUR + DIGEST_CATCH_UP_HOURS).padStart(2, "0")}:00`;

/**
 * May the week's summary still come to somebody who gets it (`gets`)? Once it has
 * been made that day it does not, and what the agency does after it is told as on
 * any other day. `lastMade`: their last one that told them something.
 */
export const summaryStillComes = (gets: boolean, lastMade: Date | undefined, now: Date, timeZone: string): boolean =>
  gets && (lastMade === undefined || localDateString(lastMade, timeZone) !== localDateString(now, timeZone));

/** From when on they are written to that day. `summaryComes`: see `summaryStillComes`. */
const opensAt = (day: string, summaryComes: boolean): string =>
  summaryComes && new Date(`${day}T00:00:00Z`).getUTCDay() === 1 ? MONDAY_FROM : FROM;

/** May this mail go now? */
export function isNewsHour(now: Date, timeZone: string, summaryComes: boolean): boolean {
  const clock = localClock(now, timeZone);
  return clock >= opensAt(localDateString(now, timeZone), summaryComes) && clock < UNTIL;
}

/** When it may again, for one that has to wait: later this morning, or tomorrow's. */
export function nextNewsHour(now: Date, timeZone: string, summaryComes: boolean): Date {
  const today = localDateString(now, timeZone);
  const morning = localTimeInstant(today, opensAt(today, summaryComes), timeZone);
  if (now < morning) return morning;
  const tomorrow = addDays(today, 1);
  return localTimeInstant(tomorrow, opensAt(tomorrow, summaryComes), timeZone);
}

/** Has what the agency did settled, or gone on for long enough? `acts` are the moments of what this person has not been mailed about. */
export function newsIsDue(acts: readonly Date[], now: Date): boolean {
  if (acts.length === 0) return false;
  const times = acts.map((at) => at.getTime());
  return now.getTime() - Math.max(...times) >= SETTLED_MS || now.getTime() - Math.min(...times) >= AT_LATEST_MS;
}

/** One per person and moment: the job writes nothing while an earlier one is on its way. */
export const clientNewsKey = (contactId: string, until: Date): string => `news:contact:${contactId}:${until.toISOString()}`;

/**
 * What it counts, in the order it says it: first what waits for them, then what
 * there is to read. A request is their COMPANY's, whoever there wrote it.
 */
export const CLIENT_NEWS_COUNTS = ["replies", "approvals", "tasks", "answered", "finished", "updates", "files"] as const;
export type ClientNewsCount = (typeof CLIENT_NEWS_COUNTS)[number];
export type ClientNewsCounts = Readonly<Record<ClientNewsCount, number>>;

/** These wait for the reader to do something, and the subject says so. */
const WAITING: readonly ClientNewsCount[] = ["replies", "approvals", "tasks"];

/** One of them, and several; what the agency did, as it is said after its name. */
type Phrase = { readonly en: readonly [string, string]; readonly sv: readonly [string, string] };
const PHRASES: Readonly<Record<ClientNewsCount, Phrase>> = {
  replies: {
    en: ["has written to you about a task", "has written to you about # tasks"],
    sv: ["har skrivit till dig om en uppgift", "har skrivit till dig om # uppgifter"],
  },
  approvals: {
    en: ["asks you to approve something", "asks you to approve # things"],
    sv: ["ber dig att godkänna en sak", "ber dig att godkänna # saker"],
  },
  tasks: {
    en: ["has given you something to do", "has given you # things to do"],
    sv: ["har gett dig en sak att göra", "har gett dig # saker att göra"],
  },
  answered: {
    en: ["has answered a request from your company", "has answered # requests from your company"],
    sv: ["har svarat på en förfrågan från er", "har svarat på # förfrågningar från er"],
  },
  finished: {
    en: ["has finished something your company asked for", "has finished # things your company asked for"],
    sv: ["har gjort klart en sak som ni bett om", "har gjort klart # saker som ni bett om"],
  },
  updates: {
    en: ["has written an update", "has written # updates"],
    sv: ["har skrivit en uppdatering", "har skrivit # uppdateringar"],
  },
  files: {
    en: ["has put a file in your portal", "has put # files in your portal"],
    sv: ["har lagt en fil i din portal", "har lagt # filer i din portal"],
  },
};

const SUBJECTS = {
  en: { waiting: ["1 thing is waiting for you", "# things are waiting for you"], news: ["1 new thing for you", "# new things for you"] },
  sv: { waiting: ["en sak väntar på dig", "# saker väntar på dig"], news: ["en nyhet till dig", "# nyheter till dig"] },
} as const;

const counted = ([one, many]: readonly [string, string], n: number): string => (n === 1 ? one : many.replace("#", String(n)));
const sumOf = (counts: ClientNewsCounts, keys: readonly ClientNewsCount[]): number => keys.reduce((n, k) => n + counts[k], 0);

/** What such a mail was about, for the list of mail that was given up. */
export const clientNewsSubject = (locale: string, agency: string): string =>
  locale === "sv" ? `${agency}: nytt i din kundportal` : `${agency}: news in your client portal`;

/**
 * The mail, or null when there is nothing left to say: what was asked has been
 * taken back, or they have answered already. `links` are built by the caller.
 */
export function renderClientNews(
  locale: string,
  counts: ClientNewsCounts,
  agency: string,
  links: { readonly portal: string; readonly unsubscribe: string },
): { subject: string; text: string } | null {
  const said = CLIENT_NEWS_COUNTS.filter((k) => counts[k] > 0);
  if (said.length === 0) return null;
  const lang = locale === "sv" ? "sv" : "en";
  const waiting = sumOf(counts, WAITING);
  const subject = waiting > 0 ? counted(SUBJECTS[lang].waiting, waiting) : counted(SUBJECTS[lang].news, sumOf(counts, said));
  const did = new Intl.ListFormat(lang === "sv" ? "sv-SE" : "en-GB", { type: "conjunction" }).format(
    said.map((k) => counted(PHRASES[k][lang], counts[k])),
  );
  const [open, why, stop] =
    lang === "sv"
      ? ["Öppna kundportalen", `Du får det här mejlet när ${agency} har lagt något nytt i din kundportal.`, "Sluta få de här mejlen"]
      : ["Open the portal", `You get this email when ${agency} has put something new in your client portal.`, "Stop these emails"];
  return {
    subject: `${agency}: ${subject}`,
    text: [`${agency} ${did}.`, `${open}:\n${links.portal}`, `${why}\n${stop}: ${links.unsubscribe}`].join("\n\n"),
  };
}
