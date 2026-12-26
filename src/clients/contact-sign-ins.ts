import { assertInScope } from "@/authz/authorize";
import { withTenant } from "@/db";
import { hasAccess } from "@/entitlements/resolver";

import type { ClientCtx } from "./service";
import { signInState, signInWindowStart, type SignInState } from "./sign-in-window";

/**
 * WHEN EACH OF A CLIENT'S CONTACTS WAS LAST IN THE PORTAL — the
 * Contacts tab's "Last visit …" line under each address (PLAN
 * Phase 3's Portal-tab line, slice 77) — and, for one who has been asked in,
 * whether their invitation still works (slice 144).
 *
 * **WHO MAY READ IT IS A FOUNDER DECISION** (OPEN_QUESTIONS C46,
 * 2026-09-29): the people who can invite, pause and remove this client's
 * portal access — `client:manage_contacts` on all four gates, the same
 * `requireAccess` the verbs in `contact-access.ts` pass — and nobody
 * else. It is a fact about a client's employee that serves those verbs
 * (chase an invite, pause someone who never comes), so an employee who
 * only works on the client's projects sees the contact list without it.
 * The page also skips this read on `getClient`'s `caps.manageContacts`
 * (the same four gates, since 2026-09-29); the read checks for itself
 * all the same, because a service never trusts a page's flag.
 *
 * **TWO SOURCES, AND THE LATER ONE ANSWERS.** Every successful portal
 * sign-in writes `auth.login_succeeded` with `actorType = CONTACT` and
 * `actorId = <contactId>` (`src/auth/portal-audit.ts`), and
 * `audit_event`'s `(actor_type, actor_id, created_at DESC)` index answers
 * "newest per contact" directly. A member's View-as never passes the
 * portal's Better Auth instance, so it writes no such row and cannot fake
 * a sign-in; a failed sign-in is `auth.login_failed` with a SYSTEM actor
 * and is not counted either.
 *
 * But a sign-in lasts for as long as its person comes by (slice 143,
 * `src/auth/lasting-cookie.ts`), so somebody who is there every day may
 * have signed in once, last spring. Their session's own row says when they
 * were there: the library moves it on as they come, at most every twelve
 * hours. That row forgets — a sign-out, a new password and a pause delete
 * it — and then the sign-in is what is left, and is what the line says.
 * So it can name too early a day, never too late a one.
 *
 * **THE ANSWER COVERS A WINDOW** — twelve months, SECURITY.md §7's
 * retention for auth events — for the reason `sign-in-window.ts` gives.
 */

/**
 * contactId → what the Contacts tab says about their sign-ins, for every
 * contact of the client. `null` when the actor may not see sign-ins
 * (C46) — the page then draws no line at all, rather than an empty one.
 *
 * It returns the STATE, not the inputs: `activatedAt` (when they first
 * accepted) is itself a portal-usage fact, so it is read here, behind the
 * gate, and never added to the `ContactRow` every `client:view` holder
 * receives.
 */
export async function readContactSignIns(
  ctx: ClientCtx,
  clientId: string,
  now: Date = new Date(),
): Promise<ReadonlyMap<string, SignInState> | null> {
  return withTenant(ctx.tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    if (!(await hasAccess(tx, ctx.tenantId, ctx.actor, "client:manage_contacts"))) return null;
    // The verbs' own scope: the client, lifted from a project assignment.
    await assertInScope(tx, ctx.actor, { clientId, lifted: true });

    const since = signInWindowStart(now);
    // In sequence, never a `Promise.all` leg on this one connection
    // (AGENTS.md): the contacts first, then one grouped read for all of them.
    const contacts = await tx.contact.findMany({
      where: { tenantId: ctx.tenantId, clientId },
      select: { id: true, email: true, createdAt: true, activatedAt: true, portalStatus: true },
    });
    if (contacts.length === 0) return new Map();

    const rows = await tx.auditEvent.groupBy({
      by: ["actorId"],
      where: {
        tenantId: ctx.tenantId,
        // `actor_type` leads the index; a MEMBER's own sign-in carries a
        // member id and could never match a contact id anyway.
        actorType: "CONTACT",
        action: "auth.login_succeeded",
        actorId: { in: contacts.map((c) => c.id) },
        createdAt: { gte: since },
      },
      _max: { createdAt: true },
    });
    const signIns = new Map(rows.map((r) => [r.actorId, r._max.createdAt ?? undefined]));

    const sessions = await tx.contactSession.groupBy({
      by: ["contactId"],
      where: { contactId: { in: contacts.map((c) => c.id) }, updatedAt: { gte: since } },
      _max: { updatedAt: true },
    });
    const visits = new Map(sessions.map((s) => [s.contactId, s._max.updatedAt ?? undefined]));

    // At most one of theirs is out (`contact_invite_one_live_idx`), and it opens
    // only for the address it was sent to, as its acceptance reads it.
    const invites = await tx.contactInvite.findMany({
      where: { tenantId: ctx.tenantId, contactId: { in: contacts.map((c) => c.id) }, status: "PENDING", expiresAt: { gt: now } },
      select: { contactId: true, email: true, expiresAt: true },
    });
    const invitedUntil = (c: { id: string; email: string }) =>
      invites.find((i) => i.contactId === c.id && (i.email === null || i.email === c.email))?.expiresAt;

    return new Map(
      contacts.map((c) => [
        c.id,
        signInState(c, { signIn: signIns.get(c.id), visit: visits.get(c.id), invitedUntil: invitedUntil(c) }, since),
      ]),
    );
  });
}
