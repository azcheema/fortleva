import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Forbidden-columns grep (plan §3.2, PLAN.md Phase 2 non-negotiable
 * test): no portal projection may select an INTERNAL-only column. A
 * "portal projection" is any `src/**\/portal.ts` module (the allow-listed
 * selects Phase 3 introduces; view-as-Contact reuses the same
 * functions).
 *
 * **`portal-writes.ts` is scanned too, and it had to be added** (security
 * review, 2026-09-20). The founder decision of 2026-09-20 splits brokered
 * writes out of `portal.ts` into `portal-writes.ts` precisely so that
 * "this code runs as system" is a property of a filename a reviewer
 * cannot miss — and this walk matched the name `portal.ts` exactly, so
 * the first such file would have been the first contact-facing module
 * never scanned for a forbidden column. The split made the file MORE
 * dangerous and less watched at the same time.
 *
 * **AND SINCE 2026-09-21 A NAME LIST IS NOT THE WHOLE TEST.** The Phase 3
 * decision memo (§2.2) asks for exactly this and it is worth
 * over-honouring: *"I would want the grep test to fail on a `select`
 * that is not an explicit allow-list at all, not merely on known-bad
 * column names — a new internal column added next year is not in today's
 * forbidden list."* The second half of this file is that check. The list
 * below stays because it is cheap, because it catches a column named in
 * a COMMENT or reached through a helper, and because reviewing it every
 * phase is how the never-list stays current — but the structural check
 * is the one that holds when nobody remembers to.
 */

export const PORTAL_FORBIDDEN_COLUMNS = [
  "internalNotes",
  "repoUrl",
  "hostingNotes",
  "leadMemberId",
  "billRate",
  "cost",
  "assigneeMemberId",
  // Phase 3 slice 6c: the CONTACT assignee's NAME. `assigneeContactId`
  // cannot join this list — `portal.ts` must read the column to build
  // `assignedToYou` — but the NAME is the half that identifies a
  // person, and UI.md §11's rule is that the portal list says which
  // tasks are YOURS and never which are a colleague's. The slice that
  // minted it put it on `ItemListEntry` and `ItemDetail`, the two shapes
  // a portal projection is likeliest to copy from; without this line the
  // portal half could carry the column across with both tiers green.
  "assigneeContactName",
  // 2W (2026-09-12): the work tables. The portal sees state CATEGORIES,
  // never a tenant's own state names or ids; no priority, no estimate,
  // no label, and no member id on a history row or a comment — the
  // portal never names a member in v1.
  "stateId",
  "stateName",
  "priority",
  "estimateMinutes",
  "remainingMinutes",
  "labelId",
  // The list projection's chip array (2026-09-16, labels on the card
  // and the row): a label is on the never-list, and `labels` is not
  // `labelId`, so the identifier grep would have walked past the one
  // shape a portal task list would most plausibly reach for.
  "labels",
  // ...and the join table's own delegate, which a projection reading
  // labels directly (`tx.workItemLabel.findMany`) names instead of either
  // field (security review, 2026-09-16). Bare `label` is deliberately NOT
  // listed: every UI projection has a `label:` key, so it would fail for
  // the wrong reason and teach people to ignore this test.
  "workItemLabel",
  // ...and the two readers labels.ts keeps off the barrel, because a
  // projection that imported one from `./labels` directly and renamed the
  // result would name none of the three above (delta review).
  "readLabelsByItem",
  "readItemLabels",
  "actorMemberId",
  "authorMemberId",
  "createdByMemberId",
  "oldRef",
  "newRef",
  // Phase 3 slice 2 handed this one over by name (PLAN §0, "what slice 3
  // inherits"): `portal_gate` on `contact` is STRUCTURAL — client match
  // only, no visibility term — so a contact can read every contact row of
  // its own client, and `Contact.invitedById` is a MEMBER id sitting on
  // one of them. RLS grants the row; the projection owns the columns, and
  // this is the column. It is the first entry here that guards a table
  // whose rows a contact is *supposed* to see.
  "invitedById",
  // Phase 3, progress updates (DATA_MODEL §6.16): the class-B post's
  // two staff-only columns and its class-A twin. `changesSinceLast`
  // names INTERNAL work by id; `publishedByMemberId` is a member;
  // `internalSnapshot` is the relation to the per-member / margin row
  // and `byMember` its most tempting key. `portal_deny` keeps the twin
  // unreadable under a contact principal; this keeps a projection from
  // ever asking.
  "changesSinceLast",
  "publishedByMemberId",
  // Slice 135: who scheduled a draft — a member, and the CHECK keeps it NULL
  // on every published row, so a projection asking for it is asking wrong.
  "scheduledByMemberId",
  "internalSnapshot",
  "projectUpdateInternalSnapshot",
  "byMember",
  // Phase 3, the portal files slice: the file layer's member column.
  // `file_version` is class A and reached only through the broker
  // (`src/documents/portal-writes.ts`), which is scanned by both tiers
  // — so the one member id on that table is named here, where a
  // brokered select would meet it.
  "uploadedByMemberId",
  // Phase 3V slice 98 (C66), the agency's asks for a login: the two member
  // columns on `credential_ask` — who asked, who cancelled (the client's
  // side says "your agency", C42) — and the login an answered ask became,
  // whose id never reaches the client (the design review's low). The
  // broker's helpers that must name them (`ask-rows.ts`, structural tier;
  // `submission-receivers.ts`, outside both) keep them out of the broker.
  "requestedByMemberId",
  "cancelledByMemberId",
  "sentCredentialId",
  // Phase 4 slice 109 (C79), invoices in the portal: `invoice` is class B
  // now, so RLS hands a main contact the WHOLE row of a sent invoice — the
  // projection owns the columns (the design review's low). The agency's own
  // note on a payment ("USD 15 short, bank fee"), the member who issued it,
  // and the member who sent it (on `invoice_delivery`, class A — named here
  // so a broker that joined it would meet the tripwire).
  "paymentNote",
  "issuedByMemberId",
  "sentByMemberId",
  // Phase 4 slice 112b2 (C85), contracts in the portal: `contract` and
  // `contract_signature` are class B, so RLS hands a main contact the whole
  // row of a sent contract and both its signatures — the projection owns the
  // columns. The member who withdrew it and the member who signed for the
  // agency (`sentByMemberId` above is the sender), and a signature's email:
  // the portal names the agency's sender by NAME only (C85 (e)).
  "withdrawnByMemberId",
  "signerMemberId",
  "signerEmail",
  // Phase 4 slice 112c3 (C87 (a)): a signed contract's reminders turned off —
  // the agency's own note that it was renewed, or won't be (the pre-apply
  // review's low: the class-B row reaches a main contact whole).
  "remindersStoppedAt",
  // Phase 4 slice 113 (C88): an agreement's anchor day, the renewal job's
  // bookkeeping (`service` is class B — the portal's agreements read it).
  "renewalDay",
  // Slice 113b (C88 (e)): "Invoice each renewal" and what was drafted to —
  // the agency's own bookkeeping on the same class-B row.
  "invoiceRenewals",
  "invoicedThrough",
  "invoiceFrom",
  // Slice 118: the project's "Show to the client" switch for its website speed
  // charts — a gate whose effect reaches the client through the rows' derived
  // visibility; the column itself is the agency's.
  "portalShowSpeed",
  // Slice 127/127b: a task's repeat — the agency's routine, in class-A tables
  // no contact can read, and the list row's marker field.
  "repeatHeld",
  "repeatMember",
  "repeatRhythm",
  "workItemRepeat",
  "workItemRepeatItem",
  // Slice 131: a moved task's old keys — class A, the agency's bookkeeping.
  "aliases",
  "workItemAlias",
  "workItemAliases",
] as const;

const SRC = join(__dirname, "..");
const SCHEMA = join(__dirname, "..", "..", "prisma", "schema.prisma");

/**
 * WHAT COUNTS AS A PORTAL SURFACE — and this used to be a list of two
 * FILENAMES, which the security review of this slice showed was not
 * enough (2026-09-21).
 *
 * Nothing in the codebase forces a portal page to read through a
 * `portal.ts`. ESLint confines `@/db/client`, `withPlatform` and
 * `portalAuthClient`, but `withPortalRead` is importable anywhere, and
 * UI.md §11's "portal reads use only `modules/*\/portal.ts` projections"
 * is prose. So a `/portal/projects/[id]/page.tsx` written next slice as
 * `withPortalRead(p, (tx) => tx.workItem.findMany({ where: { projectId } }))`
 * would have handed the client every column of every CLIENT_VISIBLE row
 * — the ProseMirror body, the rank, the estimate, the member id — while
 * both halves of this test stayed green, because no file named
 * `portal.ts` was touched. **RLS filters ROWS, not COLUMNS.** The
 * tripwire has to follow the capability, not the filename.
 *
 * Three ways in, so a new surface is caught by whichever it trips first:
 *   • the two conventional names, anywhere under src;
 *   • everything under the portal route group;
 *   • any file that so much as mentions `withPortalRead` — which is the
 *     one that follows the capability rather than a convention.
 *
 * TESTS ARE EXCLUDED, and deliberately rather than for convenience: a
 * dbtest's whole job is to name the hazard and measure it.
 * `portal.dbtest.ts` selects `Contact.invitedById` on purpose, to prove
 * the policy really hands a contact its colleague's row — scanning it
 * would fail this test for doing the right thing.
 */
const PORTAL_ROUTES = join("app", "(portal)");

/**
 * TWO SCOPES, BECAUSE THE TWO TIERS CAN AFFORD DIFFERENT ONES — and the
 * first cut of this widening proved it by going red on a comment.
 *
 * The TEXT grep matches a bare identifier anywhere in a file, prose
 * included. `src/portal/authorize.ts` says "at the cost of a WeakSet
 * lookup rather than a round trip", and `cost` is on the never-list, so
 * scanning the whole widened set failed the build over a sentence. That
 * is the same failure this file already records for bare `label`: a test
 * that goes red for the wrong reason teaches people to ignore it. So the
 * grep keeps to code whose job IS projecting — the two conventional
 * names and the portal routes, which are render code with no room for a
 * paragraph about round trips.
 *
 * The STRUCTURAL check has no such problem: it fires on an actual select
 * KEY, never on prose, so it runs over every portal surface including
 * the seam itself. That is the scope the security review asked for, and
 * it is the tier that would have caught the leak it described.
 */
/**
 * A FOURTH WAY IN, added 2026-09-21 after a security review pointed out
 * that the widening's own stated principle had already been broken by
 * the slice that wrote it.
 *
 * `src/projects/portal-preview.ts` is the member plane's "what the
 * client sees": it synthesises a contact principal and renders portal
 * output. It is named `portal-preview.ts`, not `portal.ts`; it lives
 * outside `(portal)`; and it never mentions `withPortalRead`, because it
 * calls `listPortalTasks`, which does. So all three arms missed it —
 * the one file in the product that is a portal surface by CAPABILITY
 * and by no convention at all, which is exactly the case the header
 * above says this walk must follow.
 *
 * It is listed by name rather than by a `portal-*` glob: the point is a
 * closed set a reviewer can read, and a glob would quietly enrol
 * whatever someone names next. It is in the TEXT tier too — verified
 * clean of every forbidden identifier when it was added, prose included,
 * so it cannot go red for the wrong reason the way the first widening
 * did on the word "cost".
 */
const PORTAL_SURFACES_BY_NAME = [
  join("projects", "portal-preview.ts"),
  // `src/clients/view-as.ts` — View-as-Contact's service (slice 5). The
  // same case one slice on: it is named neither `portal.ts` nor
  // `portal-writes.ts`, lives outside `(portal)` and outside the
  // `view-as` ROUTE group the AST tier now walks, and never mentions
  // `withPortalRead` because it calls `listPortalTasks`, which does.
  // What it DOES read is the CONTACT row — PII on a member surface, and
  // the one table where a later `include`, `omit` or select-less
  // `findFirst` would pull an email onto a screen (security review).
  // Verified clean of all 21 forbidden identifiers, prose included, when
  // it was added, so it cannot go red for the wrong reason.
  join("clients", "view-as.ts"),
  // The two CENSUS WRITERS (Phase 3, the sign-off slice): a contact's
  // decision on a shipped version and on a shared deliverable, written
  // under the contact's own principal through `withCensusWrite`. They
  // are caught by the seventh arm below anyway (they say the seam's
  // name); they are listed here so the TEXT tier reads them too — each
  // re-reads its row after the write with an allow-listed select, and
  // the note it hands back is the one string a contact writes that
  // every contact of the client then reads. Verified clean of every
  // forbidden identifier, prose included, when added.
  join("projects", "portal-signoff.ts"),
  join("documents", "portal-signoff.ts"),
  // The THIRD census writer (Phase 3 slice 75): a contact's comment on a
  // shared task, the census's one INSERT, under their own principal. In
  // the text tier for the reason the two above are — it writes the words
  // every contact of the client then reads — and verified clean of every
  // forbidden identifier, prose included, when added. Its after-commit
  // fan-out (`comment-announce.ts`) is NOT a portal surface: it runs as
  // system, writes only the agency's side, and is pinned as an announcer
  // in `src/portal/brokered-writes.test.ts`.
  join("modules", "work", "portal-comment.ts"),
  // The FOURTH census writer (Phase 4 slice 112b2, C85): a client signer's
  // signature or refusal of a contract, under their own principal. In the
  // text tier for the comment writer's reason — the reason a client declines
  // with is a string every main contact of the client then reads — and
  // verified clean of every forbidden identifier, prose included, when added.
  // Its after-commit fan-out (`sign-announce.ts`) is an announcer, pinned in
  // `src/portal/brokered-writes.test.ts`, and not a portal surface.
  join("modules", "contracts", "portal-sign.ts"),
  // The clients' weekly summary's job (Phase 5 slice 101). It never says
  // `withPortalRead` — it calls `src/portal/weekly-summary.ts`, which does —
  // but it synthesises a contact principal for every client person and reads
  // CONTACT rows, addresses included: the case `portal-preview.ts` and
  // `clients/view-as.ts` were listed for (slice 101's design review). Both
  // tiers, every read an allow-list. Verified clean of every forbidden
  // identifier, prose included, when added. The OUTBOX, which counts each
  // summary again at send through the same function, is NOT listed: it is the
  // mail drain for every kind (its claim is raw SQL by necessity), its one
  // contact read is an explicit select of standing and address, and what it
  // counts is `weekly-summary.ts`'s, which both tiers already read.
  join("jobs", "client-digests.ts"),
  // Slice 152: the mail of the same day, for the same reason. What it counts is
  // `src/portal/day-news.ts`'s; the job reads the moments of what was put to
  // clients, and their people's addresses.
  join("jobs", "client-news.ts"),
];

/**
 * A FIFTH WAY IN — and it is STRUCTURAL ONLY, which is the whole point
 * of listing it separately (Phase 3 slice 5, 2026-09-21).
 *
 * `src/app/(tenant)/view-as/` is View-as-Contact: a MEMBER-plane route
 * group that renders the portal's own components under a synthesised
 * contact principal. By the capability rule this header states, it is a
 * portal surface — a `/view-as/projects/[id]` written next slice as a
 * select-less `findMany` would hand a member's screen every column of
 * every row, and no arm above would see it, because it is not named
 * `portal.ts`, not under `(portal)`, and mentions `withPortalRead`
 * nowhere.
 *
 * IT IS DELIBERATELY NOT IN THE TEXT TIER, and the reason is measured
 * rather than assumed. Slice 46 widened the identifier grep over every
 * portal surface and it went red immediately — on the word `cost` in a
 * sentence in `src/portal/authorize.ts` — which is the failure this
 * file already records for bare `label`: *a test that goes red for the
 * wrong reason teaches people to ignore it*. `view-as/actions.ts`
 * carries the same word in prose today ("a small, known cost"). So the
 * grep keeps to code whose job IS projecting, and the AST check — which
 * fires on an actual select KEY and never on a paragraph — takes this.
 */
const VIEW_AS_ROUTES = join("app", "(tenant)", "view-as");

/**
 * A SIXTH WAY IN, STRUCTURAL ONLY, for the same reason as `view-as`
 * above (Phase 3 slice 6a, 2026-09-21).
 *
 * `src/modules/work/requests.ts` performs the contact-caused INSERT and
 * derives the row's `client_id`. The brokered writer next door delegates
 * to it precisely BECAUSE this file's text grep forbids a portal surface
 * from naming `stateId` — and a create that lands a row in a workflow
 * state has to name one. That split is deliberate and keeps the
 * forbidden list absolute, but a code review put the consequence
 * plainly: it left the file doing the actual write outside BOTH tiers,
 * so a select-less `findFirst`, an `include`, or a helper returning a
 * member id added there when the triage verb lands would trip nothing.
 *
 * So it joins the AST tier, which fires on real select KEYS and never on
 * a paragraph, and stays out of the TEXT tier, whose list its prose
 * necessarily spells out. That is the same trade, for the same reason,
 * that `view-as` already records.
 */
const STRUCTURAL_ONLY_SURFACES = [
  join("modules", "work", "requests.ts"),
  // …and `triage.ts` (slice 6b, 2026-09-22), for the reason the
  // paragraph above PREDICTED: "a select-less `findFirst`, an
  // `include`, or a helper returning a member id added there **when the
  // triage verb lands** would trip nothing." It landed. The file also
  // earns it on its own: it authors `triage_reason`, the only string in
  // this product a MEMBER writes and a CONTACT reads, so a projection
  // mistake there reaches a client's screen directly. Structural tier
  // only, like `requests.ts` and `view-as`, because its prose
  // necessarily spells out the text tier's own list.
  join("modules", "work", "triage.ts"),
  // …and the vault's `submission.ts` (Phase 3V slice 96, C64), for
  // `requests.ts`'s reason exactly: it performs the contact-caused INSERT
  // behind the portal's submission broker (`submission-portal-writes.ts`),
  // kept out of the broker's file because the write names columns a portal
  // surface may not. Structural tier only, so a select-less read or an
  // include added there later trips this file.
  join("modules", "vault", "submission.ts"),
  // …and `ask-rows.ts` (slice 98, C66), for the same reason: the broker's
  // reads of the agency's asks and the send's stamp naming the login it
  // became, which the broker's file may not name. (Its row lock is raw SQL
  // this tier refuses, so it is `ask-lock.ts`'s, outside both tiers, as
  // `contact-budget-lock.ts` is.)
  join("modules", "vault", "ask-rows.ts"),
  // …and `contact-files.ts` (slice 153): the writes behind the three brokers that
  // take a client's files. It says the seam's name nowhere, and what it makes is
  // shown to a client the moment it exists.
  join("documents", "contact-files.ts"),
];

/**
 * **THE MEMBER-PLANE READ THAT SITS OUTSIDE THE TIER ON PURPOSE, and
 * the closed set of files allowed to reach it** (security review,
 * 2026-09-22).
 *
 * `src/modules/work/triage-lane.ts` is the first file in this repo
 * created DELIBERATELY outside the structural tier. It holds
 * `listTriage`, which selects `descriptionText` and `snoozedUntil` —
 * both legitimate on the member plane and both on `PORTAL_NEVER_SELECTED`
 * — so it could not live in `triage.ts`, which the previous commit put
 * in the tier because it authors the one member-written string a contact
 * reads.
 *
 * The split is sound: `WorkCtx.actor` is a `MemberActor` and
 * `principalOf` always yields a member principal, so that transaction
 * can never open under a contact. But the review's accounting was right
 * that coverage went DOWN and prose is not a guard — this file's own
 * header records that UI.md's "portal reads use only a module's own `portal.ts`"
 * was prose and did not hold. `portal-preview.ts` and `clients/view-as.ts`
 * are both MEMBER-plane files that render portal output, so "a
 * member-plane read feeding a client-facing preview" is a shape this
 * product already has; a "what the client sees for triage" view written
 * next slice would reach this module and trip nothing.
 *
 * So the set is pinned, the way `portal-view-as.test.ts` pins who may
 * build a `PortalPrincipal`. Adding a file here is the reviewable
 * moment: if the new caller is a portal surface, the read belongs in a
 * `portal.ts` with an allow-listed select instead.
 */
const LANE_READ = join("modules", "work", "triage-lane.ts");
const LANE_READERS = [
  // The member-plane page it exists for.
  join("app", "(tenant)", "(authed)", "projects", "[key]", "triage", "page.tsx"),
  // The module barrel (ARC-16 routes every cross-module import through it).
  join("modules", "work", "index.ts"),
  // The project's own page (slice 156): HOW MANY wait, counted by the lane's
  // rule for whoever may answer them. It reads nothing a request says.
  join("projects", "service.ts"),
  // The client's own page (slice 158): the same number, for each of its projects.
  join("clients", "glance.ts"),
];

const isProjection = (full: string, entry: string): boolean =>
  entry === "portal.ts" ||
  // EVERY broker file, not only one named exactly `portal-writes.ts` (slice
  // 96's design review): the vault's `sealed-portal-writes.ts` (slice 93)
  // and `submission-portal-writes.ts` (slice 96) carry the broker's suffix
  // — which is what `brokered-writes.test.ts` walks — and had been read by
  // the structural tier only, because they happen to say `withPortalRead`.
  entry.endsWith("portal-writes.ts") ||
  full.includes(PORTAL_ROUTES) ||
  PORTAL_SURFACES_BY_NAME.some((suffix) => full.endsWith(suffix));

const isPortalSurface = (full: string, entry: string, text: () => string): boolean =>
  isProjection(full, entry) ||
  full.includes(VIEW_AS_ROUTES) ||
  STRUCTURAL_ONLY_SURFACES.some((suffix) => full.endsWith(suffix)) ||
  text().includes("withPortalRead") ||
  // A SEVENTH WAY IN (the sign-off slice): the census-write seam is a
  // contact-principal transaction like the read seam, and a file that
  // opens one is a portal surface by the same capability rule.
  text().includes("withCensusWrite");

const walk = (
  dir: string,
  include: (full: string, entry: string, text: () => string) => boolean,
  out: string[] = [],
): string[] => {
  for (const entry of readdirSync(dir)) {
    if (entry === "generated" || entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, include, out);
      continue;
    }
    if (!/\.tsx?$/.test(entry)) continue;
    // A test names the hazard on purpose — `portal.dbtest.ts` selects
    // `Contact.invitedById` to prove the policy really hands a contact
    // its colleague's row — so scanning one would fail this for doing
    // the right thing.
    if (entry.endsWith(".test.ts") || entry.endsWith(".dbtest.ts") || entry.endsWith(".test.tsx")) {
      continue;
    }
    if (include(full, entry, () => readFileSync(full, "utf8"))) out.push(full);
  }
  return out;
};

const identifierRe = (name: string) => new RegExp(`(^|[^A-Za-z0-9_$])${name}([^A-Za-z0-9_$]|$)`);

describe("portal projections never touch INTERNAL-only columns", () => {
  it("the forbidden list is pinned", () => {
    expect([...PORTAL_FORBIDDEN_COLUMNS]).toEqual([
      "internalNotes",
      "repoUrl",
      "hostingNotes",
      "leadMemberId",
      "billRate",
      "cost",
      "assigneeMemberId",
      "assigneeContactName",
      "stateId",
      "stateName",
      "priority",
      "estimateMinutes",
      "remainingMinutes",
      "labelId",
      "labels",
      "workItemLabel",
      "readLabelsByItem",
      "readItemLabels",
      "actorMemberId",
      "authorMemberId",
      "createdByMemberId",
      "oldRef",
      "newRef",
      "invitedById",
      "changesSinceLast",
      "publishedByMemberId",
      "scheduledByMemberId",
      "internalSnapshot",
      "projectUpdateInternalSnapshot",
      "byMember",
      "uploadedByMemberId",
      "requestedByMemberId",
      "cancelledByMemberId",
      "sentCredentialId",
      "paymentNote",
      "issuedByMemberId",
      "sentByMemberId",
      "withdrawnByMemberId",
      "signerMemberId",
      "signerEmail",
      "remindersStoppedAt",
      "renewalDay",
      "invoiceRenewals",
      "invoicedThrough",
      "invoiceFrom",
      // Slice 118: the project's "Show to the client" switch for its website speed
      // charts — a gate whose effect reaches the client through the rows' derived
      // visibility; the column itself is the agency's.
      "portalShowSpeed",
      // Slice 127/127b: a task's repeat.
      "repeatHeld",
      "repeatMember",
      "repeatRhythm",
      "workItemRepeat",
      "workItemRepeatItem",
      // Slice 131: a moved task's old keys.
      "aliases",
      "workItemAlias",
      "workItemAliases",
    ]);
  });

  /**
   * THE SECOND LIST GETS THE SAME PIN, and it did not have one until
   * slice 6b's security review pointed that out.
   *
   * `PORTAL_FORBIDDEN_COLUMNS` has been pinned by the assertion above
   * since it was written; `PORTAL_NEVER_SELECTED` — the AST tier's list,
   * the one that catches `select: { rank: true }` — had nothing. A name
   * quietly deleted from it would weaken the tripwire with no test
   * failing anywhere, which is precisely the property this file exists
   * to deny to everyone else.
   *
   * It matters more since 6b: `duplicateOfId` sits on this list and is
   * written over real data for the first time, so it is now a column
   * with something to leak rather than a reserved name.
   */
  it("only the sanctioned member-plane files read the triage lane", () => {
    // ON THE IMPORT SPECIFIER, never on the text. The first cut of this
    // matched any file MENTIONING `triage-lane` or `listTriage` and
    // caught two innocents — a sentence in `notify.ts` and a
    // `data-testid` on the lane's own component — which is this file's
    // own standing lesson about text-tier matching, applied to itself.
    // `walk` already skips generated code and every test file.
    const readers = walk(
      SRC,
      (full, _entry, text) =>
        relative(SRC, full) !== LANE_READ && /from\s+["'][^"']*triage-lane["']/.test(text()),
    )
      .map((file) => relative(SRC, file))
      .sort();
    expect(readers, "a new reader of listTriage is a decision, not a detail").toEqual(
      [...LANE_READERS].sort(),
    );
  });

  it("PORTAL_NEVER_SELECTED is pinned — a name may not quietly leave it", () => {
    expect([...PORTAL_NEVER_SELECTED].sort()).toEqual(
      [
        "rank",
        "priority",
        "type",
        "kind",
        "stateId",
        "triageStatus",
        "snoozedUntil",
        "duplicateOfId",
        "estimateMinutes",
        "remainingMinutes",
        "startedAt",
        "description",
        "descriptionText",
        "assigneeMemberId",
        "createdByMemberId",
        "leadMemberId",
        "actorMemberId",
        "authorMemberId",
        "invitedById",
        "sourceSystem",
        "sourceId",
        "importJobId",
        "internalNotes",
        "repoUrl",
        "hostingNotes",
        "changesSinceLast",
        "publishedByMemberId",
        "internalSnapshot",
        "bodyText",
        "uploadedByMemberId",
        "updateCadence",
        "updateWeekday",
        "updateScheduleSince",
        "updateTemplateId",
        "updateTemplate",
        "invoiceRoundingStep",
        "invoiceRoundingMode",
        "invoiceRoundingMinimum",
        "bookRateToSek",
        "bookRateDate",
        "sentByMemberId",
        "withdrawnByMemberId",
        "signerMemberId",
        "signerEmail",
        "remindersStoppedAt",
        "renewalDay",
        "invoiceRenewals",
        "invoicedThrough",
        "invoiceFrom",
        // Slice 118: the project's "Show to the client" switch for its website speed
        // charts — a gate whose effect reaches the client through the rows' derived
        // visibility; the column itself is the agency's.
        "portalShowSpeed",
        "origin",
        // Slice 140: which invoice a corrected copy corrects, and whose payment it is paid with.
        "correctsInvoiceId",
        "paidWithOriginal",
        "corrects",
        "correctedBy",
        // Slice 127/127b: a task's repeat, as a relation a select would name.
        "repeatHeld",
        "repeatMember",
        // Slice 131: a moved task's old keys, as the relations a select would name.
        "aliases",
        "workItemAliases",
      ].sort(),
    );
    // THE PER-MODEL EXEMPTIONS ARE PINNED TOO, for the same reason: a
    // model quietly added to one would widen the tripwire with no test
    // failing anywhere.
    expect(PORTAL_NEVER_SELECTED_EXCEPT).toEqual({
      kind: ["Document", "Service", "Invoice"],
      description: ["Service"],
      type: ["CredentialAsk"],
      origin: ["Contract"],
    });
  });

  it("no portal projection mentions a forbidden column", () => {
    const files = walk(SRC, isProjection);
    const offences: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const col of PORTAL_FORBIDDEN_COLUMNS) {
        if (identifierRe(col).test(text)) offences.push(`${relative(SRC, file)}: ${col}`);
      }
    }
    expect(offences).toEqual([]);
  });
});

/* ────────────────────────────────────────────────────────────────────
 * THE STRUCTURAL HALF: every read is an explicit allow-list.
 * ──────────────────────────────────────────────────────────────────── */

/**
 * The schema, read as TEXT rather than through the client. Prisma 7 has
 * no runtime DMMF (`src/db/model-registry.ts` records the same problem
 * and answers it with a checked constant), and this test must run in the
 * unit suite — no `DATABASE_URL`, no generated-client import, no
 * connection. What it needs is small: which models exist, and for each
 * field whether it is a SCALAR or a RELATION, and to what.
 *
 * A field's type is a relation exactly when it names another model. That
 * is the whole rule, and it is what makes `project: true` detectable:
 * `select: { project: true }` returns every column of the project row,
 * including the ones on the never-list, while looking exactly like a
 * scalar pick.
 */
type Field = { readonly name: string; readonly relationTo: string | null };
type Model = { readonly fields: ReadonlyMap<string, Field> };

function parseSchema(text: string): ReadonlyMap<string, Model> {
  const blocks = [...text.matchAll(/^model\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)^\}/gm)];
  const names = new Set(blocks.map((b) => b[1]!));
  const models = new Map<string, Model>();
  for (const block of blocks) {
    const fields = new Map<string, Field>();
    for (const line of block[2]!.split("\n")) {
      const trimmed = line.trim();
      // Attributes (`@@index`), comments and blanks are not fields.
      if (!trimmed || trimmed.startsWith("@@") || trimmed.startsWith("//")) continue;
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (!m) continue;
      const [, name, type] = m as unknown as [string, string, string];
      fields.set(name, { name, relationTo: names.has(type) ? type : null });
    }
    models.set(block[1]!, { fields });
  }
  return models;
}

/** `workItem` → `WorkItem`. Prisma's delegate is the model name with a
 *  lower-cased first character, so this inverts exactly. */
const modelOfDelegate = (delegate: string) => delegate.charAt(0).toUpperCase() + delegate.slice(1);

/**
 * Methods nothing but Prisma has. A call to one of these IS a row read,
 * whatever the receiver looks like — which is what lets an unresolvable
 * delegate below be an offence rather than a silent skip.
 */
const PRISMA_ONLY = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "createManyAndReturn",
  "updateManyAndReturn",
  "upsert",
]);

/**
 * Writes that can RETURN a row — and whose names JavaScript also uses.
 * `Object.create(null)` is in AGENTS.md's own ProseMirror trap,
 * `map.delete(tx)` and `hash.update(buf)` are ordinary code, and this
 * walk now covers files that are not projections at all
 * (`src/auth/portal.ts` is a Better Auth config). So these count only
 * when the receiver resolves to a real Prisma model — otherwise an
 * unrelated edit would fail this test with a message about allow-lists.
 */
const AMBIGUOUS_WRITES = new Set(["create", "update", "delete"]);

/**
 * Reads that return VALUES without a `select` to allow-list — `groupBy`
 * hands back the `by:` columns themselves. Banned outright rather than
 * modelled: no portal projection needs one today, and the day one does,
 * the exemption should be a visible change to this file that a reviewer
 * meets, not a shape that was always quietly permitted. (`count` is
 * fine: it returns a number.)
 */
const NOT_ALLOW_LISTABLE = new Set(["groupBy", "aggregate"]);

const RAW = new Set(["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"]);

/**
 * KEYS NO PORTAL SELECT MAY NAME, whatever model they sit on — the
 * second tier the security review asked for, and the one that closes
 * the gap between "the select is EXPLICIT" and "the select is SAFE".
 * The AST half proved only the former: `select: { rank: true,
 * triageStatus: true }` is explicit, is a real field, names nothing on
 * the text grep's list, and publishes the agency's internal ordering.
 *
 * It is a SEPARATE list from `PORTAL_FORBIDDEN_COLUMNS` on purpose, and
 * the difference is what each can afford to contain. That one greps the
 * file's TEXT, so it can never hold a common word — `type`, `kind` and
 * `rank` would fire on `type PortalTask = {`, on `readonly kind` and on
 * the paragraph in `portal.ts` that explains why the ordering is NOT by
 * rank. This one fires only on an actual select KEY, so it can hold all
 * three. A name belongs on both lists only when merely mentioning it is
 * already suspicious.
 */
const PORTAL_NEVER_SELECTED: ReadonlySet<string> = new Set([
  // Ordering IS importance (plan §3.1, UI.md rule 5), and importance is
  // on §11's never-shown list.
  "rank",
  "priority",
  // The agency's vocabulary for its own process.
  "type",
  "kind",
  "stateId",
  "triageStatus",
  "snoozedUntil",
  "duplicateOfId",
  // Effort and internal scheduling.
  "estimateMinutes",
  "remainingMinutes",
  "startedAt",
  // Bodies: a 512 KB document and its extracted text, neither of which
  // a list projection has any business carrying.
  "description",
  "descriptionText",
  // Who, internally.
  "assigneeMemberId",
  "createdByMemberId",
  "leadMemberId",
  "actorMemberId",
  "authorMemberId",
  "invitedById",
  // Import provenance and internal notes.
  "sourceSystem",
  "sourceId",
  "importJobId",
  "internalNotes",
  "repoUrl",
  "hostingNotes",
  // Phase 3, progress updates: the post's staff-only columns and its
  // class-A twin (see PORTAL_FORBIDDEN_COLUMNS for why each).
  "changesSinceLast",
  "publishedByMemberId",
  "internalSnapshot",
  "bodyText",
  // Phase 3, the portal files slice: the file layer's member column.
  "uploadedByMemberId",
  // Phase 5 slice 102 (C70): the project's update schedule — when the
  // agency means to write, and since when. The team's rhythm, never the
  // client's: no portal surface shows a due date or "late".
  "updateCadence",
  "updateWeekday",
  "updateScheduleSince",
  // Phase 5 slice 105 (C73 (c)): the progress-update LAYOUT a project picked —
  // how the agency lays its posts out. The client reads the posts, never the
  // choice.
  "updateTemplateId",
  "updateTemplate",
  // Phase 4 slice 110 (C75 (b)): how a project's hours are rounded on its
  // invoices — the agency's pricing rule, never a portal surface (the client
  // reads the invoice, never the rule behind its quantities).
  "invoiceRoundingStep",
  "invoiceRoundingMode",
  "invoiceRoundingMinimum",
  // Phase 4 slice 111 (C82 (d), (f)): the rate the agency's BOOKKEEPING FILE
  // converts an invoice at — a public ECB figure, but the agency's books, and
  // `invoice` is class B (a main contact's RLS reads the whole sent row).
  "bookRateToSek",
  "bookRateDate",
  // Phase 4 slice 112b2 (C85 (e)): a contract's and its signatures' member
  // columns and a signature's email — the portal names the agency's sender
  // by name only. Here as well as on the text list, so the census writer and
  // every surface the text tier does not read meet them as select keys.
  "sentByMemberId",
  "withdrawnByMemberId",
  "signerMemberId",
  "signerEmail",
  // Phase 4 slice 112c3 (C87 (a)): the reminders switch's stamp (above).
  "remindersStoppedAt",
  // Phase 4 slice 113 (C88): an agreement's anchor day (above).
  "renewalDay",
  // Slice 113b (C88): the agreement's switch and what was drafted to (above),
  // and who made an invoice — a person or the renewal job — which no client
  // reads (`invoice` is class B). `origin` is NOT on the text list: the
  // portal's contract projection selects `Contract.origin` (the exemption
  // below), so the bare word appears in portal source by right.
  "invoiceRenewals",
  "invoicedThrough",
  "invoiceFrom",
  // Slice 118: the project's "Show to the client" switch for its website speed
  // charts — a gate whose effect reaches the client through the rows' derived
  // visibility; the column itself is the agency's.
  "portalShowSpeed",
  "origin",
  // Slice 140 (C116): which invoice an invoice corrects, and that it is paid
  // with that one's payment — how the agency keeps its books. The client sees
  // both invoices, and what each says of itself. The relations a select would
  // name too: a broker under the system principal passes `portal_gate`, and an
  // original may never have been sent (the security review's 3).
  "correctsInvoiceId",
  "paidWithOriginal",
  "corrects",
  "correctedBy",
  // Slice 127/127b: a task's repeat, as the relation a select would name on
  // ANY structural-tier surface (a broker under the system principal, where
  // `portal_deny` does not apply) — the review's L1.
  "repeatHeld",
  "repeatMember",
  // Slice 131: a moved task's old keys, on the same tier (the security
  // review's NIT).
  "aliases",
  "workItemAliases",
]);

/**
 * KEYS ON THE LIST ABOVE THAT ONE NAMED MODEL MAY SELECT ANYWAY — a
 * closed map a reviewer meets, added by the portal files-and-services
 * slice (2026-09-27), because the list is keyed on a NAME and two of
 * its names mean different things on different tables:
 *
 *  - `kind` on `WorkItem` is TASK / BUG / REQUEST, the agency's
 *    vocabulary for its own process, and stays banned. On `Document` it
 *    is GENERAL / DELIVERABLE / REPORT / EXPORT, which DATA_MODEL §6.8
 *    says exists precisely "to drive the portal Files & deliverables
 *    grouping" and the Client Timeline's document branch; on `Service`
 *    it is ONE_TIME / RECURRING — what the client buys, printed on
 *    their invoice.
 *  - `description` on `WorkItem` is the 512 KB ProseMirror body; on
 *    `Service` it is the one-line text DATA_MODEL §6.6 marks
 *    "client-visible".
 *  - `type` (slice 98) on `CredentialAsk` is the kind of login the agency
 *    asked the client for (a website login, an API key…) — the agency
 *    wrote it FOR that client, who sends one of that kind (C66). On every
 *    other model it stays banned.
 *  - `kind` (slice 109) on `Invoice` is INVOICE / CREDIT_NOTE — the
 *    document's own title, printed on it ("Kreditfaktura"); the portal
 *    must tell the two apart to sign a credit note's amount (C77 (a)).
 *
 * The exemption is by MODEL, resolved through the schema like every
 * other key here, so `kind` selected through a relation to `WorkItem`
 * from a document projection is still an offence. Pinned below.
 */
const PORTAL_NEVER_SELECTED_EXCEPT: Readonly<Record<string, readonly string[]>> = {
  kind: ["Document", "Service", "Invoice"],
  description: ["Service"],
  type: ["CredentialAsk"],
  // Slice 113b: a contract's origin (WRITTEN / UPLOADED) is the portal's to
  // show (slice 112c); an invoice's (MEMBER / RENEWAL) never is.
  origin: ["Contract"],
};

const neverSelected = (key: string, model: string | null): boolean =>
  PORTAL_NEVER_SELECTED.has(key) && !(model !== null && PORTAL_NEVER_SELECTED_EXCEPT[key]?.includes(model));

const propName = (p: ts.ObjectLiteralElementLike): string | null => {
  const n = p.name;
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isStringLiteral(n)) return n.text;
  return null;
};

const findProp = (obj: ts.ObjectLiteralExpression, key: string): ts.PropertyAssignment | null => {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propName(p) === key) return p;
  }
  return null;
};

/**
 * One file's offences. Every message names the file, the line and what
 * is wrong, because a structural failure that only says "not allow-listed"
 * sends the reader back to the AST.
 */
function auditSource(text: string, label: string, models: ReadonlyMap<string, Model>): string[] {
  const source = ts.createSourceFile(`${label}.ts`, text, ts.ScriptTarget.ES2022, true);
  const out: string[] = [];
  const at = (node: ts.Node) =>
    `${label}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;

  /** Walk one `select` literal against the model it selects from. */
  const checkSelect = (obj: ts.ObjectLiteralExpression, model: string | null): void => {
    const def = model ? models.get(model) : undefined;
    if (model && !def) {
      out.push(`${at(obj)}: select against unknown model ${model}`);
      return;
    }
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) {
        // A spread, a shorthand or a method is exactly how a shared
        // `as const` select gets in, which is the shape AGENTS.md's
        // Prisma trap already forbids for a different reason.
        out.push(`${at(p)}: a select must be an inline literal of explicit keys`);
        continue;
      }
      const key = propName(p);
      if (!key) {
        out.push(`${at(p)}: computed key in a select`);
        continue;
      }
      // SAFE, not merely EXPLICIT (security review, 2026-09-21) — with
      // the per-model exemptions above, which need the model resolved.
      if (neverSelected(key, model)) {
        out.push(`${at(p)}: "${key}" is never selected on the portal plane`);
        continue;
      }
      const value = p.initializer;
      // `_count` is a Prisma pseudo-field that returns a NUMBER, not
      // columns, so it is allowed with a nested literal and not walked
      // as a relation. Named here so the next author meets the rule
      // rather than the AST (code review L6).
      if (key === "_count") {
        if (!ts.isObjectLiteralExpression(value)) {
          out.push(`${at(p)}: _count must carry an inline literal`);
        }
        continue;
      }
      const field = def?.fields.get(key);
      if (def && !field) {
        out.push(`${at(p)}: "${key}" is not a field of ${model}`);
        continue;
      }
      if (field?.relationTo) {
        // THE ONE THIS CHECK EXISTS FOR: `project: true` reads every
        // column of the related row. A relation must carry its own
        // allow-list.
        if (!ts.isObjectLiteralExpression(value)) {
          out.push(`${at(p)}: relation "${key}" must carry its own select, not ${value.getText(source)}`);
          continue;
        }
        const nested = findProp(value, "select");
        if (!nested || !ts.isObjectLiteralExpression(nested.initializer)) {
          out.push(`${at(p)}: relation "${key}" must carry its own inline select`);
          continue;
        }
        for (const sibling of value.properties) {
          const name = ts.isPropertyAssignment(sibling) ? propName(sibling) : null;
          if (name === "include" || name === "omit") {
            out.push(`${at(sibling)}: "${name}" inside a portal select`);
          }
        }
        checkSelect(nested.initializer, field.relationTo);
        continue;
      }
      if (value.kind !== ts.SyntaxKind.TrueKeyword) {
        out.push(`${at(p)}: scalar "${key}" must be selected as \`true\``);
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (RAW.has(method)) {
        out.push(`${at(node)}: ${method} — raw SQL has no allow-list a reader can check`);
      }
      const receiver = node.expression.expression;
      const delegate = ts.isPropertyAccessExpression(receiver) ? receiver.name.text : null;
      const model = delegate ? modelOfDelegate(delegate) : null;
      const isModel = model !== null && models.has(model);

      if (NOT_ALLOW_LISTABLE.has(method) && (isModel || delegate === null)) {
        out.push(`${at(node)}: ${method} returns values no select can allow-list`);
      }

      // A Prisma-only method is a row read WHATEVER the receiver looks
      // like. An AMBIGUOUS one counts only when the receiver really is a
      // model delegate, so `Object.create(null)` and `map.delete(x)` are
      // ordinary code rather than offences (code review M3).
      if (PRISMA_ONLY.has(method) || (AMBIGUOUS_WRITES.has(method) && isModel)) {
        // AN UNRESOLVABLE DELEGATE IS AN OFFENCE, not a skip. It used to
        // pass `null` to `checkSelect`, which then had no model to look
        // fields up in — so `relationTo` was undefined, every key read as
        // a scalar, and `tx["workItem"].findMany({ select: { project:
        // true } })` sailed through the one case this check exists for
        // (both reviews, 2026-09-21).
        if (!isModel) {
          out.push(
            `${at(node)}: cannot resolve a Prisma model for this ${method} — write it as tx.<model>.${method}(…) so the select can be checked`,
          );
        }
        const arg = node.arguments[0];
        if (!arg || !ts.isObjectLiteralExpression(arg)) {
          out.push(`${at(node)}: ${method} with no inline argument object`);
        } else {
          for (const key of ["include", "omit"] as const) {
            const found = findProp(arg, key);
            if (found) out.push(`${at(found)}: "${key}" is never allow-listed`);
          }
          const select = findProp(arg, "select");
          if (!select) {
            out.push(`${at(node)}: ${method} without a select — every portal read is an allow-list`);
          } else if (!ts.isObjectLiteralExpression(select.initializer)) {
            out.push(`${at(select)}: select must be an inline object literal`);
          } else {
            checkSelect(select.initializer, isModel ? model : null);
          }
        }
      }
    }
    // A tagged template is how `$queryRaw` is actually written.
    if (ts.isTaggedTemplateExpression(node) && ts.isPropertyAccessExpression(node.tag)) {
      const method = node.tag.name.text;
      if (RAW.has(method)) out.push(`${at(node)}: ${method} — raw SQL has no allow-list a reader can check`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe("every portal read is an explicit allow-list (memo §2.2)", () => {
  const models = parseSchema(readFileSync(SCHEMA, "utf8"));

  it("the schema parse found the models this check reasons about", () => {
    // A silently empty parse would make every assertion below vacuous —
    // the failure mode a structural test is most likely to die of.
    expect(models.size).toBeGreaterThan(40);
    expect(models.get("WorkItem")?.fields.get("title")?.relationTo).toBeNull();
    expect(models.get("WorkItem")?.fields.get("project")?.relationTo).toBe("Project");
    expect(models.get("Contact")?.fields.get("invitedById")?.relationTo).toBeNull();
  });

  it("no portal module reads a row without one", () => {
    const offences = walk(SRC, isPortalSurface).flatMap((file) =>
      auditSource(readFileSync(file, "utf8"), relative(SRC, file), models),
    );
    expect(offences).toEqual([]);
  });

  /**
   * THE CONTROL. A passing structural test is not evidence until it has
   * been made to fail, and these are the ways a projection actually goes
   * wrong. The `project: true` one is the reason the schema is parsed at
   * all: it looks exactly like a scalar pick and returns every column of
   * the related row, never naming a forbidden one.
   */
  it.each([
    ["no select at all", "tx.workItem.findMany({ where: { id } });"],
    ["an include", "tx.workItem.findMany({ include: { project: true }, select: { id: true } });"],
    ["an omit", "tx.workItem.findFirst({ omit: { description: true }, select: { id: true } });"],
    ["a relation picked whole", "tx.workItem.findMany({ select: { id: true, project: true } });"],
    [
      "a relation with no select of its own",
      "tx.workItem.findMany({ select: { project: { where: { id } } } });",
    ],
    ["a nested relation picked whole", "tx.workItem.findMany({ select: { project: { select: { client: true } } } });"],
    ["a field that is not on the model", "tx.workItem.findMany({ select: { secretSauce: true } });"],
    ["a select that is not a literal", "tx.workItem.findMany({ select: SHARED_SELECT });"],
    ["a spread select", "tx.workItem.findMany({ select: { ...BASE, id: true } });"],
    ["a select-less update", "tx.workItem.update({ where: { id }, data: { title } });"],
    ["raw SQL", "tx.$queryRaw`SELECT * FROM work_item`;"],
    // ── added 2026-09-21, one per review finding. Each of these passed
    // the first cut of this check, and the first four are the ones that
    // would have leaked.
    [
      "an element-access delegate hiding a whole relation",
      'tx["workItem"].findMany({ select: { id: true, project: true } });',
    ],
    [
      "a delegate lifted into a local, hiding a whole relation",
      "wi.findMany({ select: { id: true, project: true } });",
    ],
    ["an internal scalar that is explicit but not safe", "tx.workItem.findMany({ select: { rank: true } });"],
    [
      "the agency's own process vocabulary",
      "tx.workItem.findMany({ select: { triageStatus: true, snoozedUntil: true } });",
    ],
    ["the 512 KB body", "tx.workItem.findMany({ select: { description: true } });"],
    ["groupBy, which no select can allow-list", 'tx.workItem.groupBy({ by: ["rank"] });'],
    ["aggregate", "tx.workItem.aggregate({ _max: { rank: true } });"],
    // ── the per-model exemptions do NOT reach the models they do not
    // name (the portal files-and-services slice, 2026-09-27).
    ["the work item's kind, which the document exemption must not cover", "tx.workItem.findMany({ select: { kind: true } });"],
    [
      "the work item's kind reached through a relation from an exempt-looking read",
      "tx.client.findMany({ select: { id: true, workItems: { select: { kind: true } } } });",
    ],
    ["a document's description, which only Service may select", "tx.document.findMany({ select: { description: true } });"],
    ["the file layer's member column", "tx.fileVersion.findMany({ select: { uploadedByMemberId: true } });"],
  ])("fails on %s", (_name, body) => {
    expect(auditSource(body, "probe", models)).not.toEqual([]);
  });

  it.each([
    ["a document's kind — the portal grouping DATA_MODEL §6.8 built it for", "tx.document.findMany({ select: { id: true, kind: true } });"],
    ["a service's kind and description — what the client buys", "tx.service.findMany({ select: { kind: true, description: true } });"],
  ])("passes %s", (_name, body) => {
    expect(auditSource(body, "probe", models)).toEqual([]);
  });

  /**
   * THE OTHER HALF OF THE CONTROL: ordinary JavaScript in a scanned file
   * must NOT fail. This walk now covers `src/auth/portal.ts` (a Better
   * Auth config, not a projection) and every file that mentions
   * `withPortalRead`, so a check that flagged `Object.create(null)` —
   * which is AGENTS.md's own ProseMirror trap — would break unrelated
   * work with a message about allow-lists.
   */
  it.each([
    ["Object.create", "const attrs = Object.create(null);"],
    ["a Map delete", "CONTACT_TRANSACTIONS.delete(tx);"],
    ["a Headers delete", "headers.delete('cookie');"],
    ["a hash update", "createHash('sha256').update(buf);"],
    ["a non-Prisma create", "const ctx = builder.create({ verbose: true });"],
  ])("passes %s, which is not a Prisma call at all", (_name, body) => {
    expect(auditSource(body, "probe", models)).toEqual([]);
  });

  it("passes the shape a projection is supposed to have", () => {
    expect(
      auditSource(
        "tx.workItem.findMany({ where: { id }, select: { id: true, title: true, project: { select: { name: true } } } });",
        "probe",
        models,
      ),
    ).toEqual([]);
  });

  it("scans more than the two conventional filenames", () => {
    // The widening is itself asserted: a walk that quietly went back to
    // matching `portal.ts` alone would make every case above vacuous for
    // the surfaces that matter most.
    const scanned = walk(SRC, isPortalSurface).map((f) => relative(SRC, f).replaceAll("\\", "/"));
    expect(scanned).toContain("modules/work/portal.ts");
    expect(scanned).toContain("app/(portal)/portal/page.tsx");
    expect(scanned).toContain("portal/authorize.ts");
    // The named surface: a member-plane file that is neither conventionally
    // named nor under (portal) nor a mentioner of `withPortalRead`.
    expect(scanned).toContain("projects/portal-preview.ts");
    // View-as-Contact: a member-plane ROUTE GROUP that renders portal
    // output. Structural tier only — see `VIEW_AS_ROUTES`.
    expect(scanned).toContain("app/(tenant)/view-as/page.tsx");
    // …and the service behind it, which reads the contact row.
    expect(scanned).toContain("clients/view-as.ts");
    // The file that answers that request, and authors the one
    // member-written string a contact reads (slice 6b).
    expect(scanned).toContain("modules/work/triage.ts");
    // The file that performs the contact-caused INSERT. Structural tier
    // only, like view-as, and for the same reason — see
    // `STRUCTURAL_ONLY_SURFACES`. Without this line the widening could
    // be undone and every case above would go on passing.
    expect(scanned).toContain("modules/work/requests.ts");
    // …and the brokered writer itself, which is in BOTH tiers.
    expect(scanned).toContain("modules/work/portal-writes.ts");
    // The portal files-and-services slice (2026-09-27): three more
    // projections by the conventional name, the file layer's broker —
    // the one file in the product that reads class-A rows on the
    // portal's behalf — and the two new portal routes.
    expect(scanned).toContain("documents/portal.ts");
    expect(scanned).toContain("documents/portal-writes.ts");
    expect(scanned).toContain("services/portal.ts");
    expect(scanned).toContain("clients/portal.ts");
    expect(scanned).toContain("app/(portal)/portal/files/page.tsx");
    expect(scanned).toContain("app/(portal)/portal/company/page.tsx");
    expect(scanned).toContain("app/(tenant)/view-as/files/page.tsx");
    expect(scanned).toContain("app/(tenant)/view-as/company/page.tsx");
    expect(scanned).toContain("app/(portal)/portal/guide/guide-view.tsx");
    expect(scanned).toContain("app/(tenant)/view-as/guide/page.tsx");
    // Phase 3 slice 75: the contact's comment writer and the task page on
    // both planes.
    expect(scanned).toContain("modules/work/portal-comment.ts");
    expect(scanned).toContain("app/(portal)/portal/tasks/[id]/page.tsx");
    expect(scanned).toContain("app/(tenant)/view-as/tasks/[id]/page.tsx");
    // …and never a test, which is where the hazards are named on purpose.
    expect(scanned.filter((f) => f.includes(".dbtest.") || f.includes(".test."))).toEqual([]);
  });
});
