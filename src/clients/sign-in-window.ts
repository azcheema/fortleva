/**
 * The pure half of the Contacts tab's "Last visit …" line — no
 * database, so the rule that turns a read into one of these states is
 * unit-tested on its own (`sign-in-window.test.ts`). The read is
 * `contact-sign-ins.ts`.
 *
 * **THE ANSWER COVERS A WINDOW, AND SAYS SO.** SECURITY.md §7 keeps
 * auth events for twelve months. The read is bounded to that window
 * whether or not the retention job has run yet, so the tab says the same
 * true thing before and after the job starts deleting — PROVIDED the
 * job's cutoff is never later than `signInWindowStart(now)` (SECURITY.md
 * §7 states that invariant beside the schedule).
 */

/**
 * SECURITY.md §7: auth/session/download events are kept 12 months. The
 * copy says "for a year" / "på ett år", so a change here is a change to
 * `clients.contacts.signIn.notWithinYear` in both catalogues.
 */
export const SIGN_IN_WINDOW_MONTHS = 12;

/** `now` minus the window, in calendar months (UTC). */
export const signInWindowStart = (now: Date): Date => {
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - SIGN_IN_WINDOW_MONTHS);
  return since;
};

export type SignInState =
  /** They came by then, still signed in from before. */
  | { readonly kind: "visit"; readonly at: Date }
  /** They signed in then, and nothing later is known. */
  | { readonly kind: "at"; readonly at: Date }
  | { readonly kind: "never" }
  | { readonly kind: "notWithin" }
  /** Never given access: the status chip already says so. */
  | { readonly kind: "none" }
  /** Asked in, and the link they were sent opens until then. */
  | { readonly kind: "invited"; readonly until: Date }
  /** Asked in, and no link of theirs opens: it ran out, or was withdrawn and none followed. */
  | { readonly kind: "inviteOver" };

/**
 * A sign-in writes its session and its audit row a moment apart, by two clocks.
 * A session is not moved on again until half a day after that (`updateAge`,
 * `src/auth/portal.ts`), so a difference of minutes is one sign-in, not a visit.
 */
const SAME_MOMENT_MS = 60 * 60_000;

/**
 * With no sign-in inside the window, "Never" needs evidence, and there
 * are two kinds:
 *
 *  · **`activatedAt` is null** — nobody has ever accepted an invitation
 *    as this contact, and a portal session can only be created for an
 *    ACTIVE contact, which only an acceptance makes (RESUME returns a
 *    SUSPENDED contact to ACTIVE, and SUSPENDED is reachable only from
 *    ACTIVE). Proof at any age: a contact added years ago and invited
 *    last week has never signed in.
 *  · **the contact was created inside the window** — every sign-in they
 *    could have made is in the rows read. This one is only as good as the
 *    audit trail: the sink writes each row inside `guarded()`
 *    (`src/auth/audit-hooks.ts`), which swallows a failed write so a
 *    sign-in never breaks on an audit problem — and a dropped row would
 *    read here as "Never signed in".
 *
 * `activatedAt` alone is not enough the other way: an acceptance stamps
 * it afresh, so after an end-of-access and a re-invite it is the LATER
 * acceptance, and sign-ins from the first spell predate it. Hence the
 * window is measured against `createdAt`, and otherwise the answer is
 * "not for a year" — never "Never", which the log can no longer prove.
 *
 * SOMEBODY WHO HAS BEEN ASKED IN IS ANOTHER QUESTION (slice 144): whether the
 * link they hold still opens. A visit from before says nothing about that, and
 * "Invited" alone read the same for a link that works and for one that ran out
 * over a long weekend: nobody could see that the person was locked out.
 */
export function signInState(
  contact: { readonly createdAt: Date; readonly activatedAt: Date | null; readonly portalStatus: string },
  last: { readonly signIn?: Date | undefined; readonly visit?: Date | undefined; readonly invitedUntil?: Date | undefined },
  since: Date,
): SignInState {
  if (contact.portalStatus === "INVITED") {
    return last.invitedUntil ? { kind: "invited", until: last.invitedUntil } : { kind: "inviteOver" };
  }
  // A row wins over every status: what was written is what happened.
  const { signIn, visit } = last;
  if (visit !== undefined && (signIn === undefined || visit.getTime() - signIn.getTime() > SAME_MOMENT_MS)) {
    return { kind: "visit", at: visit };
  }
  if (signIn !== undefined) return { kind: "at", at: signIn };
  if (contact.portalStatus === "NO_ACCESS") return { kind: "none" };
  if (contact.activatedAt === null || contact.createdAt >= since) return { kind: "never" };
  return { kind: "notWithin" };
}
