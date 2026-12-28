import { randomUUID } from "node:crypto";

import { record } from "@/audit/record";
import { assertInScope, authorizedCodes } from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { softDeleteCommentsOn } from "@/comments/cascade";
import { nextCounter, withTenant, type TenantDb } from "@/db";
import { softDeleteDocumentsInTx } from "@/documents/service";
import { requireAccess } from "@/entitlements/resolver";
import { fail } from "@/lib/domain-error";
import { nameCopyRefs, nameMoveRefs, readItemActivity, writeActivity, type ItemActivityPage } from "./activity";
import { readItemComments, type ItemComments } from "./comments";
import { readItemLabels, readLabelsByItem, type ItemLabels, type LabelEntry } from "./labels";
import { descriptionToken } from "./description-token";
import { guarded } from "./db-errors";
import { raiseClientCommentsWithTask } from "./follow-task";
import { notifyItemMembers } from "./notify";
import { portalCommentDoc } from "./portal-comment-input";
import { bottomRank, lockItemRow, lockProjectRanks } from "./rank-lock";
import { readItemRepeat, type ItemRepeat } from "./repeat";
import { loadItemInScope, type ItemRow } from "./rows";
import { ensureProjectStates, principalOf, transitionState, type WorkCtx } from "./states";
import { readItemSubtasks, type ItemSubtasks, type SubtaskEntry } from "./subtasks";
import { childTypeOf, type Priority, type StateSeedKey, type StatusValue } from "@/lib/enum-map";
import { isRepeatRhythm, type RepeatRhythm } from "@/lib/repeat-rules";
import { stateLabel } from "@/lib/state-label";
import { descriptionFromText } from "./description-text";

/**
 * WorkItem CRUD for the 2W core slice (title-only create, list, inline
 * property edits, visibility, archive, soft delete). Board/backlog
 * surfaces, triage, bulk ops and the side-peek land with the 2W UX
 * finish — the schema and this service already carry their invariants.
 * Recipe per module rule: withTenant → requireAccess → assertInScope →
 * mutate → record (+ notify.emit) in ONE transaction.
 */

export type { WorkCtx } from "./states";

/**
 * WHO MAY BE HANDED A TASK — an ALLOWLIST, the rule `policy.ts` and
 * `portal-gate.ts` both state in as many words, and ONE list rather
 * than two literals a thousand lines apart.
 *
 * `assignItemToContact` refuses everything outside it and the `A`
 * picker offers exactly what that writer accepts; the picker's whole
 * justification is that it must never show a row whose only outcome is
 * a refusal, and that invariant held only while two separate literals
 * stayed equal. The invite flow will touch one of them.
 *
 * The three excluded values are why this is an allowlist: `REVOKED` is
 * access deliberately taken away, `SUSPENDED` is access paused, and
 * `NO_ACCESS` is the column's DEFAULT — what every contact on a live
 * tenant holds until an invite flow ships. Assigning any of them
 * publishes the task to the client for somebody who can never open it,
 * and `deleteContact` (which permits deleting only a `NO_ACCESS`
 * contact) would then hit the RESTRICT foreign key: an erasure control
 * broken by a task nobody can see. `INVITED` is admitted deliberately —
 * an agency preparing work for a client it has just invited is
 * ordinary, and `INVITED` becomes `ACTIVE` without anything touching
 * the work item.
 */
export const ASSIGNABLE_PORTAL_STATUSES = ["ACTIVE", "INVITED"] as const;

export type ItemListEntry = {
  id: string;
  number: number;
  title: string;
  type: string;
  /**
   * What the row is ABOUT, orthogonal to `type`'s hierarchy (§6.14).
   *
   * Added to the LIST in slice 6b for one rule, and it is a rule about
   * the item rather than its target: a `kind = REQUEST` row may not be
   * moved into a cancelled state, because that is how a client's own
   * request would vanish from their portal with nobody having said why.
   * `transitionState` refuses it; the board's drop targets and the
   * backlog's bulk bar need this column so they can stop OFFERING it.
   *
   * An open string like `type` and `priority` beside it, not a closed
   * union: the list's shapes are open here and closed in `ItemDetail`,
   * whose surfaces interpolate them into message keys.
   */
  kind: string;
  stateId: string;
  stateCategory: string;
  /**
   * RAW state name — `null` when the state still wears its seeded
   * default, in which case `stateSeedKey` is what renders, in the
   * VIEWER's language (DATA_MODEL §6.14). Resolve the pair with
   * `stateLabel()` at the server-page boundary; this module has no
   * locale, because it also runs in dbtests and in a server action.
   */
  stateName: string | null;
  stateSeedKey: StateSeedKey | null;
  priority: string;
  estimateMinutes: number | null;
  targetDate: Date | null;
  visibility: "INTERNAL" | "CLIENT_VISIBLE";
  assigneeMemberId: string | null;
  assigneeName: string | null;
  /**
   * WHO AT THE CLIENT HOLDS IT — the other half of the assignee pair,
   * on the list since Phase 3 slice 6c's SECOND commit and for one
   * reason: the first gave `assigneeContactId` a writer, and until these
   * two columns reached the list a task the agency had handed to its
   * client read **"Unassigned"** on the agency's own board and backlog.
   * A row that is assigned and says it is not is the lie this pair
   * exists to stop.
   *
   * **THE CONSTRAINT IS "AT MOST ONE", NOT "EXACTLY ONE"**, and the
   * difference decides how a surface reads the pair.
   * `work_item_single_assignee` is
   * `CHECK (num_nonnulls(assignee_member_id, assignee_contact_id) <= 1)`
   * (`20260820170000`), so the two are never both set — that much is the
   * database's word and a surface may rely on it — but BOTH null is the
   * ordinary, commonest state: it is what Unassigned is. This file and
   * its callers say "XOR" in older comments; the constraint has always
   * been the weaker one, and a reader who takes the shorthand literally
   * would conclude every row has an assignee. Read whichever is set;
   * neither being set is not a contradiction.
   *
   * THE NAME IS RESOLVED HERE, by the same join shape as the member's,
   * so no surface joins a contact for itself.
   *
   * **AND IT IS NOT GATED ON `client:view`, where the picker's roster
   * is** (see `ItemDetailResult.contacts`). The two are different
   * questions and the split is deliberate: naming the person attached to
   * a row the member is already reading is part of reading the row —
   * the same door comment bylines, activity refs (`activity.ts`) and the
   * triage lane's `reportedBy` have always used — while LISTING the
   * client's people is a directory of a company the member may have no
   * business browsing. Gating this one too would put "Unassigned" back
   * on the board for exactly the seat that can see the task, which is
   * the defect above arriving by a different door.
   */
  assigneeContactId: string | null;
  assigneeContactName: string | null;
  /** Hierarchy (§3.1): the root of the subtree (itself at depth 0) — the board's group-by-epic lane. */
  rootId: string;
  parentId: string | null;
  /**
   * The parent's number and visibility (slice 72) — null at the root and
   * when the parent is soft-deleted. The selection bar's "Show to
   * client" refuses, with the reason, a selected task whose parent is
   * private and not selected too (sharing never reaches upward, C35); the
   * parent may be ARCHIVED and so absent from the list, which is why it
   * rides on the row rather than being looked up among the rows.
   */
  parentRef: { number: number; visibility: "INTERNAL" | "CLIENT_VISIBLE" } | null;
  archivedAt: Date | null;
  checklistTotal: number;
  checklistDone: number;
  /** Live documents anchored to this item (2W-A) — the backlog's paperclip. */
  attachmentCount: number;
  /**
   * The item's labels in `compareLabelNames` order — the board card's and
   * the backlog row's chips (`display.labels`, UI.md §5.3).
   *
   * INTERNAL-ONLY, like every other word on this projection. A label is
   * on the never-list (UI.md §11) and `labels` is on
   * `PORTAL_FORBIDDEN_COLUMNS`, which is safe here for the same reason
   * `stateName`, `priority`, `estimateMinutes` and `assigneeMemberId`
   * already are: `listItems` is a MEMBER read, gated on `work_item:view`
   * and run under the member principal. The portal gets its own
   * `portal.ts` projection, and the forbidden-columns grep is what will
   * catch it if that one ever reaches for this field.
   */
  labels: LabelEntry[];
  /**
   * The rhythm when this task HOLDS a repeat — the newest of its series,
   * the one the next copy is made from (slice 127b: the board card's and the
   * backlog row's repeat marker). Null for every other task, older copies
   * included. INTERNAL-only like the rest of this projection; the portal's
   * forbidden-columns test lists it.
   */
  repeatRhythm: RepeatRhythm | null;
};

export type WorkflowStateEntry = {
  id: string;
  /** RAW — `null` while the state still wears its seeded default; see `ItemListEntry.stateName`. */
  name: string | null;
  seedKey: StateSeedKey | null;
  category: string;
  isHidden: boolean;
  isDefault: boolean;
  wipLimit: number | null;
  requiresApproval: boolean;
};

export type ItemList = {
  items: ItemListEntry[];
  /**
   * The project's portal switch (slice 72): the selection bar's share and
   * make-private questions say what they will do, and with the portal off
   * the client sees nothing either way. And (slice 73) whether the
   * backlog's create row and the board column's "+" offer "Client can see"
   * at all (`rootCreateVisibility`) — a safety-relevant reader. Read after
   * the batch, in sequence.
   */
  portalEnabled: boolean;
  states: WorkflowStateEntry[];
  members: { id: string; name: string }[];
  caps: {
    canCreate: boolean;
    canEdit: boolean;
    canChangeVisibility: boolean;
    canDelete: boolean;
    canApprove: boolean;
    /**
     * `work_item:triage` AND `work_item:triage_decline` — a board card's
     * and a backlog row's "Cancel and reply…" is a control, and the bulk
     * bar's greyed-out Cancelled says where to go instead (C29b). The
     * panel's `ItemDetailCaps.endRequest` is the same conjunction, for
     * the same reason: `triageItem` demands both codes and they
     * supplement rather than nest, so a custom role holding only the
     * second would otherwise be offered a verb whose every press is
     * refused.
     */
    canEndRequest: boolean;
    /** `workflow:manage` — the board's "Edit stages" link (slice 123). */
    canManageStages: boolean;
  };
};

/**
 * `ItemList` after a SERVER PAGE has resolved every state name into the
 * viewer's language (DATA_MODEL §6.14). This is what every client
 * component takes: the nullable pair never reaches the UI, so no
 * component has to know the translate-until-renamed rule exists.
 */
/**
 * A workflow state after a SERVER PAGE has resolved its name.
 *
 * `ResolvedItemList.states` already WAS exactly this shape, spelled as
 * an inline `Omit`; naming it is what lets a states-ONLY read (the item
 * panel's) type honestly, with no cast and no second model. `WorkState`
 * in `work-view/model.ts` still derives from `ResolvedItemList`, so
 * every existing consumer is untouched.
 */
export type ResolvedWorkflowState = Omit<WorkflowStateEntry, "name" | "seedKey"> & {
  name: string;
};

/** A row's RAW state pair (see `ItemListEntry.stateName`) — what `resolveRowState` strips. */
type RawStateRow = { stateName: string | null; stateSeedKey: StateSeedKey | null };

/** The row with its state pair resolved to display text — the ONE shape a client component sees. */
export type ResolvedRow<T extends RawStateRow> = Omit<T, "stateName" | "stateSeedKey"> & { stateName: string };

/**
 * The ONE row-resolving pass (its twin for states is `resolveStates`):
 * the raw pair is STRIPPED, not merely overwritten, so a resolved row
 * is one no client component can mis-read, and nothing downstream has
 * to know the translate-until-renamed rule exists.
 */
export const resolveRowState = <T extends RawStateRow>(row: T, t: (key: StateSeedKey) => string): ResolvedRow<T> => {
  const { stateName, stateSeedKey, ...rest } = row;
  return { ...rest, stateName: stateLabel({ name: stateName, seedKey: stateSeedKey }, t) };
};

export type ResolvedItemList = Omit<ItemList, "items" | "states"> & {
  items: ResolvedRow<ItemListEntry>[];
  states: ResolvedWorkflowState[];
};

/** The ONE state-resolving pass, shared by the list and the panel reads. */
export const resolveStates = (
  states: readonly WorkflowStateEntry[],
  t: (key: StateSeedKey) => string,
): ResolvedWorkflowState[] =>
  states.map(({ name, seedKey, ...state }) => ({
    ...state,
    name: stateLabel({ name, seedKey }, t),
  }));

/**
 * Resolve both name-bearing shapes in one pass, at the page boundary.
 * Takes the translator as a plain function so this module still imports
 * no next-intl — it also runs in dbtests and in a server action, where
 * there is no request locale to resolve against.
 */
export function resolveStateNames(
  data: ItemList,
  t: (key: StateSeedKey) => string,
): ResolvedItemList {
  return {
    ...data,
    items: data.items.map((item) => resolveRowState(item, t)),
    states: resolveStates(data.states, t),
  };
}

/** The minimal ordered list (UI: Backlog tab). Done/cancelled included —
 * the slice list is small; hide-done toggles arrive with the full UX. */
export async function listItems(
  ctx: WorkCtx,
  projectId: string,
  opts?: { includeArchived?: boolean },
): Promise<ItemList> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:view");
    await assertInScope(tx, ctx.actor, { projectId });
    await ensureProjectStates(tx, ctx.tenantId, projectId);

    // FOUR LEGS, AND IT WAS EIGHT (C29b). Five of them were `isAuthorized`
    // calls, each resolving the same member's roles with its own query —
    // the shape AGENTS.md's worst standing trap is about: Prisma over the
    // `pg` adapter does not serialise the legs of a `Promise.all` on an
    // interactive transaction's one connection, and a loser can resolve
    // `undefined` in a function nobody touched. They are ONE
    // `authorizedCodes` resolution now, the panel's shape, and the
    // triage pair C29b needs rides on it for free. Do not grow this
    // batch: a new read inside this transaction goes AFTER it, in
    // sequence (`getItemDetail`'s contacts read says why, measured).
    const [items, states, members, held] =
      await Promise.all([
        tx.workItem.findMany({
          where: {
            tenantId: ctx.tenantId,
            projectId,
            deletedAt: null,
            ...(opts?.includeArchived ? {} : { archivedAt: null }),
          },
          orderBy: { rank: "asc" },
          select: {
            id: true,
            number: true,
            title: true,
            type: true,
            // Slice 6b: the board and the bulk bar need it to stop
            // offering a cancelled state for a REQUEST (see the type).
            kind: true,
            stateId: true,
            stateCategory: true,
            priority: true,
            estimateMinutes: true,
            targetDate: true,
            visibility: true,
            assigneeMemberId: true,
            assigneeContactId: true,
            rootId: true,
            parentId: true,
            archivedAt: true,
            checklistTotal: true,
            checklistDone: true,
            state: { select: { name: true, seedKey: true } },
            assigneeMember: { select: { user: { select: { name: true } } } },
            // The contact's NAME only — the same one-column join the
            // member above takes. Not `email`, not `portalStatus`: a
            // board card says who holds the task and nothing else about
            // them (`ItemListEntry`'s note on the pair).
            assigneeContact: { select: { name: true } },
            // The parent's number and visibility — the bar's refuse-up
            // (see `ItemListEntry.parentRef`). A join on this leg, not a
            // new leg.
            parent: { select: { number: true, visibility: true, deletedAt: true } },
            // Slice 127b: the rhythm when this task holds a repeat — the
            // card's and row's marker. A join on this leg, not a new leg.
            repeatHeld: { select: { rhythm: true } },
          },
        }),
        tx.workflowState.findMany({
          where: { tenantId: ctx.tenantId, projectId },
          orderBy: { rank: "asc" },
          select: { id: true, name: true, seedKey: true, category: true, isHidden: true, isDefault: true, wipLimit: true, requiresApproval: true },
        }),
        activeMembers(tx, ctx.tenantId),
        // Gate 4 only, each answer exactly as `isAuthorized` would give
        // it — and that is enough: every code here is in the `work`
        // module, whose three other gates `requireAccess("work_item:view")`
        // passed above in this same transaction.
        authorizedCodes(tx, ctx.actor, [
          "work_item:create",
          "work_item:edit",
          "work_item:change_visibility",
          "work_item:delete",
          "work_item:approve",
          // C29b's verb, and BOTH of its codes (see `canEndRequest`).
          "work_item:triage",
          "work_item:triage_decline",
          "workflow:manage",
        ]),
      ]);

    // TWO reads over the page's ids, never a per-row query: one grouped
    // count over the document anchor index, and the labels (labels.ts).
    const ids = items.map((i) => i.id);
    const [attachmentCounts, labelsById] = await Promise.all([
      tx.document.groupBy({
        by: ["attachedToId"],
        where: {
          tenantId: ctx.tenantId,
          attachedToType: "WORK_ITEM",
          attachedToId: { in: ids },
          deletedAt: null,
        },
        _count: { _all: true },
      }),
      readLabelsByItem(tx, ctx.tenantId, ids),
    ]);
    const attachmentsById = new Map(attachmentCounts.map((c) => [c.attachedToId, c._count._all]));
    // In sequence, after both batches — never a new leg (AGENTS.md).
    const project = await tx.project.findFirst({
      where: { tenantId: ctx.tenantId, id: projectId },
      select: { portalEnabled: true },
    });

    return {
      portalEnabled: project?.portalEnabled ?? false,
      items: items.map((i) => ({
        id: i.id,
        number: i.number,
        title: i.title,
        type: i.type,
        kind: i.kind,
        stateId: i.stateId,
        stateCategory: i.stateCategory,
        // RAW, not display text: NULL means the state still wears its
        // seeded default and must render in the VIEWER's language. The
        // server page resolves the pair with stateLabel() before any
        // client component sees it — this module has no locale.
        stateName: i.state.name,
        stateSeedKey: i.state.seedKey,
        priority: i.priority,
        estimateMinutes: i.estimateMinutes,
        targetDate: i.targetDate,
        visibility: i.visibility,
        assigneeMemberId: i.assigneeMemberId,
        assigneeName: i.assigneeMember?.user.name ?? null,
        assigneeContactId: i.assigneeContactId,
        assigneeContactName: i.assigneeContact?.name ?? null,
        rootId: i.rootId,
        parentId: i.parentId,
        parentRef:
          i.parent && i.parent.deletedAt === null
            ? { number: i.parent.number, visibility: i.parent.visibility }
            : null,
        archivedAt: i.archivedAt,
        checklistTotal: i.checklistTotal,
        checklistDone: i.checklistDone,
        attachmentCount: attachmentsById.get(i.id) ?? 0,
        labels: labelsById.get(i.id) ?? [],
        repeatRhythm: i.repeatHeld && isRepeatRhythm(i.repeatHeld.rhythm) ? i.repeatHeld.rhythm : null,
      })),
      states,
      members,
      caps: {
        canCreate: held.has("work_item:create"),
        canEdit: held.has("work_item:edit"),
        canChangeVisibility: held.has("work_item:change_visibility"),
        canDelete: held.has("work_item:delete"),
        canApprove: held.has("work_item:approve"),
        canEndRequest: held.has("work_item:triage") && held.has("work_item:triage_decline"),
        canManageStages: held.has("workflow:manage"),
      },
    };
  });
}

/**
 * Who can be assigned — the ONE read behind the backlog's assignee cell,
 * the board's lanes and the panel's `A` picker, so the three offer the
 * same people in the same order. ACTIVE members, by the day they joined;
 * the id breaks a tie, because members provisioned in one transaction
 * share a `joinedAt` and the picker's ordinal test ids must name one
 * person on every surface.
 */
async function activeMembers(tx: TenantDb, tenantId: string): Promise<{ id: string; name: string }[]> {
  const rows = await tx.member.findMany({
    where: { tenantId, status: "ACTIVE" },
    select: { id: true, user: { select: { name: true } } },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
  });
  return rows.map((m) => ({ id: m.id, name: m.user.name }));
}

/**
 * The "New task" form's Person list (slice 129, C106 (c)) — `activeMembers`,
 * the panel's own list, so the form offers the people the panel would.
 * Asked of a member who may create AND edit: the form offers the field to
 * no one else, and `createItem` asks both before it sets it.
 */
export async function listAssignableMembers(ctx: WorkCtx): Promise<{ id: string; name: string }[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:create");
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    return activeMembers(tx, ctx.tenantId);
  });
}

/** The project's phases, as the `M` picker lists them (§6.5). */
export type MilestoneStatus = StatusValue<"milestoneStatus">;

/**
 * One row of the `M` picker (UI.md §5.2): the project's milestones by
 * rank. `dueAt` is the row's `meta` — the datum that tells "Sprint 3"
 * from "Sprint 4" — and the milestone's own visibility is deliberately
 * absent: nothing renders it here, and a phase's chip belongs on the
 * timeline, where a member actually changes it.
 */
export type MilestoneEntry = {
  id: string;
  name: string;
  status: MilestoneStatus;
  dueAt: Date | null;
};

/**
 * The project's phases for the `M` picker — by RANK, which is the one
 * order the timeline shows them in (`projects/milestones.ts`), so the
 * picker and the timeline can never disagree about what comes after
 * what. Every milestone, terminal ones included: which of them may be
 * chosen is `milestonePickerTargets`' rule, applied where the rows are
 * built, so the read stays a read.
 */
async function projectMilestones(
  tx: TenantDb,
  tenantId: string,
  projectId: string,
): Promise<MilestoneEntry[]> {
  return tx.milestone.findMany({
    where: { tenantId, projectId },
    orderBy: { rank: "asc" },
    select: { id: true, name: true, status: true, dueAt: true },
  });
}

/**
 * ONE item, by its human number, for the item panel (peek and full
 * page). The panel does NOT read its item out of a list any more: a list
 * is filtered (the board drops archived items, the backlog drops them
 * unless asked), so an item could be addressed and not found for reasons
 * that had nothing to do with permission. Archived items ARE returned —
 * a soft-deleted one never is.
 */
// `labels` is omitted with `type` and `priority`, and for the same kind
// of reason: the panel has a RICHER labels shape of its own
// (`ItemDetailResult.labels` — applied plus the vocabulary it may pick
// from), so the list's chip array would be a second, thinner copy of
// the same fact on the same read. One surface, one source.
// `repeatRhythm` is the list's marker; the panel reads the whole setting
// (`ItemDetailResult.repeat`).
export type ItemDetail = Omit<ItemListEntry, "type" | "priority" | "labels" | "repeatRhythm"> & {
  // Closed unions, not the list's open strings: the panel interpolates
  // them straight into message keys (`states.workItemType.${type}`),
  // which next-intl can only type against the catalogue when the value
  // is closed — a cast there would silence the check instead.
  type: "EPIC" | "TASK" | "SUBTASK";
  kind: "TASK" | "BUG" | "REQUEST";
  priority: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  depth: number;
  startDate: Date | null;
  /**
   * "Follows ACME-12" — null at the root, and null when the parent is
   * soft-deleted. Its VISIBILITY decides the `V` rail row (slice 72): a
   * task under a PRIVATE parent cannot be shared (child ≤ parent, the
   * tree trigger), so the rail draws the chip as text with the reason
   * instead of offering "Client can see" for the database to refuse.
   * Capped by the parent, never tracking it — inheritance is a default at
   * creation (DATA_MODEL §6.14).
   */
  parent: { id: string; number: number; title: string; visibility: "INTERNAL" | "CLIENT_VISIBLE" } | null;
  /**
   * The item's phase (§6.5). Name and STATUS: the rail's trigger draws
   * the status glyph exactly as the `M` picker's rows do. NOT the
   * milestone's own visibility — nothing renders it, and a picker row
   * is not a class-B row of the timeline (the milestone's chip lives on
   * the timeline, which is where a member changes it).
   */
  milestone: { id: string; name: string; status: MilestoneStatus } | null;
  /**
   * WHETHER THE CLIENT COULD SEE THIS AT ALL — the project's portal
   * switch, trigger-fanned onto the row (`portal_gate` is
   * `client_id = app.client_id AND visibility = 'CLIENT_VISIBLE' AND
   * portal_enabled`).
   *
   * The panel's portal-off sentences read it: the `A` picker's warning,
   * the `V` picker's note, and the Subtasks add row's hint (slice 73).
   * (The LIST carries the project's own switch — `ItemList.portalEnabled`.)
   * Until slice 74 closes the stamp race (C40) this copy can disagree
   * with the project's switch, in either direction, for a row inserted
   * while the switch was being flipped. (Since slice 74, 2026-09-28, it
   * can disagree in ONE direction only, and transiently: a row written
   * while a switch is in flight is stamped FALSE — fail closed — until
   * its own commit-time heal or the switch's reconcile re-derives it, or,
   * in the recorded residuals, until the project is next switched. So
   * the panel can say the client cannot see a task they will see a
   * moment later; never the reverse.) Marking a task CLIENT_VISIBLE on
   * a portal-off project has always been allowed — `changeItemVisibility`
   * has never consulted this column, because visibility is the ROW's flag
   * and the portal switch is the PROJECT's — so handing a task to a
   * contact there is allowed too, for consistency with its sibling flip.
   * What must not happen is the panel saying "the client can now see
   * this" when the project's portal is off and they cannot. Two
   * sentences, and this column picks which.
   */
  portalEnabled: boolean;
  /** The stored ProseMirror document (ARC-19) — null when there is none. */
  description: unknown;
  /**
   * What the editor sends back with its next save. NOT `updatedAt`: a
   * rank move bumps that, and the panel would refuse a save because a
   * colleague dragged the card (description.ts).
   */
  descriptionToken: string;
  /** It began as a request the client sent through the portal, so part of the description may be their own words. Their page does not show it to them again. */
  fromClient: boolean;
};

/**
 * What the panel's controls are gated on — all of them from ONE
 * `authorizedCodes` resolution (`getItemDetail`); before that each cap
 * was an `isAuthorized` call with its own query, which is why the slice-2
 * review dropped five caps nobody read.
 * `approve` joins `edit` because the State picker cannot be drawn
 * without it (`enterableStates` needs it to decide whether the gated
 * Done is a target); `changeVisibility` (slice 7) because the `V`
 * picker is a control only for a member who holds it; `create` (slice
 * 9) for the Subtasks add row; `comment` (slice 10) for the composer.
 * The per-COMMENT caps (edit, delete, visibility — own or any) are
 * stamped on each comment row by `readItemComments`, which knows the
 * author; they are not here.
 *
 * Folded into one object with slice 10 (a review disposition of slice
 * 9): five flat booleans beside a sixth was the point at which the
 * flat shape stopped being the simpler one.
 */
export type ItemDetailCaps = {
  /** `work_item:edit` — the description and the properties are editable. */
  edit: boolean;
  /** `work_item:approve` — a gated state is a legal target. */
  approve: boolean;
  /** `work_item:change_visibility` — the `V` picker is a control. */
  changeVisibility: boolean;
  /** `work_item:create` — the Subtasks add row is a control. */
  create: boolean;
  /** `comment:create` — the composer is rendered. */
  comment: boolean;
  /**
   * `comment:create` AND `member:view` — the composer's `@` offers teammates
   * (slice 125; `listMentionable` asks both, so a custom role without the
   * member list gets a plain `@`, never a list that can only fail).
   */
  mention: boolean;
  /** `label:manage` — the `L` picker offers to create a label from the typed text. */
  manageLabels: boolean;
  /**
   * `work_item:triage` AND `work_item:triage_decline` — the request
   * band's "Cancel and reply" is a control (C29). BOTH, because
   * `triageItem` requires both and they supplement rather than nest.
   * Named for the ACT rather than the codes, because the panel draws it
   * only on a `kind = REQUEST` row that is still live and not archived:
   * on anything else there is nothing to end.
   */
  endRequest: boolean;
  /**
   * `work_item:edit` AND `work_item:create` — the Repeat row is a control
   * (slice 127, `setItemRepeat`): a repeat is a standing instruction to
   * create tasks.
   */
  repeat: boolean;
};

export type ItemDetailResult = {
  item: ItemDetail;
  /** RAW pair, by rank — the module has no locale. */
  states: WorkflowStateEntry[];
  caps: ItemDetailCaps;
  /** The `A` picker's rows: ACTIVE members, in the order the list surfaces use. */
  members: { id: string; name: string }[];
  /**
   * The `A` picker's OTHER rows — the client's own people, offered
   * under their own heading (Phase 3 slice 6c). One picker and not two,
   * because the database holds at most one assignment
   * (`work_item_single_assignee`): "who is doing this" has one answer,
   * and a second control beside the first would be a second answer the
   * row cannot store.
   *
   * ONLY THOSE WHO COULD ACTUALLY DO SOMETHING WITH IT — `ACTIVE` or
   * `INVITED`, the allowlist `assignItemToContact` refuses everything
   * outside. A picker that offered a `NO_ACCESS` contact (the column's
   * DEFAULT, and what every contact on a live tenant holds until the
   * invite flow ships) would be a row whose only outcome is a refusal.
   *
   * EMPTY for a member who cannot edit, and for one who does not hold
   * `client:view` — the same code the client's own card is read under,
   * and these are its rows. Empty is not a denial: the picker simply
   * has no such group and the rail still names whoever holds the task.
   */
  contacts: { id: string; name: string }[];
  /** The `M` picker's rows: the project's milestones by rank — empty for a member who cannot edit. */
  milestones: MilestoneEntry[];
  /** The task's labels and the vocabulary it may pick from (labels.ts) — `offered` empty for a member who cannot edit. */
  labels: ItemLabels;
  /** The newest page of the item's history (slice 8) — or the page `activityBefore` asked for. */
  activity: ItemActivityPage;
  /** The item's live children by rank, with the meter's counts (subtasks.ts) — empty for a SUBTASK, which has none by construction. */
  subtasks: ItemSubtasks;
  /** The item's live comments, oldest first, each with its own caps (comments.ts, slice 10). */
  comments: ItemComments;
  /** Whether it repeats, or is an older copy of a task that does (repeat.ts, slice 127). */
  repeat: ItemRepeat;
};

/** `ItemDetail` with the state pair resolved — see `ResolvedItemList`. */
export type ResolvedItemDetail = ResolvedRow<ItemDetail>;

/** A subtask row with its state pair resolved. */
export type ResolvedSubtaskEntry = ResolvedRow<SubtaskEntry>;

/** `ItemSubtasks` after the page boundary has resolved every state name. */
export type ResolvedItemSubtasks = Omit<ItemSubtasks, "rows"> & { rows: ResolvedSubtaskEntry[] };

/** `ItemDetailResult` after the page boundary has resolved every name. */
export type ResolvedItemDetailResult = Omit<ItemDetailResult, "item" | "states" | "subtasks"> & {
  item: ResolvedItemDetail;
  states: ResolvedWorkflowState[];
  subtasks: ResolvedItemSubtasks;
};

/** The detail twin of `resolveStateNames`: strips every raw pair at the page boundary. */
export function resolveItemDetail(
  result: ItemDetailResult,
  t: (key: StateSeedKey) => string,
): ResolvedItemDetailResult {
  return {
    ...result,
    item: resolveRowState(result.item, t),
    states: resolveStates(result.states, t),
    subtasks: { ...result.subtasks, rows: result.subtasks.rows.map((row) => resolveRowState(row, t)) },
  };
}

export async function getItemDetail(
  ctx: WorkCtx,
  projectId: string,
  number: number,
  opts: {
    /** One of the item's own activity row ids: the history page strictly older than it. Anything else is the newest page. */
    activityBefore?: string | null;
  } = {},
): Promise<ItemDetailResult> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:view");
    await assertInScope(tx, ctx.actor, { projectId });
    const row = await tx.workItem.findFirst({
      where: { tenantId: ctx.tenantId, projectId, number, deletedAt: null },
      select: {
        id: true,
        clientId: true,
        number: true,
        title: true,
        type: true,
        kind: true,
        depth: true,
        stateId: true,
        stateCategory: true,
        priority: true,
        estimateMinutes: true,
        startDate: true,
        targetDate: true,
        visibility: true,
        // THE PROJECT'S MASTER SWITCH, as this row carries it: the
        // `project_portal_enabled_fanout` trigger writes it, and
        // `work_item`'s `portal_gate` ANDs it with the row's own
        // visibility. The panel needs it to tell the truth about what
        // handing a task to a contact DOES — see `ItemDetail`.
        portalEnabled: true,
        assigneeMemberId: true,
        assigneeContactId: true,
        rootId: true,
        parentId: true,
        archivedAt: true,
        checklistTotal: true,
        checklistDone: true,
        // The panel is the only surface that loads the document; the list
        // reads must never select it (a board is 200 descriptions).
        description: true,
        descriptionText: true,
        source: true,
        state: { select: { name: true, seedKey: true } },
        assigneeMember: { select: { user: { select: { name: true } } } },
        assigneeContact: { select: { name: true } },
        parent: { select: { id: true, number: true, title: true, visibility: true, deletedAt: true } },
        milestone: { select: { id: true, name: true, status: true } },
      },
    });
    if (!row) deny("NOT_FOUND");
    // All six in parallel, inside the transaction `requireAccess` +
    // `assertInScope` already opened.
    //
    // `ensureProjectStates` is deliberately NOT called here: `createItem`
    // seeds a project's states, so an EXISTING item implies existing
    // states, and turning the panel's only GET into a write would also
    // owe a Phase-3 answer for the contact principal. If the read ever
    // does come back empty, the panel degrades to plain text rather
    // than rendering a picker with nothing in it.
    const [attachmentCount, held, states, activityPage, subtasks] = await Promise.all([
      tx.document.count({
        where: {
          tenantId: ctx.tenantId,
          attachedToType: "WORK_ITEM",
          attachedToId: row!.id,
          deletedAt: null,
        },
      }),
      // Every cap the panel gates on, from ONE resolution of the member's
      // permissions (`authorizedCodes` — each answer exactly as
      // `isAuthorized` would give it). Nine separate calls resolved the
      // same roles nine times, serially on this transaction's connection.
      authorizedCodes(tx, ctx.actor, [
        "work_item:edit",
        "work_item:approve",
        "work_item:change_visibility",
        "work_item:create",
        "comment:create",
        "comment:edit_any",
        "comment:delete",
        "comment:change_visibility",
        "label:manage",
        // C29's verb, and BOTH of its codes. `triageItem` runs
        // `requireAccess("work_item:triage")` and then, for DECLINE,
        // `requireAccess("work_item:triage_decline")` — they SUPPLEMENT
        // rather than nest, and a first cut of this gated on the second
        // alone, calling it "the stricter of the two". It is not: the
        // subset only holds in the seeded templates. `setRolePermissions`
        // applies arbitrary per-code changes to a custom role with no
        // dependency map, so a tenant who clones Manager, revokes
        // `work_item:triage` (they do not want that person answering the
        // lane) and keeps `work_item:triage_decline` would get a band on
        // every request and FORBIDDEN on every press. Found by a fresh
        // review. Founder decision 2026-09-23: stopping agreed work and
        // writing the client the reason is a delivery lead's act.
        "work_item:triage",
        "work_item:triage_decline",
        // Not a cap the panel gates a control on — it gates the `A`
        // picker's CLIENT group, which is a list of `Contact` rows and
        // therefore the client card's own code (`getClient`).
        "client:view",
        // Slice 125: with `comment:create`, the `@` list (`mention`).
        "member:view",
      ]),
      tx.workflowState.findMany({
        where: { tenantId: ctx.tenantId, projectId },
        orderBy: { rank: "asc" },
        // IDENTICAL to listItems' select above, so the board's states and
        // the panel's cannot drift into two shapes.
        select: { id: true, name: true, seedKey: true, category: true, isHidden: true, isDefault: true, wipLimit: true, requiresApproval: true },
      }),
      // The Activity section's page (activity.ts): one bounded read, in
      // the same transaction and behind the same scope check as the item
      // — never a second entry point that could answer for an item this
      // read refused.
      readItemActivity(tx, ctx.tenantId, row!.id, row!.clientId, projectId, opts.activityBefore),
      // The Subtasks section's rows (subtasks.ts), under the same rule. A
      // level with no children (`childTypeOf`: a SUBTASK) is skipped
      // rather than read to return nothing.
      childTypeOf(row!.type) === null
        ? Promise.resolve({ rows: [], done: 0, total: 0 } satisfies ItemSubtasks)
        : readItemSubtasks(tx, ctx.tenantId, row!.id),
    ]);
    // A copy's other end, named only within this project (slice 129) — in
    // SEQUENCE after the batch, never a leg of it (the one-connection trap).
    const activity = await nameMoveRefs(
      tx,
      ctx,
      await nameCopyRefs(tx, ctx.tenantId, projectId, activityPage),
    );
    const canEdit = held.has("work_item:edit");
    // The `A` picker's rows — read only for a member who can edit: a
    // viewer's panel renders the assignee as text and never lists anyone.
    // The Comments section's rows (comments.ts), behind the same scope
    // check as the item, with the reading member's own caps stamped on
    // each row — the section never decides who may edit what.
    const [members, milestones, labels, comments] = await Promise.all([
      canEdit ? activeMembers(tx, ctx.tenantId) : Promise.resolve([]),
      // Same rule as the members: a viewer's panel renders the phase as
      // text and never lists the project's others.
      canEdit ? projectMilestones(tx, ctx.tenantId, projectId) : Promise.resolve([]),
      // The task's labels always; the vocabulary under the same rule.
      readItemLabels(tx, ctx.tenantId, { id: row!.id, projectId }, canEdit),
      readItemComments(tx, ctx.tenantId, row!, ctx.actor.memberId, {
        create: held.has("comment:create"),
        editAny: held.has("comment:edit_any"),
        deleteAny: held.has("comment:delete"),
        changeVisibility: held.has("comment:change_visibility"),
      }),
    ]);
    /**
     * THE `A` PICKER'S CLIENT GROUP — the item's OWN client's people,
     * gated on the client card's own code.
     *
     * **SEQUENTIAL, AND NOT A FIFTH LEG OF THE BATCH ABOVE, and that is
     * measured rather than cautious.** Written as a fifth concurrent
     * `Promise.all` leg this read made `readItemComments` — a function
     * this slice never touched — throw `Cannot read properties of
     * undefined (reading 'length')` on its own `findMany`, in one test
     * out of a full file and never when that test was run alone. Prisma
     * over the `pg` driver adapter does not serialise concurrent
     * statements inside an INTERACTIVE transaction (`pg` says so itself:
     * "Calling client.query() when the client is already executing a
     * query is deprecated"), so the legs of a `Promise.all` share one
     * connection and a loser can resolve `undefined`. The batch above
     * has been four legs since it was written; four is what it is known
     * to survive. **Do not grow it. A new read inside this transaction
     * goes here, in sequence.**
     *
     * **THE GATE IS `client:view`, AND THE SCOPE IS THE ROW'S.** The
     * first cut also wrapped this in an `assertInScope({ clientId,
     * lifted: true })`, and two independent reviews reached the same
     * conclusion from opposite directions: it can never deny, and it
     * costs a whole extra scope resolution on every panel open.
     * `resolveScope` is documented as NOT cached, so each call is
     * `effectivePermissions` plus two `findMany`s (three, for a member
     * with any direct client) — and it could only ever say yes, because
     * `resolveScope` lifts `liftedClientIds` from every `MemberProject`
     * row's own `project.clientId`: any project that passed the
     * `assertInScope({ projectId })` above already puts its client in
     * `direct ∪ lifted`, and `client:view_all` degrades the call to an
     * existence probe. *(It was also, by accident, what kept this read
     * out of the batch — which is how the race above stayed hidden
     * until the review asked for the assertion to go.)*
     *
     * What makes the read sound is not a second assertion but WHERE the
     * client id comes from: `row!.clientId`, off the item this function
     * scope-asserted above, in this same transaction. That is slice 52's
     * lesson satisfied rather than evaded — its bug was a lookup whose
     * scope lived two call sites and a trigger away, and this one is a
     * local `const`. A future reader must not take the permission check
     * for a scope check: move this read away from `row` and it needs its
     * own scope again.
     */
    const contacts =
      canEdit && held.has("client:view")
        ? await tx.contact.findMany({
            where: {
              tenantId: ctx.tenantId,
              clientId: row!.clientId,
              portalStatus: { in: [...ASSIGNABLE_PORTAL_STATUSES] },
            },
            // The order the client's own card lists them in.
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true, name: true },
          })
        : [];
    // The Repeat row (slice 127): two class-A rows and the newest task's
    // number — in sequence, after the batches, for the reason above.
    const repeat = await readItemRepeat(tx, ctx.tenantId, { id: row!.id, projectId });
    const item = row!;
    return {
      item: {
        id: item.id,
        number: item.number,
        title: item.title,
        type: item.type,
        kind: item.kind,
        depth: item.depth,
        stateId: item.stateId,
        stateCategory: item.stateCategory,
        // RAW pair, resolved by the page (resolveItemDetailState).
        stateName: item.state.name,
        stateSeedKey: item.state.seedKey,
        priority: item.priority,
        estimateMinutes: item.estimateMinutes,
        startDate: item.startDate,
        targetDate: item.targetDate,
        visibility: item.visibility,
        portalEnabled: item.portalEnabled,
        assigneeMemberId: item.assigneeMemberId,
        assigneeName: item.assigneeMember?.user.name ?? null,
        assigneeContactId: item.assigneeContactId,
        assigneeContactName: item.assigneeContact?.name ?? null,
        rootId: item.rootId,
        parentId: item.parentId,
        parentRef:
          item.parent && item.parent.deletedAt === null
            ? { number: item.parent.number, visibility: item.parent.visibility }
            : null,
        archivedAt: item.archivedAt,
        checklistTotal: item.checklistTotal,
        checklistDone: item.checklistDone,
        attachmentCount,
        // A parent that was soft-deleted is no reference to show: the
        // panel would link a key that 404s.
        parent:
          item.parent && item.parent.deletedAt === null
            ? { id: item.parent.id, number: item.parent.number, title: item.parent.title, visibility: item.parent.visibility }
            : null,
        milestone: item.milestone,
        // A client's request sent before slice 139 was stored as text alone.
        // The token stays the stored null's: the first save writes the document.
        description:
          item.description ??
          (item.source === "PORTAL" && item.descriptionText ? portalCommentDoc(item.descriptionText) : null),
        descriptionToken: descriptionToken(item.description ?? null),
        fromClient: item.source === "PORTAL",
      },
      states,
      caps: {
        edit: canEdit,
        approve: held.has("work_item:approve"),
        changeVisibility: held.has("work_item:change_visibility"),
        create: held.has("work_item:create"),
        comment: held.has("comment:create"),
        mention: held.has("comment:create") && held.has("member:view"),
        manageLabels: held.has("label:manage"),
        endRequest:
          held.has("work_item:triage") && held.has("work_item:triage_decline"),
        repeat: canEdit && held.has("work_item:create"),
      },
      members,
      contacts,
      milestones,
      labels,
      activity,
      subtasks,
      comments,
      repeat,
    };
  });
}

/** What a create stored — its own row's values, read back after the insert. */
export type ItemCreated = {
  id: string;
  number: number;
  /**
   * The visibility the row was BORN with, which for a child can be lower
   * than what was asked (the clamp below) — so every surface's "the
   * client can see it" is said from this, never from its own pick.
   */
  visibility: "INTERNAL" | "CLIENT_VISIBLE";
  /** The row's stamped portal switch — the fact `portal_gate` reads (`ItemDetail.portalEnabled`). */
  portalEnabled: boolean;
};

/**
 * Title-only create (UI rule 2): lands in the default state — or the
 * given state of the same project (a board column's "+") — at the
 * bottom of the list. The tree trigger has the last word on nesting,
 * translated by `guarded`.
 *
 * VISIBILITY AT BIRTH (Phase 3 slice 73; UI.md rule 10, §5.4; founder
 * decisions (8) of 2026-09-12, C38 and C39 of 2026-09-28):
 *   · A TOP-LEVEL task is born INTERNAL unless asked otherwise — the
 *     worst-bug default. Asking for CLIENT_VISIBLE is a share, so it
 *     takes `work_item:change_visibility` (C38: only people who can
 *     share tasks may create one the client sees from the start), and
 *     the service enforces it; hiding the option is only the courtesy.
 *   · A CHILD is born with its parent's visibility, or LOWER — never
 *     higher (the tree trigger's `WORK_TREE_CHILD_VISIBILITY` is the
 *     belt). Lowering at birth is `work_item:create` alone: it is the
 *     lever decision (8) gave the member who cannot lower it afterwards.
 *     A CLIENT_VISIBLE ask under a parent that went private after the
 *     member's render is CLAMPED to INTERNAL, never refused: the child is
 *     "born with its parent's visibility", and a refusal would refuse
 *     every retry from the stale surface until a refresh. The answer
 *     carries what was stored, so the surface can say so.
 *   · Omitted, a child inherits — service callers, the seed and the
 *     dbtests, which is exactly the behaviour before slice 73. The
 *     member's surfaces always send what they SHOW.
 * The share at birth is audited on `work_item.created` itself, whose
 * metadata carries the STORED visibility (the `document.created`
 * precedent) — never a second `work_item.visibility_changed`: a birth
 * has no `from`, and every actor of that event holds the code today.
 * No comment is raised (follow-task.ts: creation is not a raise), and
 * the portal switch is not consulted — visibility is the row's flag,
 * the switch is the project's (`changeItemVisibility`'s rule).
 *
 * FIELDS AT BIRTH (slice 129, founder decision C106 (c) — the "New task"
 * form): a description as PLAIN TEXT, a member assignee, a priority and a
 * due date. Setting any of them is editing, so it asks `work_item:edit` as
 * well (the repeat setting's edit + create precedent); the assignee must be
 * an ACTIVE member — `assignItem`'s rule, and the panel's list. The text
 * becomes a document (`descriptionFromText`) only AFTER both codes were
 * asked — never parsed for a caller who may not set it (both reviews' LOW:
 * the standing "before any gate" trap). Born with them: no history row per
 * field but the assignee's (the copier's precedent), the assignee is told,
 * and the audit row names the fields set — never their values.
 */
export type ItemBirthFields = {
  /** Plain text, made a description here (`descriptionFromText`); blank is no description. */
  readonly descriptionText?: string;
  readonly assigneeMemberId?: string;
  readonly priority?: Priority;
  /** A date column's UTC midnight (`dateColumn`). */
  readonly targetDate?: Date;
};

export async function createItem(
  ctx: WorkCtx,
  input: {
    projectId: string;
    title: string;
    parentId?: string;
    stateId?: string;
    /** What the member's surface showed; omitted = inherit (see above). */
    visibility?: "INTERNAL" | "CLIENT_VISIBLE";
    /** Slice 129: what the "New task" form set (see above). Omitted = a title-only create. */
    fields?: ItemBirthFields;
  },
): Promise<ItemCreated> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => guarded(async () => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:create");
    await assertInScope(tx, ctx.actor, { projectId: input.projectId });
    // C38, decided BEFORE any lock: a refused top-level share waits on
    // nothing — not on the counter row, not on the project's queue — so
    // it never queues behind a colleague's move or the portal fan-out.
    // Awaited in sequence, never a batch leg (authz-batches.test.ts). A
    // child's CLIENT_VISIBLE is not a share (it can never exceed its
    // parent) and never asks for the code.
    if (!input.parentId && input.visibility === "CLIENT_VISIBLE") {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:change_visibility");
    }
    // Slice 129: the fields set at birth — decided before any lock, as the
    // share is. A NONE priority or an empty description is no field at all.
    const fields = input.fields ?? {};
    const describing = (fields.descriptionText ?? "").trim() !== "";
    const priority = fields.priority && fields.priority !== "NONE" ? fields.priority : null;
    const asked = [
      ...(describing ? ["description"] : []),
      ...(fields.assigneeMemberId ? ["assignee"] : []),
      ...(priority ? ["priority"] : []),
      ...(fields.targetDate ? ["targetDate"] : []),
    ];
    if (asked.length > 0) await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    // Only now, with both codes asked: the gate refuses a text too long.
    const description = describing ? descriptionFromText(fields.descriptionText!) : null;
    const fieldNames = description === null ? asked.filter((n) => n !== "description") : asked;
    if (fields.assigneeMemberId) {
      const assignee = await tx.member.findFirst({
        where: { tenantId: ctx.tenantId, id: fields.assigneeMemberId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!assignee) deny("NOT_FOUND");
    }
    const project = await tx.project.findFirst({
      where: { tenantId: ctx.tenantId, id: input.projectId },
      select: { clientId: true },
    });
    if (!project) deny("NOT_FOUND");
    await ensureProjectStates(tx, ctx.tenantId, input.projectId);
    const defaultState = await tx.workflowState.findFirst({
      where: { tenantId: ctx.tenantId, projectId: input.projectId, isDefault: true },
    });
    if (!defaultState) deny("NOT_FOUND", "project has no default state");
    // A column's "+": the target state must be this project's; the row
    // is created in the default state and then TRANSITIONED by the state
    // machine, so startedAt/completedAt and the history row are exactly
    // what a drag into that column would have produced.
    const targetState =
      input.stateId && input.stateId !== defaultState!.id
        ? await tx.workflowState.findFirst({
            where: { tenantId: ctx.tenantId, projectId: input.projectId, id: input.stateId },
          })
        : null;
    if (input.stateId && input.stateId !== defaultState!.id && !targetState) deny("NOT_FOUND");

    const number = await nextCounter(tx, `work_item:${input.projectId}`);
    const id = randomUUID();

    // Bottom rank under the project's rank lock (rank-lock.ts): creates
    // serialise with each other (nextCounter() above already took the
    // tenant_counter row lock) AND with moves to the bottom, which hold
    // the same advisory lock — without it a create and a "bottom" drop
    // could mint the same key, and a create has no retry. The last row
    // may be soft-deleted: it still owns its slot under the unique index.
    await lockProjectRanks(tx, input.projectId);

    // The parent: share-locked, THEN read, so it cannot be deleted or
    // made private between the read and the insert. AFTER the counter
    // and the rank lock, never before: taken first, two quick subtasks
    // under the project's last row deadlock (both hold the parent
    // shared; one then wants the counter, the other that row FOR
    // UPDATE) — pinned by tree-guards.dbtest.ts. Under the rank lock no
    // other QUEUED writer of this project holds rows (rank-lock.ts, which
    // also lists the lockers outside the queue).
    let parent: Pick<ItemRow, "type" | "visibility"> | null = null;
    if (input.parentId) {
      // Share-locked, so the read that follows is the parent the insert
      // is checked against: it cannot be deleted or made private in
      // between (the tree trigger takes the same lock at the insert,
      // where it is then re-entrant).
      await lockItemRow(tx, ctx.tenantId, input.parentId, "SHARE");
      parent = await tx.workItem.findFirst({
        where: { tenantId: ctx.tenantId, id: input.parentId, projectId: input.projectId, deletedAt: null },
        // The two fields the child takes from it, never the whole row
        // (the standing trap: a select-less read ships the description).
        select: { type: true, visibility: true },
      });
      if (!parent) deny("NOT_FOUND");
    }
    // The tree trigger has the last word on nesting; `childTypeOf` is
    // the same rule, and a parent it says has no children is its
    // CANNOT_NEST.
    const type = parent ? (childTypeOf(parent.type) ?? "SUBTASK") : "TASK";
    // Computed EXPLICITLY, never `data: { visibility: input.visibility }`:
    // Prisma drops an undefined field and the column's INTERNAL default
    // would silently replace a child's inheritance. The child's value is
    // decided on the parent read UNDER ITS SHARE LOCK above, never a
    // probe — a stale read would turn the clamp into the trigger's
    // PARENT_NOT_VISIBLE refusal during a colleague's make-private.
    const visibility: "INTERNAL" | "CLIENT_VISIBLE" = parent
      ? (input.visibility ?? parent.visibility) === "CLIENT_VISIBLE" && parent.visibility === "CLIENT_VISIBLE"
        ? "CLIENT_VISIBLE"
        : "INTERNAL"
      : (input.visibility ?? "INTERNAL");
    const rank = await bottomRank(tx, ctx.tenantId, input.projectId);
    await tx.workItem.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        clientId: project!.clientId,
        projectId: input.projectId,
        number,
        type,
        title: input.title,
        stateId: defaultState!.id,
        stateCategory: defaultState!.category,
        parentId: input.parentId ?? null,
        rootId: id, // parent_guard derives the real root/depth
        rank,
        visibility,
        createdByMemberId: ctx.actor.memberId,
        ...(description
          ? {
              description: description.doc as object,
              descriptionText: description.text,
              checklistTotal: description.checklistTotal,
              checklistDone: description.checklistDone,
            }
          : {}),
        ...(fields.assigneeMemberId ? { assigneeMemberId: fields.assigneeMemberId } : {}),
        ...(priority ? { priority } : {}),
        ...(fields.targetDate ? { targetDate: fields.targetDate } : {}),
      },
      // INLINE, and never omitted: a select-less create returns the whole
      // row, the description it was just given included.
      select: { id: true },
    });
    const created = await tx.workItem.findFirst({ where: { tenantId: ctx.tenantId, id }, omit: { description: true, descriptionText: true } });
    await writeActivity(tx, ctx, created!, { field: "created", forceInternal: true });
    if (fields.assigneeMemberId) {
      await writeActivity(tx, ctx, created!, { field: "assignee", oldRef: null, newRef: fields.assigneeMemberId, forceInternal: true });
    }
    await record(tx, {
      action: "work_item.created",
      targetType: "WorkItem",
      targetId: id,
      // `visibility` from the RE-READ row, never the ask: a clamped
      // child's trail must not claim a share that did not happen. On
      // EVERY create — an Employee's subtask born shared under a shared
      // parent had never recorded that it was born shared at all.
      metadata: {
        number,
        projectId: input.projectId,
        type,
        visibility: created!.visibility,
        ...(fieldNames.length > 0 ? { fields: fieldNames } : {}),
      },
    });
    if (targetState) await transitionState(tx, ctx, created!, targetState, undefined, { birth: true });
    if (fields.assigneeMemberId) {
      // `emit` drops the actor: assigning oneself tells nobody.
      await notifyItemMembers(tx, ctx, created!, "work_item.assigned", new Map([[fields.assigneeMemberId, "ASSIGNEE"]]), "assigned");
    }
    return { id, number, visibility: created!.visibility, portalEnabled: created!.portalEnabled };
  }));
}

/**
 * What an inline property edit left in the row — the canonical values
 * an optimistic slice is REPLACED with (UI.md §7.2), read back through
 * the UPDATE's own `select` (its RETURNING), never echoed from the patch.
 */
export type ItemFieldsCommitted = {
  id: string;
  title: string;
  priority: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  estimateMinutes: number | null;
  /** As STORED: `@db.Date`, so UTC midnight of the day, whatever instant was sent. */
  targetDate: Date | null;
  /**
   * False when every patched field already held its value: no UPDATE, no
   * activity, `updatedAt` untouched. Compared UNDER THE ROW LOCK, against
   * the version an UPDATE would replace — so an identical edit that
   * committed while this one waited makes it false too.
   */
  changed: boolean;
};

/** Inline property edits (routine — activity, never audit). */
export async function updateItemFields(
  ctx: WorkCtx,
  itemId: string,
  patch: {
    title?: string;
    priority?: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    estimateMinutes?: number | null;
    targetDate?: Date | null;
  },
): Promise<ItemFieldsCommitted> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    // LOCKED, then read (rows.ts): every diff below is taken from the row
    // version the UPDATE replaces. Read unlocked, an edit that committed
    // while this one waited at its UPDATE left `changed` and each history
    // row's oldValue describing a version it never replaced: two LOW →
    // HIGH edits both said changed, and a shared item's due-date history
    // — a row the client reads — said "from the 15th" twice. A writer of
    // ONE work_item row: never the rank lock, never a second row.
    const item = await loadItemInScope(tx, ctx, itemId);
    const data: Record<string, unknown> = {};
    const changes: { field: string; oldValue: string | null; newValue: string | null }[] = [];
    if (patch.title !== undefined && patch.title !== item.title) {
      data["title"] = patch.title;
      changes.push({ field: "title", oldValue: item.title, newValue: patch.title });
    }
    if (patch.priority !== undefined && patch.priority !== item.priority) {
      data["priority"] = patch.priority;
      changes.push({ field: "priority", oldValue: item.priority, newValue: patch.priority });
    }
    if (patch.estimateMinutes !== undefined && patch.estimateMinutes !== item.estimateMinutes) {
      data["estimateMinutes"] = patch.estimateMinutes;
      changes.push({
        field: "estimate",
        oldValue: item.estimateMinutes?.toString() ?? null,
        newValue: patch.estimateMinutes?.toString() ?? null,
      });
    }
    if (patch.targetDate !== undefined) {
      const oldIso = item.targetDate?.toISOString().slice(0, 10) ?? null;
      const newIso = patch.targetDate?.toISOString().slice(0, 10) ?? null;
      if (oldIso !== newIso) {
        data["targetDate"] = patch.targetDate;
        changes.push({ field: "targetDate", oldValue: oldIso, newValue: newIso });
      }
    }
    if (changes.length === 0) {
      // Nothing written, and the caller is TOLD so — built from the row
      // just read, which is the truth about the item right now.
      return {
        id: item.id,
        title: item.title,
        priority: item.priority,
        estimateMinutes: item.estimateMinutes,
        targetDate: item.targetDate,
        changed: false,
      };
    }
    const row = await tx.workItem.update({
      where: { id: item.id },
      data,
      // INLINE, and never omitted: a select-less update returns the
      // WHOLE row, 512 KB description included. This is the RETURNING.
      select: { id: true, title: true, priority: true, estimateMinutes: true, targetDate: true },
    });
    for (const c of changes) await writeActivity(tx, ctx, item, c);
    return { ...row, changed: true };
  });
}

/**
 * What an assignment left in the row — the canonical values the panel's
 * `A` picker and the backlog's assignee cell replace their optimistic
 * slice with (UI.md §7.2), read back through the UPDATE's own `select`.
 */
export type AssignmentCommitted = {
  id: string;
  assigneeMemberId: string | null;
  /** The member's display name, resolved HERE so no caller joins it. */
  assigneeName: string | null;
  /**
   * False when the item already had that assignee: no UPDATE, no
   * activity, no notification. Compared UNDER THE ROW LOCK, against the
   * version an UPDATE would replace — so an identical assignment that
   * committed while this one waited makes it false too.
   */
  changed: boolean;
};

/**
 * Assign / unassign a member; assignment notifies (debounced email). A
 * routine edit: an INTERNAL activity row (`assignee` is not on the
 * portal-safe list), never an audit event.
 *
 * IT IS ALSO THE WAY A CONTACT ASSIGNEE IS REMOVED, which is why
 * `assigneeContactId` is nulled in the same statement and why the
 * no-op test below reads BOTH columns. `assignItemToContact` is the
 * other direction and the two are deliberately separate functions: a
 * contact assignment publishes the task to a client and is gated on
 * `work_item:change_visibility`, and folding that into this signature
 * would put the product's most dangerous flip behind an argument's
 * type.
 */
export async function assignItem(
  ctx: WorkCtx,
  itemId: string,
  memberId: string | null,
): Promise<AssignmentCommitted> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    // LOCKED, then read (rows.ts; slice 7 carried updateItemFields' fix
    // here). Read unlocked, an assignment that waited at its UPDATE on one
    // that committed said `changed` for a no-op, wrote a history row whose
    // oldRef named an assignee the UPDATE never replaced, and mailed a
    // member who already held the task. A writer of ONE work_item row.
    const item = await loadItemInScope(tx, ctx, itemId);
    // ONE read of the member serves both branches: the no-op answers with
    // the name of whoever holds the task — deactivated or not, still a
    // name to show — and only a REAL assignment insists on ACTIVE.
    const member = memberId
      ? await tx.member.findFirst({
          where: { tenantId: ctx.tenantId, id: memberId },
          select: { status: true, user: { select: { name: true } } },
        })
      : null;
    const assigneeName = member?.user.name ?? null;
    // **BOTH COLUMNS, AND THE SECOND HALF IS NOT DECORATION.** The
    // UPDATE below clears `assigneeContactId` too, so a task held by a
    // CONTACT and unassigned with `null` really does change — and until
    // slice 6c gave that column a writer, this test read the member
    // column alone and would have reported `changed: false`, written no
    // history row, and left the client holding the task.
    if (item.assigneeMemberId === memberId && !(memberId === null && item.assigneeContactId)) {
      // Nothing written, and the caller is TOLD so — from the row just
      // read, which is the truth about the item right now.
      return { id: item.id, assigneeMemberId: item.assigneeMemberId, assigneeName, changed: false };
    }
    if (memberId && member?.status !== "ACTIVE") deny("NOT_FOUND");
    const row = await tx.workItem.update({
      where: { id: item.id },
      data: {
        assigneeMemberId: memberId,
        assigneeContactId: null,
        // THE CLAIM GOES WITH THE ASSIGNMENT IT ANSWERS, and
        // `work_item_contact_completed_has_assignee` makes this a
        // requirement rather than a courtesy: leaving it behind writes a
        // row the CHECK refuses. A client's "I've done my part" is one
        // person's statement about one thing they were asked to do; it
        // does not survive being asked by somebody else, or not being
        // asked at all.
        contactCompletedAt: null,
      },
      // INLINE, and never omitted: a select-less update returns the
      // WHOLE row, 512 KB description included. This is the RETURNING.
      select: { id: true, assigneeMemberId: true },
    });
    // UP TO TWO ROWS, ONE PER FIELD, and never one row spanning both.
    // The first cut put the contact id into the `assignee` row's
    // `oldRef` — and `readItemActivity` resolves that field's refs
    // against the MEMBER table, so taking a task back from a client
    // rendered "unassigned Unknown" in the panel: an attribution lost
    // in the trail, eight lines from the comment in `activity.ts`
    // promising it could not happen. Both fresh reviews found it.
    if (item.assigneeContactId) {
      await writeActivity(tx, ctx, item, {
        field: "assigneeContactId",
        oldRef: item.assigneeContactId,
        newRef: null,
      });
    }
    if (item.assigneeMemberId !== memberId) {
      await writeActivity(tx, ctx, item, {
        field: "assignee",
        oldRef: item.assigneeMemberId,
        newRef: memberId,
        forceInternal: true,
      });
    }
    if (memberId) await notifyItemMembers(tx, ctx, item, "work_item.assigned", new Map([[memberId, "ASSIGNEE"]]), "assigned");
    return { id: row.id, assigneeMemberId: row.assigneeMemberId, assigneeName, changed: true };
  });
}

export type ContactAssignmentCommitted = {
  id: string;
  assigneeContactId: string;
  /** The contact's display name, resolved HERE so no caller joins it. */
  assigneeName: string;
  /** What the row's visibility is now — CLIENT_VISIBLE either way. */
  visibility: "CLIENT_VISIBLE";
  /** True when this call is what published the task to the client. */
  shared: boolean;
  /** False when that contact already held the task: nothing written. */
  changed: boolean;
};

/**
 * HAND A TASK TO A CLIENT'S CONTACT — the writer `assigneeContactId`
 * has waited for since 2W, and the member-plane half of Phase 3 slice
 * 6c. Removing a contact assignee is `assignItem(ctx, id, null)`.
 *
 * **IT IS A SHARE, AND IT IS GATED AS ONE** (founder decision,
 * 2026-09-22). `work_item_contact_assignee_visible` (a CHECK since 2W)
 * says a contact-assigned row MUST be CLIENT_VISIBLE, so handing over
 * an INTERNAL task publishes it — there is no third answer the database
 * will accept. That makes this function a route to the flip that
 * `work_item:change_visibility` (C M A) exists to govern, so on an
 * INTERNAL row it demands that code ON TOP of `work_item:edit`, exactly
 * as `work_item:approve` supplements `work_item:edit` for a gated
 * state. An EMPLOYEE can still hand over a task the client can already
 * see; what they cannot do is publish a private one by assigning it.
 *
 * *The alternative — `work_item:edit` alone — would have made the C M A
 * code a speed bump for the one outcome it governs, which is the exact
 * shape of the `work_item:triage` bug the slice-6b reviews found one day
 * earlier. The other alternative, refusing on an INTERNAL row and making
 * the member share it first, was rejected as two deliberate steps where
 * one honest one will do.*
 *
 * **THE FLIP IS THE SAME FLIP**, so it takes the same locks and writes
 * the same trail: a subtask's raise to CLIENT_VISIBLE is the one flip
 * whose trigger locks the PARENT, which makes it a two-row writer and
 * therefore a queued one (`rank-lock.ts`, THE ONE ORDER) — an unlocked
 * probe, the project's rank queue, then the locked scoped read. It
 * audits `work_item.visibility_changed` like every other share, because
 * an operator reading the log must not have to know that assignment is
 * a way to publish. `changeItemVisibility` is not CALLED — it would
 * open its own `withTenant` and re-`requireAccess` — but everything it
 * does is done here, and `guarded` maps the same trigger refusals
 * (child ≤ parent) to the same typed errors.
 *
 * THE ASSIGNMENT ITSELF STAYS ROUTINE: a `WorkItemActivity` row and no
 * audit event, the founder's 2026-09-12 rule for a field a client can
 * see. The field is `assigneeContactId` and NOT `assignee` — that is
 * what keeps each field's refs homogeneous (`activity.ts`) and it is
 * the name DATA_MODEL §6.14 puts on the portal-safe list, so on a
 * client-visible row the history row is client-visible too.
 *
 * NOBODY IS NOTIFIED. The assignee is a contact, and contacts have no
 * notification channel in v1 — inventing one here would mean designing
 * their whole email identity in passing (the same wall slice 6a hit
 * from the other side). The client learns they have been asked when
 * they open the portal.
 *
 * **THE "SAME CLIENT" RULE IS THIS SERVICE'S, NOT THE DATABASE'S**, and
 * that is a residue rather than an oversight. `work_item`'s FK on the
 * contact is `(tenant_id, assignee_contact_id)` with no `client_id`
 * term, so the schema would accept a contact of ANOTHER client of the
 * same tenant; the read above binds `clientId: item.clientId`, which is
 * what actually prevents it, and a dbtest drives that door. It is not a
 * confidentiality hole — `portal_gate` on `work_item` keys on the
 * ITEM's `client_id`, so such a row would still be unreadable by the
 * contact it named — it is a row that means nothing. Closing it
 * properly needs a `(tenant_id, client_id, id)` unique on `contact` and
 * an FK swap on `work_item`, which is a schema change with no
 * confidentiality consequence and does not belong inside this slice.
 */
export async function assignItemToContact(
  ctx: WorkCtx,
  itemId: string,
  contactId: string,
): Promise<ContactAssignmentCommitted> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => guarded(async () => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    // The probe decides the lock plan before anything is locked — it
    // cannot be the locked read, because the rank queue precedes any
    // row lock and only the row says whether this is a subtask. Safe to
    // decide on: no service reparents, so `parentId` is the one fact a
    // wait cannot change. A task that is ALREADY client-visible writes
    // one row and never queues.
    const probe = await loadItemInScope(tx, ctx, itemId, { lock: false });
    // **CONDITIONED ON THE REQUESTED VISIBILITY, NOT THE CURRENT ONE**,
    // which is why `probe.visibility` is absent from this test even
    // though the flip below is conditional on it. This call ALWAYS
    // writes `visibility: 'CLIENT_VISIBLE'`, so for a subtask it is
    // always the raise the tree trigger locks the parent for — a
    // two-row writer, and one `UPDATE OF visibility` fires for whether
    // the column is in the SET list rather than for whether its value
    // moved. Reading `probe.visibility` here made the lock PLAN stale:
    // a colleague's make-private committing in the window would leave a
    // two-row writer running with the project's rank queue never taken.
    // `changeItemVisibility` conditions on the requested value for
    // exactly this reason and a code review caught the copy that did
    // not. The GATE below is a different question and is decided on the
    // locked row, where staleness is impossible.
    if (probe.parentId) {
      await lockProjectRanks(tx, probe.projectId);
    }
    const item = await loadItemInScope(tx, ctx, probe.id);
    // **THE SECOND PERMISSION IS DECIDED ON THE LOCKED ROW**, never on
    // the probe: a colleague's share committing in between would
    // otherwise let this call demand — or skip — the wrong code for the
    // row it is actually about to write.
    const sharing = item.visibility === "INTERNAL";
    if (sharing) {
      await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:change_visibility");
    }
    // ONE read of the contact serves both branches: the no-op answers
    // with the name of whoever holds the task, and only a REAL
    // assignment insists on ACTIVE. Bound to the ITEM's client, so a
    // contact id from another client is NOT_FOUND and never a
    // cross-client write — the row-level twin of `setItemMilestone`'s
    // project binding.
    const contact = await tx.contact.findFirst({
      where: { tenantId: ctx.tenantId, clientId: item.clientId, id: contactId },
      select: { name: true, portalStatus: true },
    });
    // `return deny(...)` rather than a bare call — `deny` returns
    // `never`, but the narrowing past it is only reliable in return
    // position here (`authorize.ts` records the same).
    if (!contact) return deny("NOT_FOUND");
    if (item.assigneeContactId === contactId) {
      // Nothing written, and the caller is TOLD so — from the row just
      // read, which is the truth about the item right now.
      return {
        id: item.id,
        assigneeContactId: contactId,
        assigneeName: contact.name,
        visibility: "CLIENT_VISIBLE" as const,
        shared: false,
        changed: false,
      };
    }
    // **AN ALLOWLIST, NEVER A DENYLIST** — the rule `policy.ts` and
    // `portal-gate.ts` both state in as many words, and which the first
    // cut of this line broke by refusing `SUSPENDED` alone.
    // `ContactPortalStatus` has five values and that test admitted four
    // of them, including `REVOKED` (access deliberately taken away) and
    // `NO_ACCESS` — which is the column's DEFAULT and, with no
    // invite flow shipped yet, what every contact row on a live tenant
    // currently holds. Assigning one of those publishes the task to the
    // client (the CHECK forces CLIENT_VISIBLE) for the benefit of
    // somebody who can never open it, and `deleteContact` — which
    // permits deletion only of a `NO_ACCESS` contact — would then hit
    // the RESTRICT foreign key and fail, breaking an erasure control.
    //
    // `INVITED` is admitted deliberately: an agency preparing work for a
    // client it has just invited is ordinary, and `INVITED` becomes
    // ACTIVE without anything touching this row.
    //
    // **WHAT THIS DOES NOT CLOSE, and it is a residue rather than a
    // fix:** nothing clears `assigneeContactId` when a contact's status
    // changes LATER. There is no writer of `portalStatus` anywhere in
    // the product yet, so the case cannot arise today — but the slice
    // that ships "revoke access" must sweep this column, or a revoked
    // contact holding a task (including a SOFT-deleted one, whose FK
    // reference survives deletion — deleted tasks are KEPT, C102 (c)) makes `deleteContact` fail
    // on the RESTRICT foreign key: an erasure control broken by a task
    // nobody can see.
    //
    // Checked AFTER the no-op for the reason `assignItem` gives:
    // whoever holds the task still has a name to show, whatever their
    // status is now.
    if (!(ASSIGNABLE_PORTAL_STATUSES as readonly string[]).includes(contact.portalStatus)) {
      deny("NOT_FOUND");
    }
    const row = await tx.workItem.update({
      where: { id: item.id },
      data: {
        assigneeContactId: contactId,
        // THE XOR (`work_item_single_assignee`): handing a task to the
        // client takes it off whoever at the agency held it.
        assigneeMemberId: null,
        // Forced, never toggled — the CHECK admits no other value on a
        // contact-assigned row, and writing it unconditionally means
        // this statement is the same statement whether or not the row
        // was already shared.
        visibility: "CLIENT_VISIBLE",
        // A claim belongs to the assignment it answers: moving the task
        // from one contact to another does not carry the first one's
        // "done" across. The CHECK cannot see names, so this is the
        // service's to hold.
        contactCompletedAt: null,
      },
      // INLINE, never omitted (the 512 KB description). The RETURNING.
      select: { id: true, assigneeContactId: true, visibility: true },
    });
    if (sharing) {
      // The share's own history row, and it is INTERNAL: `visibility`
      // is not on the portal-safe list and since 20260912120000 the
      // database refuses it there. A client learns what changed from
      // the assignment row below, which names them.
      await writeActivity(tx, ctx, item, {
        field: "visibility",
        oldValue: item.visibility,
        newValue: row.visibility,
      });
      await record(tx, {
        action: "work_item.visibility_changed",
        targetType: "WorkItem",
        targetId: item.id,
        // `via` is what tells an operator reading the log that nobody
        // pressed "share": the flip is the assignment's consequence.
        metadata: {
          from: item.visibility,
          to: row.visibility,
          projectId: item.projectId,
          via: "contact_assignment",
        },
      });
      // Handing a task over is a share, so it brings the client's own
      // comments back like every other share does (C37) — the contact now
      // holding the task included.
      await raiseClientCommentsWithTask(tx, ctx, [item], "contact_assignment");
    }
    // Written against the row AFTER the flip, so a share-and-assign
    // writes a CLIENT_VISIBLE history row: the item the client is being
    // told about is one they can now see, and `writeActivity` decides
    // portal-safety from the `item` it is handed.
    await writeActivity(
      tx,
      ctx,
      { ...item, visibility: row.visibility },
      { field: "assigneeContactId", oldRef: item.assigneeContactId, newRef: contactId },
    );
    return {
      id: row.id,
      assigneeContactId: contactId,
      assigneeName: contact.name,
      visibility: "CLIENT_VISIBLE" as const,
      shared: sharing,
      changed: true,
    };
  }));
}

/**
 * What a milestone change left in the row — the canonical values the
 * panel's `M` picker replaces its optimistic slice with (UI.md §7.2).
 * The NAME and the STATUS come from the milestone row read in the same
 * transaction, so no caller joins them.
 */
export type MilestoneAssigned = {
  id: string;
  milestoneId: string | null;
  milestoneName: string | null;
  milestoneStatus: MilestoneStatus | null;
  /**
   * False when the item already sat under that milestone: no UPDATE, no
   * activity. Compared UNDER THE ROW LOCK, against the version an UPDATE
   * would replace — so an identical change that committed while this one
   * waited makes it false too.
   */
  changed: boolean;
};

/**
 * File the item under one of its project's milestones, or remove it from
 * the one it is under (UI.md §5.2 `M`). A ROUTINE edit by the founder's
 * 2026-09-12 decision — an activity row, never an audit event — even
 * though `milestoneId` is one of the five PORTAL-SAFE fields, so on a
 * client-visible task the row the client reads is client-visible too.
 *
 * THE ROW CARRIES IDS, NEVER THE PHASE'S NAME. `oldRef` / `newRef` are
 * the milestone ids and the names are resolved at READ time
 * (`readItemActivity`, exactly as the `assignee` refs are), for one
 * safety reason worth stating here: a name written into a
 * CLIENT_VISIBLE history row is a copy that outlives every later
 * decision about the phase. A milestone made INTERNAL afterwards would
 * leave its name sitting in a row the portal can read, and nothing
 * flips a milestone's history the way the item's own downgrade flips
 * its rows. Resolved at read time, the name is whatever the READER's
 * own RLS gives: `Milestone` is class B, so an internal phase does not
 * resolve for a contact and the row names no phase at all — no trigger
 * to maintain, and no way to get it wrong later. That RLS policy is the
 * belt to rely on. There is a second, `oldRef` and `newRef` both being
 * on `PORTAL_FORBIDDEN_COLUMNS`, so a Phase 3 `portal.ts` may not select
 * them for ANY field — but it is the weaker one, a Vitest grep over
 * files named exactly `portal.ts` matching camelCase identifiers, which
 * a raw `old_ref`, an imported select object or a `portal/history.ts`
 * would all walk past (`activity.ts` says the same of the same test).
 * Read that way round: the database refuses, the grep reminds.
 *
 * The milestone must be one of the ITEM's project's — read bound to
 * `item.projectId`, so an id from another project is `NOT_FOUND` and
 * never a cross-project write. `work_item_milestone_guard` (20260912120000)
 * is the belt behind that; see `db-errors.ts` for why its token stays
 * unmapped.
 *
 * A CANCELLED phase is accepted here. Only the picker filters those
 * (`milestonePickerTargets`), because the service must accept the phase
 * the item is ALREADY under, which may have been cancelled since — the
 * same UI-gate-only shape as `createItem` under an archived parent.
 */
export async function setItemMilestone(
  ctx: WorkCtx,
  itemId: string,
  milestoneId: string | null,
): Promise<MilestoneAssigned> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    // LOCKED, then read (rows.ts), for the reason `assignItem` and
    // `updateItemFields` are: the diff below must describe the row
    // version the UPDATE replaces, or a no-op reports `changed` and the
    // history row names a phase the item had already left. A writer of
    // ONE work_item row: never the rank lock, never a second row.
    const item = await loadItemInScope(tx, ctx, itemId);
    // ONE read of the milestone serves both branches: the no-op answers
    // with the name of the phase the item is under, and only a REAL
    // change insists the target belongs to this project.
    const target = milestoneId
      ? await tx.milestone.findFirst({
          where: { tenantId: ctx.tenantId, id: milestoneId, projectId: item.projectId },
          select: { id: true, name: true, status: true },
        })
      : null;
    if (item.milestoneId === milestoneId) {
      // Nothing written, and the caller is TOLD so — from the row just
      // read, which is the truth about the item right now. The name is
      // the target's when the caller named the phase the item is
      // already under; a bare no-op (`null` → `null`) names nothing.
      return {
        id: item.id,
        milestoneId: item.milestoneId,
        milestoneName: target?.name ?? null,
        milestoneStatus: target?.status ?? null,
        changed: false,
      };
    }
    // Existence must not leak, and a milestone of ANOTHER project is
    // exactly as absent as one that does not exist (AUTHZ §4).
    if (milestoneId && !target) deny("NOT_FOUND");
    const row = await tx.workItem.update({
      where: { id: item.id },
      data: { milestoneId },
      // INLINE, and never omitted: a select-less update returns the
      // WHOLE row, 512 KB description included. This is the RETURNING.
      select: { id: true, milestoneId: true },
    });
    await writeActivity(tx, ctx, item, {
      field: "milestoneId",
      oldRef: item.milestoneId,
      newRef: milestoneId,
    });
    return {
      id: row.id,
      milestoneId: row.milestoneId,
      milestoneName: target?.name ?? null,
      milestoneStatus: target?.status ?? null,
      changed: true,
    };
  });
}

/**
 * What a visibility flip left in the row (UI.md §7.2) — the one property
 * whose canonical answer a surface must show INSTEAD of its pick, never
 * beside it (§10.4: never optimistic).
 */
export type VisibilityCommitted = {
  id: string;
  visibility: "INTERNAL" | "CLIENT_VISIBLE";
  /**
   * True when making this private also ENDED A CLIENT ASSIGNMENT —
   * `assigneeContactId` and any claim on it were cleared by the same
   * statement, because a contact-assigned row must be CLIENT_VISIBLE
   * and the make-private lever must never fail.
   *
   * REPORTED RATHER THAN SILENT, the mirror of `assignItemToContact`'s
   * `shared`: that one exists so nobody has to know assignment is a way
   * to publish, and this one so nobody has to know make-private is a
   * way to take a task off a client. A re-share does NOT bring the
   * assignment back, so this is the caller's only chance to say so.
   */
  endedContactAssignment: boolean;
  /**
   * False when the item already had that visibility: no UPDATE, no
   * activity, no audit event. Compared UNDER THE ROW LOCK, against the
   * version an UPDATE would replace.
   */
  changed: boolean;
};

/** Visibility flip — audited; the DB triggers enforce child ≤ parent
 * and refuse downgrades that would orphan client-visible children —
 * both refusals reach the caller as typed DomainErrors (`guarded`).
 *
 * **SINCE SLICE 6c, MAKING A TASK PRIVATE ALSO ENDS A CLIENT
 * ASSIGNMENT** — `assigneeContactId` and any claim on it, in the same
 * statement, reported as `endedContactAssignment` and stamped into the
 * audit event. Not a feature of that slice but a consequence of it: a
 * contact-assigned row must be CLIENT_VISIBLE (a CHECK), so without
 * this the flip would raise an unmapped constraint violation on exactly
 * the rows it most needs to work for. See the comment at the UPDATE. */
export async function changeItemVisibility(
  ctx: WorkCtx,
  itemId: string,
  visibility: "INTERNAL" | "CLIENT_VISIBLE",
): Promise<VisibilityCommitted> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => guarded(async () => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:change_visibility");
    // A subtask's raise is the one flip the tree trigger locks the parent
    // for, which makes it a writer of TWO rows — so it is a QUEUED writer
    // (rank-lock.ts, THE ONE ORDER): an unlocked probe for its project and
    // its parent, the queue lock, then the locked, scoped read. The probe
    // can decide the plan because no service reparents: `parentId` is the
    // one fact about the row a wait cannot change. A flip to INTERNAL, or
    // a raise with no parent, writes one row and never takes the queue
    // lock, so it never waits on the queue or on a parent — only on
    // whoever holds its own row, which includes an in-flight subtask
    // create or raise under it (that wait IS the write-skew fix). It is
    // the safety lever.
    const probe = await loadItemInScope(tx, ctx, itemId, { lock: false });
    if (visibility === "CLIENT_VISIBLE" && probe.parentId) {
      await lockProjectRanks(tx, probe.projectId);
    }
    // LOCKED, then read, then scope asserted again — the module's read
    // for a writer (rows.ts), after every wait. Read unlocked, a flip
    // that waited at its UPDATE on one that committed reported `changed`
    // for a no-op and audited a transition the UPDATE never made (two
    // raises at once both said "INTERNAL → CLIENT_VISIBLE"), and a
    // make-private issued while a colleague's share was still uncommitted
    // read INTERNAL, called itself a no-op and returned without ever
    // waiting — leaving the task shared.
    const item = await loadItemInScope(tx, ctx, probe.id);
    if (item.visibility === visibility) {
      return { id: item.id, visibility, endedContactAssignment: false, changed: false };
    }
    // **MAKING IT PRIVATE ENDS A CLIENT ASSIGNMENT, IN THE SAME
    // STATEMENT** — and this is a correctness fix that slice 6c made
    // urgent rather than a feature of it. `work_item_contact_assignee_visible`
    // (a CHECK since 2W) says a contact-assigned row must be
    // CLIENT_VISIBLE; until 6c nothing wrote `assigneeContactId`, so the
    // constraint was unreachable and this UPDATE could not violate it.
    // With a writer, a plain `data: { visibility }` on a handed-over
    // task raises a bare 23514 that `db-errors.ts` does not map — so
    // THE SAFETY LEVER, the one flip whose whole purpose is to stop
    // showing a client something, would have 500'd and left the row
    // published. Both fresh reviews found it, from opposite directions.
    //
    // Cleared rather than REFUSED, deliberately. A refusal would be
    // honest and would still leave internal data on a client's screen
    // while the member worked out that the fix is to unassign first.
    // This lever must always work; and an assignment to somebody who
    // can no longer see the task is not an assignment. The claim goes
    // with it, as it does everywhere else (the CHECK insists).
    const endingClientAssignment = visibility === "INTERNAL" && item.assigneeContactId !== null;
    const row = await tx.workItem.update({
      where: { id: item.id },
      data: {
        visibility,
        ...(endingClientAssignment ? { assigneeContactId: null, contactCompletedAt: null } : {}),
      },
      // INLINE, never omitted (the 512 KB description). The RETURNING.
      select: { id: true, visibility: true },
    });
    // Its own history row, BEFORE the visibility row below, so the panel
    // reads in the order the acts happened: the client lost the task,
    // then the task went private.
    //
    // **WRITTEN AGAINST THE ROW AFTER THE UPDATE**, which is not a
    // stylistic choice — `work_item_activity_denorm_guard`
    // (20260821120000_review_guards) re-reads the item's LIVE visibility and refuses a
    // CLIENT_VISIBLE activity row on an item the client cannot see. A
    // first cut passed the pre-update `item` here, reasoning that the
    // row should be client-visible and would be flipped by the
    // downgrade trigger along with the item's others; the guard refused
    // it outright and the whole flip rolled back — the safety lever
    // broken a second time, by its own fix. `assigneeContactId` is on
    // the portal-safe list, so the post-update INTERNAL is what decides
    // it, and that is the right answer anyway: a client cannot read the
    // history of a task they can no longer read.
    if (endingClientAssignment) {
      await writeActivity(
        tx,
        ctx,
        { ...item, visibility: row.visibility },
        { field: "assigneeContactId", oldRef: item.assigneeContactId, newRef: null },
      );
    }
    // No `forceInternal`: `visibility` is not on the portal-safe list
    // (activity.ts) and since 20260912120000 the database refuses it
    // there, so this row is INTERNAL either way — whatever the item's
    // visibility before or after the flip. A client learns what changed
    // from the STATE row.
    await writeActivity(tx, ctx, item, {
      field: "visibility",
      oldValue: item.visibility,
      newValue: row.visibility,
    });
    await record(tx, {
      action: "work_item.visibility_changed",
      targetType: "WorkItem",
      targetId: item.id,
      metadata: {
        from: item.visibility,
        to: row.visibility,
        projectId: item.projectId,
        // Ids and flags, never names: an operator asked later why a
        // client lost a task and its claim finds the answer on the
        // event that caused it, rather than a bare visibility flip and
        // an INTERNAL history row.
        ...(endingClientAssignment ? { endedContactAssignment: true } : {}),
      },
    });
    // A SHARE brings the client's own comments back with the task (C37,
    // follow-task.ts) — after the task's own UPDATE, because the comment
    // trigger checks the subject's live visibility. A make-private never
    // reaches here with anything to lower: the downgrade trigger has
    // already refused it if a comment was still client-visible, and the
    // cascade (visibility.ts) is the path that lowers them.
    if (row.visibility === "CLIENT_VISIBLE") {
      await raiseClientCommentsWithTask(tx, ctx, [item], "share");
    }
    return {
      id: row.id,
      visibility: row.visibility,
      endedContactAssignment: endingClientAssignment,
      changed: true,
    };
  }));
}

/** What an archive / restore left in the row; `changed` false when it was already so — nothing written, nothing audited. */
export type ArchiveCommitted = { id: string; archivedAt: Date | null; changed: boolean };

/** Explicit archive / restore — never silent (UI rule 12). */
export async function setItemArchived(
  ctx: WorkCtx,
  itemId: string,
  archived: boolean,
): Promise<ArchiveCommitted> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:edit");
    // LOCKED, then read (rows.ts; slice 7). Read unlocked, an archive that
    // waited on an identical one restamped archivedAt and audited a
    // second `work_item.archived` for a change that had already happened.
    const item = await loadItemInScope(tx, ctx, itemId);
    if (Boolean(item.archivedAt) === archived) {
      return { id: item.id, archivedAt: item.archivedAt, changed: false };
    }
    const row = await tx.workItem.update({
      where: { id: item.id },
      data: { archivedAt: archived ? new Date() : null },
      // INLINE, never omitted (the 512 KB description). The RETURNING.
      select: { id: true, archivedAt: true },
    });
    await record(tx, {
      action: "work_item.archived",
      targetType: "WorkItem",
      targetId: item.id,
      metadata: { archived, projectId: item.projectId },
    });
    return { id: row.id, archivedAt: row.archivedAt, changed: true };
  });
}

/**
 * Soft delete. The task stays in its project's bin for 30 days, where
 * whoever may delete it may bring it back (slice 126, `bin.ts`); after that
 * it is kept, out of the bin — erasing old deleted tasks is C102 (c)'s
 * later piece. Returns the deletion's one stamp, which the Undo on "Task
 * deleted" names so it can never bring back a LATER deletion.
 */
export async function deleteItem(ctx: WorkCtx, itemId: string): Promise<{ deletedAt: Date }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:delete");
    // Unlocked, explicitly (rows.ts): the compare-and-set below IS this
    // writer's guard — it diffs nothing from this read but the id.
    const item = await loadItemInScope(tx, ctx, itemId, { lock: false });
    // **AN ANSWERED CLIENT REQUEST MAY NOT BE DELETED** (founder decision 2026-09-23,
    // OPEN_QUESTIONS C29; the hole was found by that decision's own
    // recon, not by the decision).
    //
    // Slice 6b's rule is that a client's own request never disappears
    // without a reason: `transitionState` refuses to cancel a REQUEST
    // without a `TriageWrite`, and `listPortalTasks` publishes a
    // cancelled one only when it carries `triageReason`. **A soft delete
    // walked round both.** `listPortalTasks` has a single top-level
    // `deletedAt: null` term (`archivedAt` is the one that is
    // per-branch), so deleting an answered request erased the row AND
    // the agency's reply from the client's list with nothing said — the
    // exact experience the rule exists against, reached by the one verb
    // nobody had thought to guard. Archiving deliberately does not do
    // this: the CANCELLED branch carries no `archivedAt` term, so an
    // archived answer stays readable to the client.
    //
    // **KEYED ON THE REPLY, NOT ON THE KIND, AND THAT LEAVES A RESIDUAL
    // THIS COMMENT MUST NOT PRETEND AWAY.** What is protected is the
    // agency's words: once they are in front of a client they are the
    // client's to keep. An UNANSWERED request is still deletable, and a
    // fresh review was right that the first version of this comment
    // justified that with something false — "the client has nothing to
    // lose that they can see". They can see it: a request is born
    // CLIENT_VISIBLE and shows as "Requested" while it waits, and as
    // "Planned" once accepted. So deleting one DOES still remove a row
    // the client was watching, with nothing said. (A reopened request is
    // the same case by another route: `transitionState` clears
    // `triageReason` on the way out of CANCELLED, so this guard stops
    // applying to a row the client watched go from "Declined" back to
    // live.)
    //
    // That is deliberate rather than overlooked: the founder settled C29
    // as "protect the reply", and refusing every delete would leave a
    // mis-filed or abusive request on the client's portal for ever, with
    // Decline as the only way to address it. The residual is recorded in
    // OPEN_QUESTIONS C29 so it is a known trade rather than a discovery.
    if (item.kind === "REQUEST" && item.triageReason !== null) {
      fail("REQUEST_ANSWER_IS_THE_CLIENTS", "answered request");
    }
    // ONE stamp for the item and everything that goes with it, so the
    // whole deletion reads as a single event to an export and to the bin.
    // The bin restores by this stamp AND the audit trail together — the
    // stamp alone cannot tell this cascade from another delete in the same
    // millisecond (bin.ts).
    const deletedAt = new Date();
    // Guarded on `deletedAt: null`, not just the id: the scope check
    // above read the row in an earlier statement, and a concurrent
    // delete committing in between owns the cascade. Without the guard
    // this would restamp the item while its attachments and thread kept
    // the first stamp — breaking the one-stamp promise — and audit a
    // second `work_item.deleted` naming this actor for someone else's
    // deletion.
    const { count } = await tx.workItem.updateMany({
      where: { id: item.id, deletedAt: null },
      data: { deletedAt },
    });
    if (count === 0) deny("NOT_FOUND");
    // Live children refuse the delete — counted AFTER the update above
    // holds the row, never before. A subtask insert share-locks its
    // parent (work_item_parent_guard), so an insert still in flight made
    // that update wait, and this count's fresh snapshot now sees the
    // child it committed. Counted first, it read 0 and the parent was
    // deleted with a live child under it. The throw rolls the stamp back.
    const children = await tx.workItem.count({
      where: { tenantId: ctx.tenantId, parentId: item.id, deletedAt: null },
    });
    if (children > 0) fail("HAS_CHILDREN");
    // Attachments live the life of their parent (DATA_MODEL §10): the
    // item's soft delete takes its anchored documents with it — else a
    // CLIENT_VISIBLE attachment would outlive the task on the portal
    // with the make-private lever refused by the anchor guard (2W-A
    // review). Each gets its own document.deleted audit row, ids only,
    // and takes its own comments with it (documents/service.ts).
    const attached = await tx.document.findMany({
      where: {
        tenantId: ctx.tenantId,
        attachedToType: "WORK_ITEM",
        attachedToId: item.id,
        deletedAt: null,
      },
      select: { id: true },
    });
    const why = { reason: "work_item_deleted", workItemId: item.id } as const;
    await softDeleteDocumentsInTx(tx, ctx.tenantId, attached.map((d) => d.id), deletedAt, why);
    // And so does the thread (comments/cascade.ts): a comment's index
    // row carries its body, and nothing else would ever remove it.
    await softDeleteCommentsOn(tx, ctx.tenantId, [{ type: "WORK_ITEM", id: item.id, why }], deletedAt);
    await record(tx, {
      action: "work_item.deleted",
      targetType: "WorkItem",
      targetId: item.id,
      metadata: { number: item.number, projectId: item.projectId },
    });
    return { deletedAt };
  });
}

/**
 * Freshness token for the board / backlog poll (ARC-18): changes
 * whenever an item of the project is written (soft deletes bump
 * updatedAt; ranks, states, assignments, archives all do), a state is
 * renamed/reordered, or a label is put on or taken off one of its items
 * (a write to `work_item_label` alone, which touches neither of the
 * others — see the aggregate below). A counter, not a list — the poll is cheap and
 * carries no content. Requires the same view permission + scope as the
 * list itself, so polling cannot probe a project the member cannot see.
 */
export async function projectWorkVersion(ctx: WorkCtx, projectId: string): Promise<string> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "work_item:view");
    await assertInScope(tx, ctx.actor, { projectId });
    const [items, states, labels] = await Promise.all([
      tx.workItem.aggregate({
        where: { tenantId: ctx.tenantId, projectId },
        _max: { updatedAt: true },
        _count: { _all: true },
      }),
      // The COUNT since slice 123: removing an empty stage changes no task
      // and leaves the others' `updated_at` alone, so the max alone missed it.
      tx.workflowState.aggregate({
        where: { tenantId: ctx.tenantId, projectId },
        _max: { updatedAt: true },
        _count: { _all: true },
      }),
      // LABELS ARE THE FIRST THING ON A CARD THAT LIVES OUTSIDE `work_item`
      // (2026-09-16, labels on the card and the row). A toggle inserts or
      // deletes a `work_item_label` row and never touches the item, so the
      // two aggregates above could not see it and a colleague's open board
      // kept its old chips until some unrelated write (fresh-agent review).
      // The pair below changes on every add (a newer `created_at`) and on
      // every remove (a smaller count), including an add and a remove in
      // one poll interval. Read-side only, on purpose: touching
      // `work_item.updated_at` instead would fire every work_item trigger
      // (the search feed among them) for a routine edit. A label RENAME or
      // recolour (slice 123's labels page) is the read below.
      tx.workItemLabel.aggregate({
        where: { tenantId: ctx.tenantId, workItem: { projectId } },
        _max: { createdAt: true },
        _count: { _all: true },
      }),
    ]);
    // THE WORKSPACE'S LABELS' newest change (slice 123, 20261027100000): a
    // rename or a colour touches no task and no join row, so the pair above
    // cannot see it. Tenant-wide — a rename anywhere refreshes every open
    // board once, which is cheap and never wrong. IN SEQUENCE, after the
    // batch, never a fourth leg: a Promise.all on an interactive
    // transaction is not safe to grow (AGENTS.md).
    const vocabulary = await tx.label.aggregate({
      where: { tenantId: ctx.tenantId },
      _max: { updatedAt: true },
    });
    const stamp = (d: Date | null) => (d ? d.getTime().toString(36) : "0");
    return `${stamp(items._max.updatedAt)}.${items._count._all}.${stamp(states._max.updatedAt)}.${states._count._all}.${stamp(labels._max.createdAt)}.${labels._count._all}.${stamp(vocabulary._max.updatedAt)}`;
  });
}

