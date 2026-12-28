import { listPortalDocuments, listPortalPendingDeliverables, listPortalReports } from "@/documents/portal";
import { countPortalContractsToSign } from "@/modules/contracts/portal";
import { countPortalLoginAsks } from "@/modules/vault";
import { listPortalAgencyReplies, listPortalTasks, listPortalUpdates } from "@/modules/work";
import type { ClientDigestCounts } from "@/notify/client-digest";
import { listPortalPendingVersions } from "@/projects/portal";

import type { PortalPrincipal } from "./authorize";
import { quietReads } from "./quiet-reads";

/** How many projections a summary reads — all refused means the person sees no portal at all. */
const READS = 11;

/**
 * WHAT ONE CLIENT PERSON'S WEEKLY SUMMARY COUNTS (Phase 5 slice 101; founder
 * decision C69 (b), (c)) — every number taken from the portal's OWN
 * projections, run as that person.
 *
 * THIS FILE QUERIES NO TABLE. Each count is a projection the portal already
 * draws from — the home's cards, the project page's "Waiting on you", the
 * files list — called with the person's principal, so each runs in its own
 * `withPortalRead` transaction under the CONTACT principal, where `portal_gate`
 * decides before any `where` does. The summary therefore cannot count a row
 * the person's portal would not show them: an INTERNAL update, another
 * client's file, a project whose portal is off, an area their profile or
 * their agency's plan closes. That is SECURITY.md §5.1's View-as argument
 * made for mail — "a separate preview renderer is how previews lie" — and a
 * summary that counted through a query of its own would be that renderer.
 *
 * A REFUSAL COUNTS ZERO. `authorizePortal` refuses an area the person may not
 * see (a collaborator's sign-offs, the vault module switched off), and "you
 * may not see it" is, for a count, "there is none" (`./quiet-reads.ts`). And when
 * EVERY read is refused — the person paused, or the portal module switched
 * off, since the job — the answer is NULL, not zeros (the code review's low):
 * that summary is no longer wanted, and must not pass for one with nothing to
 * say, which would chain the next summary past news nobody was told.
 *
 * NEW is `[since, until)`; WAITING is now, however old. In SEQUENCE: each
 * projection opens its own transaction, and nothing here races.
 */
export async function countClientSummary(
  principal: PortalPrincipal,
  since: Date,
  until: Date,
): Promise<ClientDigestCounts | null> {
  const { quiet, refused } = quietReads();
  const within = { from: since, to: until };
  const inWindow = (at: Date): boolean => at.getTime() >= since.getTime() && at.getTime() < until.getTime();

  // NEW: the updates the home's cards would show (the Updates switch
  // followed, C47), published since the last summary, or shown to them since.
  const updates = await quiet(() => listPortalUpdates(principal, { followSectionSwitches: true, cameSince: since }));
  // NEW: reports the agency published since the last summary (slice 115, C91
  // (c)) — by when each was published, not when its bytes arrived: a report is
  // uploaded, checked, then published, often days apart. The Reports page's
  // own list, as the person.
  const reports = await quiet(() => listPortalReports(principal));
  // NEW: "Your agency replied" — a shared task whose newest comment the person
  // can see is the agency's and still unanswered — replied since the last
  // summary. The card's own window is `PORTAL_REPLY_WINDOW_DAYS` (14): a
  // summary whose chain reaches further back — last week's dropped unsent —
  // counts only the replies the card itself still shows, which is the rule.
  const replies = await quiet(() => listPortalAgencyReplies(principal));
  // NEW: their company's requests that were answered, or are done (slice 152).
  // The mail of the same day tells of both, and counts on from this one.
  const answered = await quiet(() => listPortalTasks(principal, { requestsAnsweredWithin: within }));
  const finished = await quiet(() => listPortalTasks(principal, { doneWithin: within, requestsOnly: true }));
  // NEW: files shared since the last summary, or with a new version since
  // (`cameAt`, which is null for one their own people sent).
  const files = await quiet(() => listPortalDocuments(principal));
  // WAITING: what is asked of THIS person's decision — empty, not refused,
  // for a profile that cannot sign (the projections' own rule).
  const versions = await quiet(() => listPortalPendingVersions(principal));
  const deliverables = await quiet(() => listPortalPendingDeliverables(principal));
  // WAITING: tasks given to this person that they have not ticked — the
  // rows of the home's "Waiting on you", whatever the Tasks switch says (C47b).
  const tasks = await quiet(() => listPortalTasks(principal, { waitingOnYou: true }));
  // WAITING: logins the agency asked this person for — the home's count.
  const logins = await quiet(() => countPortalLoginAsks(principal));
  // WAITING: contracts sent for THIS person's signature (slice 112b2, C85
  // (d)) — the home's count, which joins the contract's own status: a
  // withdrawn contract's pending row is never counted.
  const contracts = await quiet(() => countPortalContractsToSign(principal));
  if (refused() === READS) return null;

  return {
    updates: (updates ?? []).filter((u) => inWindow(u.cameAt)).length,
    reports: (reports ?? []).filter((r) => inWindow(r.publishedAt)).length,
    replies: (replies ?? []).filter((r) => inWindow(r.repliedAt)).length,
    answered: answered?.shown ?? 0,
    finished: finished?.shown ?? 0,
    files: (files?.documents ?? []).filter((d) => d.cameAt !== null && inWindow(d.cameAt)).length,
    signoffs: (versions?.length ?? 0) + (deliverables?.length ?? 0),
    contracts: contracts ?? 0,
    tasks: tasks?.shown ?? 0,
    logins: logins ?? 0,
  };
}

