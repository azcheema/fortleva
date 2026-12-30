/**
 * The static notification-kind catalog (DATA_MODEL.md §6.18, plan
 * §3.5). One entry per kind fixes its audience, class and email
 * behaviour — never decided at a call site. Kind codes reuse the audit
 * namespace shape (`entity.verb`) but are their OWN catalog: a kind is
 * a fan-out decision, an audit action is a record.
 *
 * CI-tested invariant (kind-catalog audience test, PLAN §2 tripwire):
 * every CONTACT-audience kind is `clientVisibleOnly` — its fan-out may
 * only ever run from a CLIENT_VISIBLE fact. 2W ships MEMBER kinds only;
 * the first CONTACT kinds arrive with the Phase 3 portal.
 */

export type NotificationAudience = "MEMBER" | "CONTACT";

/**
 * `NotificationPreference.emailLevel`, ORDERED from silent to loudest.
 * The order is the whole mechanism: a kind names the weakest level that
 * still gets it, and a receiver gets the mail when their level is at
 * least that loud. Index order is load-bearing — do not re-sort.
 */
export const EMAIL_LEVELS = ["NONE", "MENTIONS", "PARTICIPATING", "ALL"] as const;

export type EmailLevelValue = (typeof EMAIL_LEVELS)[number];

export const isEmailLevel = (v: string | null | undefined): v is EmailLevelValue =>
  v !== null && v !== undefined && (EMAIL_LEVELS as readonly string[]).includes(v);

export type NotificationKindSpec = {
  readonly audience: NotificationAudience;
  readonly class: "INSTANT" | "COALESCED" | "DIGEST_ONLY";
  /** REQUIRED true for CONTACT kinds (CI tripwire). */
  readonly clientVisibleOnly?: true;
  /** INSTANT kinds only: email delivery detail. */
  readonly email?: {
    /**
     * The WEAKEST `emailLevel` that still receives this kind by mail.
     * Required, so a new emailing kind cannot be added without deciding
     * where it sits — "NONE" is deliberately not expressible: a level
     * of NONE means no mail, ever, and a kind that could override it
     * would make the setting a suggestion.
     */
    readonly atLevel: Exclude<EmailLevelValue, "NONE">;
    /** Delay before the outbox may send (assignment: 2 min). */
    readonly debounceMinutes?: number;
    /** Worker marks SKIPPED when every linked notification is read. */
    readonly cancelledIfRead?: true;
  };
};

/** The 2W set: assignment + mention are the ONLY instant email kinds
 * (plan §3.5); everything else coalesces until Phase 5 digests. */
const KINDS = {
  "work_item.assigned": {
    audience: "MEMBER",
    class: "INSTANT",
    // Being handed a task IS participating in it.
    email: { atLevel: "PARTICIPATING", debounceMinutes: 2, cancelledIfRead: true },
  },
  "comment.mentioned": {
    audience: "MEMBER",
    class: "INSTANT",
    // The quietest setting that still mails: someone typed your name.
    email: { atLevel: "MENTIONS" },
  },
  "work_item.commented": {
    audience: "MEMBER",
    class: "COALESCED",
  },
  /**
   * Phase 3: a CLIENT submitted a request through the portal, and it is
   * sitting in triage (`modules/work/portal-writes.ts`).
   *
   * AUDIENCE IS MEMBER, WHICH IS NOT A CONTRADICTION. The `audience`
   * field names who RECEIVES the notification, not who caused it — the
   * contact is the actor and the agency is the reader — so the
   * `clientVisibleOnly` tripwire (CONTACT kinds only) does not apply and
   * must not be set: setting it would claim this fan-out runs from a
   * client-visible fact for a client's benefit, which is the opposite of
   * what it does.
   *
   * INSTANT, and the level is PARTICIPATING rather than ALL. A request
   * is the one thing in this product a client can put on an agency's
   * board, and an agency that finds out about it on Friday has a client
   * who was ignored all week — so it is not a digest item. PARTICIPATING
   * because the receivers are the nearest people who can open it
   * (`whoHears`); a member who has turned email down to MENTIONS has said
   * they only want to be named, and a request names nobody.
   *
   * NO `debounceMinutes` AND NO `cancelledIfRead`: those exist for
   * assignment, where a colleague may undo the thing the mail is about
   * within two minutes. Nothing retracts a client's request.
   */
  "work_item.request_received": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 3 slice 6c: a CLIENT ticked "I've done my part" on a task the
   * agency assigned to them (`modules/work/portal-writes.ts`).
   *
   * AUDIENCE IS MEMBER for the same reason as the kind above — the
   * field names who RECEIVES, not who caused it — so `clientVisibleOnly`
   * does not apply and must not be set.
   *
   * INSTANT, and this one is easier to justify than a request: the
   * whole point of assigning a task to a client is that the agency is
   * BLOCKED until it comes back, so the moment it does is the moment
   * somebody can pick the work up. A digest here would mean paying for
   * the round trip and then sitting on the answer.
   *
   * PARTICIPATING rather than ALL, matching the receivers (`whoHears` —
   * the nearest people who can open it): a member who has turned email
   * down to MENTIONS has said they only want to be named, and this names
   * nobody.
   *
   * NO `cancelledIfRead` AND NO `debounceMinutes`, which is a real
   * difference from `work_item.assigned` and not an omission. Those
   * exist because a colleague may undo the thing the mail is about
   * within two minutes. A claim CAN be retracted — the tick is a toggle
   * — but a retraction is not an undo: the client said something and
   * then said otherwise, and both are facts the agency may need. The
   * dedupe key still collapses a tick/untick/tick flurry while the
   * first row is unread and not snoozed.
   */
  "work_item.completed_by_contact": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 3 slice 75: a CLIENT wrote a comment on a shared task
   * (`modules/work/portal-comment.ts`, announced after the write by
   * `modules/work/comment-announce.ts`).
   *
   * AUDIENCE IS MEMBER, as for the kinds above: the field names who
   * RECEIVES. INSTANT, by founder decision C43 (2026-09-28): a client
   * who writes to the agency is waiting on an answer, and an agency that
   * finds out in a digest has a client who was ignored — the request
   * intake's argument. A MEMBER's comment stays `work_item.commented`,
   * coalesced: a colleague's remark is the team's own conversation.
   *
   * THE RECEIVERS are the task's owner — its member assignee, while they
   * can open it — and otherwise the nearest people who can (`whoHears`),
   * which is C43's "owner, else project" and on from there (C117).
   * PARTICIPATING, matching them: a member who has turned email down to
   * MENTIONS has said they only want to be named, and a client's comment
   * names nobody (only a teammate's internal note can, C101). No
   * `debounceMinutes`, no `cancelledIfRead`: a client cannot take a comment
   * back. The dedupe key collapses a flurry of comments on one task into one
   * unread row — and so one email — until it is read, or snoozed.
   */
  "work_item.client_commented": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Slice 153 (C119 (b)): a CLIENT sent files without a word, on their Files page
   * or on a task. Files that come WITH words are told of by the words' own kind
   * (`work_item.request_received`, `work_item.client_commented`), so one sending
   * is one notice. AUDIENCE, class and level as those: the client is waiting for
   * somebody to look, and the receivers are the nearest who can (`whoHears`).
   * One unread row a day for each task, project or company: what comes while it is
   * unread is not told a second time, but never for longer than that day.
   */
  "file.client_sent": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 3, sign-off: a CLIENT approved, or asked for changes to, a
   * shipped version or a delivered file the agency asked them to sign
   * off (`src/projects/portal-signoff.ts`, `src/documents/portal-signoff.ts`).
   *
   * AUDIENCE IS MEMBER, as for the two kinds above: the field names who
   * RECEIVES. INSTANT for the same reason a tick is: the agency asked
   * and is waiting on the answer — "changes requested" is work somebody
   * should pick up now, and "approved" is the moment an invoice or a
   * launch can move. PARTICIPATING, matching the receivers (`whoHears`:
   * the nearest people who can open it, starting at the client when the
   * file was shared with the company itself). No `debounceMinutes`, no
   * `cancelledIfRead`: a
   * decision is final until staff ask again, so there is nothing to
   * undo inside two minutes. The dedupe key collapses a decision that
   * is re-asked and re-decided while the first row is unread and not
   * snoozed.
   */
  "approval.decided": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  // 2T: budget threshold crossed (once per budget × period × threshold —
  // the BudgetAlert unique dedupes; ids only; coalesces until digests).
  "budget.threshold_reached": {
    audience: "MEMBER",
    class: "COALESCED",
  },
  /**
   * Phase 3V slice 89 — THE RENEWAL REMINDERS, sent by the daily job
   * (`src/modules/vault/reminders.ts`) at 60 / 30 / 14 / 7 / 1 days before
   * the date, one band at a time (`reminder-bands.ts`):
   *   - `expiration.asset_due` — an asset in use (a domain, a certificate,
   *     a licence…) renews or expires (founder decision C53: to the
   *     client's people — that project's for a project's asset — and, by
   *     C57, the workspace's owners always);
   *   - `expiration.agreement_ending` — an agreement ENDS (C55: a regular
   *     renewal sends nothing; the same people as an asset);
   *   - `expiration.contract_ending` — a SIGNED contract ENDS (Phase 4
   *     slice 112c2, C86 (c): like an agreement — the client's directly
   *     assigned people and the owners, held to `contract:view`);
   *   - `expiration.logins_expiring` — logins expire, as a COUNT per client
   *     and never by name (C56, C54: which ones stays behind the vault's
   *     door), to everyone who can open them.
   *
   * INSTANT, because the date does not wait for a digest — and the point
   * of 60 days' notice is lost if the first word arrives on Friday.
   * PARTICIPATING, matching the receivers: the people who look after that
   * client and the owners who answer for every client, and a member who
   * has turned email down to MENTIONS has said they only want to be named. No `debounceMinutes` (nothing
   * retracts a date) and no `cancelledIfRead` (the job and the drain are
   * minutes apart). The job's own table is the dedupe; the notification's
   * key repeats it.
   */
  "expiration.asset_due": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  "expiration.agreement_ending": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  "expiration.contract_ending": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  "expiration.logins_expiring": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 3V slice 96 — a CLIENT handed a login over through the portal
   * (`src/modules/vault/submission-portal-writes.ts`; founder decision
   * C64 (c)). AUDIENCE IS MEMBER: the field names who RECEIVES.
   *
   * THE ENTITY IS THE CLIENT, NEVER THE LOGIN: the inbox names the client
   * to a reader who can open one of its handed-over logins
   * (`submissionSubjects`), and which one stays behind the vault's door
   * (C54). The receivers are the client's people — that project's for a
   * login sent for a project, else those assigned to the client — and the
   * owners, always, each held to `credential:view` and the vault's anchor rule
   * (`submission-receivers.ts`).
   *
   * INSTANT and PARTICIPATING, the request intake's reasoning: a client
   * who hands something over is waiting for the agency to use it, and the
   * receivers are the people looking after that client. No
   * `debounceMinutes` and no `cancelledIfRead` — nothing retracts a
   * hand-over; the dedupe key (one per client) folds a client sending a
   * dozen logins in one sitting into one unread row, and so one mail.
   */
  "credential.submitted": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 3V slice 98 (founder decision C66 (c)): the contact the agency
   * asked for a login pressed "We don't have this". To the people a sent
   * login would have been told to (`submissionReceivers`) and the member
   * who asked. INSTANT and PARTICIPATING, as a hand-over is: the team was
   * waiting on it and now has to find the login another way. Entity: the
   * ASK, so the inbox can lead to where it is listed (the client's or the
   * project's Vault tab); the row names the client, never what was asked
   * (C54 — what a client's logins are called stays behind the door). One
   * row per ask: a decline happens once.
   */
  "credential.ask_declined": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 3V slice 99 (founder decision C67 (b), (c)): someone kept failing
   * at a client's logins page while signed in as that client person — the
   * portal password wrong five times in a day (there or, since slice 159, at a
   * contract's signature), or the mailed code wrong
   * five times in a day — so it is probably not them. To the OWNERS, who can
   * pause that person's access. INSTANT with NO `email` block, on purpose:
   * the owners' mail is a SECURITY NOTICE sent whatever their email level,
   * straight into the outbox under its own template key
   * (`door-alarm-mail-keys.ts` — the export's notice and the sealed asks'
   * mails are the precedent), so this kind is only the inbox row beside it:
   * mailing it here as well would send two, and a COALESCED kind would fold
   * an alarm into a later digest. Entity: the CONTACT; the row names the
   * person and their client under the READER's own `client:view` and scope
   * (`src/modules/vault/door-alarm-subjects.ts`). One row per alarm, at
   * most one alarm per sign per person a day (`door-alarm.ts`).
   */
  "contact.logins_alarm": {
    audience: "MEMBER",
    class: "INSTANT",
  },
  /**
   * Phase 5 slice 102 (founder decision C70): a project's progress update
   * is due today, or one or two working days late — sent by the hourly job
   * (`src/modules/work/update-reminders.ts`) once on each of those three
   * days, never on a weekend. To the project's LEAD, or, with no lead able
   * to hear it, to the nearest people who can (C70 (a), (f), C117) — each
   * held to `RECEIVER_CODES` (`update-reminders.ts`) and to the project's
   * scope, and nobody at all while the workspace's work module is closed:
   * only a publish clears the reminder.
   *
   * INSTANT and PARTICIPATING: it is the receiver's own job, on a day — a
   * digest the next morning is a day late by construction — and a member
   * who has turned email down to MENTIONS has said they only want to be
   * named. No `debounceMinutes` and no `cancelledIfRead`: the job re-reads
   * the project in the sending transaction, so a post published since sends
   * nothing. Entity: the PROJECT; the row names it under the reader's own
   * `project:view` and scope and links to its Updates tab when the reader
   * holds `project_update:view` (C34). The job's own table is the dedupe;
   * the notification's key — one per day and step — repeats it, so an
   * unread due-day row never swallows the next day's reminder.
   */
  "project_update.due": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Slice 135 (founder decision C112 (d)): a progress update SCHEDULED to
   * publish could not go out — its scheduler may no longer publish there,
   * the project was archived, it was empty, a post for the client named work
   * made private since, or the hourly run reached it a day late
   * (`src/modules/work/scheduled-updates.ts`). To the member who
   * scheduled it, while active (reason REQUESTER, "You asked"), and, when
   * they can no longer send it themselves, to the nearest people who can
   * (`whoHears`, C117). The draft stays, unscheduled.
   *
   * INSTANT and INBOX ONLY — no `email`: C112 (d) chose an inbox note, and a
   * scheduled post that did not go out is something to see the next time
   * you look, not a mail. Entity: the PROJECT, named and linked to its
   * Updates tab exactly as `project_update.due`'s rows are (inbox.ts). The
   * key carries the schedule's hour: a post refused, scheduled for ANOTHER
   * hour and refused again is told twice; for the same hour, while the first
   * row is unread, once.
   */
  "project_update.schedule_failed": {
    audience: "MEMBER",
    class: "INSTANT",
  },
  /**
   * Phase 4 slice 112b2 (founder decision C85 (a)): the client's signer SIGNED
   * a contract, or DECLINED it, in the portal (`src/modules/contracts/
   * portal-sign.ts`, announced after the census write by `sign-announce.ts`).
   * To the member who SENT it — while active — and nobody else (C85 (a), over
   * every owner and over everyone assigned to the client); when the sender has
   * LEFT, the workspace's active owners instead (C85 (f)), reason OWNER.
   *
   * AUDIENCE IS MEMBER: the field names who RECEIVES. INSTANT and
   * PARTICIPATING: the sender asked for the signature and is waiting on it — a
   * signed contract is the moment work or an invoice can move, a refusal is a
   * conversation to have now — and a member who has turned email down to
   * MENTIONS has said they only want to be named. No `debounceMinutes`, no
   * `cancelledIfRead`: a decision is final. Entity: the CONTRACT; the inbox
   * names it (its title and client) under the reader's own `contract:view`
   * and scope (`src/modules/contracts/subjects.ts`). One row per contract.
   */
  "contract.signed": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  "contract.declined": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 4 slice 113b (founder decision C88 (d)): the renewal job drafted an
   * invoice — a client's agreements renew in 14 days — and it waits to be
   * checked and issued (`src/modules/invoicing/renewals.ts`). To the people
   * who may ISSUE it and reach its client directly; IDS ONLY (the client, the
   * invoice, how many renewals were added); deduplicated per draft while
   * unread.
   *
   * COALESCED, NO `email` — "no email every month" (C88 (d)): the inbox only,
   * as the budget alert, the other notice a job writes under SYSTEM; not a
   * push either (`isPushKind` wants INSTANT). The team's summary email still
   * counts it (C68 (h)), which the founder was told.
   */
  "invoice.renewal_drafted": {
    audience: "MEMBER",
    class: "COALESCED",
  },
  /**
   * Phase 7 slice 120 (founder decision C96 (c)): on the 1st the drafter made
   * a client's monthly report by itself — private, waiting for someone to
   * read it, add the team's words if they like, and publish it
   * (`src/documents/report-drafts.ts`). To the people who may PUBLISH that
   * client's reports and reach the client directly; IDS ONLY (the client,
   * the document, the month); deduplicated per draft while unread.
   *
   * COALESCED, NO `email` — "no email, like the renewal invoice drafts"
   * (C96 (c)): the inbox only; not a push either (`isPushKind` wants
   * INSTANT). The team's summary email still counts it (C68 (h)).
   */
  "report.drafted": {
    audience: "MEMBER",
    class: "COALESCED",
  },
  /**
   * Phase 4 slice 114c (founder decisions C89 (c), (e), C90 (a)): sending to
   * Fortnox stopped (an entry refused, or only a PDF that never attached —
   * the words are neutral, "needs attention": the code review's M1) — told ONCE per
   * breakage (`stopped`), then every Monday at 08:00 workspace time while it
   * is still stopped (`still_stopped`), by the nightly send itself
   * (`tellOwners`, `src/modules/invoicing/fortnox-send.ts`). To the
   * workspace's ACTIVE OWNERS, reason OWNER (C89 (c)).
   *
   * INSTANT and PARTICIPATING — "inbox and email as the owner's email setting
   * allows, the same rule as other work notices" (C90 (a), over email always
   * like a security notice): books that quietly fall behind are the risk, and
   * a member who turned email down to MENTIONS has said they only want to be
   * named. No `debounceMinutes`, no `cancelledIfRead`: the connection's
   * `stop_told_at` is the dedupe, and a Monday reminder is meant to land even
   * over an unread first notice. Entity: the CONNECTION; the inbox names its
   * Fortnox company and links to the Bookkeeping page under the reader's own
   * codes (`fortnoxSubjects`, `src/modules/invoicing/subjects.ts`); the mail
   * names nothing (S8, ARC-09).
   */
  "integration.fortnox_stopped": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  "integration.fortnox_still_stopped": {
    audience: "MEMBER",
    class: "INSTANT",
    email: { atLevel: "PARTICIPATING" },
  },
  /**
   * Phase 4 slice 114c (founder decision C90 (b)): sending to Fortnox works
   * again — written in the transaction that audits `integration.restored`,
   * only when the owners were told of that breakage. A NOTE IN THE INBOX, NO
   * EMAIL: COALESCED with no `email`, so it neither mails nor pushes; the
   * team's summary still counts it while unread, as every kind (C68 (h)).
   */
  "integration.fortnox_restored": {
    audience: "MEMBER",
    class: "COALESCED",
  },
  /**
   * Slice 146: the mail worker gave some of this workspace's mail up, after
   * three days of trying, two hours of refusals (`TRIES`, `src/jobs/outbox.ts`) or
   * three days of a closed client portal. To its ACTIVE OWNERS, reason OWNER, deduplicated per
   * workspace while unread: an outage loses many at once. COALESCED, NO
   * `email`: a mail about mail that cannot be sent would be one more of them.
   * Entity: the workspace; the inbox names the newest address and links to the
   * list in Settings, for a reader who may open it (`givenUpSubject`).
   */
  "mail.given_up": {
    audience: "MEMBER",
    class: "COALESCED",
  },
} as const satisfies Record<string, NotificationKindSpec>;

export type NotificationKind = keyof typeof KINDS;

/** Values deliberately widened to the spec type so consumers see the
 * optional fields (email, clientVisibleOnly) uniformly. */
export const NOTIFICATION_KINDS: Readonly<Record<NotificationKind, NotificationKindSpec>> = KINDS;

export const isNotificationKind = (kind: string): kind is NotificationKind =>
  Object.hasOwn(NOTIFICATION_KINDS, kind); // own keys only —  admits "constructor"

const LEVEL_RANK: Record<EmailLevelValue, number> = {
  NONE: 0,
  MENTIONS: 1,
  PARTICIPATING: 2,
  ALL: 3,
};

/**
 * May this receiver be mailed about this kind, at this level?
 *
 * A kind with no `email` block never mails at all (COALESCED and
 * DIGEST_ONLY kinds wait for the Phase-5 digest), so the answer is no
 * regardless of the level — the setting cannot make a silent kind
 * loud, only a loud kind silent.
 */
export function emailAllowed(level: EmailLevelValue, kind: NotificationKind): boolean {
  const spec = NOTIFICATION_KINDS[kind].email;
  if (!spec) return false;
  return LEVEL_RANK[level] >= LEVEL_RANK[spec.atLevel];
}
