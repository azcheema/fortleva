/**
 * THE CLIENTS' WEEKLY SUMMARY EMAIL — its PURE half (Phase 5 slice 101;
 * founder decision C69, on C68 (b), (e); DATA_MODEL.md §6.18 item 9).
 *
 * Every person at a client with portal access gets one mail on Monday at
 * 08:00 in the WORKSPACE's time zone, counting what is new in their portal
 * since their last summary and what is still waiting on them — each person
 * only what THEY can see there, because every number comes from the portal's
 * own projections run as that person (`src/jobs/client-digests.ts`). It goes
 * while something waits on them even when nothing is new (C69 (c)), and
 * never when there is neither.
 *
 * It says HOW MANY and links (C68 (e), ARC-09): no project, task or file is
 * ever named in it — a mail cannot leak what it does not carry. The one name
 * is the agency's, whom it is from (slice 151, C119 (a)).
 *
 * Everything here decides what a summary SAYS and is unit-tested; the job is
 * queries, the outbox sends.
 */

/** The outbox TEMPLATE key of a client person's summary (not a notification kind). */
export const CONTACT_DIGEST_MAIL = "digest.contact";

/** Monday (`NotificationPreference.digestWeekday`'s numbering) at 08:00 — C68 (b). */
export const CLIENT_DIGEST_WEEKDAY = 1;
export const CLIENT_DIGEST_HOUR = 8;

/** The outbox idempotency key — DATA_MODEL §6.18's `digest:<receiver>:<periodKey>`, one per ISO week. */
export const contactDigestKey = (contactId: string, periodKey: string): string =>
  `digest:contact:${contactId}:${periodKey}`;

/**
 * What a summary counts, in the order it says it. The first six are NEW
 * since the last summary — reports published since slice 115 (C91 (c)), requests
 * answered and finished since slice 152; the rest are WAITING on the reader now,
 * however old — contracts waiting for their signature since slice 112b2 (C85 (d)).
 */
export const CLIENT_DIGEST_COUNTS = [
  "updates",
  "reports",
  "replies",
  "answered",
  "finished",
  "files",
  "signoffs",
  "contracts",
  "tasks",
  "logins",
] as const;
export type ClientDigestCount = (typeof CLIENT_DIGEST_COUNTS)[number];
export type ClientDigestCounts = Readonly<Record<ClientDigestCount, number>>;

const NEW: readonly ClientDigestCount[] = ["updates", "reports", "replies", "answered", "finished", "files"];
const WAITING: readonly ClientDigestCount[] = ["signoffs", "contracts", "tasks", "logins"];

/**
 * `counts` as stored in an outbox row's `params` — untrusted Json: only a
 * known key with a positive whole number survives; everything else is 0.
 */
export function readClientDigestCounts(raw: unknown): ClientDigestCounts {
  const out = Object.fromEntries(CLIENT_DIGEST_COUNTS.map((k) => [k, 0])) as Record<ClientDigestCount, number>;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of CLIENT_DIGEST_COUNTS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === "number" && Number.isInteger(v) && v > 0) out[key] = v;
  }
  return out;
}

/** Is there anything to say? Something new, or something waiting (C69 (c)). */
export const clientDigestHasNews = (counts: ClientDigestCounts): boolean =>
  CLIENT_DIGEST_COUNTS.some((k) => counts[k] > 0);

type Line = { readonly en: (n: number) => string; readonly sv: (n: number) => string };

const line = (en: [string, string], sv: [string, string]): Line => ({
  en: (n) => (n === 1 ? en[0] : en[1].replace("#", String(n))),
  sv: (n) => (n === 1 ? sv[0] : sv[1].replace("#", String(n))),
});

/** One line per count, under a heading that says "New" or "Waiting for you". Every line names nothing (C68 (e)). */
const LINES: Readonly<Record<ClientDigestCount, Line>> = {
  updates: line(["1 new update", "# new updates"], ["1 ny uppdatering", "# nya uppdateringar"]),
  reports: line(["1 new report", "# new reports"], ["1 ny rapport", "# nya rapporter"]),
  replies: line(["1 task with a new reply", "# tasks with a new reply"], ["1 uppgift med ett nytt svar", "# uppgifter med nya svar"]),
  answered: line(["1 request answered", "# requests answered"], ["1 förfrågan har fått svar", "# förfrågningar har fått svar"]),
  finished: line(
    ["1 thing your company asked for is done", "# things your company asked for are done"],
    ["1 sak som ni bett om är klar", "# saker som ni bett om är klara"],
  ),
  files: line(
    ["1 file shared with you or changed", "# files shared with you or changed"],
    ["1 fil som har delats med dig eller ändrats", "# filer som har delats med dig eller ändrats"],
  ),
  signoffs: line(["1 thing to approve", "# things to approve"], ["1 sak att godkänna", "# saker att godkänna"]),
  contracts: line(["1 contract to sign", "# contracts to sign"], ["1 kontrakt att skriva under", "# kontrakt att skriva under"]),
  tasks: line(["1 task to do", "# tasks to do"], ["1 uppgift att göra", "# uppgifter att göra"]),
  logins: line(["1 login to send", "# logins to send"], ["1 inloggning att skicka", "# inloggningar att skicka"]),
};

export const contactDigestSubject = (locale: string, agency: string): string =>
  locale === "sv" ? `${agency}: din veckosammanfattning` : `${agency}: your weekly summary`;

/**
 * The mail, or null when there is nothing to say (the outbox turns that into
 * SKIPPED). `links` are built by the caller: the portal, and this person's
 * own unsubscribe page.
 */
export function renderContactDigest(
  locale: string,
  rawCounts: unknown,
  agency: string,
  links: { readonly portal: string; readonly unsubscribe: string },
): { subject: string; text: string } | null {
  const counts = readClientDigestCounts(rawCounts);
  if (!clientDigestHasNews(counts)) return null;
  const lang = locale === "sv" ? "sv" : "en";
  const block = (keys: readonly ClientDigestCount[]): string[] =>
    keys.filter((k) => counts[k] > 0).map((k) => `- ${LINES[k][lang](counts[k])}`);
  const fresh = block(NEW);
  const waiting = block(WAITING);

  const subject = contactDigestSubject(lang, agency);
  if (lang === "sv") {
    const parts = [`Här är din veckosammanfattning från ${agency}.`];
    if (fresh.length > 0) parts.push(`Nytt sedan din förra sammanfattning:\n${fresh.join("\n")}`);
    if (waiting.length > 0) parts.push(`Väntar på dig:\n${waiting.join("\n")}`);
    parts.push(`Öppna kundportalen:\n${links.portal}`);
    parts.push(
      `Du får det här mejlet på måndagar eftersom du har tillgång till kundportalen hos ${agency}.\nSluta få de här mejlen: ${links.unsubscribe}`,
    );
    return { subject, text: parts.join("\n\n") };
  }
  const parts = [`Here is your weekly summary from ${agency}.`];
  // "Since your last summary", not "since last week": the chain can reach back
  // two weeks when last week's was dropped unsent (`digestSince`).
  if (fresh.length > 0) parts.push(`New since your last summary:\n${fresh.join("\n")}`);
  if (waiting.length > 0) parts.push(`Waiting for you:\n${waiting.join("\n")}`);
  parts.push(`Open the portal:\n${links.portal}`);
  parts.push(
    `You get this email on Mondays because you have access to the client portal of ${agency}.\nStop these emails: ${links.unsubscribe}`,
  );
  return { subject, text: parts.join("\n\n") };
}
