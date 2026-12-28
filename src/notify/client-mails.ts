/**
 * THE MAILS A CLIENT'S PERSON GETS UNTIL THEY SAY NO: the one of the same day
 * (slice 152; C119 (c)) and the Monday summary (slice 101; C69). What has a mail of
 * its own because it asks for one thing (a contract, an invoice, a report, a login)
 * is not among them. Plain, so that the page's buttons may read it too.
 */
export const CLIENT_MAILS = ["news", "summary"] as const;
export type ClientMail = (typeof CLIENT_MAILS)[number];

export const isClientMail = (v: unknown): v is ClientMail => typeof v === "string" && (CLIENT_MAILS as readonly string[]).includes(v);
