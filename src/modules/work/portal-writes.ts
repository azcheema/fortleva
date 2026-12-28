import { record } from "@/audit/record";
import { deny } from "@/authz/errors";
import { withTenant } from "@/db";
import { isUuid } from "@/db/context";
import {
  assertUploadsArrived,
  filesFacts,
  fileUploads,
  parseFileIds,
  readUploads,
} from "@/documents/contact-files";
import { fail, isDeadlock, isLockTimeout } from "@/lib/domain-error";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";
import { allow } from "@/ratelimit";
import { retryOnContention } from "@/lib/retry";
import { authorizePortal, withPortalRead, type PortalPrincipal } from "@/portal";
import { enterPortalGateShared } from "@/projects/portal-gate";

import { writeContactActivity } from "./activity";
import { tellOfPortalFiles } from "./files-announce";
import { portalShownTaskTerms } from "./portal";
import { createPortalComment, parsePortalComment } from "./portal-comment";
import { lockItemRow } from "./rank-lock";
import { REQUEST_BODY_MAX, REQUEST_TITLE_MAX } from "./request-limits";
import { assertRequestBudget, createRequest, findSentRequest } from "./requests";

/**
 * THE WORK MODULE'S BROKERED WRITES — the other half of the portal
 * plane, and the half that runs as `system`.
 *
 * `portal.ts` next door is reads: every one of them under the CONTACT
 * principal, so a projection bug is still caught by `portal_gate`. This
 * file is the opposite arrangement and needs its own justification,
 * which AUTHZ.md §8 gives: a contact may INSERT exactly one kind of row
 * directly (a comment, pinned by a WITH CHECK that spells the whole
 * predicate out), and **everything else a contact can cause is
 * brokered** — authorized first under their own principal, then written
 * under a system one that forces every column the submitter does not
 * get to choose.
 *
 * IT IS A SEPARATE FILE SO THAT "THIS CODE RUNS AS SYSTEM" IS A
 * PROPERTY OF THE FILENAME (founder decision, 2026-09-20). A system
 * transaction satisfies every `portal_gate`, so the database is not
 * helping here: the guarantees in this file are the ones its own code
 * makes. Keeping that in a file nobody opens by accident is the point.
 *
 * THE SHAPE EVERY FUNCTION HERE TAKES, and it is not negotiable:
 *
 *   1. `withPortalRead` + `authorizePortal(capability, ref)` — the
 *      contact's OWN transaction decides whether this may happen at
 *      all. `authorizePortal` refuses a system handle outright (step 0),
 *      so this cannot be folded into step 2 even by accident.
 *   2. `withTenant(tenantId, {type:'system'})` — the write, with every
 *      identifying column derived from rows rather than from arguments.
 *   3. An audit row **in the same transaction**, naming the CONTACT as
 *      actor (`brokeredForContactId`), plus `notify.emit()` so somebody
 *      at the agency finds out.
 *
 * WHAT IS DELIBERATELY NOT HERE. No row-shaping and no SQL: the INSERT
 * lives in `requests.ts` and the reason is written at the top of that
 * file — the portal tripwire greps this file's TEXT for internal column
 * names, and a create that lands a row in a workflow state has to name
 * one. Keeping the forbidden list absolute is worth more than the
 * inlining. What stays here is the part that has to be read as a unit:
 * who is allowed, under which principal, with which trail.
 *
 * THE TWO TRANSACTIONS ARE NOT ONE INSTANT, which is the honest weakness
 * of every brokered write and is handled rather than hidden. Between the
 * authorization and the write, an agency could switch the project's
 * portal off or archive it. `createRequest` therefore re-reads the
 * project under the system principal and refuses both — its own header
 * says why, and a dbtest drives the case by calling it directly, since
 * the broker cannot produce it. What none of that can do is make the
 * pair atomic: that would need the write to run under the contact's own
 * principal, which is the arrangement the census exists to forbid. The
 * window is one transaction wide and nothing leaks inside it — and,
 * since slice 74, a portal switch cannot move INSIDE the write either:
 * the request broker takes the project's gate shared before its re-read
 * (`enterPortalGateShared`), and every by-id re-read below restates the
 * switch from the project itself rather than trusting the row's copy.
 */

/**
 * HOW LONG A CONTACT'S WRITE MAY WAIT ON A LOCK before it gives up and
 * is retried. Deliberately short: the locks these want are held only
 * for the length of a write, so a wait this long means a member is
 * running something big on the same project — and a client pressing a
 * button should be told to try again rather than parked. `withTenant`
 * scales it by the same LINK FACTOR as every other budget.
 *
 * ONE CONSTANT FOR THE PLANE rather than one per verb: the argument
 * above is about who is waiting, not about what they asked for.
 */
const PORTAL_LOCK_WAIT_MS = 3000;

/** The request broker's transaction budget: its three lock waits at once, plus headroom for the work. */
const REQUEST_TX_MS = 3 * PORTAL_LOCK_WAIT_MS + 5_000;

/** What a contact may type into the request form, and nothing else. */
export type PortalRequestInput = {
  readonly projectId: string;
  readonly title: string;
  readonly body: string | null;
  /** The files that go with it: ids of the person's own uploads (`startPortalUpload`). */
  readonly fileIds?: unknown;
};

/** The human key of the row that was created — `<Project.key>-<number>`. */
export type PortalRequestCreated = {
  readonly id: string;
  readonly projectKey: string;
  readonly number: number;
};

/**
 * SUBMIT A REQUEST (`portal.request.create`).
 *
 * THE RESOURCE REF IS THE PROJECT, and passing it is what makes steps 3
 * and 4 of the pipeline run: the project must be reachable under
 * `portal_gate`, which is the contact's own client AND `portal_enabled`.
 * A request into another client's project, or into a project whose
 * portal is off, is therefore refused by the DATABASE before any of this
 * function's own opinions apply — the same property `listPortalTasks`
 * relies on for a narrowed read.
 *
 * THE INPUT IS PARSED BEFORE ANYTHING IS AUTHORIZED, which is the one
 * place this file deviates from "authorize first". A blank title is not
 * a fact about the agency — it is a fact about what the reader typed —
 * so it may be reported plainly, and doing it here means an empty form
 * never opens a transaction at all. Everything that could disclose
 * something about the agency happens after the gate.
 *
 * FILES GO WITH IT OR IT DOES NOT GO (slice 153, C119 (b)). They are on the task
 * the request becomes, made in the same transaction: "here are our new pictures"
 * never reaches the agency without the pictures. Whether every byte has come is
 * asked before anything is written.
 *
 * PRESSED AGAIN after an answer that was lost, it answers with the request that was
 * made (`findSentRequest`): known by its files, or, sent without any, by its words
 * for as long as the press is fresh. Files that still wait beside sent ones were
 * added in between: they are hung on that request, and the agency is told of them.
 * Files that went with OTHER words are refused, and go with the new ones at the
 * next press.
 */
export async function createPortalRequest(
  principal: PortalPrincipal,
  input: PortalRequestInput,
): Promise<PortalRequestCreated> {
  const title = input.title.trim();
  const body = input.body?.trim() ?? "";
  if (title.length === 0) fail("INVALID_INPUT", "title");
  if (title.length > REQUEST_TITLE_MAX) fail("INVALID_INPUT", "title too long");
  if (body.length > REQUEST_BODY_MAX) fail("INVALID_INPUT", "body too long");
  // **AN EMPTY PROJECT ID IS REFUSED HERE AND NOT PASSED ON.** Prisma
  // drops an `undefined` `where` filter silently, and the write below
  // runs under a principal every portal policy is satisfied by, so a
  // dropped filter would resolve an arbitrary project of the tenant —
  // possibly another client's — and file this client's words into it,
  // born CLIENT_VISIBLE. Today's only caller always passes a string, so
  // this is a belt; a security review asked for it because this function
  // is on the public barrel and the next caller need not be a `FormData`
  // action. `authorizePortal` and `createRequest` each carry their own.
  if (!input.projectId) fail("INVALID_INPUT", "project");
  const fileIds = parseFileIds(input.fileIds ?? []);

  // THE CHEAP FILTER, IN FRONT OF THE FAIL-CLOSED ONE. This is the
  // Upstash limiter, and it is a NO-OP today: Upstash is unprovisioned,
  // so `allow` returns true through the no-op limiter (PLAN §0). It is
  // here because the authoritative budget is a Postgres count that costs
  // a transaction and an advisory lock to evaluate — so without a
  // front filter, a contact who has spent their five could go on paying
  // that price at line rate. Fail-open IN FRONT OF fail-closed is the
  // right layering and the opposite of the arrangement `requests.ts`
  // rejects; the budget below, not this, is what actually holds.
  if (!(await allow("portal.request_create", principal.contactId))) {
    fail("REQUEST_RATE_LIMITED", "front filter");
  }

  await withPortalRead(principal, async (tx) => {
    const project = { kind: "project", projectId: input.projectId } as const;
    await authorizePortal(tx, principal, "portal.request.create", project);
    if (fileIds.length > 0) await authorizePortal(tx, principal, "portal.document.upload", project);
  });
  const { waiting: files, sentTo } =
    fileIds.length === 0
      ? { waiting: [], sentTo: [] }
      : await withTenant(principal.tenantId, { type: "system" }, (tx) => readUploads(tx, principal, fileIds));
  const [went = null, ...elsewhere] = new Set(sentTo.map((at) => at.workItemId));
  if (sentTo.length > 0 && (went === null || elsewhere.length > 0)) fail("FILES_GONE", "sent elsewhere");
  await assertUploadsArrived(files);
  const asked = {
    projectId: input.projectId,
    title,
    body: body.length > 0 ? body : null,
    reportedByContactId: principal.contactId,
  };

  // **THE LOCK WAITS ARE BOUNDED, which `createItem` does not do and
  // this path cannot afford not to.** Three advisory locks are taken
  // inside: the project's portal gate, shared (slice 74 — a portal
  // switch in flight is waited out), then this contact's budget key,
  // then the project's rank queue — and the gate is one a switch holds,
  // the queue one a member's bulk edit or rebalance can be
  // holding. This repo measured that Prisma's transaction budget does
  // NOT end a statement the database has parked on a lock (a blocked
  // fan-out under a 3 s budget was still waiting past 30 s,
  // `portal-contention.dbtest.ts`), so without `lockTimeoutMs` a
  // submission could park indefinitely while holding this contact's own
  // budget lock, with every later submission queued behind it. The
  // shape is `setPortalEnabled`'s, for the same reason and with the same
  // parts: a bounded wait, a bounded retry, and a visible refusal when
  // the attempts are spent — which the contact sees as the plane's one
  // generic message, because `REQUEST_BUSY` is not on the disclosure
  // list.
  try {
    return await retryOnContention(() =>
      withTenant(principal.tenantId, { type: "system" }, async (tx) => {
        // THE PROJECT'S PORTAL GATE, SHARED, BEFORE ANYTHING ELSE (slice
        // 74, C40). Every other writer's stamp only TRIES the gate and
        // writes `false` while a switch is in flight — right for a
        // member's task, wrong for a client's own request, which would
        // then be born invisible to the person who sent it
        // (`requests.ts` refuses that outcome). So this one WAITS the
        // switch out: `createRequest`'s "is the portal on" re-read then
        // sees a value no switch can change before this commits, and
        // the stamp's try is a re-acquire. FIRST, before any write, row
        // lock or other advisory lock, which is what makes the wait
        // cycle-free. The SQL refuses a transaction that has already
        // written or row-locked (it has an id); it cannot see an advisory
        // lock, so keeping this ahead of the budget key and the rank queue
        // is this code's job. Bounded by the lock wait below.
        await enterPortalGateShared(tx, input.projectId);

        // The same press again, whose answer was lost? Before the budget, which
        // a press that makes nothing does not spend. New files alone say nothing
        // about it: they are another request, even in the same words.
        const again =
          went !== null
            ? await findSentRequest(tx, principal.tenantId, asked, { taskId: went, more: files.length > 0 })
            : fileIds.length === 0
              ? await findSentRequest(tx, principal.tenantId, asked, "words")
              : null;
        if (went !== null && again === null) return fail("FILES_GONE", "went with other words, or out of their sight");

        // The rate limit, before anything is written: a refusal must
        // not consume a counter value or a rank (`requests.ts` explains
        // why it is a Postgres count and not the fail-open limiter).
        if (!again) await assertRequestBudget(tx, principal.tenantId, principal.contactId);
        const created = again ?? (await createRequest(tx, principal.tenantId, asked));

        if (!again) {
          await record(tx, {
            action: "portal.request_created",
            targetType: "WorkItem",
            targetId: created.id,
            // The contact, not the system transaction — see `record()`'s
            // own note on this field. Without it the one event family
            // whose actor is not an employee would have no actor at all.
            brokeredForContactId: principal.contactId,
            // Ids and a number, never the title: an audit row is read by
            // operators and retained far longer than the row it describes
            // (SECURITY.md §7 — metadata is minimized by the caller).
            metadata: {
              projectId: created.projectId,
              clientId: created.clientId,
              number: created.number,
            },
          });
        }

        const receivers = again
          ? null
          : await whoHears(tx, principal.tenantId, created, ["project:view", "work_item:view"]);
        if (files.length > 0) {
          // More files on a request the agency was told of before.
          if (again) await tellOfPortalFiles(tx, principal.tenantId, created.id);
          const documentIds = await fileUploads(tx, principal, files, {
            projectId: created.projectId,
            workItemId: created.id,
          });
          await record(tx, {
            action: "portal.files_sent",
            targetType: "WorkItem",
            targetId: created.id,
            brokeredForContactId: principal.contactId,
            metadata: {
              clientId: created.clientId,
              projectId: created.projectId,
              ...filesFacts(files, documentIds),
            },
          });
        }
        const answer = { id: created.id, projectKey: created.projectKey, number: created.number };
        if (receivers === null) return answer;
        await emit(tx, principal.tenantId, {
          kind: "work_item.request_received",
          entity: { type: "WorkItem", id: created.id },
          // NO ACTOR IS PASSED, and that is correct rather than missing:
          // no employee did this, and `emit` only knows how to name a
          // member. A CONTACT actor on a member's notification needs a
          // name resolved on the member plane, which belongs to the
          // slice that gives contacts a presence there. The consequence
          // is small and worth stating: `emit` drops the actor from the
          // receivers, so with none passed nobody is dropped — which is
          // what we want, because the person who acted is not among them.
          clientId: created.clientId,
          projectId: created.projectId,
          receivers,
          // IDS ONLY (emit's rule), and this comment used to claim the
          // wrong mechanism for it (code review): the in-app inbox
          // rebuilds its link from `entityId`/`projectId` under the
          // RECEIVER's principal and never reads `params` at all — it
          // is the EMAIL renderer that consumes them, at send time, with
          // no principal. Which is exactly why the rule matters here:
          // whatever goes in travels to an inbox outside this product.
          // `projectKey` is a tenant-chosen label rather than an id, and
          // it is the agency's own, never the client's words.
          params: { projectKey: created.projectKey, itemNumber: String(created.number) },
          dedupeKey: `request:${created.id}`,
        });

        return answer;
      },
      // THREE bounded waits now (the gate, the budget key, the rank
      // queue), so the budget is sized for all three at once plus the
      // work, as `setPortalEnabled`'s is — otherwise a triple-contended
      // attempt would end as an untranslated P2028 rather than
      // REQUEST_BUSY (slice 74's review).
      { lockTimeoutMs: PORTAL_LOCK_WAIT_MS, timeoutMs: REQUEST_TX_MS },
      ),
    );
  } catch (e) {
    // BOTH shapes, as `setPortalEnabled` learned to do: a spent lock
    // timeout and a deadlock that survives its attempts mean the same
    // thing to the caller — nothing was written, try again — and
    // letting either through raw would put a 500 on the one thing a
    // client can do. The detail is the breadcrumb for whoever reads the
    // server log; the contact is told nothing but the plane's generic
    // refusal, because `REQUEST_BUSY` is not disclosable.
    if (isLockTimeout(e)) fail("REQUEST_BUSY", "lock timeout");
    if (isDeadlock(e)) fail("REQUEST_BUSY", "deadlock");
    throw e;
  }
}

/** What became of a reply with files: the words always went when this comes back; the files as it says. */
export type PortalReplySent = { readonly itemId: string; readonly filesSent: boolean };

/**
 * REPLY WITH FILES on a shared task, or send files there without a word (slice 153;
 * founder decision C119 (b)). A conversation is the work module's, so
 * `portal.comment.create` is asked with or without words, beside
 * `portal.document.upload`.
 *
 * TWO WRITES, BECAUSE THEY ARE OF TWO KINDS. The words are the contact's own row,
 * written under their own principal (`createPortalComment`); a file is brokered,
 * and the database takes none from a contact. So everything that can be wrong with
 * the files is found first, then the words go, then the files. What is left to go
 * wrong between the two is the agency closing the task or the portal in that
 * second, or the database: then the words stand, `filesSent` is false, and the box
 * keeps the files and says so. The other order would leave files without the words
 * that explain them.
 *
 * The task is one the portal SHOWS, by the list's rule, as for a comment (C41), and
 * is held still while they are hung on it. The files are the TASK's: they stand
 * beside the conversation, for the client on the task's page and for the agency
 * under its attachments. ONE NOTICE FOR ONE SENDING: the words' own when this press
 * has told of them; else the files', which are then all there is to tell of, or all
 * that is left of it.
 *
 * PRESSED AGAIN after an answer that was lost, the words find themselves said
 * (`createPortalComment`) and the files find themselves sent (`readUploads`).
 */
export async function replyWithPortalFiles(
  principal: PortalPrincipal,
  itemId: string,
  input: { readonly text: unknown; readonly fileIds: unknown },
): Promise<PortalReplySent> {
  const fileIds = parseFileIds(input.fileIds);
  if (fileIds.length === 0) fail("INVALID_INPUT", "no files");
  const words = typeof input.text === "string" && input.text.trim() === "" ? null : input.text;
  if (words !== null) parsePortalComment(words);
  if (typeof itemId !== "string" || !isUuid(itemId)) return deny("NOT_FOUND", "task");
  if (!(await allow("portal.document_upload", principal.contactId))) fail("UPLOAD_RATE_LIMITED", "front filter");

  const shown = await withPortalRead(principal, async (tx) => {
    await authorizePortal(tx, principal, "portal.document.upload", { kind: "work_item", workItemId: itemId });
    await authorizePortal(tx, principal, "portal.comment.create");
    return tx.workItem.findFirst({
      where: {
        ...portalShownTaskTerms(principal),
        id: itemId,
        project: { archivedAt: null, portalEnabled: true },
      },
      select: { id: true, projectId: true },
    });
  });
  if (!shown) return deny("NOT_FOUND", "task not shown");
  const { waiting: files, sentTo } = await withTenant(principal.tenantId, { type: "system" }, (tx) =>
    readUploads(tx, principal, fileIds),
  );
  if (sentTo.some((at) => at.workItemId !== itemId)) fail("FILES_GONE", "sent elsewhere");
  await assertUploadsArrived(files);

  const said = words === null ? null : await createPortalComment(principal, itemId, words, sentTo.map((file) => file.at));
  if (files.length === 0) return { itemId, filesSent: true };

  try {
    await retryOnContention(() =>
      withTenant(
        principal.tenantId,
        { type: "system" },
        async (tx) => {
          // The gate before any row lock or write, as the request takes it.
          await enterPortalGateShared(tx, shown.projectId);
          await lockItemRow(tx, principal.tenantId, itemId, "SHARE");
          const item = await tx.workItem.findFirst({
            where: {
              ...portalShownTaskTerms(principal),
              id: itemId,
              // Moved meanwhile, it is behind another project's gate: refused.
              projectId: shown.projectId,
              project: { archivedAt: null, portalEnabled: true },
            },
            select: { id: true, projectId: true },
          });
          if (!item) return deny("NOT_FOUND", "task changed");
          if (!said?.told) await tellOfPortalFiles(tx, principal.tenantId, item.id);
          const documentIds = await fileUploads(tx, principal, files, {
            projectId: item.projectId,
            workItemId: item.id,
          });
          await record(tx, {
            action: "portal.files_sent",
            targetType: "WorkItem",
            targetId: item.id,
            brokeredForContactId: principal.contactId,
            metadata: {
              clientId: principal.clientId,
              projectId: item.projectId,
              ...filesFacts(files, documentIds),
            },
          });
        },
        { lockTimeoutMs: PORTAL_LOCK_WAIT_MS, timeoutMs: REQUEST_TX_MS },
      ),
    );
  } catch (e) {
    // The words are out and cannot be taken back, so this is no refusal of the reply.
    if (words !== null) {
      console.error("[portal] reply: the words were sent, the files were not", e);
      return { itemId, filesSent: false };
    }
    if (isLockTimeout(e) || isDeadlock(e)) return fail("REQUEST_BUSY", "lock waits spent");
    throw e;
  }

  return { itemId, filesSent: true };
}

/** What the tick left on the row — the canonical value the portal replaces its optimistic slice with (UI.md §7.2). */
export type PortalTaskClaim = {
  readonly id: string;
  /** When the client said their part was done; null once retracted. */
  readonly markedDoneAt: Date | null;
  /** False when the task was already in that condition: nothing written, nothing audited, nobody notified. */
  readonly changed: boolean;
};

/**
 * "I'VE DONE MY PART" (`portal.work_item.act`) — the contact's tick on a
 * task the agency assigned to them, and its retraction.
 *
 * **IT MOVES NOTHING.** That is the founder's decision of 2026-09-22
 * and it went against the recommendation, so it is stated here in the
 * only file that could break it: the state is the agency's, `DONE`
 * means work the agency has accepted, and this writes one nullable
 * timestamp. AUTHZ.md §8's row used to read "brokered state change to
 * the project's DONE-category state" and is amended — the seeded `DONE`
 * carries `requires_approval`, so the literal reading let the
 * least-trusted principal in the product enter a state an EMPLOYEE
 * cannot (`work_item:approve` is C M A). A client's tick is a CLAIM: a
 * fact about what the client says, not about the state of the work.
 *
 * **IT IS A TOGGLE, and the retraction is not a nicety.** Nothing on
 * the member plane can clear a claim except answering it (the state
 * machine clears it on reaching DONE or CANCELLED) or changing the
 * assignment, so without an untick a mis-tick would sit on the agency's
 * board as a standing falsehood that only the agency could remove — by
 * finishing work that is not finished. The person who made the claim is
 * the right person to withdraw it.
 *
 * THE REF IS THE WORK ITEM, which is this slice paying the debt
 * `PortalScopeRef` records. It is the strongest of the three kinds:
 * `work_item`'s `portal_gate` carries the row's own `visibility` as
 * well as the client and the portal switch, so a contact who cannot
 * READ this task is refused by the DATABASE before any opinion of this
 * function applies — and "assigned to THEM" is then the only thing left
 * for the write to decide.
 *
 * THE SYSTEM READ RE-DECIDES EVERYTHING ANYWAY, because the two
 * transactions are not one instant (the file header): between the
 * authorization and the write a member can unassign the contact,
 * archive the task, make it private or switch the project's portal off.
 * Every one of those is a term of the `where` below, so the window
 * closes into a refusal rather than into a stale write.
 */
export async function setPortalTaskDone(
  principal: PortalPrincipal,
  itemId: string,
  done: boolean,
): Promise<PortalTaskClaim> {
  // **AN EMPTY ITEM ID IS REFUSED HERE AND NOT PASSED ON**, the lesson
  // `createPortalRequest` above records: Prisma drops an `undefined`
  // `where` filter silently, and the write runs under a principal every
  // portal policy is satisfied by, so a dropped id would resolve an
  // arbitrary row of the tenant. `authorizePortal` carries its own.
  if (!itemId) fail("INVALID_INPUT", "task");

  // The cheap fail-open filter in front, the plane's standing shape.
  // There is no Postgres budget behind this one — a toggle creates no
  // rows and mints no counter — so this is the only limit, and what it
  // is protecting is the audit trail and the agency's inbox rather than
  // the database.
  if (!(await allow("portal.task_act", principal.contactId))) {
    fail("REQUEST_RATE_LIMITED", "front filter");
  }

  await withPortalRead(principal, (tx) =>
    authorizePortal(tx, principal, "portal.work_item.act", { kind: "work_item", workItemId: itemId }),
  );

  try {
    return await retryOnContention(() =>
      withTenant(principal.tenantId, { type: "system" }, async (tx) => {
        // LOCKED, THEN READ — the work module's rule for a writer
        // (`rows.ts`), and it earns its place here: two ticks racing
        // would otherwise both read a null claim, both stamp, and both
        // audit and notify. One row, never the rank queue, so
        // `NO KEY UPDATE` is the mode and nothing can deadlock against
        // a second row this function does not take.
        await lockItemRow(tx, principal.tenantId, itemId, "NO KEY UPDATE");
        // EVERY IDENTIFYING TERM COMES FROM THE PRINCIPAL OR THE ROW,
        // never from an argument. `assigneeContactId` is the one that
        // makes this the contact's OWN task rather than any task their
        // client can see — AUTHZ.md §8's "an item assigned to this
        // contact" as a query term. The rest re-decide, under the
        // system principal, what `portal_gate` decided under theirs.
        const item = await tx.workItem.findFirst({
          where: {
            tenantId: principal.tenantId,
            id: itemId,
            clientId: principal.clientId,
            assigneeContactId: principal.contactId,
            visibility: "CLIENT_VISIBLE",
            portalEnabled: true,
            deletedAt: null,
            archivedAt: null,
            // The switch from the PROJECT as well as from the row's copy
            // (slice 74, C40): as the system principal a relation filter
            // is not gated by RLS, so the term is written out.
            project: { archivedAt: null, portalEnabled: true },
          },
          select: {
            id: true,
            number: true,
            clientId: true,
            projectId: true,
            visibility: true,
            stateCategory: true,
            contactCompletedAt: true,
            project: { select: { key: true } },
          },
        });
        if (!item) return deny("NOT_FOUND", "task not assigned to this contact");

        // ALREADY SO: nothing written, nothing audited, nobody told —
        // and the caller is given the row's real value rather than a
        // "saved" it could only report as a lie. A double submit is the
        // ordinary way here: the tick is one click on a slow link.
        const already = item.contactCompletedAt !== null;
        if (already === done) {
          return { id: item.id, markedDoneAt: item.contactCompletedAt, changed: false };
        }

        // A CLAIM ONLY EXISTS ABOUT LIVE WORK. Ticking a task the agency
        // has already finished or dropped would stamp a column nothing
        // would ever clear — `transitionState` clears it on ARRIVING at
        // DONE or CANCELLED, and the row is already there — and would
        // tell the agency a client is waiting on work that is closed.
        // TRIAGE is refused for a different reason: a request nobody has
        // accepted yet is not something the client was asked to do.
        // Retraction is never refused on these grounds; a claim can only
        // have been made while the task was live, and letting the client
        // take back their own words is not something to gate on where
        // the agency has since moved the row.
        if (done && item.stateCategory !== "BACKLOG" && item.stateCategory !== "TODO" && item.stateCategory !== "IN_PROGRESS") {
          fail("INVALID_INPUT", "task is not live");
        }

        const markedDoneAt = done ? new Date() : null;
        const row = await tx.workItem.update({
          where: { id: item.id },
          data: { contactCompletedAt: markedDoneAt },
          // INLINE, never omitted: a select-less update returns the
          // WHOLE row, 512 KB description included. This is the RETURNING.
          select: { id: true, contactCompletedAt: true },
        });

        // THE HISTORY ROW NAMES THE CONTACT, which is what
        // `writeContactActivity` exists for — `actor_member_id` stays
        // NULL rather than borrowing a member who did nothing. It is
        // INTERNAL: `contactCompletedAt` is not on the portal-safe list,
        // and no portal history view exists to read it. Whoever ships
        // one should put this field on the list and not publish the raw
        // stamps (PLAN §0's standing constraint on portal activity).
        await writeContactActivity(tx, principal.tenantId, principal.contactId, item, {
          field: "contactCompletedAt",
          oldValue: item.contactCompletedAt?.toISOString() ?? null,
          newValue: row.contactCompletedAt?.toISOString() ?? null,
        });

        await record(tx, {
          action: done ? "portal.task_completed" : "portal.task_completion_withdrawn",
          targetType: "WorkItem",
          targetId: item.id,
          // The contact, not the system transaction — `record()`'s own
          // note on this field. Without it the one event family whose
          // actor is not an employee would have no actor at all.
          brokeredForContactId: principal.contactId,
          // Ids and a number, never the title (SECURITY.md §7).
          metadata: { projectId: item.projectId, clientId: item.clientId, number: item.number },
        });

        // ONLY THE TICK FANS OUT. A retraction is told to the agency by
        // the surface going quiet, and mailing "never mind" about a
        // notification somebody may not have read yet is noise about a
        // thing that did not happen. `dedupeKey` collapses repeats while
        // an unread row survives, so tick → untick → tick does not mail
        // twice — and DOES mail again once the first was read or snoozed,
        // which is right: the second claim is news to whoever had already
        // filed the first.
        if (done) {
          const receivers = await whoHears(tx, principal.tenantId, item, ["project:view", "work_item:view"]);
          await emit(tx, principal.tenantId, {
            kind: "work_item.completed_by_contact",
            entity: { type: "WorkItem", id: item.id },
            // NO ACTOR, and correct rather than missing: no employee did
            // this, and `emit` only knows how to name a member. It drops
            // the actor from the receivers, so passing none drops
            // nobody — which is what we want, since the person who acted
            // is not among them.
            clientId: item.clientId,
            projectId: item.projectId,
            receivers,
            // IDS ONLY (emit's rule): these travel to an inbox outside
            // this product. `projectKey` is the agency's own label,
            // never the client's words.
            params: { projectKey: item.project?.key ?? "", itemNumber: String(item.number) },
            dedupeKey: `contact-done:${item.id}`,
          });
        }

        return { id: row.id, markedDoneAt: row.contactCompletedAt, changed: true };
      },
      { lockTimeoutMs: PORTAL_LOCK_WAIT_MS },
      ),
    );
  } catch (e) {
    // The same two shapes `createPortalRequest` maps, for the same
    // reason: a spent lock timeout and a surviving deadlock both mean
    // "nothing was written, try again", and letting either through raw
    // would put a 500 on a button a client pressed.
    if (isLockTimeout(e)) fail("REQUEST_BUSY", "lock timeout");
    if (isDeadlock(e)) fail("REQUEST_BUSY", "deadlock");
    throw e;
  }
}
