import { AuthzError } from "@/authz/errors";
import { readPortalFileVersions } from "@/documents/portal-writes";
import { authorizePortal, withPortalRead, type PortalPrincipal } from "@/portal";
import type { PortalApprovalState } from "@/portal/signoff";

import { withoutHours } from "./update-snapshot";

/**
 * THE WORK MODULE'S PORTAL PROJECTIONS — READS ONLY.
 *
 * This is the file the Phase 3 decision memo calls the place the danger
 * concentrates (§2.2), and the reason is worth restating at the top of
 * it rather than in a doc: a projection is the last thing standing
 * between a tenant's internal rows and a stranger's browser, and it is
 * the one layer the database cannot help with. RLS decides which ROWS a
 * contact may read; only this file decides which COLUMNS of those rows
 * leave the building.
 *
 * FOUR RULES, each with a test that fails when it is broken:
 *
 *  1. **Every read runs under the CONTACT principal**, never a system
 *     one — `withPortalRead`, whose whole purpose is to make that a call
 *     rather than a convention (TENANCY.md §7.2). Brokered WRITES are a
 *     later slice and live in `portal-writes.ts`, so "this code runs as
 *     system" stays a property of a filename.
 *  2. **Every select is an explicit allow-list.** No `include`, no
 *     `omit`, no select-less read — `src/authz/portal-projections.test.ts`
 *     parses this file and fails on any of the three. That is the memo's
 *     over-honouring of the pin (§2.2): a forbidden-COLUMN list cannot
 *     know about an internal column somebody adds next year, and an
 *     allow-list can.
 *  3. **Nothing that is not on UI.md §11's "shown to a contact" side.**
 *     Categories, never state names; no estimate, no ordering weight, no
 *     label, no link, no member name, no internal note. The forbidden-columns
 *     grep is the belt; the allow-list above is the braces.
 *  4. **The shape that leaves here is the shape the page renders.** No
 *     row object, no Prisma model, nothing with a `tenantId` on it — a
 *     projection that returns the row and trusts the page to pick is a
 *     projection whose safety property lives in a `.tsx` file.
 *
 * `portal.dbtest.ts` next door is the "no INTERNAL fact to a Contact"
 * fixture suite the pins require in the same commit as each feature.
 */

/**
 * The portal's vocabulary for where a task is — the ONLY state fact a
 * contact ever sees (UI.md rule 5, §11). It is deliberately not
 * `StateCategory`: that enum is the tenant's internal one, its names are
 * engineering words ("BACKLOG", "TRIAGE"), and mapping here rather than
 * in the page is what keeps the two from drifting.
 *
 * SIX VALUES, not the table's three, because §11 gives two different
 * lists and both are right: the row of the table says "Planned / In
 * progress / Done", and the copy rule two lines below it says a business
 * reader is told "Requested", never "triage". A portal REQUEST that has
 * not been triaged yet is the client's OWN submission, so it is the one
 * thing in the list they already know about, and calling it "Planned"
 * would promise something nobody has agreed to.
 *
 * A CANCELLED TASK IS STILL NOT SHOWN — mapping it onto `DONE` would
 * tell a client that something they can see was finished when it was
 * dropped, a misrepresentation in the one surface a client reads as a
 * promise; and it gets no heading of its own either, because a client
 * who never asked for it is owed nothing about its end.
 *
 * **BUT A CANCELLED REQUEST IS**, and that is the fifth value. This
 * file's previous header called the alternative indefensible and handed
 * the question to the founder; it was decided on 2026-09-22:
 * DATA_MODEL §6.14 pins triage `DECLINED` and `DUPLICATE` to a
 * CANCELLED-category state, so under the old rule the one row on this
 * list the client SUBMITTED THEMSELVES vanished silently the moment the
 * agency said no. "Hidden" is a defensible answer for a task the client
 * never asked for and an indefensible one for a request they did. So a
 * request that was cancelled comes back answered, carrying `reply` —
 * the agency's own words, which `modules/work/triage.ts` requires and
 * `work_item_triage_reason_iff_outcome` makes unskippable.
 *
 * **AND THE SIXTH TELLS AGREED WORK FROM A REQUEST TURNED DOWN**
 * (founder decision C31, 2026-09-25). A request the agency ACCEPTED —
 * the client watched it as Planned, perhaps In progress — and later
 * stopped with "Cancel and reply" is `CANCELLED`; one turned down in
 * triage, or marked a duplicate there, is `DECLINED`. "Declined" for
 * agreed work reads as "we never agreed to this", which is untrue on
 * the one screen a client reads as the agency's word, and it is the
 * word the founder had already rejected for the member's own verb
 * (C29). The fact that separates them is `acceptedAt`, stamped by
 * `transitionState` on the request's first arrival in live work;
 * before it existed the two cases were identical in the database and
 * the portal said "Declined" for both.
 *
 * THE TWO ANSWERED-NO CATEGORIES ARE LAST IN THIS ARRAY AND THAT IS
 * PART OF THE CONTRACT: the page renders the categories in exactly
 * this order (`portal/task-list.tsx`), so an answered-no request sits
 * at the foot of its project card rather than among live work.
 * Cancelled before Declined, because cancelled work WAS on the board
 * and reads down from Done as the rest of what happened to agreed work;
 * a request that never became work is the last thing on the card.
 */
export const PORTAL_TASK_CATEGORIES = [
  "REQUESTED",
  "PLANNED",
  "IN_PROGRESS",
  "DONE",
  "CANCELLED",
  "DECLINED",
] as const;

export type PortalTaskCategory = (typeof PORTAL_TASK_CATEGORIES)[number];

/**
 * Internal category → portal category. A total map over the enum, so a
 * new `StateCategory` value is a compile error here rather than a row
 * that quietly vanishes from (or appears in) a client's list.
 *
 * **`CANCELLED`'S ENTRY IS NEVER READ** since slice 6b — `portalCategory`
 * below answers that case before it consults this map. It is not dead
 * code: the `Record` is what makes the map TOTAL over `StateCategory`,
 * and totality is the whole reason this table exists rather than a
 * `switch` with a default. Deleting the key would break the type; the
 * `null` is what it would have meant.
 */
const PORTAL_CATEGORY: Record<
  "BACKLOG" | "TODO" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "TRIAGE",
  PortalTaskCategory | null
> = {
  TRIAGE: "REQUESTED",
  BACKLOG: "PLANNED",
  TODO: "PLANNED",
  IN_PROGRESS: "IN_PROGRESS",
  DONE: "DONE",
  CANCELLED: null,
};

/**
 * The map above, plus the one exception the founder decided on
 * 2026-09-22: a cancelled REQUEST is shown answered rather than hidden,
 * because the row a client submitted themselves must never vanish
 * without an answer — and, since C31 (2026-09-25), WHICH answer: one
 * the agency had accepted first is `CANCELLED`, one it turned down at
 * the door is `DECLINED`. `accepted` is `acceptedAt IS NOT NULL`, the
 * only thing the caller may pass, because the client is owed the word
 * and never the date.
 *
 * **ITS PRECONDITION IS THE `where`, AND THAT IS NOT A SHORTCUT.** This
 * function maps `CANCELLED` to an answered category unconditionally, so
 * it is correct only for rows `listPortalTasks` selected — and that
 * query admits a cancelled row ONLY when it is a `kind = REQUEST` that
 * CARRIES A REASON. Two reasons it is arranged this way round rather
 * than with the tests inlined here:
 *
 *  · `kind` is on `portal-projections.test.ts`'s NEVER-SELECTED list —
 *    it is the agency's vocabulary for its own process — and that list
 *    is worth more absolute than this function is worth self-contained.
 *    The tripwire caught the first cut of this file doing exactly that.
 *  · Filtering in the query means a cancelled TASK or BUG never leaves
 *    Postgres at all, which is strictly stronger than dropping it in a
 *    loop somebody could later edit.
 *
 * `portal.dbtest.ts` pins every case from the outside: a cancelled
 * ordinary task stays invisible, a cancelled request WITH a reason comes
 * back DECLINED — or CANCELLED when it had been accepted — and a
 * cancelled request WITHOUT one stays invisible whether or not it had
 * been accepted. Change any of them and those fixtures fail.
 *
 * **THE REASON TERM IS A FAIL-SAFE, AND IT EXISTS BECAUSE THE FIRST CUT
 * OF THIS SLICE SHIPPED WITHOUT IT.** Two independent reviews found the
 * same hole: the write path guarded only a DIRECT move out of TRIAGE,
 * so an accepted request dropped weeks later — an entirely ordinary
 * workflow — arrived here cancelled with nothing to say, and this
 * function announced "Declined" in the agency's name with a blank under
 * it. `transitionState` now refuses that move for any REQUEST, so the
 * column should never be null here; this term is what makes the
 * PROJECTION refuse to publish a decline it cannot explain, whatever a
 * writer does or a pre-6b row already holds. Two layers, because being
 * wrong here is paid for by the client rather than by us.
 *
 * WHY THE TERM IS `triageReason` AND NOT `triageStatus`: the CHECK
 * `work_item_triage_reason_iff_outcome` makes them equivalent, so this
 * states the requirement the RENDER actually has — "I will only publish
 * an answer I can show" — rather than a proxy for it. And why not
 * `reportedByContactId IS NOT NULL`: that would hide a request a MEMBER
 * filed on the client's behalf after a phone call, which the client
 * should still be told was dropped.
 *
 * DUPLICATE AND DECLINED ANSWER IDENTICALLY, which is deliberate. "We
 * are already tracking this" is what the agency's reason says; the
 * portal does not get a heading for it, and `duplicateOfId` is never
 * projected — the row it points at may be INTERNAL, and a link from a
 * client's screen to a task they cannot read is a leak that announces
 * itself. A duplicate marked in the lane is DECLINED like any other
 * turn-down; DUPLICATE is a lifecycle verb (`triage.ts`), so a request
 * the agency had ACCEPTED can later be marked one, and that reads
 * CANCELLED — agreed work, stopped, with "we are already tracking this"
 * as the reply. The word follows the acceptance, never the verb.
 */
const portalCategory = (
  stateCategory: keyof typeof PORTAL_CATEGORY,
  accepted: boolean,
): PortalTaskCategory | null =>
  stateCategory === "CANCELLED"
    ? accepted
      ? "CANCELLED"
      : "DECLINED"
    : PORTAL_CATEGORY[stateCategory];

/** The categories that carry the agency's `reply` — an answered no, either kind. */
const ANSWERED: ReadonlySet<PortalTaskCategory> = new Set(["CANCELLED", "DECLINED"]);

/**
 * WHICH TASK ROWS THE PORTAL SHOWS — ONE RULE, three callers since the
 * portal's task page (Phase 3 slice 75): the list below, `readPortalTask`,
 * and the contact's comment writer (`portal-comment.ts`), whose rule is
 * "if you can see the task, you can comment on it". Three copies of the
 * category branch would be three places for a cancelled task to reach a
 * client's screen, or a comment box to open under one.
 *
 * The tenant, the client, the visibility and the row's copy of the
 * portal switch are `portal_gate`'s under the contact principal and are
 * repeated as defence in depth, never as the gate. What is NOT in the
 * policy and therefore must be here: `deletedAt` (a soft-deleted row is
 * still a row), and the category branch with its archive terms.
 *
 * CANCELLED IS EXCLUDED — except for a REQUEST that carries the agency's
 * answer, which is shown answered (DECLINED, or CANCELLED when the agency
 * had accepted it first) with that reason. **THIS CLAUSE IS
 * `portalCategory`'S PRECONDITION**, not a convenience: that function
 * maps CANCELLED to an answered category — DECLINED, or CANCELLED on the
 * acceptance stamp — with no test of its own on kind or reason, because
 * these two terms guarantee that a cancelled TASK or BUG — and a
 * cancelled request nobody explained — never leaves Postgres. Loosening
 * either without the other would put an answer on a client's screen
 * against work they never asked for, or against work they did ask for
 * with no answer under it. `kind` is filtered here and never SELECTED —
 * it is on the portal plane's never-selected list — which is also why
 * the test lives in `portal.dbtest.ts` rather than in a unit test over
 * the mapper.
 *
 * **AND AN ANSWERED REQUEST OUTLIVES THE ARCHIVE** (founder decision,
 * 2026-09-22), which is why `archivedAt` is a term of each BRANCH rather
 * than of the whole filter. Archiving is how an agency tidies its own
 * board; it must not also delete the explanation a client was given, or
 * the answer would evaporate the moment somebody filed the row away.
 * Live work still disappears when archived, as it always has.
 *
 * **THE PROJECT TERM IS NOT HERE, ON PURPOSE.** Every caller writes
 * `project: { archivedAt: null, portalEnabled: true }` as a LITERAL beside
 * the spread: the project's archive (which `project`'s own `portal_gate`
 * does not carry — see `listPortalTasks`' header) and the switch read
 * from the PROJECT rather than from the row's copy (slice 74). Literal,
 * because `portal-switch-belts.test.ts` follows literals only — a term
 * behind a helper stops counting, which is the property that makes the
 * pin worth having.
 */
export function portalShownTaskTerms(principal: PortalPrincipal) {
  return {
    tenantId: principal.tenantId,
    clientId: principal.clientId,
    visibility: "CLIENT_VISIBLE" as const,
    portalEnabled: true,
    deletedAt: null,
    OR: [
      { stateCategory: { not: "CANCELLED" as const }, archivedAt: null },
      { stateCategory: "CANCELLED" as const, kind: "REQUEST" as const, triageReason: { not: null } },
    ],
  };
}

/** The columns `toPortalTask` reads — what the list and the task page each select, inline. */
type ShownTaskRow = {
  readonly id: string;
  readonly title: string;
  readonly stateCategory: keyof typeof PORTAL_CATEGORY;
  readonly triageReason: string | null;
  readonly targetDate: Date | null;
  readonly completedAt: Date | null;
  readonly assigneeContactId: string | null;
  readonly contactCompletedAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly milestone: { readonly name: string } | null;
};

/**
 * ONE ROW, AS A CONTACT READS IT — the list's mapping, shared with the
 * task page so the two cannot describe one task two ways. Null when the
 * row has no portal category, which the filter above makes impossible;
 * the caller drops such a row rather than rendering it.
 */
function toPortalTask(row: ShownTaskRow, principal: PortalPrincipal): PortalTask | null {
  // Safe BECAUSE of `portalShownTaskTerms` — a cancelled row that is not
  // a REQUEST never reaches this. See `portalCategory`.
  const category = portalCategory(row.stateCategory, row.acceptedAt !== null);
  if (!category) return null;
  return {
    id: row.id,
    title: row.title,
    category,
    targetDate: row.targetDate,
    completedAt: row.completedAt,
    phase: row.milestone?.name ?? null,
    // GATED ON THE CATEGORY, never on the column being set. The column
    // cannot be set on anything but a DECLINED/DUPLICATE row (the CHECK),
    // so today these agree — and if a later writer ever put a reason on a
    // live task, this line is what keeps it off the client's screen rather
    // than the constraint being the only thing between them.
    reply: ANSWERED.has(category) ? row.triageReason : null,
    // The comparison IS the projection: the id is consumed here and never
    // put on the returned object.
    assignedToYou: row.assigneeContactId === principal.contactId,
    markedDoneAt: row.contactCompletedAt,
  };
}

/**
 * One shared task, as a contact sees it. Nothing is here "because the
 * row had it": the title, the category and the phase are §11's table
 * outright, and the two dates are what its "timeline" line implies — §11
 * names neither `targetDate` nor `completedAt` explicitly, so they are a
 * READING of it rather than a quotation, and a reviewer was right to
 * want that said. An agreed deadline and a completion date are the two
 * things a client asks for by email when a portal does not show them.
 *
 * `id` is not a neutral opaque handle either, and it is worth knowing:
 * it is a UUIDv7, so its first 48 bits are the row's creation time in
 * milliseconds. `createdAt` is deliberately not selected, but creation
 * time ships with every row regardless. That is not an INTERNAL fact —
 * when a task was created is not something §11 withholds — but "we did
 * not select it" is not the same as "it is not there".
 */
export type PortalTask = {
  readonly id: string;
  readonly title: string;
  readonly category: PortalTaskCategory;
  /** The agreed day, when there is one. A `@db.Date` — format with `formatDay`. */
  readonly targetDate: Date | null;
  /** When it was finished. Only ever set on a `DONE` row. */
  readonly completedAt: Date | null;
  /**
   * The milestone's NAME, or null — resolved by the same contact-
   * principal read, so an INTERNAL milestone on a shared task comes back
   * null and its name never crosses the plane. §11 calls this a "Phase".
   */
  readonly phase: string | null;
  /**
   * WHY THE AGENCY SAID NO — set on, and only on, an answered request:
   * a `DECLINED` task or a `CANCELLED` one. (Named `declinedReason`
   * until C31 gave the second category its own word; it is the same
   * column, `triageReason`, and the same sentence under the title.)
   *
   * The one piece of free text on this plane written by a MEMBER and
   * read by a CONTACT. Everything else the projection returns is either
   * the client's own words coming back (`title` on a request they
   * submitted) or something the agency already publishes: a date, a
   * category, a milestone name. A member writing here is writing to
   * their client, and the member-side UI says so.
   *
   * Never null on an answered row and always null on every other, and
   * BOTH halves are enforced rather than hoped for. The first is the
   * projection's `triageReason: { not: null }` term: a cancelled
   * request with no answer is not returned at all, so neither answered
   * category can be built over a null. The second is the projection's
   * own `null` below, which gates on the CATEGORY rather than on the
   * column being set, so a reason that somehow attached to a live task
   * still never ships. `portal.dbtest.ts` drives both.
   */
  readonly reply: string | null;
  /**
   * IS THIS ONE YOURS — the fact `/portal`'s "action items first" rule
   * (UI.md rule 8, §11) needs, and the only thing that lights the Done
   * tick (Phase 3 slice 6c).
   *
   * A BOOLEAN ABOUT *YOU*, NEVER AN ASSIGNEE. `assigneeContactId` is
   * selected, compared here, and does not leave: a task assigned to a
   * COLLEAGUE comes back `false` with nothing else said about it. Not
   * squeamishness about a name the client already knows — it is that
   * "who at your company owns this" is a fact the agency's row happens
   * to carry, and publishing it would make this projection an opinion
   * about the client's own internal organisation. The list says what is
   * yours; the rest is just the client's list.
   *
   * A member assignee can never make this true: `work_item_single_assignee`
   * is an XOR, so the column is null on every member-held task.
   */
  readonly assignedToYou: boolean;
  /**
   * WHEN THE CLIENT SAID THEIR PART WAS DONE, or null — their own claim
   * coming back to them.
   *
   * IT IS NOT A STATE, and that difference is the whole of the founder's
   * 2026-09-22 decision: `category` says where the AGENCY has the work,
   * this says what the CLIENT told them about it. A ticked task sits in
   * PLANNED or IN_PROGRESS with this set until the agency accepts it,
   * at which point the state machine clears the claim and the category
   * says DONE.
   *
   * Projected for any row rather than only `assignedToYou` ones,
   * because `work_item_contact_completed_has_assignee` makes it
   * impossible on a row with no contact assignee — so a non-null here
   * always names something a contact of THIS client was asked to do,
   * and a colleague's "done" is the client's own business to see. The
   * page decides what to draw.
   */
  readonly markedDoneAt: Date | null;
};

/** The shared tasks of one project. */
export type PortalProjectTasks = {
  readonly projectId: string;
  /**
   * The project's public handle ("ACME") — already the prefix of every
   * task number a client reads, and what `/portal/projects/[key]`
   * resolves on, so the card can link to the one-screen project page.
   */
  readonly projectKey: string;
  readonly projectName: string;
  readonly tasks: readonly PortalTask[];
};

export type PortalTaskList = {
  readonly projects: readonly PortalProjectTasks[];
  /**
   * How many tasks are IN this answer — never "how many the client has".
   * When `truncated` is true it is exactly `PORTAL_TASK_LIMIT`. Named
   * `shown` rather than `total` because a reviewer pointed out that
   * `total` invites the next caller to render it as "you have N tasks",
   * which would be a number the projection never computed.
   */
  readonly shown: number;
  /** True when `PORTAL_TASK_LIMIT` cut the list short. */
  readonly truncated: boolean;
};

/**
 * The most tasks one portal read will return. A cap rather than a pager: the
 * page renders a flat list per project. Everything ever finished stays on the
 * list, so two years of work do reach it, and WHICH rows are kept then matters
 * (slice 151): the open ones first, soonest due and then newest, and after them
 * the last to be finished. It used to be the first two hundred by day, which
 * are the oldest: a client's own request of that morning was the one left out.
 */
export const PORTAL_TASK_LIMIT = 200;

/** Where a task's story is over: finished, or answered with a no. */
const OVER = ["DONE", "CANCELLED"] as const;

/** The list's order: the agreed day, soonest first and undated last, and then the oldest. */
const byDayThenAge = (
  a: { readonly id: string; readonly targetDate: Date | null },
  b: { readonly id: string; readonly targetDate: Date | null },
): number => {
  const [first, second] = [a.targetDate?.getTime() ?? Infinity, b.targetDate?.getTime() ?? Infinity];
  if (first !== second) return first < second ? -1 : 1;
  return a.id < b.id ? -1 : 1;
};

/**
 * A task the READER has been asked to do and can still act on — exactly
 * the set the tick is offered on, and the set the project page's
 * "Waiting on you" card lists. One predicate for both, so the card can
 * never list a task whose row then offers no control. The front page and the
 * weekly summary ask for the same set less the ones already ticked, as a read
 * of its own (`waitingOnYou`).
 */
export const isWaitingOnYou = (task: Pick<PortalTask, "assignedToYou" | "category">): boolean =>
  task.assignedToYou && (task.category === "PLANNED" || task.category === "IN_PROGRESS");

/**
 * Narrowing, and the ONE caller that needs it is on the MEMBER plane.
 *
 * `/portal` asks for everything the contact's client has been shared and
 * passes nothing here. The Portal tab's "what the client sees" preview
 * (Phase 3 slice 4) renders ONE project, through this same function
 * under a synthesised contact principal — the arrangement SECURITY.md
 * §5.1 requires, because "a separate preview renderer is how previews
 * lie".
 *
 * IT IS A NARROWING AND NOT A CONVENIENCE. A member's own scope can be a
 * single project (`MemberProject`), while a contact's is the whole
 * client, so an unnarrowed call would materialise the names and titles
 * of that client's OTHER projects inside a render the member may have no
 * scope for. Filtering the answer afterwards would leave those rows in
 * the process; filtering the query means they never leave Postgres.
 *
 * WHAT IT COSTS, stated rather than discovered later: `PORTAL_TASK_LIMIT`
 * then applies to the one project rather than to the whole list, so a
 * client whose list is truncated across projects can see a task in the
 * preview that their own `/portal` cuts off. The preview is per project
 * by definition and the cap is a signal about sharing settings rather
 * than a pager (see the constant), so this is accepted, not overlooked.
 */
export type PortalTaskListOptions = {
  /** Restrict the read to one project of the contact's own client. */
  readonly projectId?: string;
  /**
   * Draw the list as the portal SHOWS it, section switches and all (Phase
   * 3 slice 80, founder decision C47): on a project whose Tasks section is
   * hidden, only the client's own requests come back — whatever state
   * they are in now, so an accepted request does not vanish from the
   * page the day the agency takes it on (C47c).
   *
   * An OPTION, not the default, because the switch is LAYOUT. The home's
   * cards, the project page's task section and the Portal tab's preview
   * of the home card pass it; the project page's "Waiting on you" card
   * does not — a task the reader was handed stays on that card whatever
   * the section says (C47b) — and neither does anything that decides
   * whether a row is reachable.
   *
   * THE REQUEST TEST IS A `where` TERM ON `kind`, NEVER A SELECTED FLAG:
   * `kind` is on the portal plane's never-selected list
   * (`portal-projections.test.ts`), and a projected "was a request"
   * boolean would be that column by another name on every row. Filtering
   * means a hidden task never leaves Postgres, which is what
   * `portalShownTaskTerms` already does with the same column. "Request"
   * is `kind = REQUEST`, not "a contact reported it": a request a member
   * filed on the client's behalf after a phone call is theirs too (the
   * reasoning `portalShownTaskTerms` gives for its own REQUEST term).
   */
  readonly followSectionSwitches?: boolean;
  /**
   * Only the tasks FINISHED in `[from, to)` — DONE now, with a `completedAt`
   * inside the window (Phase 7 slice 119: the monthly report Fortleva makes
   * reads "what got done" this way, as the client). A narrowing in the same
   * `where`, so it can only ever return FEWER of the rows the list returns;
   * the cap then applies to the window's tasks alone.
   */
  readonly doneWithin?: PortalWindow;
  /**
   * Only what waits on the READER: `isWaitingOnYou`'s set, less the tasks they
   * have already said are done (slice 151). For the front page's "Waiting on
   * you" and the weekly summary, whatever a project's Tasks switch says (C47b);
   * read for itself, so that a long list can never cut one of them off.
   */
  readonly waitingOnYou?: boolean;
  /**
   * With `waitingOnYou`: only what was handed to the reader in `[from, to)`. This
   * and the two below are the mails' (slice 152): each narrows by a moment the
   * portal does not show, which stays in the `where` and never leaves.
   */
  readonly askedWithin?: PortalWindow;
  /**
   * Only the client's requests that the agency said yes or no to in `[from, to)`.
   * One that is finished by now is not here: that it is done says more
   * (`doneWithin` with `requestsOnly`).
   */
  readonly requestsAnsweredWithin?: PortalWindow;
  /** Only the client's own requests, by the same term as `followSectionSwitches`. */
  readonly requestsOnly?: boolean;
};

/** From a moment, and up to another. */
type PortalWindow = { readonly from: Date; readonly to: Date };

/**
 * THE CLIENT-VISIBLE TASK LIST — the portal's first projection.
 *
 * Every shared task of every portal-enabled project of the contact's own
 * client, grouped by project. The grouping is done here rather than in
 * the page because the ORDER is part of the projection's contract (see
 * below) and a page that re-sorted would silently change what the
 * fixtures assert.
 *
 * ORDERING, AND WHY IT IS NOT `rank`. `rank` is the obvious key — it is
 * what the backlog and the board order by — and it is exactly the wrong
 * one here: the plan pins position AS importance (§3.1, UI.md rule 5),
 * and importance is on §11's never-shown list under the name this file
 * may not spell. Ordering a client's list by rank would publish the
 * team's internal ranking of their work without ever naming a forbidden
 * column — and without the grep noticing, because `rank` is not one.
 * So the order is the two facts the contact can already see — the agreed
 * day, soonest first, undated last — with the row id (UUIDv7,
 * creation-ordered) as the tie-break that makes the list stable between
 * renders (`byDayThenAge`). Which rows are on the list when there are more than
 * it holds is another question, and `PORTAL_TASK_LIMIT` answers it.
 *
 * FLAT, AND EVERY TYPE. An Epic, a Task and a Subtask that are all
 * shared come back as three rows side by side, because the hierarchy is
 * the agency's way of organising its work and "epic" is a word §11's
 * copy rule forbids. Indenting them would mean projecting `type`, which
 * would put that vocabulary on a client's screen in the only place it
 * could possibly show. A client reads a list of things; the tree stays
 * inside.
 *
 * WHAT THE `where` DOES AND DOES NOT DO. The tenant, the client, the
 * visibility and the project's portal switch are all decided by
 * `portal_gate` under the contact principal — they are repeated in the
 * filter as defence in depth, never as the gate. (Precisely, since slice
 * 74: the switch is decided TWICE. `work_item`'s `portal_gate` reads the
 * row's COPY of it, and the `project` term below is a read of `project`
 * under the contact principal, where `project`'s own `portal_gate` reads
 * the switch itself. Before slice 74 a row written while a DISABLE was
 * in flight kept its copy `true`, and that second read is what hid it
 * here; since then the copy can lag the switch only toward `false`.)
 * What is NOT in the
 * policy and therefore must be here: `deletedAt` (a soft-deleted row is
 * still a row), the item's `archivedAt` — **for live work only, since
 * an ANSWERED request outlives it** — the `CANCELLED` exclusion and its
 * one REQUEST-shaped exception, and the PROJECT's archive, which the
 * first cut of this file missed and a review caught.
 *
 * WHAT `portal_gate` DOES NOT DO, restated because a reader of this
 * `where` will wonder: it has **no `reported_by_contact_id` term**, so
 * every ACTIVE contact of a client reads every request that client
 * submitted, not only their own. That is a founder decision of
 * 2026-09-22 and not an oversight — a `Client` is a company, the
 * agency's counterparty is the company, and a request only its
 * submitter can see is orphaned the day they leave. Making it private
 * would be a change to the POLICY, not to this projection.
 *
 * **ARCHIVING A PROJECT DOES NOT TURN ITS PORTAL OFF, IN THE DATABASE.**
 * `project`'s `portal_gate` is `client_id = app.client_id AND
 * portal_enabled` — no archive term (migration 20260816180000) — and
 * `archiveProject` sets `status`/`archivedAt` while leaving
 * `portalEnabled` TRUE. So an agency that archives a finished project
 * and moves on would have gone on publishing its task list to that
 * client indefinitely, with nothing on the member side showing that it
 * was still live. Filtered HERE rather than in a policy because it is a
 * projection decision and reversible: the tenant's data is unchanged and
 * flipping the project back un-hides it. Flagged for the founder in
 * PLAN §0 — if archiving should NOT hide shared work, this line is the
 * one to delete.
 */
export async function listPortalTasks(
  principal: PortalPrincipal,
  opts?: PortalTaskListOptions,
): Promise<PortalTaskList> {
  const projectId = opts?.projectId;
  return withPortalRead(principal, async (tx) => {
    await authorizePortal(
      tx,
      principal,
      "portal.work_item.view",
      // A narrowed read names its resource, so steps 3–4 of the pipeline
      // run: the project must be reachable under `portal_gate`, which is
      // client ownership AND `portal_enabled`. An unnarrowed list names
      // none, because every row it returns is gated individually and
      // inventing a ref would be theatre (`PortalScopeRef`).
      projectId ? { kind: "project", projectId } : undefined,
    );

    /** The first `take` of the open tasks, or of the ones that are over (`PORTAL_TASK_LIMIT`). */
    const read = (which: "open" | "over", take: number) => tx.workItem.findMany({
      where: {
        // The category branch and its archive terms — one rule with the
        // task page and the comment writer (`portalShownTaskTerms`).
        ...portalShownTaskTerms(principal),
        // See the header: `project.portal_gate` has no archive term. The
        // PROJECT's archive still hides everything: switching a whole
        // project off is a decision about the relationship, not about one
        // row. The switch is restated from the project (slice 74).
        project: { archivedAt: null, portalEnabled: true },
        ...(projectId ? { projectId } : {}),
        // An `AND` beside the project literal above, never a spread into it —
        // `portal-switch-belts.test.ts` follows that literal.
        AND: [
          { stateCategory: which === "over" ? { in: [...OVER] } : { notIn: [...OVER] } },
          // The Tasks section's switch (C47), when the caller draws a
          // section: a project that shows its tasks returns every row, one
          // that hides them returns the client's requests alone.
          ...(opts?.followSectionSwitches
            ? [{ OR: [{ project: { portalShowTasks: true } }, { kind: "REQUEST" as const }] }]
            : []),
          // Finished in the window (slice 119): DONE now, and finished then.
          ...(opts?.doneWithin
            ? [{ stateCategory: "DONE" as const, completedAt: { gte: opts.doneWithin.from, lt: opts.doneWithin.to } }]
            : []),
          // Theirs to do, agreed to, and not yet ticked.
          ...(opts?.waitingOnYou
            ? [{ assigneeContactId: principal.contactId, contactCompletedAt: null, stateCategory: { not: "TRIAGE" as const } }]
            : []),
          ...(opts?.askedWithin ? [{ contactAskedAt: { gte: opts.askedWithin.from, lt: opts.askedWithin.to } }] : []),
          ...(opts?.requestsOnly ? [{ kind: "REQUEST" as const }] : []),
          ...(opts?.requestsAnsweredWithin
            ? [
                {
                  kind: "REQUEST" as const,
                  requestAnsweredAt: { gte: opts.requestsAnsweredWithin.from, lt: opts.requestsAnsweredWithin.to },
                  stateCategory: { not: "DONE" as const },
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        title: true,
        stateCategory: true,
        triageReason: true,
        targetDate: true,
        completedAt: true,
        // COMPARED, NEVER RETURNED — `assignedToYou` is built from it
        // below and the id itself does not leave this function. The
        // MEMBER assignee column is on both tripwire lists, because who
        // at the agency owns a piece of work is an internal fact; a
        // contact of this client is not one, so this column is on
        // neither. *(This comment cannot spell the other column's name:
        // the text tier greps THIS FILE and fires on the mention alone,
        // which is the property that makes that list worth having. It
        // caught the first draft of this very comment.)*
        assigneeContactId: true,
        contactCompletedAt: true,
        // COMPARED TO NULL, NEVER RETURNED (C31). Whether the agency had
        // accepted a request is what tells "Cancelled" from "Declined";
        // WHEN it did is a date §11 does not show a client, so the
        // projection consumes it here and the returned object does not
        // carry it — `portal.dbtest.ts` pins the key list and plants a
        // sentinel date to prove the value never leaves either.
        acceptedAt: true,
        project: { select: { id: true, name: true, key: true } },
        milestone: { select: { name: true } },
      },
      orderBy:
        which === "over"
          ? // An answered no has no day it was finished, and is kept before them.
            [{ completedAt: { sort: "desc", nulls: "first" } }, { id: "desc" }]
          : [{ targetDate: { sort: "asc", nulls: "last" } }, { id: "desc" }],
      take,
    });
    const most = PORTAL_TASK_LIMIT + 1;
    const open = opts?.doneWithin ? [] : await read("open", most);
    const over = opts?.waitingOnYou || open.length === most ? [] : await read("over", most - open.length);
    // Finished between the two reads, it stands in both: once, as finished.
    const finished = new Set(over.map((r) => r.id));
    const rows = [...open.filter((r) => !finished.has(r.id)), ...over];

    const truncated = rows.length > PORTAL_TASK_LIMIT;
    const page = rows.slice(0, PORTAL_TASK_LIMIT).sort(byDayThenAge);

    // Grouped in insertion order, which is the list's order above, so the
    // projects come out in the order their soonest task does. A project
    // whose row came back without its `project` relation cannot happen
    // under this policy set (the item's gate is strictly narrower than
    // the project's — and the `where` requires the project under the
    // contact principal anyway, which is what made this hold before
    // slice 74, when a row written during a DISABLE kept its copy of the
    // switch `true` and its gate was WIDER than the project's), but it is
    // DROPPED rather than rendered nameless:
    // a task with no project on a client's screen is a task they cannot
    // place, and a `?? ""` would put one there.
    const byProject = new Map<string, { projectKey: string; projectName: string; tasks: PortalTask[] }>();
    for (const row of page) {
      const task = toPortalTask(row, principal);
      const project = row.project;
      if (!task || !project) continue;
      let group = byProject.get(project.id);
      if (!group) {
        group = { projectKey: project.key, projectName: project.name, tasks: [] };
        byProject.set(project.id, group);
      }
      group.tasks.push(task);
    }

    const projects = [...byProject].map(([projectId, group]) => ({
      projectId,
      projectKey: group.projectKey,
      projectName: group.projectName,
      tasks: group.tasks,
    }));

    return {
      projects,
      shown: projects.reduce((n, p) => n + p.tasks.length, 0),
      truncated,
    };
  });
}

/* ────────────────────────────────────────────────────────────────────
 * THE TASK PAGE AND ITS COMMENTS (Phase 3 slice 75; founder decisions
 * C41–C43, 2026-09-28)
 * ──────────────────────────────────────────────────────────────────── */

/**
 * ONE COMMENT, as a contact reads it (C42).
 *
 * WHO WROTE IT, AND ONLY WHAT THE CLIENT MAY BE TOLD. A comment by one of
 * the client's own people carries that person's name — they typed those
 * words into a thread their colleagues share, and their company is the
 * client — and `you` when it is the reader's own. A comment by the
 * AGENCY carries no person at all: UI.md §11 never shows a contact a
 * member's name in v1, so the page signs it with the agency's own (slice
 * 151; `src/portal/agency.ts`). The member author column is
 * therefore never selected: the row's author is decided by whether the
 * CONTACT author column is set, which `comment_single_author` makes an
 * exact XOR.
 *
 * `edited`, not the date of the edit: a member may correct a reply after
 * the client read it, and the client is owed the word; when is not a fact
 * the thread needs.
 */
export type PortalComment = {
  readonly id: string;
  /** The stored ProseMirror document — rendered by the static renderer, never an editor. */
  readonly body: unknown;
  readonly author:
    | { readonly kind: "agency" }
    | {
        readonly kind: "contact";
        /** The person's name; null when the row no longer resolves (the page says "Unknown"). */
        readonly name: string | null;
        /** Written by the reader themself. */
        readonly you: boolean;
      };
  readonly createdAt: Date;
  readonly edited: boolean;
};

/** The newest this many comments are listed, oldest first; more is `commentsTruncated`. */
export const PORTAL_COMMENT_LIMIT = 200;

/** Everything `/portal/tasks/[id]` draws (C41: the conversation lives on the task's own page). */
export type PortalTaskPage = {
  readonly task: PortalTask;
  /** The task's project — its key for the way back, its name for the header. */
  readonly project: { readonly key: string; readonly name: string };
  /** Oldest first — a thread reads top-down. */
  readonly comments: readonly PortalComment[];
  /** More than `PORTAL_COMMENT_LIMIT` exist; only the newest are listed. */
  readonly commentsTruncated: boolean;
  /**
   * May THIS reader write here — `portal.comment.create` on this task,
   * asked without throwing, the way `canDecide` is. Both profiles hold it
   * today; the answer is still the pipeline's, never a page's.
   */
  readonly canComment: boolean;
};

/**
 * ONE SHARED TASK AND ITS CONVERSATION — the portal's task page (C41).
 *
 * THE TASK is the list's projection of the same row, by the same rule
 * (`portalShownTaskTerms`, `toPortalTask`): a task the list would not
 * show, this refuses — a cancelled task, one archived while live, one on
 * an archived or switched-off project, another client's, an INTERNAL one.
 * Every refusal is `NOT_FOUND`, and the page renders all of them as the
 * plane's one empty state.
 *
 * THE COMMENTS are the task's CLIENT_VISIBLE, live ones — `portal_gate`
 * decides the visibility, the client and the switch's copy under the
 * contact principal, and the `where` restates them. An internal note on
 * this very task never leaves Postgres. Names are read under the same
 * principal: `contact`'s `portal_gate` is the client match alone, so a
 * colleague's name resolves and nobody else's can.
 *
 * SEQUENTIAL READS on the one transaction, never a `Promise.all`
 * (AGENTS.md's trap).
 */
export async function readPortalTask(principal: PortalPrincipal, taskId: string): Promise<PortalTaskPage> {
  // AN ID THAT IS NOT A NON-EMPTY STRING IS REFUSED HERE: Prisma drops an
  // `undefined` filter silently and would take an object as a FILTER, and
  // "the first shared task of the client" is not what the reader asked
  // for. (The route passes a URL segment; the guard is for the next
  // caller, as the writer's is.)
  if (typeof taskId !== "string" || taskId.length === 0) throw new AuthzError("NOT_FOUND", "task");
  return withPortalRead(principal, async (tx) => {
    await authorizePortal(tx, principal, "portal.work_item.view", { kind: "work_item", workItemId: taskId });

    const row = await tx.workItem.findFirst({
      where: {
        ...portalShownTaskTerms(principal),
        id: taskId,
        // Literal, beside the spread (see `portalShownTaskTerms`).
        project: { archivedAt: null, portalEnabled: true },
      },
      // THE LIST'S SELECT, restated inline — the tripwire refuses a shared
      // select object, and the two must stay the same columns.
      select: {
        id: true,
        title: true,
        stateCategory: true,
        triageReason: true,
        targetDate: true,
        completedAt: true,
        // Compared, never returned (the list's note).
        assigneeContactId: true,
        contactCompletedAt: true,
        // Compared to null, never returned (C31, the list's note).
        acceptedAt: true,
        project: { select: { key: true, name: true } },
        milestone: { select: { name: true } },
      },
    });
    const task = row ? toPortalTask(row, principal) : null;
    if (!row || !task || !row.project) throw new AuthzError("NOT_FOUND", "task");

    // No ref: the task was proven above, and the question left is only
    // the principal's — its profile and the module gates. A ref would
    // repeat the task probe for nothing (code review).
    let canComment = true;
    try {
      await authorizePortal(tx, principal, "portal.comment.create");
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
      canComment = false;
    }

    // Newest first off the subject index, then reversed: a thread reads
    // oldest first, but the newest are the ones a long one must keep.
    const found = await tx.comment.findMany({
      where: {
        tenantId: principal.tenantId,
        clientId: principal.clientId,
        subjectType: "WORK_ITEM",
        subjectId: row.id,
        visibility: "CLIENT_VISIBLE",
        portalEnabled: true,
        deletedAt: null,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PORTAL_COMMENT_LIMIT + 1,
      select: { id: true, body: true, authorContactId: true, createdAt: true, editedAt: true },
    });
    const commentsTruncated = found.length > PORTAL_COMMENT_LIMIT;
    const page = (commentsTruncated ? found.slice(0, PORTAL_COMMENT_LIMIT) : found).reverse();

    const contactIds = [...new Set(page.flatMap((c) => (c.authorContactId ? [c.authorContactId] : [])))];
    const people =
      contactIds.length > 0
        ? await tx.contact.findMany({
            // The tenant and client are `portal_gate`'s, restated as every
            // read in this file restates them.
            where: { tenantId: principal.tenantId, clientId: principal.clientId, id: { in: contactIds } },
            select: { id: true, name: true },
          })
        : [];
    const nameOf = new Map(people.map((p) => [p.id, p.name]));

    return {
      task,
      project: { key: row.project.key, name: row.project.name },
      comments: page.map((c) => ({
        id: c.id,
        body: c.body,
        author: c.authorContactId
          ? {
              kind: "contact" as const,
              name: nameOf.get(c.authorContactId) ?? null,
              you: c.authorContactId === principal.contactId,
            }
          : { kind: "agency" as const },
        createdAt: c.createdAt,
        edited: c.editedAt !== null,
      })),
      commentsTruncated,
      canComment,
    };
  });
}

/**
 * HOW LONG "YOUR AGENCY REPLIED" STANDS WITHOUT AN ANSWER — founder
 * decision C45 (2026-09-29): the notice goes when somebody at the client
 * writes back on the task, or when this many days have passed. No record
 * of what a client has READ exists (C45 chose that over a per-person
 * "seen" table), so a reply that needs no answer is listed until then.
 */
export const PORTAL_REPLY_WINDOW_DAYS = 14;

/**
 * The most comments one read of the window considers. A client whose
 * shared comments exceed this in two weeks loses the notice on the
 * tasks past the cut — it fails QUIET (nothing listed), never wrong
 * (nothing listed that is not a reply).
 */
const PORTAL_REPLY_SCAN = 500;

/** One task whose newest shared comment is the agency's (C45) — a "Waiting on you" row. */
export type PortalAgencyReply = {
  readonly taskId: string;
  readonly title: string;
  readonly project: { readonly key: string; readonly name: string };
  /** Since when the client can read the agency's comment, the newest on the task: as it was written, or when it was shown to them. */
  readonly repliedAt: Date;
};

/**
 * "YOUR AGENCY REPLIED" — UI.md §4's "questions awaiting reply" on the
 * portal's action cards (Phase 3 slice 76; founder decision C45), the
 * gap slice 75 left: a client could not tell the agency had answered
 * without opening every task.
 *
 * THE RULE: a task the portal SHOWS (the list's own rule) whose NEWEST
 * CLIENT_VISIBLE live comment was written by the agency — never by the
 * client's own people — within `PORTAL_REPLY_WINDOW_DAYS`. Reading only
 * the window is exact, not an approximation: if the agency's comment is
 * inside it, so is anything the client wrote after it. An internal note
 * is invisible here (RLS and the restated terms), so it neither raises
 * the notice nor clears it; a reply the agency later made private, or a
 * task made private (C37), simply stops counting.
 *
 * NEWEST IS BY WHEN IT COULD BE READ (slice 152). A comment the agency wrote for
 * itself and showed the client on Friday is news on Friday, and nothing they
 * wrote on Thursday answers it. Their own words count from when they wrote them:
 * a task made private and shared again shows those anew too.
 *
 * NEVER WHO at the agency: the member author column is not selected —
 * "is the contact author column empty" is the whole question
 * (`comment_single_author` makes it an exact XOR), as `readPortalTask`
 * decides a signature.
 *
 * Under the contact principal, allow-listed, sequential; `projectId`
 * narrows to one project for the project page (and makes steps 3–4 of
 * the pipeline run on it).
 */
export async function listPortalAgencyReplies(
  principal: PortalPrincipal,
  opts?: { readonly projectId?: string },
): Promise<readonly PortalAgencyReply[]> {
  const projectId = opts?.projectId;
  return withPortalRead(principal, async (tx) => {
    await authorizePortal(
      tx,
      principal,
      "portal.work_item.view",
      projectId ? { kind: "project", projectId } : undefined,
    );
    const since = new Date(Date.now() - PORTAL_REPLY_WINDOW_DAYS * 86_400_000);
    const recent = await tx.comment.findMany({
      where: {
        tenantId: principal.tenantId,
        clientId: principal.clientId,
        subjectType: "WORK_ITEM",
        visibility: "CLIENT_VISIBLE",
        portalEnabled: true,
        deletedAt: null,
        OR: [{ createdAt: { gte: since } }, { sharedAt: { gte: since } }],
        ...(projectId ? { projectId } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PORTAL_REPLY_SCAN,
      select: { subjectId: true, authorContactId: true, createdAt: true, sharedAt: true },
    });
    const newest = new Map<string, { readonly byAgency: boolean; readonly at: Date }>();
    for (const c of recent) {
      const byAgency = c.authorContactId === null;
      const at = byAgency ? (c.sharedAt ?? c.createdAt) : c.createdAt;
      const known = newest.get(c.subjectId);
      if (!known || at > known.at) newest.set(c.subjectId, { byAgency, at });
    }
    const awaiting = [...newest].filter(([, v]) => v.byAgency).sort(([, a], [, b]) => b.at.getTime() - a.at.getTime());
    if (awaiting.length === 0) return [];

    // Only tasks the portal SHOWS — the list's rule, the project term a
    // literal beside it (see `portalShownTaskTerms`).
    const tasks = await tx.workItem.findMany({
      where: {
        ...portalShownTaskTerms(principal),
        id: { in: awaiting.map(([id]) => id) },
        project: { archivedAt: null, portalEnabled: true },
        // The narrowing on the TASK as well as on its comments: a comment's
        // project is a trigger-maintained copy, and "this project only"
        // must not rest on the copy alone (code review).
        ...(projectId ? { projectId } : {}),
      },
      select: { id: true, title: true, project: { select: { key: true, name: true } } },
    });
    const byId = new Map(tasks.map((t) => [t.id, t]));
    return awaiting.flatMap(([id, v]) => {
      const task = byId.get(id);
      return task ? [{ taskId: task.id, title: task.title, project: { key: task.project.key, name: task.project.name }, repliedAt: v.at }] : [];
    });
  });
}

/* ────────────────────────────────────────────────────────────────────
 * PROGRESS UPDATES — the portal centrepiece (Phase 3, DATA_MODEL §6.16)
 * ──────────────────────────────────────────────────────────────────── */

/**
 * One published update, as a contact reads it. The body is the
 * sections the author wrote (already allow-listed on the way in by
 * `normalizeUpdateBody`, so what is stored is exactly what the renderer
 * draws), and `metrics` is the row's frozen `portalSnapshot` — the
 * aggregates `update-metrics.ts` builds from rows the client can see,
 * and nothing else, by construction. The two things this row ALSO
 * carries and this shape never does: the column that names INTERNAL
 * work by id (the composer's pull-in record), and the class-A twin,
 * which `portal_deny` keeps unreadable under this principal whether or
 * not anyone asks for it.
 *
 * `seq` is shown: "Update #4" is how a client refers to a post in an
 * email, and the number is the project's own count, not a secret.
 */
export type PortalUpdate = {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly projectKey: string;
  readonly seq: number;
  readonly health: "ON_TRACK" | "AT_RISK" | "OFF_TRACK" | "ON_HOLD" | "COMPLETE";
  readonly title: string | null;
  /** `@db.Date`s — format with `formatDay`. */
  readonly periodStart: Date | null;
  readonly periodEnd: Date | null;
  readonly publishedAt: Date;
  /** Since when the client can read it: as it was published, or when it was shown to them afterwards (slice 152). */
  readonly cameAt: Date;
  /** `{ sections, metrics }` as `readUpdateBody` reads it — a stored, normalised body. */
  readonly body: unknown;
  /** The frozen portal-safe numbers, or null for a post published without any. */
  readonly metrics: unknown;
  /** A note the agency added after publishing, or null. */
  readonly editNote: string | null;
};

/** The most posts one project's list will return — a client reads the newest; older ones are history. */
export const PORTAL_UPDATE_LIMIT = 50;

export type PortalUpdateListOptions = {
  /** Restrict the read to one project of the contact's own client. */
  readonly projectId?: string;
  /** Only the newest post per project — `/portal`'s project cards. */
  readonly latestOnly?: boolean;
  /**
   * Leave out the posts of a project whose Updates section is hidden
   * (Phase 3 slice 80, C47) — the home's cards, the project page's
   * latest-update card and health chip, and the Portal tab's preview pass
   * it. The all-updates page does not: it stays reachable at its address.
   */
  readonly followSectionSwitches?: boolean;
  /**
   * Only the posts the client could first read at or after this moment (`cameAt`):
   * what is NEW, for the mails that count it (slices 101 and 152). A narrowing in
   * the same `where`, so it can only ever return fewer of the rows the list returns.
   */
  readonly cameSince?: Date;
  /** Only the posts published at or after this moment, the same way. */
  readonly publishedSince?: Date;
  /**
   * Only the posts published BEFORE this moment — `publishedSince`'s twin,
   * so a window is `[since, before)` (Phase 7 slice 119: the monthly report
   * Fortleva makes reads a month's updates this way, as the client). The
   * same narrowing in the same `where`.
   */
  readonly publishedBefore?: Date;
};

/**
 * THE CLIENT'S PUBLISHED UPDATES — newest first, capped per read.
 *
 * WHAT THE `where` DOES AND DOES NOT DO, restated for this table: the
 * tenant, the client, the visibility, the project's portal switch AND
 * `status = 'PUBLISHED'` are all `portal_gate`'s (the four-term form)
 * under the contact principal; they are repeated here as defence in
 * depth. What the policy does not carry and this must: the PROJECT's
 * archive — an archived project publishes nothing (founder decision,
 * 2026-09-21), and `listPortalTasks` learnt that from a review.
 *
 * `latestOnly` is Prisma's `distinct` over the same ordered read, so the
 * card's post and the list's first post are the same row by
 * construction rather than by two queries agreeing.
 */
export async function listPortalUpdates(
  principal: PortalPrincipal,
  opts?: PortalUpdateListOptions,
): Promise<readonly PortalUpdate[]> {
  const projectId = opts?.projectId;
  return withPortalRead(principal, async (tx) => {
    await authorizePortal(
      tx,
      principal,
      "portal.update.view",
      projectId ? { kind: "project", projectId } : undefined,
    );
    // THE HOURS BLOCK IS ITS OWN CAPABILITY. `portal.hours.view` is what
    // AUTHZ.md §8 reserves the hours / billable-amount widget for —
    // `CONTACT_PRIMARY` only, riding on the `time` module — and the
    // frozen block on a post is that widget's numbers by another door
    // (security review, slice 67). Asked without throwing: a post still
    // renders for a collaborator, minus the block, and the refusal is
    // decided here in the projection, never in a page (rule 4 above).
    let seesHours = true;
    try {
      await authorizePortal(tx, principal, "portal.hours.view");
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
      seesHours = false;
    }
    const rows = await tx.projectUpdate.findMany({
      where: {
        tenantId: principal.tenantId,
        clientId: principal.clientId,
        visibility: "CLIENT_VISIBLE",
        portalEnabled: true,
        status: "PUBLISHED",
        project: { archivedAt: null },
        ...(projectId ? { projectId } : {}),
        ...(opts?.publishedSince || opts?.publishedBefore
          ? {
              publishedAt: {
                ...(opts.publishedSince ? { gte: opts.publishedSince } : {}),
                ...(opts.publishedBefore ? { lt: opts.publishedBefore } : {}),
              },
            }
          : {}),
        // The Updates section's switch (C47), as an `AND` beside the
        // project literal rather than a spread into it.
        ...(opts?.followSectionSwitches ? { AND: [{ project: { portalShowUpdates: true } }] } : {}),
        ...(opts?.cameSince
          ? { OR: [{ sharedAt: { gte: opts.cameSince } }, { sharedAt: null, publishedAt: { gte: opts.cameSince } }] }
          : {}),
      },
      select: {
        id: true,
        seq: true,
        health: true,
        title: true,
        periodStart: true,
        periodEnd: true,
        publishedAt: true,
        sharedAt: true,
        body: true,
        portalSnapshot: true,
        editNote: true,
        project: { select: { id: true, name: true, key: true } },
      },
      orderBy: [{ publishedAt: "desc" }, { seq: "desc" }],
      ...(opts?.latestOnly ? { distinct: ["projectId"] } : {}),
      take: PORTAL_UPDATE_LIMIT,
    });
    const out: PortalUpdate[] = [];
    for (const row of rows) {
      // Both are non-null on every PUBLISHED row (the CHECKs); the guard
      // is what makes the projection's type honest rather than asserted.
      if (row.seq === null || row.publishedAt === null) continue;
      out.push({
        id: row.id,
        projectId: row.project.id,
        projectName: row.project.name,
        projectKey: row.project.key,
        seq: row.seq,
        health: row.health,
        title: row.title,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        publishedAt: row.publishedAt,
        cameAt: row.sharedAt ?? row.publishedAt,
        body: row.body,
        metrics:
          row.portalSnapshot !== null && typeof row.portalSnapshot === "object" && !seesHours
            ? withoutHours(row.portalSnapshot as object)
            : row.portalSnapshot,
        editNote: row.editNote,
      });
    }
    return out;
  });
}

/* ────────────────────────────────────────────────────────────────────
 * THE CLIENT TIMELINE — derived, never stored (Phase 3, DATA_MODEL §6.16)
 * ──────────────────────────────────────────────────────────────────── */

/**
 * One dated thing that happened — or is due to happen — on a project,
 * as a contact reads it. A UNION over three class-B tables, each read
 * under the contact principal so that `portal_gate` decides every branch
 * row by row before this code has an opinion:
 *
 *  - `update`           a PUBLISHED, CLIENT_VISIBLE progress update (its
 *                       number, its health, its title — never its body,
 *                       which the updates page renders in full);
 *  - `milestone_done`   a CLIENT_VISIBLE milestone the agency reached,
 *                       dated by when it was reached;
 *  - `milestone_due`    a CLIENT_VISIBLE milestone still open, dated by
 *                       the day the agency published for it — in the
 *                       future ("coming up") or in the past (the plan as
 *                       it was published; the header says what the
 *                       current phase is);
 *  - `version_shipped`  a SHIPPED version, dated by its ship date, with
 *                       the release notes — client-visible once shipped
 *                       by DATA_MODEL §6.5's own rule — and, since the
 *                       sign-off slice, where its ask stands
 *                       (`approval`), which is what puts the approve /
 *                       request-changes control on the entry.
 *
 *  - `version_asked`    a version the client is asked to approve BEFORE it
 *                       is launched (slice 152), dated by the ask, with the
 *                       same facts and the same control. The gate shows a
 *                       draft from the ask on and never before it. Once the
 *                       client has sent it back the agency is rewriting it,
 *                       so its title and its notes are left out until they are
 *                       asked again: they read what was put to them, never what
 *                       is being typed. Its name stands all the while
 *                       (`project_version_words_stand`). Launched, it is a
 *                       `version_shipped`.
 *
 *  - `document_version`  a version of a CLIENT_VISIBLE deliverable or
 *                       report — "we delivered v2 of the design" — dated
 *                       by when the version was committed (the portal
 *                       files slice; DATA_MODEL §6.16's fourth branch).
 *                       The DOCUMENT rows come from this transaction
 *                       under `portal_gate`; the VERSIONS come from the
 *                       file layer's broker, `readPortalFileVersions`,
 *                       after it closes — `file_version` is class A and
 *                       the portal never queries it directly.
 *
 *  - `approval_decided`  the client's own answer to an ask — a version
 *                       or a deliverable approved, or changes requested,
 *                       with the note they wrote — dated by the decision
 *                       (the sign-off slice; §6.16's fifth branch). ONE
 *                       decision per row, because the columns hold one:
 *                       a re-asked and re-decided version shows its
 *                       newest answer, and the earlier one is the audit
 *                       log's. Read from the same version and document
 *                       rows as the two branches above, so it costs no
 *                       read of its own.
 *
 * WHAT IS NOT HERE, by the spec's own never-list: no `AuditEvent`, no
 * `WorkItemActivity`, no comment.
 *
 * NO MILESTONE STATUS LEAVES HERE. A `milestone_due` entry says a name
 * and a day; whether the agency has that phase "paused" is the agency's
 * own word for its own plan, and the header already names the one phase
 * that is in progress. A CANCELLED milestone is absent altogether, on
 * the rule the frozen snapshot already applies (`update-metrics.ts`):
 * a plan the agency dropped is not an event the client is owed.
 */
export type PortalTimelineEntry =
  | {
      readonly kind: "update";
      readonly id: string;
      readonly at: Date;
      readonly seq: number;
      readonly health: PortalUpdate["health"];
      readonly title: string | null;
    }
  | { readonly kind: "milestone_done"; readonly id: string; readonly at: Date; readonly name: string }
  | { readonly kind: "milestone_due"; readonly id: string; readonly at: Date; readonly name: string }
  | {
      readonly kind: "version_shipped" | "version_asked";
      readonly id: string;
      readonly at: Date;
      readonly version: string;
      readonly title: string | null;
      readonly releaseNotes: string | null;
      /**
       * Where the ask stands, and whether THIS reader may answer it. `link` is
       * the page the agency asks them to look at, handed out while the question
       * is open and not after: a site that is being built shows the next work in
       * progress a week later.
       */
      readonly approval: PortalApprovalState & { readonly link: string | null };
    }
  | {
      readonly kind: "document_version";
      /** The VERSION's id — one entry per delivered version, so two versions of one file are two entries. */
      readonly id: string;
      readonly at: Date;
      readonly documentId: string;
      readonly name: string;
      readonly documentKind: "DELIVERABLE" | "REPORT";
      readonly versionNumber: number;
    }
  | {
      readonly kind: "approval_decided";
      /** The decided ROW's id (the version's or the document's) — one decision per row. */
      readonly id: string;
      readonly at: Date;
      readonly subject: "version" | "deliverable";
      /** The version's label, or the deliverable's name. */
      readonly label: string;
      /** The file version the decision was about — deliverables only. */
      readonly versionNumber: number | null;
      readonly outcome: "APPROVED" | "CHANGES_REQUESTED";
      readonly note: string | null;
    };

export type PortalTimeline = {
  /** Newest first; a due date in the future sorts above everything that has happened. */
  readonly entries: readonly PortalTimelineEntry[];
  /** True when `PORTAL_TIMELINE_LIMIT` cut the merged rail short. */
  readonly truncated: boolean;
};

/**
 * The most events one read returns after the merge. Each branch is read
 * to the same cap, and the cut is taken on the merged order — a project with a
 * hundred shipped versions and one update still shows the update where
 * it belongs. A QUESTION THAT IS STILL OPEN IS NOT CUT from what was read:
 * the home page and the mail lead here to answer it. (Only a hundred
 * launches after the version it is about would keep it out of the read.)
 * Materialising into a table is the spec's answer if this is ever measured
 * slow; at agency scale a project has a few dozen of these in its whole life.
 */
export const PORTAL_TIMELINE_LIMIT = 100;

/** Same-instant ties break by kind — the post before the reach it announces — then by id, so a render is stable. */
const TIMELINE_KIND_ORDER: Record<PortalTimelineEntry["kind"], number> = {
  update: 0,
  approval_decided: 1,
  version_asked: 2,
  version_shipped: 3,
  document_version: 4,
  milestone_done: 5,
  milestone_due: 6,
};

const isDecided = (status: string): status is "APPROVED" | "CHANGES_REQUESTED" =>
  status === "APPROVED" || status === "CHANGES_REQUESTED";

/**
 * The document kinds whose versions are events (DATA_MODEL §6.16: DELIVERABLE | REPORT).
 * A client REPORT (Phase 6 slice 115) is never on a project, so it never
 * reaches this per-project rail; the kind stays listed for the day a
 * project's own report kind exists (DATA_MODEL §6.8's enum note).
 */
const TIMELINE_DOCUMENT_KINDS = ["DELIVERABLE", "REPORT"] as const;
const isTimelineDocumentKind = (kind: string): kind is (typeof TIMELINE_DOCUMENT_KINDS)[number] =>
  (TIMELINE_DOCUMENT_KINDS as readonly string[]).includes(kind);

/** A version they have been asked about and nobody has answered. */
const isOpenQuestion = (e: PortalTimelineEntry): boolean =>
  (e.kind === "version_shipped" || e.kind === "version_asked") && e.approval.status === "PENDING";

const byNewest = (a: PortalTimelineEntry, b: PortalTimelineEntry): number =>
  b.at.getTime() - a.at.getTime() ||
  TIMELINE_KIND_ORDER[a.kind] - TIMELINE_KIND_ORDER[b.kind] ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * ONE PROJECT'S TIMELINE, for a contact of its client.
 *
 * `portal.timeline.view` on the project (steps 3–4 of the pipeline: the
 * project must be reachable under `portal_gate`, which is client
 * ownership AND `portal_enabled`), then its reads, SEQUENTIAL on the one
 * connection (AGENTS.md's `Promise.all` trap). The update branch also
 * asks `portal.update.view`, without throwing: a profile that may read
 * the timeline but not the posts gets a rail with no posts on it, and
 * the refusal is decided here, never in a page (rule 4 above). Both v1
 * profiles hold both, so today this is defence in depth against the
 * profile that does not exist yet. The document branch asks
 * `portal.document.view` the same way, inside the broker.
 *
 * Every `where` repeats the gate's terms — tenant, client, visibility or
 * status, the portal switch — as defence in depth, and adds the one term
 * the policy does not carry: the PROJECT's archive, for the reason
 * `listPortalTasks` documents at length.
 *
 * THE DOCUMENT BRANCH IS TWO STEPS, and the second is outside this
 * transaction on purpose. The deliverable and report DOCUMENTS are read
 * here, under the contact principal, so `portal_gate` decides them; the
 * VERSIONS of exactly those documents are then read by the file layer's
 * broker after the contact's transaction has closed (a nested
 * `withTenant` would open a second transaction inside the first, and
 * `authorizePortal`'s step 0 keys on the ambient principal). The broker
 * restates the gate's terms on the joined document row, so a version of
 * a document this read did not return cannot come back.
 *
 * THE RAIL FOLLOWS THE PROJECT'S SECTION SWITCHES, ALWAYS (Phase 3 slice
 * 80, founder decision C47) — unlike the task and update lists, which
 * take an option, because the rail has one consumer and it IS a section
 * of the page: Updates hidden drops the update branch, Milestones hidden
 * both milestone branches, Files hidden the document branch and with it
 * a deliverable's sign-off answer. Versions have no switch. Each
 * is an `AND` term on the branch's own read, so a hidden branch returns
 * nothing from Postgres and the cut below is taken over what is drawn —
 * filtering after the merge could have cut the rail short on entries the
 * page then threw away. Layout, not a gate: every row is CLIENT_VISIBLE
 * and stays reachable elsewhere.
 */
export async function listPortalTimeline(
  principal: PortalPrincipal,
  opts: { readonly projectId: string },
): Promise<PortalTimeline> {
  const { projectId } = opts;
  const take = PORTAL_TIMELINE_LIMIT + 1;
  const { entries, documents } = await withPortalRead(principal, async (tx) => {
    await authorizePortal(tx, principal, "portal.timeline.view", { kind: "project", projectId });
    let seesUpdates = true;
    try {
      await authorizePortal(tx, principal, "portal.update.view", { kind: "project", projectId });
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
      seesUpdates = false;
    }
    // MAY THIS READER SIGN A VERSION OFF — asked once, without throwing,
    // for every version entry's `canDecide`. A collaborator
    // reads the ask's state and gets no control; the refusal is decided
    // here, never in a page (rule 4 above). The contact row behind the
    // check is the transaction's memoised one, so this is free.
    let mayApproveVersions = true;
    try {
      await authorizePortal(tx, principal, "portal.version.approve", { kind: "project", projectId });
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
      mayApproveVersions = false;
    }

    const scope = {
      tenantId: principal.tenantId,
      clientId: principal.clientId,
      projectId,
      portalEnabled: true,
      project: { archivedAt: null },
    } as const;
    const entries: PortalTimelineEntry[] = [];

    if (seesUpdates) {
      const updates = await tx.projectUpdate.findMany({
        where: {
          ...scope,
          visibility: "CLIENT_VISIBLE",
          status: "PUBLISHED",
          AND: [{ project: { portalShowUpdates: true } }],
        },
        select: { id: true, seq: true, health: true, title: true, publishedAt: true },
        orderBy: [{ publishedAt: "desc" }, { seq: "desc" }],
        take,
      });
      for (const u of updates) {
        // Both non-null on every PUBLISHED row (the CHECKs); the guard
        // keeps the type honest rather than asserted.
        if (u.seq === null || u.publishedAt === null) continue;
        entries.push({ kind: "update", id: u.id, at: u.publishedAt, seq: u.seq, health: u.health, title: u.title });
      }
    }

    const reached = await tx.milestone.findMany({
      where: {
        ...scope,
        visibility: "CLIENT_VISIBLE",
        status: "DONE",
        completedAt: { not: null },
        AND: [{ project: { portalShowMilestones: true } }],
      },
      select: { id: true, name: true, completedAt: true },
      orderBy: [{ completedAt: "desc" }, { id: "asc" }],
      take,
    });
    for (const m of reached) {
      if (m.completedAt === null) continue;
      entries.push({ kind: "milestone_done", id: m.id, at: m.completedAt, name: m.name });
    }

    const open = await tx.milestone.findMany({
      where: {
        ...scope,
        visibility: "CLIENT_VISIBLE",
        status: { in: ["PLANNED", "IN_PROGRESS", "PAUSED"] },
        dueAt: { not: null },
        AND: [{ project: { portalShowMilestones: true } }],
      },
      select: { id: true, name: true, dueAt: true },
      orderBy: [{ dueAt: "desc" }, { id: "asc" }],
      take,
    });
    for (const m of open) {
      if (m.dueAt === null) continue;
      entries.push({ kind: "milestone_due", id: m.id, at: m.dueAt, name: m.name });
    }

    // Launched ones by the day they were launched, and the ones put to the
    // client before that by the day they were asked. Two reads, because each
    // is cut at `take` on its own date.
    const shipped = await tx.projectVersion.findMany({
      where: { ...scope, status: "SHIPPED", shippedAt: { not: null } },
      select: {
        id: true,
        version: true,
        title: true,
        releaseNotes: true,
        shippedAt: true,
        approvalStatus: true,
        approvalRequestedAt: true,
        approvalUrl: true,
        approvalDecidedAt: true,
        approvalNote: true,
      },
      orderBy: [{ shippedAt: "desc" }, { id: "asc" }],
      take,
    });
    const asked = await tx.projectVersion.findMany({
      where: { ...scope, status: "DRAFT", approvalStatus: { not: "NOT_REQUESTED" }, approvalRequestedAt: { not: null } },
      select: {
        id: true,
        version: true,
        title: true,
        releaseNotes: true,
        shippedAt: true,
        approvalStatus: true,
        approvalRequestedAt: true,
        approvalUrl: true,
        approvalDecidedAt: true,
        approvalNote: true,
      },
      orderBy: [{ approvalRequestedAt: "desc" }, { id: "asc" }],
      take,
    });
    for (const v of [...shipped, ...asked]) {
      const at = v.shippedAt ?? v.approvalRequestedAt;
      if (at === null) continue;
      const beingRewritten = v.shippedAt === null && v.approvalStatus === "CHANGES_REQUESTED";
      entries.push({
        kind: v.shippedAt ? "version_shipped" : "version_asked",
        id: v.id,
        at,
        version: v.version,
        title: beingRewritten ? null : v.title,
        releaseNotes: beingRewritten ? null : v.releaseNotes,
        approval: {
          status: v.approvalStatus,
          askedAt: v.approvalRequestedAt,
          decidedAt: v.approvalDecidedAt,
          note: v.approvalNote,
          canDecide: mayApproveVersions && v.approvalStatus === "PENDING",
          link: v.approvalStatus === "PENDING" ? v.approvalUrl : null,
        },
      });
      // The fifth branch, from the same row: the client's answer, dated
      // by the decision. Both non-null on a decided row (the CHECK).
      if (isDecided(v.approvalStatus) && v.approvalDecidedAt !== null) {
        entries.push({
          kind: "approval_decided",
          id: v.id,
          at: v.approvalDecidedAt,
          subject: "version",
          label: v.version,
          versionNumber: null,
          outcome: v.approvalStatus,
          note: v.approvalNote,
        });
      }
    }

    // The deliverables and reports this contact may read — the document
    // half of the fourth branch. The soft delete is the projection's
    // term, as on the files list. `kind` is FILTERED here and selected
    // for the entry's own label (a deliverable and a report are drawn
    // differently); it is exempt from the never-selected list for this
    // model alone (`portal-projections.test.ts` says why).
    const documents = await tx.document.findMany({
      where: {
        ...scope,
        visibility: "CLIENT_VISIBLE",
        deletedAt: null,
        kind: { in: [...TIMELINE_DOCUMENT_KINDS] },
        AND: [{ project: { portalShowFiles: true } }],
      },
      select: {
        id: true,
        name: true,
        kind: true,
        approvalStatus: true,
        approvalDecidedAt: true,
        approvalNote: true,
        approvalVersionNumber: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take,
    });
    // …and a deliverable's decision, the fifth branch's other half, from
    // the same document rows. Only a DELIVERABLE is ever asked (the
    // CHECK), so the kind needs no second look.
    for (const d of documents) {
      if (isDecided(d.approvalStatus) && d.approvalDecidedAt !== null) {
        entries.push({
          kind: "approval_decided",
          id: d.id,
          at: d.approvalDecidedAt,
          subject: "deliverable",
          label: d.name,
          versionNumber: d.approvalVersionNumber,
          outcome: d.approvalStatus,
          note: d.approvalNote,
        });
      }
    }

    return { entries, documents };
  });

  // The version half, brokered, after the contact's transaction closed.
  // Asked without throwing, the update branch's shape: a profile that
  // may read the rail but not documents gets a rail with no deliveries
  // on it, not a blank page. Both v1 profiles hold `portal.document.view`,
  // so today this is defence in depth against the profile that does
  // not exist yet (the security review's second note).
  if (documents.length > 0) {
    const byId = new Map(documents.map((d) => [d.id, d]));
    let versions: Awaited<ReturnType<typeof readPortalFileVersions>> = [];
    try {
      versions = await readPortalFileVersions(
        principal,
        documents.map((d) => d.id),
        { take },
      );
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
    }
    for (const v of versions) {
      const doc = byId.get(v.documentId);
      // The broker is bounded by the ids above, so a miss cannot happen;
      // the guard keeps the entry's type honest rather than asserted.
      if (!doc || !isTimelineDocumentKind(doc.kind)) continue;
      entries.push({
        kind: "document_version",
        id: v.id,
        at: v.at,
        documentId: v.documentId,
        name: doc.name,
        documentKind: doc.kind,
        versionNumber: v.versionNumber,
      });
    }
  }

  entries.sort(byNewest);
  const truncated = entries.length > PORTAL_TIMELINE_LIMIT;
  return { entries: truncated ? entries.filter((e, i) => i < PORTAL_TIMELINE_LIMIT || isOpenQuestion(e)) : entries, truncated };
}
