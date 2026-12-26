import { membersWhoCan } from "@/authz/authorize";
import type { TenantDb } from "@/db";

import { reasonsFor, type NotificationReason } from "./reasons";

/**
 * SOMEBODY AT THE AGENCY ALWAYS HEARS (slice 142, C117).
 *
 * What a client does (a request, a comment, "I've done my part", an answer to
 * a sign-off), and what the system has to say about a project (a budget's
 * threshold, an update that is due, one that could not go out), goes to the
 * NEAREST people who can open it. Step by step, and only the first step that
 * has somebody is told:
 *
 *   0. whoever the caller names (`first`, each entry a step of its own): the
 *      task's assignee, the budget's own list, whoever leads the project;
 *   1. the project's LEAD, and with them everyone assigned to the project —
 *      or, when nobody has been put on it, everyone assigned to its client;
 *   2. the workspace's owners.
 *
 * The client's people join a lead who stands alone because every project has
 * one from the start (whoever makes it, `insertProject`): a lead who ended the
 * search would keep the news from those who look after the client. Somebody
 * put on the project IS the project's team, the lead's own row included, and
 * then it goes no further.
 *
 * Until this slice the search stopped at the project, and one nobody had been
 * put on — every new one — was a project whose client nobody heard: the request
 * stood in the triage lane, and no inbox and no mail said so.
 *
 * "CAN OPEN IT" IS PART OF THE STEP (`membersWhoCan`: ACTIVE, every one of
 * `codes`, and the project or the client in reach), so people who have left, or
 * may not see the thing, hand over to the next instead of ending the search
 * with a notice nobody can act on. The owners are asked for nothing more than
 * being ACTIVE: their role holds every code, and they are the last.
 *
 * Runs under the SYSTEM principal: it reads who is assigned to what, and a
 * project's lead, which no contact may (`portal_deny` — a contact's transaction
 * passed in here would find nobody at all). In SEQUENCE on the caller's one
 * connection.
 */
export async function whoHears(
  tx: TenantDb,
  tenantId: string,
  on: { readonly clientId: string; readonly projectId: string | null },
  codes: readonly string[],
  first: readonly (readonly [NotificationReason, readonly (string | null)[]])[] = [],
): Promise<Map<string, NotificationReason>> {
  for (const [reason, ids] of first) {
    const named = ids.filter((id): id is string => Boolean(id));
    const can = await membersWhoCan(tx, tenantId, named, codes, on);
    if (can.size > 0) return reasonsFor([[reason, named.filter((id) => can.has(id))]]);
  }

  let lead: string | null = null;
  let onProject: string[] = [];
  if (on.projectId) {
    const project = await tx.project.findFirst({
      where: { tenantId, id: on.projectId },
      select: { leadMemberId: true },
    });
    lead = project?.leadMemberId ?? null;
    const rows = await tx.memberProject.findMany({
      where: { tenantId, projectId: on.projectId },
      select: { memberId: true },
    });
    onProject = rows.map((r) => r.memberId);
  }
  const rows = await tx.memberClient.findMany({
    where: { tenantId, clientId: on.clientId },
    select: { memberId: true },
  });
  const onClient = rows.map((r) => r.memberId);

  const can = await membersWhoCan(tx, tenantId, [...(lead ? [lead] : []), ...onProject, ...onClient], codes, on);
  const able = (ids: readonly string[]) => ids.filter((id) => can.has(id));
  const team = able(onProject);
  const people = reasonsFor([
    ["PROJECT_LEAD", able(lead ? [lead] : [])],
    team.length > 0 ? ["PROJECT_MEMBER", team] : ["CLIENT_MEMBER", able(onClient)],
  ]);
  if (people.size > 0) return people;

  const owners = await tx.member.findMany({
    where: { tenantId, status: "ACTIVE", memberRoles: { some: { role: { isSystem: true, templateKey: "owner" } } } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return reasonsFor([["OWNER", owners.map((o) => o.id)]]);
}
