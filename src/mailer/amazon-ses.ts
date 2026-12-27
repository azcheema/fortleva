import { SendEmailCommand, SESv2Client, type SendEmailCommandInput } from "@aws-sdk/client-sesv2";

import type { AmazonSesConfig } from "@/config";

import type { MailMessage } from "./index";

/**
 * THE AMAZON SES TRANSPORT (ARCHITECTURE.md ARC-09; Phase 5 slice 103, founder
 * decision C71) — the SESv2 API, never SMTP (ARC-09: the IAM policy that lets the
 * key send, only as an address at our mail domain, and nothing else is what makes a
 * leaked one useless for anything else). `src/mailer/index.ts` chooses it (`mailTransportKind`,
 * src/config); nothing else in the product imports it (tests do).
 *
 * One message, one recipient, plain text (and HTML only if a caller ever gives
 * one) — emails carry links, not data. `Reply-To` when the caller resolved one
 * (C68), and RFC 8058's two headers when the mail carries a one-click
 * unsubscribe (C69): `List-Unsubscribe: <url>` and
 * `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, which RFC 8058 wants
 * covered by the DKIM signature — Easy DKIM is expected to sign them, and the
 * go-live smoke checks the `h=` tag rather than trusting that (RUNBOOK §9 step
 * 9 (a)). A configuration set, when configured, routes this send's
 * events to the feedback topic (RUNBOOK §9).
 *
 * **A FAILURE IS RE-THROWN AS ITS NAME AND STATUS ONLY.** An SES error message
 * can quote the recipient ("Email address is not verified. The following
 * identities failed the check …: <address>"), and the outbox keeps the message
 * in `lastError` — 90 days, and in the tenant's own data export. The name
 * (`MessageRejected`, `TooManyRequestsException`, …) and the HTTP status are
 * what an operator needs. The message is read HERE, for one thing: whether it
 * names the person's address (`failureOf`).
 */

/** SES is given this long to answer before a mail counts as unanswered: long enough for an invoice's PDF. */
export const ANSWER_WITHIN_MS = 20_000;

/** The client calls this transport makes — a seam the unit test fills. */
export type SesSend = (input: SendEmailCommandInput) => Promise<unknown>;

export function sesClientSend(
  config: AmazonSesConfig,
  /** How long a connection, and then an answer, is waited for. */
  limits: { readonly connectionTimeout: number; readonly requestTimeout: number } = { connectionTimeout: 5_000, requestTimeout: ANSWER_WITHIN_MS },
): SesSend {
  const client = new SESv2Client({
    region: config.region,
    // Pinned in src/config: no `AWS_ENDPOINT_URL*` variable redirects a signed request.
    endpoint: config.endpoint,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // The second try is ours (`withOneMoreTry`): the SDK's would send a mail
    // again that SES may have taken.
    maxAttempts: 1,
    // `throwOnRequestTimeout`, or a request that never ends is only warned
    // about in the log while the drain waits for it.
    requestHandler: { ...limits, throwOnRequestTimeout: true },
  });
  return withOneMoreTry((input) => client.send(new SendEmailCommand(input)));
}

/** Sent, and no answer within `requestTimeout`: SES may well have taken the mail. */
const wentUnanswered = (e: unknown): boolean =>
  e instanceof Error && e.name === "TimeoutError" && (e as { code?: unknown }).code === "ETIMEDOUT";

/**
 * ONE MORE TRY, AT ONCE, for a throttle or a dropped connection: one that has
 * stood idle is often dead, and whoever pressed Invite should not hear of it.
 * Not for a mail SES has said no to, nor for one it may have taken, which would
 * arrive twice. After that it is the outbox's turn, with waits of its own.
 */
export const withOneMoreTry =
  (sendOnce: SesSend, pauseMs = 300): SesSend =>
  async (input) => {
    try {
      return await sendOnce(input);
    } catch (e) {
      const { status } = tagOf(e);
      if (wentUnanswered(e) || (status !== null && status < 500 && status !== 429)) throw e;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
      return sendOnce(input);
    }
  };

export function sendEmailInput(
  msg: MailMessage & { from: string },
  configurationSet: string | null,
): SendEmailCommandInput {
  return {
    FromEmailAddress: msg.from,
    Destination: { ToAddresses: [msg.to] },
    ...(msg.replyTo ? { ReplyToAddresses: [msg.replyTo] } : {}),
    ...(configurationSet ? { ConfigurationSetName: configurationSet } : {}),
    Content: {
      Simple: {
        Subject: { Data: msg.subject, Charset: "UTF-8" },
        Body: {
          Text: { Data: msg.text, Charset: "UTF-8" },
          ...(msg.html ? { Html: { Data: msg.html, Charset: "UTF-8" } } : {}),
        },
        ...(msg.listUnsubscribe
          ? {
              Headers: [
                { Name: "List-Unsubscribe", Value: `<${msg.listUnsubscribe}>` },
                { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
              ],
            }
          : {}),
        // An issued invoice's PDF (slice 109, C79 (a)): a real attachment,
        // base64 on the wire (the SDK encodes the bytes).
        ...(msg.attachments && msg.attachments.length > 0
          ? {
              Attachments: msg.attachments.map((a) => ({
                FileName: a.filename,
                ContentType: a.contentType,
                ContentDisposition: "ATTACHMENT" as const,
                ContentTransferEncoding: "BASE64" as const,
                RawContent: a.content,
              })),
            }
          : {}),
      },
    },
  };
}

/** `<ErrorName> (<status>)` — never the error's message (see the header). */
function tagOf(e: unknown): { readonly tag: string; readonly status: number | null } {
  const name = e instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(e.name) ? e.name : "Error";
  const meta = typeof e === "object" && e !== null ? (e as { $metadata?: { httpStatusCode?: unknown } }).$metadata : undefined;
  const status = typeof meta?.httpStatusCode === "number" ? meta.httpStatusCode : null;
  return { tag: status === null ? name : `${name} (${status})`, status };
}

/**
 * THE FAILURES THE OUTBOX TELLS APART (`src/jobs/outbox.ts`). Whatever is none
 * of these is the mail service, the network or our own code.
 *
 * REFUSED: SES answered, and does not take this mail. The answer came at once
 * and says nothing about the next mail, so it is no sign that the service is
 * down.
 */
export class MailRefusedError extends Error {
  constructor(what: string) {
    super(`amazon-ses: ${what}`);
    this.name = "MailRefused";
  }
}

/** Refused for its one ADDRESS, by SES or here before SES is asked. It will be refused tomorrow too. */
export class RecipientRefusedError extends MailRefusedError {
  constructor(what: string) {
    super(what);
    this.name = "RecipientRefused";
  }
}

/** Sent, and never answered: it may have arrived, and each further try may be one more of it. */
export class MailUnansweredError extends Error {
  constructor(what: string) {
    super(`amazon-ses: ${what}`);
    this.name = "MailUnanswered";
  }
}

/** The address in a From header, `Name <address>` or bare. */
const addressIn = (from: string): string => (/<([^<>]+)>\s{0,9}$/.exec(from)?.[1] ?? from).trim().toLowerCase();

/**
 * Our own error for what the SDK threw. An address SES refuses is known by its
 * message naming it, never by the error's name: `MessageRejected` is its answer
 * to a SENDER it does not know as well, which is everybody's mail and not one
 * person's address, and that message names ours.
 */
export function failureOf(e: unknown, msg: { readonly to: string; readonly from: string }): Error {
  const { tag, status } = tagOf(e);
  if (wentUnanswered(e)) return new MailUnansweredError(tag);
  if (status === null || status < 400 || status >= 500 || status === 429) return new Error(`amazon-ses: ${tag}`);
  const said = e instanceof Error ? e.message.toLowerCase() : "";
  const theirs = said.includes(msg.to.trim().toLowerCase()) && !said.includes(addressIn(msg.from));
  return theirs ? new RecipientRefusedError(tag) : new MailRefusedError(tag);
}

/**
 * Domains no real mailbox lives at (RFC 2606 / RFC 6761): every fixture,
 * dbtest and e2e address uses one. Sent through SES, each is a hard bounce —
 * and a run of them counts against the ACCOUNT's bounce rate, which SES pauses
 * at, with production's mail (the design review's medium). Refused in every
 * mode, before SES is asked.
 */
const RESERVED_DOMAIN = /(^|\.)(invalid|test|example|localhost)$|(^|\.)example\.(com|net|org)$/i;

export function isReservedRecipient(address: string): boolean {
  const at = address.lastIndexOf("@");
  return at < 0 || RESERVED_DOMAIN.test(address.slice(at + 1).trim());
}

export function amazonSesTransport(
  config: AmazonSesConfig,
  sendCommand: SesSend = sesClientSend(config),
): (msg: MailMessage & { from: string }) => Promise<void> {
  return async (msg) => {
    if (isReservedRecipient(msg.to)) throw new RecipientRefusedError("ReservedRecipientDomain");
    // A machine that is not a deployment mails only the addresses it was given
    // (`MAIL_DEV_RECIPIENTS`, src/config `mailTransportKind`).
    if (config.allowedRecipients !== null && !config.allowedRecipients.has(msg.to.trim().toLowerCase())) {
      throw new RecipientRefusedError("RecipientNotAllowedHere");
    }
    try {
      await sendCommand(sendEmailInput(msg, config.configurationSet));
    } catch (e) {
      throw failureOf(e, msg);
    }
  };
}
