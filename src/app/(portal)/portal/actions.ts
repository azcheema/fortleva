"use server";

import { revalidatePath } from "next/cache";

import { AuthzError } from "@/authz/errors";
import { decidePortalDeliverable } from "@/documents/portal-signoff";
import { startPortalUpload, type PortalUpload, type PortalUploadInput } from "@/documents/upload-portal-writes";
import { fail } from "@/lib/domain-error";
import { createPortalComment, replyWithPortalFiles, setPortalTaskDone } from "@/modules/work";
import { runPortalAction } from "@/portal/action";
import { requirePortalContext } from "@/portal/context";
import type { SignoffResult } from "@/portal/signoff";
import { parseSignoffInput, type SignoffDecision, type SignoffInput } from "@/portal/signoff-vocabulary";
import { decidePortalVersion } from "@/projects/portal-signoff";

/**
 * THE SECOND THING A CLIENT CAN DO, and the first that changes a row the
 * AGENCY made: ticking "I've done my part" on a task handed to them, and
 * unticking it again (Phase 3 slice 6c).
 *
 * **THE PRINCIPAL COMES FROM `requirePortalContext()` AND FROM NOWHERE
 * ELSE** — the rule `requests/new/actions.ts` states at length and the
 * one `brokered-writes.test.ts` pins structurally. It matters twice on
 * this plane: a `contactId` in an argument is a value the browser
 * chooses, and View-as-Contact renders the portal's own components under
 * a MEMBER session, so an action that took its identity from anywhere
 * else would let a member inside View-as stamp a claim in their client's
 * name. It cannot: no contact session is found on a member request and
 * the call ends there, refused as signed out. Since this slice the member
 * planes also render the surface `inert`, so the button is not even
 * reachable there — but that is a courtesy on top of the mechanism, not
 * the mechanism.
 *
 * **THE ITEM ID IS AN ARGUMENT AND THAT IS SAFE, because it is not an
 * identity.** `setPortalTaskDone` re-derives every identifying term from
 * the principal — tenant, client, and `assigneeContactId = contactId`,
 * which is what makes it the contact's OWN task rather than any task
 * their client can see — and an id that does not satisfy those terms is
 * `NOT_FOUND`. The id names WHICH row to look for; it never widens which
 * rows are reachable.
 *
 * `runPortalAction` rather than `runAction`: on this plane a denial's
 * reason is a fact about the agency, so every authorization failure
 * comes back as one message and the reason goes to the server log
 * (`src/portal/action.ts`). The only refusals a contact is told the real
 * reason for are the allow-listed two, and `INVALID_INPUT` is the one
 * this action can actually produce — a tick on work the agency has
 * already finished or dropped.
 *
 * **IT RETURNS THE STAMP, so the island can adopt a canonical value**
 * rather than keep its optimistic guess. `changed: false` is a real
 * answer and not a failure: a double press on a slow link is the
 * ordinary way here, and the service answers with the row's true value.
 *
 * `revalidatePath("/portal", "layout")`, the sign-off actions' shape. The
 * claim is drawn on the home, the project page and — since slice 75 — the
 * task's own page; the page the tick was pressed on re-renders in the
 * action's response whenever anything is revalidated (these pages are
 * dynamic), so `/portal` alone, as it was until slice 75, already
 * refreshed it — the layout form is for consistency with the sign-off
 * actions, not a fix (the fix-pass review measured both). NOT a redirect — the client stays
 * where they are; and the standing trap about a transition around a
 * revalidating action is why the island guards on its own pending flag
 * rather than on the transition (see `task-done.tsx`).
 */
export async function setTaskDoneAction(
  itemId: string,
  done: boolean,
): Promise<
  { ok: true; markedDoneAt: string | null } | { ok: false; message: string }
> {
  const { principal } = await requirePortalContext();
  const result = await runPortalAction("setTaskDone", () =>
    setPortalTaskDone(principal, itemId, done),
  );
  if (!result.ok) return result;
  revalidatePath("/portal", "layout");
  // An ISO string, never a `Date`: the value crosses a server-action
  // boundary into a client component, and the island renders it through
  // next-intl's formatter on the client.
  return { ok: true, markedDoneAt: result.value.markedDoneAt?.toISOString() ?? null };
}

/**
 * APPROVE, or ask for changes to, a version or a delivered file the
 * agency asked the client about (Phase 3, decision #7; a version before
 * its launch too since slice 152). The same three rules as the tick above, for the same
 * reasons: the principal is `requirePortalContext()`'s and nobody's
 * else; the ROW id is an argument and that is safe, because the writer
 * re-derives every identifying term from the principal and — unlike
 * the tick — writes under the CONTACT principal, so the database
 * itself refuses a row RLS does not show them; and `runPortalAction`
 * collapses every refusal into the plane's one sentence, except the
 * reader's own input (`INVALID_INPUT`: an unknown decision, a missing
 * or over-long note), their own rate budget, and a question that is not
 * there any more (`stillAsked`).
 *
 * THE INPUT IS PARSED HERE, before the writer is called — a bad form
 * never opens a transaction, and the parse is the one shared function
 * both writers trust (`parseSignoffInput`). `askedAt` is which ask the
 * page in front of the reader shows, and the writer answers no other.
 *
 * `revalidatePath("/portal", "layout")`: the decision is drawn on the
 * home's card, the project page (twice — the card and the rail or the
 * file row) and the files page, so the whole plane's segment is
 * revalidated rather than three paths guessed. NOT a redirect. The
 * value returned is the row's TRUE state — `changed: false` on a double
 * press hands back the decision that stands — with ISO dates, because
 * it crosses into a client component.
 */
type SignoffAnswer =
  | { ok: true; status: SignoffDecision; decidedAt: string; note: string | null; changed: boolean }
  | { ok: false; message: string };

/**
 * THE QUESTION THEY READ IS NOT THERE: taken back, asked again since, or out of
 * this reader's sight. "Something went wrong" would have them press again and
 * again, so this one is said — in one sentence for all of it, which gives
 * nothing away about which.
 *
 * OR A COLLEAGUE WAS QUICKER, AND ANSWERED OTHERWISE. That answer stands, and
 * shown in the place of theirs it would pass for theirs, with what they had
 * written gone. The same answer is what a second press gets back, and is fine.
 */
async function stillAsked(answer: Promise<SignoffResult>, sent: SignoffInput): Promise<SignoffResult> {
  let stands: SignoffResult;
  try {
    stands = await answer;
  } catch (e) {
    if (e instanceof AuthzError && e.reason === "NOT_FOUND") fail("SIGNOFF_CHANGED", e.detail);
    throw e;
  }
  if (!stands.changed && (stands.status !== sent.decision || stands.note !== sent.note)) fail("SIGNOFF_CHANGED", "answered by a colleague");
  return stands;
}

export async function decideVersionAction(
  versionId: string,
  decision: SignoffDecision,
  note: string | null,
  askedAt: string | null,
): Promise<SignoffAnswer> {
  const { principal } = await requirePortalContext();
  const result = await runPortalAction("decideVersion", async () => {
    const sent = parseSignoffInput({ decision, note, askedAt });
    return stillAsked(decidePortalVersion(principal, versionId, sent), sent);
  });
  if (!result.ok) return result;
  revalidatePath("/portal", "layout");
  const v = result.value;
  return { ok: true, status: v.status, decidedAt: v.decidedAt.toISOString(), note: v.note, changed: v.changed };
}

export async function decideDeliverableAction(
  documentId: string,
  decision: SignoffDecision,
  note: string | null,
  askedAt: string | null,
): Promise<SignoffAnswer> {
  const { principal } = await requirePortalContext();
  const result = await runPortalAction("decideDeliverable", async () => {
    const sent = parseSignoffInput({ decision, note, askedAt });
    return stillAsked(decidePortalDeliverable(principal, documentId, sent), sent);
  });
  if (!result.ok) return result;
  revalidatePath("/portal", "layout");
  const v = result.value;
  return { ok: true, status: v.status, decidedAt: v.decidedAt.toISOString(), note: v.note, changed: v.changed };
}

/**
 * COMMENT ON A SHARED TASK (Phase 3 slice 75; founder decisions C41–C43)
 * — the client's words, written under THEIR OWN principal: the census's
 * one INSERT (`createPortalComment`). The same three rules as the
 * actions above: the principal is `requirePortalContext()`'s and
 * nobody's else — so a member inside View-as, whose surface is `inert`
 * anyway, could not post in a client's name even by calling this; the
 * TASK id is an argument and that is safe, because the writer re-derives
 * every identifying term from the principal and writes under the
 * contact's own principal, where the database refuses a row RLS does
 * not admit; and `runPortalAction` collapses every refusal into the
 * plane's one sentence, except the reader's own input (`INVALID_INPUT`)
 * and their own comment budget (`COMMENT_RATE_LIMITED`).
 *
 * The text is handed over as typed; the writer parses it (plain text
 * only, `portal-comment-input.ts`). `revalidatePath` on the task's page
 * — the only place the comment is drawn on this plane — keyed on the id
 * the WRITER returned, never the argument. NOT a redirect: the reader
 * stays on the page, and the composer clears itself on success.
 *
 * WITH FILES (slice 153, C119 (b)) it is two things in a row, because the database
 * takes the words from the contact and the files from the broker: the words first,
 * then the files with them. Where only the words went, the answer is a yes with
 * `filesSent: false`: calling it a no would have the reader send the same words
 * twice. `fileIds` name uploads of their own that wait in the storage
 * (`startUploadAction`), and nothing else is found by them.
 */
export async function postCommentAction(
  itemId: string,
  text: string,
  fileIds: readonly string[],
): Promise<{ ok: true; filesSent: boolean } | { ok: false; message: string; code?: string }> {
  const { principal } = await requirePortalContext();
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    const words = await runPortalAction("postComment", () => createPortalComment(principal, itemId, text));
    if (!words.ok) return words;
    revalidatePath(`/portal/tasks/${words.value.itemId}`);
    return { ok: true, filesSent: true };
  }
  const result = await runPortalAction("replyWithFiles", () => replyWithPortalFiles(principal, itemId, { text, fileIds }));
  if (!result.ok) return result;
  revalidatePath(`/portal/tasks/${result.value.itemId}`);
  return { ok: true, filesSent: result.value.filesSent };
}

/**
 * OPENS THE STORAGE'S DOOR FOR ONE FILE the reader is about to send (slice 153;
 * founder decision C119 (b)), from whichever of the three places it is sent from: a
 * request, a task's conversation, the "Send files" page. It answers with an address
 * that takes exactly that file's bytes for a quarter of an hour. Nothing is sent
 * yet, and nobody at the agency could find it: that is the form's own press.
 *
 * What the browser says of the file is checked by the writer, which takes nothing
 * of it on trust. No page is drawn again: nothing on one has changed.
 */
export async function startUploadAction(
  file: PortalUploadInput,
): Promise<{ ok: true; value: PortalUpload } | { ok: false; message: string }> {
  const { principal } = await requirePortalContext();
  return runPortalAction("startUpload", () => startPortalUpload(principal, file));
}
