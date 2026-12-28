import { withTenant } from "@/db";
import { retryOnContention } from "@/lib/retry";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";

import type { PortalPrincipal } from "./authorize";
import type { SignoffDecision } from "./signoff-vocabulary";

/**
 * TELLING THE AGENCY ABOUT A SIGN-OFF DECISION — the one thing the two
 * decision writers do that is NOT under the contact's principal, kept
 * in a file of its own so that the portal tripwire, which scans every
 * file that opens a contact transaction, does not meet the member-plane
 * columns this fan-out has to read (a project's lead, the client's
 * assignees). Nothing here is projected to a contact: it runs as
 * `system`, after the decision has committed, and writes only to the
 * members' inboxes.
 */

/** No longer than this for somebody's hold on the line about it that nobody has read yet, and then again: the client is waiting for their answer. What is lost all the same is logged. */
const TELLING_LOCK_WAIT_MS = 3000;

/** What a decision was made ON, as the announcement needs it. */
export type SignoffSubject = {
  readonly kind: "version" | "deliverable";
  readonly id: string;
  readonly clientId: string;
  /** Null for a deliverable shared with the company itself rather than on a project. */
  readonly projectId: string | null;
  readonly projectKey: string | null;
};

/**
 * TELL THE AGENCY, AFTER THE DECISION HAS COMMITTED.
 *
 * It runs as `system` and in its OWN transaction, and both halves are
 * forced rather than chosen: a contact principal may not insert a
 * `notification` row (`portal_insert_deny`), so the fan-out cannot ride
 * inside the census write, and the census write must not run as
 * `system`, or the database would no longer be deciding it. The order
 * is the safe one — the decision is durable before anyone is told, and
 * the member surfaces draw the decision from the row, so a crash between
 * the two leaves the agency a screen that says what happened and an
 * inbox that does not; the reverse would announce a decision that was
 * never recorded.
 *
 * IDS ONLY in `params` (`emit`'s rule): the project's key, which is the
 * agency's own label; which kind of thing; which way it went. Never the
 * note — a client's words travel to the member's screen through the
 * row, not through an email.
 */
export async function announceDecision(
  principal: PortalPrincipal,
  subject: SignoffSubject,
  decision: SignoffDecision,
): Promise<void> {
  await retryOnContention(() =>
    withTenant(
      principal.tenantId,
      { type: "system" },
      async (tx) => {
        // The nearest people who can open it (C117), and never nobody: the project's,
        // else the client's — where a deliverable shared with the company itself
        // starts — else the owners.
        const receivers = await whoHears(tx, principal.tenantId, subject, [
          subject.projectId ? "project:view" : "client:view",
          ...(subject.kind === "deliverable" ? ["document:view"] : []),
        ]);
        await emit(tx, principal.tenantId, {
          kind: "approval.decided",
          entity: { type: subject.kind === "version" ? "ProjectVersion" : "Document", id: subject.id },
          // NO ACTOR: no employee did this, and `emit` only knows how to name
          // a member (the tick makes the same point).
          clientId: subject.clientId,
          ...(subject.projectId ? { projectId: subject.projectId } : {}),
          receivers,
          params: { projectKey: subject.projectKey ?? "", clientId: subject.clientId, subject: subject.kind, decision },
          // One unread row per subject however many times the same ask is
          // decided and re-asked while nobody has read or snoozed the first.
          dedupeKey: `signoff:${subject.id}`,
        });
      },
      { lockTimeoutMs: TELLING_LOCK_WAIT_MS, timeoutMs: TELLING_LOCK_WAIT_MS + 5_000 },
    ),
  );
}
