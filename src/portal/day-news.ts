import { listPortalDocuments, listPortalPendingDeliverables } from "@/documents/portal";
import { listPortalAgencyReplies, listPortalTasks, listPortalUpdates } from "@/modules/work";
import type { ClientNewsCounts } from "@/notify/client-news";
import { listPortalPendingVersions } from "@/projects/portal";

import type { PortalPrincipal } from "./authorize";
import { quietReads } from "./quiet-reads";

/** How many projections it reads: all refused means the person sees no portal at all. */
const READS = 8;

/**
 * WHAT IS NEW FOR ONE CLIENT PERSON SINCE THEIR LAST MAIL (slice 152; founder
 * decision C119 (c)), `[since, until)`: `./weekly-summary.ts`'s sister, and bound
 * by the same rule. THIS FILE QUERIES NO TABLE. Every number is one of the
 * portal's own projections, run as that person through `withPortalRead`, so the
 * mail cannot count what their portal would not show them.
 *
 * NEW ONLY, whatever else still waits: the Monday summary says what waits. And
 * only what still stands when it is counted, which is as the mail goes: a
 * question taken back, a reply they have answered and a file made private again
 * are not told of.
 *
 * NULL when every read is refused (they are paused, or the portal is closed):
 * that mail is not wanted, and must not pass for one with nothing to say.
 */
export async function countClientNews(principal: PortalPrincipal, since: Date, until: Date): Promise<ClientNewsCounts | null> {
  const { quiet, refused } = quietReads();
  const within = { from: since, to: until };
  const isNew = (at: Date): boolean => at >= since && at < until;

  // A task whose newest comment the person can see is the agency's, and unanswered.
  const replies = await quiet(() => listPortalAgencyReplies(principal));
  // Empty, not refused, for somebody who may not approve.
  const versions = await quiet(() => listPortalPendingVersions(principal));
  const deliverables = await quiet(() => listPortalPendingDeliverables(principal));
  // Handed to THIS person, whatever a project's Tasks switch says (C47b).
  const tasks = await quiet(() => listPortalTasks(principal, { waitingOnYou: true, askedWithin: within }));
  // Their company's requests: the agency's yes or no, and what it has finished.
  const answered = await quiet(() => listPortalTasks(principal, { requestsAnsweredWithin: within }));
  const finished = await quiet(() => listPortalTasks(principal, { doneWithin: within, requestsOnly: true }));
  const updates = await quiet(() => listPortalUpdates(principal, { followSectionSwitches: true, cameSince: since }));
  const files = await quiet(() => listPortalDocuments(principal));
  if (refused() === READS) return null;

  const asked = [...(versions ?? []), ...(deliverables ?? [])].filter((a) => isNew(a.askedAt));
  // A file they are asked about is told of as that, and not once more as a file.
  const askedAbout = new Set(asked.map((a) => a.id));
  return {
    replies: (replies ?? []).filter((r) => isNew(r.repliedAt)).length,
    approvals: asked.length,
    tasks: tasks?.shown ?? 0,
    answered: answered?.shown ?? 0,
    finished: finished?.shown ?? 0,
    updates: (updates ?? []).filter((u) => isNew(u.cameAt)).length,
    // Never one their own people sent (`cameAt` is null).
    files: (files?.documents ?? []).filter((d) => d.cameAt !== null && isNew(d.cameAt) && !askedAbout.has(d.id)).length,
  };
}
