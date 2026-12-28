import { withTenant } from "@/db";
import { retryOnContention } from "@/lib/retry";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";
import type { PortalPrincipal } from "@/portal";
import { lockContactBudget } from "@/portal/contact-budget-lock";

import { writeContactActivity } from "./activity";

/**
 * TELLING THE AGENCY ABOUT A CLIENT'S COMMENT — the one thing the portal
 * comment writer does that is NOT under the contact's principal (Phase 3
 * slice 75), kept in a file of its own for the reason
 * `src/portal/signoff-announce.ts` is: the portal tripwire scans every
 * file that opens a contact transaction, and this fan-out has to read
 * member-plane columns (the task's member assignee, the project's lead).
 * Nothing here is projected to a contact. It runs as `system`, after the
 * comment has committed, and writes only to the agency's side: the
 * members' inboxes and the task's history.
 *
 * TWO WRITES, BOTH THE AGENCY'S, BOTH IMPOSSIBLE UNDER THE CONTACT: a
 * contact may insert neither a `notification` (`portal_insert_deny`) nor
 * a `work_item_activity` row (`portal_no_insert`). So the census write
 * commits the comment and its audit row, and this adds —
 *
 *  · the HISTORY ROW, "commented", naming the CONTACT
 *    (`writeContactActivity`: `actor_member_id` stays NULL rather than
 *    borrowing a member who did nothing) — the row a member's own comment
 *    writes in its own transaction (`comments.ts`), so the task's
 *    Activity section reads the same whoever wrote. INTERNAL by
 *    construction: the field is not portal-safe;
 *  · the NOTIFICATION, `work_item.client_commented` (INSTANT, founder
 *    decision C43).
 *
 * The order is the safe one: the comment is durable before anyone is
 * told, and the member panel draws it from the row, so a crash between
 * the two leaves a thread that says what happened and an inbox that does
 * not; the reverse would announce words that were never saved.
 *
 * ONCE FOR ONE COMMENT, HOWEVER OFTEN IT IS ASKED (slice 153). The person
 * whose answer was lost presses Send again: the comment is found, not
 * written twice, and this is asked for once more, because the crash above
 * may be why no answer came. The history row says whether it was done, and
 * a key of the person's own is held while that is read, because the first
 * press may still be at it. The person's, never the task's: a member's bulk
 * edit can hold the task for longer than this may wait, and what is not told
 * here is told by nobody.
 */

/** No longer than this for its key, for the task while it is being moved, or for a colleague's unread line; and then again. */
const TELLING_LOCK_WAIT_MS = 3000;

/** What the announcement needs to know about what happened — ids only. */
export type PortalCommentSubject = {
  readonly itemId: string;
  readonly commentId: string;
};

/**
 * WHO IS TOLD — founder decision C43, "owner, else project", and C117: the
 * task's member assignee, when there is one who can still open it; otherwise
 * the nearest people who can (`whoHears` — the project's, else the client's,
 * else the workspace's owners), so a client's words always reach somebody. A
 * task handed to a CONTACT has no member owner and starts at the project.
 *
 * Answers whether it told them NOW: false when they had heard of it before.
 */
export async function announcePortalComment(
  principal: PortalPrincipal,
  subject: PortalCommentSubject,
): Promise<boolean> {
  return retryOnContention(() =>
    withTenant(
      principal.tenantId,
      { type: "system" },
      async (tx) => {
        await lockContactBudget(tx, "portal_comment_told", principal.contactId);
        // THIS line of it: hidden and shown again, a comment has others.
        const told = await tx.workItemActivity.count({
          where: {
            tenantId: principal.tenantId,
            workItemId: subject.itemId,
            commentId: subject.commentId,
            field: "comment",
            newValue: "created",
          },
        });
        if (told > 0) return false;
        const item = await tx.workItem.findFirst({
          where: { tenantId: principal.tenantId, id: subject.itemId, deletedAt: null },
          select: {
            id: true,
            number: true,
            clientId: true,
            projectId: true,
            visibility: true,
            assigneeMemberId: true,
            project: { select: { key: true } },
          },
        });
        // Deleted by a member in the instant after the comment committed:
        // there is nothing left to point anybody at.
        if (!item) return false;

        // SEQUENTIAL, never `Promise.all` — one transaction, one connection.
        const receivers = await whoHears(tx, principal.tenantId, item, ["project:view", "work_item:view"], [
          ["ASSIGNEE", [item.assigneeMemberId]],
        ]);

        await writeContactActivity(tx, principal.tenantId, principal.contactId, item, {
          field: "comment",
          newValue: "created",
          commentId: subject.commentId,
        });

        await emit(tx, principal.tenantId, {
          kind: "work_item.client_commented",
          entity: { type: "WorkItem", id: item.id },
          // NO ACTOR: no employee did this, and `emit` only knows how to name
          // a member (the request intake makes the same point).
          clientId: item.clientId,
          projectId: item.projectId,
          receivers,
          // IDS ONLY (emit's rule): these travel to an inbox outside the
          // product. `projectKey` is the agency's own label, never the
          // client's words — the words reach the member through the row.
          params: { projectKey: item.project.key, itemNumber: String(item.number) },
          // One unread row per task however many comments arrive before the
          // first is read, or snoozed — so one email, not twenty.
          dedupeKey: `client-comment:${item.id}`,
        });
        return true;
      },
      // All three waits at once, plus the work.
      { lockTimeoutMs: TELLING_LOCK_WAIT_MS, timeoutMs: 3 * TELLING_LOCK_WAIT_MS + 5_000 },
    ),
  );
}
