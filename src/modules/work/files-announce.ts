import type { TenantDb } from "@/db";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";

/**
 * TELLS THE AGENCY THAT FILES CAME ON A TASK (slice 153; founder decision C119 (b)):
 * without a word, or with words that this press has not told them of. Otherwise the
 * words' own notice is the one (`comment-announce.ts`).
 *
 * IN THE BROKER'S OWN SYSTEM TRANSACTION, the one that hangs them on the task: the
 * files and the notice are both there or neither is, so none can lie on a task that
 * nobody was told of. A comment cannot have that, being written under the contact.
 *
 * To whoever has the task, else the nearest people who can open it (C43, C117), as a
 * comment is. A file of its own for `comment-announce.ts`'s reason: who has a task is
 * a member, and a portal surface may not name one.
 */
export async function tellOfPortalFiles(tx: TenantDb, tenantId: string, itemId: string): Promise<void> {
  const item = await tx.workItem.findFirstOrThrow({
    where: { tenantId, id: itemId },
    select: {
      id: true,
      number: true,
      clientId: true,
      projectId: true,
      assigneeMemberId: true,
      project: { select: { key: true } },
    },
  });
  const receivers = await whoHears(
    tx,
    tenantId,
    item,
    ["project:view", "work_item:view", "document:view"],
    [["ASSIGNEE", [item.assigneeMemberId]]],
  );
  await emit(tx, tenantId, {
    kind: "file.client_sent",
    entity: { type: "WorkItem", id: item.id },
    clientId: item.clientId,
    projectId: item.projectId,
    receivers,
    // Ids only: these travel to an inbox outside the product.
    params: { projectKey: item.project.key, itemNumber: String(item.number) },
    // One unread row per task and day, however many times they press Send.
    dedupeKey: `client-files:item:${item.id}:${new Date().toISOString().slice(0, 10)}`,
  });
}
