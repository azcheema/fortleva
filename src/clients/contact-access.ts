import { randomBytes } from "node:crypto";

import { record } from "@/audit/record";
import { assertInScope } from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { withTenant, type TenantDb } from "@/db";
import { hasAccess, requireAccess } from "@/entitlements/resolver";
import { fail, isDeadlock, isUniqueViolation } from "@/lib/domain-error";
import { retryOnDeadlock } from "@/lib/retry";
import { portalInviteUrl } from "@/auth";
import { afterResponse } from "@/auth/after-response";
import { isUnanswered, type DeliveryOutcome } from "@/mailer";
import { sendToClient } from "@/mailer/client-mail";
import { assertInviteBudget, holdInvitations } from "@/members/invite-budget";
import { revokeShareLinksTo } from "@/modules/vault";
import { releaseContactAssignments } from "@/modules/work";

import { formerAddressMail, tellFormerAddress, type FormerAddressMail } from "./address-notice";
import { contactAddress } from "./contact-address";
import { INVITE_TTL_HOURS, INVITE_TTL_MS, hashToken } from "./contact-invite-secret";
import { isInvitableStatus, type ContactPortalStatusName } from "./portal-status";
import { authorizeContactRecordWrite, type ClientCtx } from "./service";

/** The member principal, as every other service in this folder writes it. */
const principalOf = (ctx: ClientCtx) => ({ type: "member", id: ctx.actor.memberId }) as const;

/**
 * THE PERSON'S ROW, HELD, as it stands once it is: whatever was read before the
 * wait may have been changed by whoever was waited for (an acceptance, a field
 * edited). EVERY WRITER HERE takes the workspace's key first (`holdInvitations`),
 * then the invitation, then the person; an acceptance, which takes no key, has
 * the same order. So no two of them can wait for each other, and none misses an
 * invitation another is just writing.
 */
async function holdContact(tx: TenantDb, ctx: ClientCtx, contactId: string) {
  await tx.$executeRaw`SELECT 1 FROM contact WHERE id = ${contactId} FOR UPDATE`;
  const held = await tx.contact.findFirst({
    where: { tenantId: ctx.tenantId, id: contactId },
    select: { clientId: true, name: true, email: true, locale: true, portalStatus: true },
  });
  return held ?? deny("NOT_FOUND");
}

/** Any invitation of theirs still out stops working. */
const withdrawInvitation = (tx: TenantDb, ctx: ClientCtx, contactId: string) =>
  tx.contactInvite.updateMany({
    where: { tenantId: ctx.tenantId, contactId, status: "PENDING" },
    data: { status: "REVOKED" },
  });

/**
 * THE CLIENT PORTAL'S INVITATION AND THE ACCESS IT GRANTS — Phase 3's
 * invite slice, and the thing every portal slice before it was dark
 * without.
 *
 * **NOTHING IN THE PRODUCT WROTE `Contact.portalStatus` UNTIL THIS
 * FILE.** Every contact on every live tenant sits at the `NO_ACCESS`
 * default, which is why no client has ever held a portal session, why
 * the request intake and the triage lane have never been reachable by a
 * real person, and why slice 6c's hand-over allowlist refused every
 * contact there is. This is the writer.
 *
 * **INVITE-ONLY IS AN INVARIANT, NOT A CONVENTION** (§3, AUTHZ §8), and
 * it is already enforced BELOW this file in two places that do not
 * depend on it being correct: the database trigger
 * `contact_account_requires_invite` refuses a credential for a contact
 * that is neither INVITED nor ACTIVE, and `portalAuth`'s `session.create`
 * hook refuses anything but the literal `ACTIVE`. This file's job is to
 * be the only path that moves a contact INTO those states — not to be
 * the thing that makes them safe.
 *
 * **RAW TOKENS NEVER TOUCH THE DATABASE**: sha256 stored, the link
 * carries the token once (`src/members/invites.ts`'s rule, followed
 * here rather than re-derived).
 *
 * **THE ACCEPTANCE HALF IS NEXT DOOR**, in `contact-invite-token.ts`,
 * and the split is the seam rule's doing rather than filing: a contact
 * presenting a token has no tenant to open `withTenant` for, so that
 * half needs the platform seam and this half must not have it. Keeping
 * them in one file would have put four tenant-plane writers inside a
 * platform-plane exemption they do not need.
 *
 * **TWO WAYS TO TAKE ACCESS AWAY** (founder decision, 2026-09-23): a
 * PAUSE that resumes in one click and keeps the person's history and
 * their work, and a REMOVAL that ends it — and since C28, ending it is not forever: a fresh invitation is the way back. They differ in exactly three
 * things and the difference is written into `setContactPortalAccess`:
 * whether the credential survives, whether the tasks come back, and
 * which audit action names it.
 */

/**
 * ISSUE (or re-issue) AN INVITATION. `client:manage_contacts` (C M A),
 * scoped to the contact's own client.
 *
 * **RE-INVITING SUPERSEDES.** Any open invitation is marked REVOKED
 * before the new one is minted, so there is exactly one live token per
 * contact and an old link — which may be sitting in a forwarded email —
 * stops working the moment a new one is sent. That is the behaviour a
 * member expects from "resend" and the safe direction if the first mail
 * went astray.
 *
 * **`seen` IS WHERE THE PERSON STOOD ON THE PAGE IT WAS PRESSED ON**, and it is
 * refused once they stand elsewhere: a colleague's "End access" must not be
 * undone by an invitation that was on its way, nor by one pressed on a page from
 * before it. A fresh one (C28) is for somebody who SEES that it was ended.
 *
 * **THE MAIL GOES OUT AFTER THE TRANSACTION COMMITS**, the shape
 * `createInvite` established: a mail sent inside a transaction that then
 * rolls back is a link to an invitation that does not exist.
 */
export async function inviteContact(
  ctx: ClientCtx,
  contactId: string,
  { seen }: { readonly seen?: ContactPortalStatusName } = {},
): Promise<{ inviteId: string; mailed: DeliveryOutcome }> {
  const mayBeInvited = (status: ContactPortalStatusName) => isInvitableStatus(status) && (seen === undefined || status === seen);
  const token = randomBytes(32).toString("base64url");
  const { inviteId, clientId, email, agency, locale, name } = await withTenant(
    ctx.tenantId,
    principalOf(ctx),
    async (tx) => {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "client:manage_contacts");
      const contact = await tx.contact.findFirst({
        where: { tenantId: ctx.tenantId, id: contactId },
        select: { clientId: true, portalStatus: true, client: { select: { archivedAt: true } } },
      });
      if (!contact) deny("NOT_FOUND");
      await assertInScope(tx, ctx.actor, { clientId: contact!.clientId, lifted: true });
      // **AN ALLOWLIST, NEVER A DENYLIST** — the house rule
      // `assignItemToContact` states in as many words, and the first cut
      // of this line broke it by refusing `ACTIVE` alone. A fresh code
      // review traced what the other admitted states do:
      //
      // · `SUSPENDED` → INVITED would undo a PAUSE through a door that
      //   records it as `contact.invited` with no `contact.access_restored`
      //   — and then `RESUME` throws, because the contact is no longer
      //   SUSPENDED. The one-click return the founder's decision is built
      //   around would be gone, and the pre-pause credential is still live
      //   (PAUSE keeps it, and `contact_account_requires_invite` is BEFORE
      //   INSERT only, so nothing revokes it).
      // · `INVITED` → INVITED is the legitimate RESEND, and is admitted.
      // · `REVOKED` → INVITED is a FRESH INVITATION, and is admitted
      //   (founder decision, 2026-09-23 — OPEN_QUESTIONS C28). It used
      //   to be refused, which made ending somebody's access an
      //   ABSORBING state: a client contact who left and came back, or
      //   one whose access was ended by mistake, had no route to portal
      //   access at all, because `deleteContact` also refuses anybody
      //   who has written in the portal. The row simply stopped offering
      //   Invite and nothing said why.
      //
      //   It is safe because REMOVE already took everything away: the
      //   credential row is deleted, the sessions are gone, any PENDING
      //   invitation was revoked and the tasks were released. So this
      //   grants nothing — it starts the ordinary invitation over, and
      //   `contact_account_requires_invite` still refuses a credential
      //   for a REVOKED row on its own account. **Their released
      //   assignments do NOT come back**: re-inviting restores access,
      //   not history.
      //
      // So: ACTIVE and SUSPENDED are the two refusals. A paused contact
      // is RESUMED (not re-invited, which would lose the one-click
      // return); an active one needs nothing.
      if (!mayBeInvited(contact!.portalStatus)) {
        fail("CONTACT_NOT_INVITABLE", `access is ${contact!.portalStatus}`);
      }
      // AN ARCHIVED CLIENT GETS NO NEW CREDENTIALS. `createContact`
      // already refuses to record a person against one, so issuing them
      // portal access must not be the easier act of the two (a fresh
      // security review's note). Existing access is untouched — that is
      // `setContactPortalAccess`'s decision to make, not a side effect
      // of archiving.
      if (contact!.client.archivedAt !== null) fail("ARCHIVED", "client is archived");

      // Takes the workspace's key with it (`holdInvitations`).
      await assertInviteBudget(tx, ctx.tenantId, ctx.actor.memberId);

      // Supersede, then mint — in that order, so a crash between them
      // leaves NO live token rather than two.
      await withdrawInvitation(tx, ctx, contactId);
      // Read again, held: they may have accepted the last one a moment ago (and
      // are in: another invitation would put them out), or been given another
      // address, which is the one this link is for.
      const person = await holdContact(tx, ctx, contactId);
      if (!mayBeInvited(person.portalStatus)) fail("CONTACT_NOT_INVITABLE", `access is ${person.portalStatus}`);
      const invite = await tx.contactInvite
        .create({
          data: {
            tenantId: ctx.tenantId,
            contactId,
            tokenHash: hashToken(token),
            // **THE ADDRESS THE LINK IS BEING SENT TO**, so acceptance
            // can refuse a token whose contact has been renamed to
            // somebody else since (SECURITY.md §3.4's "bound to the
            // invited email"). Recorded here rather than derived at
            // acceptance, because at acceptance the row's address is
            // exactly the thing that may have changed.
            email: person.email,
            invitedByMemberId: ctx.actor.memberId,
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
          },
          select: { id: true },
        })
        .catch((e: unknown) => {
          // **THE PARTIAL UNIQUE IS THE ENFORCEMENT; this is how it
          // reads.** `contact_invite_one_live_idx` forbids a second
          // PENDING row for one contact. Two overlapping presses do not
          // reach it since slice 144: they queue at the key, and the second
          // supersedes the first, whose link is then dead. It stands for a
          // writer that takes no such key.
          if (e && typeof e === "object" && "code" in e && e.code === "P2002") {
            fail("INVITE_IN_FLIGHT", "an invitation is already being sent");
          }
          throw e;
        });

      // **BOTH STAMPS, AND BOTH ARE LOAD-BEARING.** `portalStatus`
      // INVITED is what the credential trigger admits; `invitedAt` is
      // what `authorizePortal()` requires on the row, so an activation
      // path that forgets it produces a contact who can hold a session
      // and do nothing. `invitedAt` carries the CURRENT invitation's
      // date, which is what a member reading the Contacts tab means by
      // "invited".
      await tx.contact.update({
        where: { tenantId_id: { tenantId: ctx.tenantId, id: contactId } },
        data: {
          portalStatus: "INVITED",
          invitedAt: new Date(),
          invitedById: ctx.actor.memberId,
        },
      });

      await record(tx, {
        action: "contact.invited",
        targetType: "Contact",
        targetId: contactId,
        // Ids and the invitation, never the address: SECURITY.md §7's
        // minimisation, and the email is on the row an operator can read
        // through the ordinary surface anyway.
        metadata: { inviteId: invite.id, clientId: contact!.clientId },
      });

      const tenant = await tx.tenant.findFirstOrThrow({ select: { name: true, defaultLocale: true } });
      return {
        inviteId: invite.id,
        clientId: contact!.clientId,
        email: person.email,
        agency: tenant.name,
        // Theirs, else the workspace's. The page the link opens follows the browser instead.
        locale: person.locale ?? tenant.defaultLocale,
        name: person.name,
      };
    },
  );

  // **A DELIVERY FAILURE IS NOT A FAILED INVITATION, and it must not be
  // reported as one.** The transaction above has COMMITTED: the token
  // exists, the contact is INVITED, and the audit row is written. An
  // exception escaping here would leave the caller's `runForm` to rethrow
  // it untyped — `messageForError` passes anything that is neither an
  // `AuthzError` nor a `DomainError` straight through — so the member
  // would get the error boundary over a row that HAD changed, and the
  // standing rule is that an action failure must never look like a
  // revert. Worse, the honest recovery is Resend, and a member told
  // "that failed" would reasonably press Invite on a contact who is now
  // INVITED, and be refused.
  //
  // So the send is REPORTED rather than thrown, and the caller picks the
  // sentence. It is not swallowed: the reason goes to the server log and
  // `mailed: "failed"` is a fact the surface states out loud — as is
  // `"suppressed"` (slice 103, C71 (e)): an address Fortleva no longer mails
  // was sent nothing, and the row's undelivered note says why the person
  // never got it.
  //
  // Raised by this slice's review.
  let mailed: DeliveryOutcome;
  let mayHaveArrived = false;
  try {
    // NO `Reply-To`, deliberately (founder decision C68 (j)): this mail carries a
    // live invitation link (it sets the password), and a reply quoting it would put it in the agency's mailbox
    // (`MAIL_WITHOUT_REPLY_TO`'s note, src/notify/reply-address-resolve.ts).
    mailed = await sendToClient({ agency, locale, person: name }, { to: email, ...invitationWords(locale, agency, portalInviteUrl(token)) });
  } catch (error) {
    // No address, no name and no token: the invitation id is enough to
    // find the row, and this line is world-readable in a CI log.
    // The error's NAME only: a transport's message may quote the address.
    console.error(
      `[contact-invite] invitation ${inviteId} recorded but not sent: ${error instanceof Error ? error.name : typeof error}`,
    );
    mailed = "failed";
    mayHaveArrived = isUnanswered(error);
  }

  if (mailed !== "sent" && !mayHaveArrived) await withdrawUnsent(ctx, { inviteId, contactId, clientId });
  return { inviteId, mailed };
}

/** What the invitation says. */
const invitationWords = (locale: string, agency: string, link: string): { subject: string; text: string } =>
  locale === "sv"
    ? {
        subject: `${agency} har bjudit in dig till sin kundportal`,
        text:
          `${agency} har bjudit in dig till sin kundportal. Där kan du följa arbetet de gör åt dig, be om nytt arbete och hitta dina filer.\n\n` +
          `Välj ett lösenord och logga in:\n${link}\n\n` +
          `Länken fungerar i ${INVITE_TTL_HOURS} timmar. Om du inte väntade dig det här kan du bortse från mejlet.`,
      }
    : {
        subject: `${agency} has invited you to their client portal`,
        text:
          `${agency} has invited you to their client portal, where you can follow the work they are doing for you, ask for new work and find your files.\n\n` +
          `Choose a password and sign in:\n${link}\n\n` +
          `The link works for ${INVITE_TTL_HOURS} hours. If you were not expecting this, you can ignore this email.`,
      };

/**
 * NOBODY HOLDS A LINK THAT WAS NEVER SENT, so its invitation is withdrawn: the
 * Contacts tab then says that they cannot come in yet, not until when a link
 * works that nobody has. One that was sent and never answered for may have
 * arrived (`isUnanswered`): it stands, and works if it has. The member is told
 * that it was not sent, and to send it again, which replaces it.
 */
async function withdrawUnsent(
  ctx: ClientCtx,
  { inviteId, contactId, clientId }: { readonly inviteId: string; readonly contactId: string; readonly clientId: string },
): Promise<void> {
  try {
    await withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
      const { count } = await tx.contactInvite.updateMany({
        where: { tenantId: ctx.tenantId, id: inviteId, status: "PENDING" },
        data: { status: "REVOKED" },
      });
      // One a colleague has replaced meanwhile is theirs, and nothing was done here.
      if (count === 0) return;
      await record(tx, {
        action: "contact.invite_withdrawn",
        targetType: "Contact",
        targetId: contactId,
        metadata: { inviteId, clientId, reason: "not_sent" },
      });
    });
  } catch (e) {
    console.error(`[contact-invite] invitation ${inviteId} was not sent and still stands: ${e instanceof Error ? e.name : typeof e}`);
  }
}

/** Pause, resume, or end a contact's access. */
export type PortalAccessAction = "PAUSE" | "RESUME" | "REMOVE";

type PortalAccessOutcome = {
  readonly status: "ACTIVE" | "INVITED" | "SUSPENDED" | "REVOKED";
  readonly releasedTasks: number;
  /** Links to shared logins, sent to their address and never opened, that stopped working. */
  readonly cancelledLinks: number;
};

/**
 * TAKE ACCESS AWAY, GIVE IT BACK, OR END IT (founder decision,
 * 2026-09-23: the product has both a pause and a removal).
 *
 * The three differ in exactly three things:
 *
 * | | credential | their tasks | audit |
 * |---|---|---|---|
 * | PAUSE | kept | kept | `contact.suspended` |
 * | RESUME | kept | kept | `contact.access_restored` |
 * | REMOVE | deleted | RELEASED | `contact.access_revoked` |
 *
 * A removal also cancels the links to shared logins that were mailed to them and
 * never opened (slice 144, as a leaver's own are, C62 (a)).
 *
 * **A RESUME WITH NO CREDENTIAL TO RESUME ends INVITED, not ACTIVE** (slice
 * 144): their address was changed during the pause, which took the old one's
 * password with it (`changeContactAddress`). They start from an invitation to
 * the new address, and the caller sends it.
 *
 * **PAUSE KEEPS THE WORK, REMOVE RETURNS IT**, and that follows from
 * what the founder said each verb is for. A pause is "they will be
 * back" — parental leave, a contractor between phases — and it resumes
 * in one click, so taking their tasks away would make the resume a lie.
 * A removal is the end of THIS access — re-inviting is a deliberate
 * new act that mints a fresh token (C28), and it does NOT give the
 * released assignments back — and an assignment to somebody who can
 * never see the task again is not an assignment (`releaseContactAssignments`,
 * which is also what unblocks erasure).
 *
 * **SESSIONS DIE IMMEDIATELY ON BOTH WAYS OUT.** `portalAuth`'s
 * `session.create` hook already refuses a non-ACTIVE contact, so a live
 * cookie stops working at its next check anyway — but "anyway" is not a
 * guarantee anybody should have to reason about when the act is "cut
 * this person off now". The rows go.
 */
export async function setContactPortalAccess(
  ctx: ClientCtx,
  contactId: string,
  action: PortalAccessAction,
): Promise<PortalAccessOutcome> {
  // RETRIED ON A DEADLOCK, and told when every attempt is spent (Phase 3
  // slice 72). REMOVE releases every task the contact holds in ONE
  // unqueued statement (`releaseContactAssignments`, scan order), and the
  // sharing UI's make-private cascade locks a task tree level by level, so
  // the two can cycle; before this, a revoke chosen as the victim — the
  // "cut this person off now" control — came back as a 500 with the
  // access still live (review). The unit is the whole transaction, which
  // is database-only (no mail is sent from it), so a re-run is the whole
  // remedy.
  try {
    return await retryOnDeadlock(() => setContactPortalAccessOnce(ctx, contactId, action));
  } catch (e) {
    if (isDeadlock(e)) fail("CONTACT_ACCESS_BUSY", "deadlock");
    throw e;
  }
}

async function setContactPortalAccessOnce(
  ctx: ClientCtx,
  contactId: string,
  action: PortalAccessAction,
): Promise<PortalAccessOutcome> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "client:manage_contacts");
    await holdInvitations(tx, ctx.tenantId);
    const found = await tx.contact.findFirst({
      where: { tenantId: ctx.tenantId, id: contactId },
      select: { clientId: true },
    });
    if (!found) deny("NOT_FOUND");
    await assertInScope(tx, ctx.actor, { clientId: found!.clientId, lifted: true });

    // Any invitation still out dies with the access, or a forwarded link would
    // let a removed person back in. Before the person, as `holdContact` says;
    // a move refused below puts it back.
    if (action === "REMOVE") await withdrawInvitation(tx, ctx, contactId);
    const contact = await holdContact(tx, ctx, contactId);
    const from = contact.portalStatus;
    // EVERY LEGAL MOVE IS SPELLED OUT rather than inferred, so a state
    // nobody thought about is a refusal instead of a surprise.
    if (action === "PAUSE" && from !== "ACTIVE")
      fail("ACCESS_TRANSITION_INVALID", "only active access can be paused");
    if (action === "RESUME" && from !== "SUSPENDED")
      fail("ACCESS_TRANSITION_INVALID", "only paused access can be resumed");
    if (action === "REMOVE" && (from === "NO_ACCESS" || from === "REVOKED")) {
      fail("ACCESS_TRANSITION_INVALID", "contact has no access to remove");
    }

    const status =
      action === "PAUSE"
        ? "SUSPENDED"
        : action === "REMOVE"
          ? "REVOKED"
          : (await tx.contactAccount.count({ where: { contactId } })) > 0
            ? "ACTIVE"
            : "INVITED";

    await tx.contact.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: contactId } },
      data: { portalStatus: status },
    });
    // Both ways OUT, never on the way back in.
    if (action !== "RESUME") {
      await tx.contactSession.deleteMany({ where: { contactId } });
      // **AND ANY OUTSTANDING PASSWORD-RESET TOKEN**, which the first cut
      // left behind — found by a fresh code review. `sendResetPassword`
      // declines to MAIL a non-ACTIVE contact, but a token already issued
      // is redeemed at `/reset-password`, and the library does not
      // status-gate that path: it takes the UPDATE branch on the surviving
      // `contact_account` row, which `contact_account_requires_invite`
      // does not see (it is BEFORE INSERT only). The person would then
      // control the credential of an account the agency had deliberately
      // suspended, live the instant anyone pressed Resume. (Since the
      // portal's reset screens, the instance's own `hooks.before` refuses
      // that redemption too — `burnResetTokenOfInactiveContact` in
      // src/auth/portal.ts. This purge is the first of two noes, not the
      // only one.)
      //
      // **AND THE FILTER IS `value`, NOT THE ADDRESS — the first version
      // of this matched ZERO ROWS.** `contact_verification` has no FK to
      // `contact`, so something on the row has to identify the person,
      // and the obvious guess was wrong: Better Auth writes a reset row
      // with `identifier` derived from `"reset-password:<token>"` — the
      // SHA-256 of it since the portal's reset screens switched on
      // `verification.storeIdentifier: "hashed"`, the string itself before
      // — and `value = <the user id>` (better-auth/dist/api/routes/
      // password.mjs; the row is looked up BY the token, which is the point
      // of it being unguessable). On the portal instance that user id IS
      // the contact id, and `value` is untouched by the hashing. So a purge keyed on the email deleted nothing at all: a
      // paused contact's outstanding reset link stayed live, and the
      // comment above it read like a control that existed.
      //
      // The `identifier: email` arm beside `value` MATCHES NOTHING TODAY,
      // stated so nobody leans on it: since `storeIdentifier: "hashed"`
      // every identifier on this instance is stored as a hash, so no row
      // can equal an address — and on this plane no flow ever wrote an
      // address-keyed row (email verification is a JWT). It is left in
      // because removing an arm from a purge is the risky direction and it
      // costs one index probe; `value` is the key that does the work.
      //
      // Found by this slice's security review, and written out at this
      // length because a write that can only ever match nothing is the
      // same class of defect as a write that can only ever be undone.
      await tx.contactVerification.deleteMany({
        where: { OR: [{ value: contactId }, { identifier: contact.email }] },
      });
    }

    let releasedTasks = 0;
    let cancelledLinks = 0;
    if (action === "REMOVE") {
      // The credential goes with the access. Re-inviting later writes a
      // new one (`acceptContactInvite` upserts), and until then the
      // trigger refuses any attempt to create one.
      await tx.contactAccount.deleteMany({ where: { contactId } });
      const { released } = await releaseContactAssignments(
        tx,
        { tenantId: ctx.tenantId, actor: ctx.actor },
        { contactId, clientId: contact.clientId },
      );
      releasedTasks = released.length;
      cancelledLinks = await revokeShareLinksTo(
        tx,
        ctx.tenantId,
        { contactId, address: contact.email },
        ctx.actor.memberId,
        "access_ended",
      );
    }

    await record(tx, {
      action:
        action === "PAUSE"
          ? "contact.suspended"
          : action === "RESUME"
            ? "contact.access_restored"
            : "contact.access_revoked",
      targetType: "Contact",
      targetId: contactId,
      // `releasedTasks` is a COUNT, never the ids or the titles: an
      // operator reading the log needs to know work moved, and which
      // rows moved is the work surfaces' own story (SECURITY.md §7).
      metadata: { clientId: contact.clientId, from, to: status, releasedTasks },
    });

    return { status, releasedTasks, cancelledLinks };
  });
}

/**
 * A NEW ADDRESS FOR SOMEBODY AT A CLIENT (slice 144). The address is who signs
 * in, so for a person with access this hands the account to whoever reads the
 * new mailbox: the same person at a new company address, or their successor.
 * Saved as a field, it left the old mailbox's holder signed in, their password
 * still good, under what may by now be somebody else's name — a signature on a
 * contract included.
 *
 * So everything the old mailbox proved ends here, in one transaction: the
 * sessions, the password, the reset links, an invitation still out, the links to
 * shared logins mailed to it and never opened. What is the
 * PERSON's stays: the tasks they hold, what they wrote. The new address is
 * proven the way the first one was, by an invitation, which the caller sends
 * once this has committed (`inviteContact`: a transaction of its own, all four
 * gates, and a mail at the end of it).
 *
 * | access | after | then |
 * |---|---|---|
 * | ACTIVE, INVITED | INVITED | the caller invites the new address |
 * | SUSPENDED | SUSPENDED | the pause was about the person; RESUME invites |
 * | NO_ACCESS, REVOKED | unchanged | nothing: the record is corrected |
 *
 * THE GATE IS THE RECORD'S (gate 4, C48), not the portal's: an address must be
 * correctable with the portal switched off, and an old sign-in cut off. It
 * opens nothing. Where an invitation is to follow, whether one may be sent is
 * asked before anything is kept: a person signed out who cannot be asked in, for a
 * day or for as long as the client is archived, is locked out, and "End access" is
 * there for whoever must be out now.
 *
 * THE OLD ADDRESS IS TOLD, when it did open the portal (`address-notice.ts`): once
 * the member has their answer, so the invitation does not wait for it.
 *
 * AN ACCEPTANCE AT THE SAME MOMENT that came first has made them ACTIVE, which
 * is read after the wait (`holdContact`) and ended here; one that comes second
 * finds its invitation revoked. The person's row is held `FOR UPDATE`, which a
 * sign-in's own INSERT waits for (its foreign key), so a session being opened at
 * this moment is either gone with the others or opened by somebody who is no
 * longer ACTIVE — good for nothing, and swept away when the new address accepts.
 */
export type AddressChange = {
  readonly changed: boolean;
  readonly status: ContactPortalStatusName;
  /** `PortalAccessOutcome`'s. */
  readonly cancelledLinks: number;
};

export async function changeContactAddress(
  ctx: ClientCtx,
  contactId: string,
  typed: string,
): Promise<AddressChange> {
  const email = contactAddress(typed);
  let out: Awaited<ReturnType<typeof changeContactAddressOnce>>;
  try {
    out = await retryOnDeadlock(() => changeContactAddressOnce(ctx, contactId, email));
  } catch (e) {
    if (isDeadlock(e)) fail("CONTACT_ACCESS_BUSY", "deadlock");
    throw e;
  }
  const { toOld, ...change } = out;
  if (toOld) afterResponse(`[contact-access] the old address of ${contactId} was not told`, () => tellFormerAddress(toOld));
  return change;
}

async function changeContactAddressOnce(
  ctx: ClientCtx,
  contactId: string,
  email: string,
): Promise<AddressChange & { readonly toOld: FormerAddressMail | null }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await authorizeContactRecordWrite(tx, ctx.actor);
    await holdInvitations(tx, ctx.tenantId);
    const where = { tenantId_id: { tenantId: ctx.tenantId, id: contactId } };
    const found = await tx.contact.findUnique({
      where,
      select: { clientId: true, email: true, portalStatus: true, client: { select: { archivedAt: true } } },
    });
    if (!found) deny("NOT_FOUND");
    const { clientId, client } = found!;
    await assertInScope(tx, ctx.actor, { clientId, lifted: true });
    // Also when a colleague has just made the same change: the invitation they
    // sent to it stands.
    if (found!.email === email) return { changed: false, status: found!.portalStatus, cancelledLinks: 0, toOld: null };

    await withdrawInvitation(tx, ctx, contactId);
    const was = await holdContact(tx, ctx, contactId);
    // Or has made it while this waited for the row: their access had ended, and
    // the address was an ordinary field of the record again (`updateContact`).
    if (was.email === email) return { changed: false, status: was.portalStatus, cancelledLinks: 0, toOld: null };
    const from = was.portalStatus;
    const to = from === "ACTIVE" ? "INVITED" : from;
    if (to === "INVITED" && (await hasAccess(tx, ctx.tenantId, ctx.actor, "client:manage_contacts"))) {
      if (client.archivedAt !== null) fail("ARCHIVED", "client is archived");
      await assertInviteBudget(tx, ctx.tenantId, ctx.actor.memberId);
    }
    try {
      await tx.contact.update({ where, data: { email, emailVerified: false, portalStatus: to }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) fail("EMAIL_TAKEN");
      throw e;
    }
    await tx.contactSession.deleteMany({ where: { contactId } });
    await tx.contactAccount.deleteMany({ where: { contactId } });
    // By `value`, the contact's id on every reset row (`setContactPortalAccess`
    // tells the story). It is half of it: a request already in flight can still
    // write its row after this, so the delivery reads the person again and
    // sends only to the address it was asked for (`deliverPortalReset`).
    await tx.contactVerification.deleteMany({ where: { value: contactId } });
    const cancelledLinks = await revokeShareLinksTo(
      tx,
      ctx.tenantId,
      { contactId, address: was.email },
      ctx.actor.memberId,
      "address_changed",
    );

    await record(tx, {
      action: "contact.updated",
      targetType: "Contact",
      targetId: contactId,
      metadata: { clientId, fields: ["email"] },
    });
    // A sign-in that worked has ended: said as every other end of access is.
    if (from === "ACTIVE" || from === "SUSPENDED") {
      await record(tx, {
        action: "contact.access_revoked",
        targetType: "Contact",
        targetId: contactId,
        metadata: { clientId, from, to, reason: "address_changed", releasedTasks: 0 },
      });
    }
    const toOld = from === "ACTIVE" ? await formerAddressMail(tx, ctx.tenantId, was) : null;
    return { changed: true, status: to, cancelledLinks, toOld };
  });
}
