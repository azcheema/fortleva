"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { requireTenantContext } from "@/members/tenant-context";
import {
  assignItem,
  assignItemToContact,
  bulkChangeState,
  bulkSetArchived,
  bulkSetPriority,
  bulkShare,
  changeItemVisibility,
  changeState,
  COPY_PARTS,
  copyItem,
  createItem,
  createLabel,
  deleteItem,
  makeItemPrivate,
  makePrivateWithChildren,
  moveItem,
  moveItemToProject,
  previewMakePrivate,
  readMoveFacts,
  readCopySource,
  restoreDeletedItem,
  setItemArchived,
  setItemLabel,
  setItemMilestone,
  setItemRepeat,
  updateItemFields,
  type AssignmentCommitted,
  type BulkResult,
  type BulkShareResult,
  type ContactAssignmentCommitted,
  type CopyDone,
  type CopySource,
  type ItemCreated,
  type LabelsCommitted,
  type MilestoneAssigned,
  type MovedItem,
  type MoveDone,
  type MoveFacts,
  type ItemPrivateCommitted,
  type MakePrivateResult,
  type PrivacyPreview,
  type RepeatCommitted,
  type VisibilityCommitted as WorkVisibilityCommitted,
  type WorkCtx,
} from "@/modules/work";
import { PROJECT_KEY_RE } from "@/projects/service";
import { MAX_ESTIMATE_MINUTES, dateColumn, isoDateOf } from "@/lib/duration";
import { PRIORITIES, type Priority } from "@/lib/enum-map";
import { formatDay } from "@/lib/format";
import { REPEAT_RHYTHMS } from "@/lib/repeat-rules";
import { DESCRIPTION_TEXT_CHARS } from "@/lib/rich-text/normalize";
import { runAction, runForm, type ActionResult, type FormResult } from "@/lib/server-actions";
import { stateLabel } from "@/lib/state-label";
import { ITEM_SURFACES, MAX_BULK_ITEMS, MAX_LABEL_NAME_LENGTH, MAX_TITLE_LENGTH, itemReturnTo } from "@/lib/work-view";
import { isIsoDate } from "@/lib/week";

/**
 * Thin server actions for the project's work surfaces (the backlog
 * list and the board share them): parse → call the work service →
 * revalidate both routes. Tenant and member come from
 * requireTenantContext(), never from the form.
 */

const uuid = z.uuid();
const keyShape = z.string().regex(/^[A-Z][A-Z0-9]*$/);
/** The two tokens and nothing else — a create never coerces an unknown value. */
const visibilityShape = z.enum(["INTERNAL", "CLIENT_VISIBLE"]);

const ctxOf = async (): Promise<WorkCtx> => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

const backlogPath = (key: string) => `/projects/${key}/backlog`;
const boardPath = (key: string) => `/projects/${key}/board`;
const binPath = (key: string) => `/projects/${key}/deleted`;

/** One order, one item set: whichever surface wrote, both re-render. */
const revalidate = (key: string) => {
  revalidatePath(backlogPath(key));
  revalidatePath(boardPath(key));
};

/**
 * Title-only create into a project's DEFAULT state (UI rule 2), with the
 * created row coming back — the board's `createItemInStateAction` with
 * no column to aim at.
 *
 * It was its own export because the global `C` (the shell's quick create,
 * §5.x) needed the id and the number: ⌘Enter is create-AND-OPEN, and a
 * formatted success message cannot be navigated to. Since slice 129 that
 * dialog calls `createTaskAction` below (the fuller form), and this is the
 * backlog create row's half: `createItemAction` is this function plus its
 * message. Both reach the one `createItem`.
 *
 * `visibility` is what the surface SHOWED (slice 73): "Private to team"
 * unless a member who may share picked "Client can see" in a
 * portal-enabled project. REQUIRED and closed at the boundary, and
 * POSITIONAL, like the rest: `createItem` enforces who may send the
 * share (C38), so a forged argument is refused there, not trusted here.
 */
export async function createItemAnywhereAction(
  projectId: string,
  projectKey: string,
  title: string,
  visibility: "INTERNAL" | "CLIENT_VISIBLE",
): Promise<ActionResult<ItemCreated>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.backlog");
  const parsed = z
    .object({
      projectId: uuid,
      projectKey: keyShape,
      title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
      visibility: visibilityShape,
    })
    // Trimmed and CAPPED before the shape is judged, exactly as the
    // original did: a 400-character title is a title to cut, not a
    // refusal, and `.max()` on the raw string would have refused it.
    .safeParse({ projectId, projectKey, title: title.trim().slice(0, MAX_TITLE_LENGTH), visibility });
  if (!parsed.success) return { ok: false, message: t("invalidTitle") };
  const input = parsed.data;
  const r = await runAction(backlogPath(input.projectKey), () =>
    createItem(ctx, { projectId: input.projectId, title: input.title, visibility: input.visibility }),
  );
  if (r.ok) revalidate(input.projectKey);
  return r;
}

export async function createItemAction(
  projectId: string,
  projectKey: string,
  title: string,
  visibility: "INTERNAL" | "CLIENT_VISIBLE",
): Promise<FormResult> {
  const t = await getTranslations("projects.backlog");
  const r = await createItemAnywhereAction(projectId, projectKey, title, visibility);
  if (!r.ok) return r;
  return { ok: true, message: t("created", { key: `${projectKey}-${r.value.number}` }) };
}

/**
 * THE "NEW TASK" FORM (slice 129, founder decision C106 (c)) — the shell's
 * create dialog, opened by `C` or by a project page's New task button. The
 * title and visibility as `createItemAnywhereAction` takes them, plus what the
 * form's fuller half set: a description as PLAIN TEXT (it becomes a document
 * in `createItem`, after its permission checks — the browser never sends
 * one), a member, a priority, a due date. `createItem` asks `work_item:edit`
 * as well whenever any of them is set, and refuses an assignee who is not an
 * ACTIVE member.
 * Strict: a body with a key this shape does not name is refused, not half-read.
 */
const CreateTask = z
  .object({
    projectId: uuid,
    projectKey: keyShape,
    title: z.string().min(1).max(MAX_TITLE_LENGTH),
    visibility: visibilityShape,
    description: z.string().max(DESCRIPTION_TEXT_CHARS),
    assigneeMemberId: uuid.nullable(),
    priority: z.enum(PRIORITIES),
    targetDate: z.string().refine((s) => isIsoDate(s)).nullable(),
  })
  .strict();

export async function createTaskAction(input: z.input<typeof CreateTask>): Promise<ActionResult<ItemCreated>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.backlog");
  // The title trimmed and CAPPED before the shape is judged — the create
  // row's rule: a long title is a title to cut, not a refusal.
  const title =
    typeof input === "object" && input !== null && typeof input.title === "string"
      ? input.title.trim().slice(0, MAX_TITLE_LENGTH)
      : undefined;
  const parsed = CreateTask.safeParse(typeof input === "object" && input !== null ? { ...input, title } : input);
  if (!parsed.success) return { ok: false, message: t("invalidTitle") };
  const d = parsed.data;
  // The text goes to the service AS TEXT: it becomes a document there, only
  // after the service has asked who may set it (both reviews' LOW).
  const r = await runAction(backlogPath(d.projectKey), () => {
    return createItem(ctx, {
      projectId: d.projectId,
      title: d.title,
      visibility: d.visibility,
      fields: {
        ...(d.description.trim() !== "" ? { descriptionText: d.description } : {}),
        ...(d.assigneeMemberId ? { assigneeMemberId: d.assigneeMemberId } : {}),
        ...(d.priority !== "NONE" ? { priority: d.priority } : {}),
        ...(d.targetDate ? { targetDate: dateColumn(d.targetDate) } : {}),
      },
    });
  });
  if (r.ok) revalidate(d.projectKey);
  return r;
}

export async function renameItemAction(
  itemId: string,
  projectKey: string,
  title: string,
): Promise<FormResult> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.backlog");
  const id = uuid.safeParse(itemId);
  const key = keyShape.safeParse(projectKey);
  const trimmed = title.trim().slice(0, MAX_TITLE_LENGTH);
  if (!id.success || !key.success || trimmed.length === 0) {
    return { ok: false, message: t("invalidTitle") };
  }
  const r = await runForm(backlogPath(key.data), async () => {
    await updateItemFields(ctx, id.data, { title: trimmed });
    return t("saved");
  });
  if (r.ok) revalidate(key.data);
  return r;
}

/* -------------------------------------------------------------- *
 * The item PROPERTY setters — S, P, E, D, A, V, M, and L's two (UI.md §5.2, §7.2).
 *
 * ONE action per property, shared by the backlog table's cells and the
 * item panel's pickers. Each takes an object input naming WHERE it was
 * called from and returns the canonical row as an `ActionResult`, so
 * an optimistic slice is REPLACED rather than merged, and a failure is
 * a typed message a caller toasts — never a silent revert.
 *
 * `surface` decides only two things, both from a validated enum: the
 * MFA step-up return address (`itemReturnTo`) and which sentence a
 * refusal speaks — the table's "the list shows…" or the panel's "the
 * panel shows…". It never builds a path from caller text.
 *
 * Revalidation happens only when the service reports `changed`: a
 * no-op wrote nothing, so there is nothing to re-render and no reason
 * to evict the member's prefetch cache. The item page is never
 * revalidated by path — `revalidatePath('/projects/KEY/items/[number]')`
 * mixes a resolved segment with a placeholder and matches nothing — the
 * client's `router.refresh()` re-reads it.
 * -------------------------------------------------------------- */

const Target = z.object({
  itemId: uuid,
  // The projects service's own key rule, rather than a third copy of it.
  projectKey: z.string().regex(PROJECT_KEY_RE),
  itemNumber: z.number().int().min(1).max(999_999_999),
  surface: z.enum(ITEM_SURFACES),
});
const SetState = Target.extend({ stateId: uuid });
const SetPriority = Target.extend({ priority: z.enum(PRIORITIES) });
// Min 1: the shared grammar maps a typed zero to null (CLEAR), so a 0
// here is not something any caller means to send.
const SetEstimate = Target.extend({
  estimateMinutes: z.number().int().min(1).max(MAX_ESTIMATE_MINUTES).nullable(),
});
const SetDueDate = Target.extend({
  targetDate: z.string().refine((s) => isIsoDate(s)).nullable(),
});
const SetAssignee = Target.extend({ memberId: uuid.nullable() });
// Slice 127: a rhythm (start, or change keeping the next day), a next day, or
// null to stop. `strict` on each, so a body carrying both is refused rather
// than half-read.
const SetRepeat = Target.extend({
  repeat: z
    .union([
      z.object({ rhythm: z.enum(REPEAT_RHYTHMS) }).strict(),
      z.object({ nextOn: z.string().refine((s) => isIsoDate(s)) }).strict(),
    ])
    .nullable(),
});
// NOT nullable, and that is the shape of the decision rather than a
// zod habit: removing a contact assignee is `setItemAssigneeAction`
// with a null member, because the row holds ONE assignment
// (`work_item_single_assignee`) and "nobody" is one answer, not two.
// A nullable id here would have been a second way to write the same
// null through a code path gated on `work_item:change_visibility`.
const SetContactAssignee = Target.extend({ contactId: uuid });
const SetMilestone = Target.extend({ milestoneId: uuid.nullable() });
const SetLabel = Target.extend({ labelId: uuid, on: z.boolean() });
// The bound is `@/lib/work-view`'s, the island's and the service's alike:
// a `"use server"` module may export only async functions, and a constant
// re-exported from here refused every action in the file at runtime.
const CreateLabel = Target.extend({ name: z.string().trim().min(1).max(MAX_LABEL_NAME_LENGTH) });
// CLOSED at the boundary: the two tokens and nothing else. The old
// action coerced anything unrecognised to INTERNAL — safe, but a write
// nobody asked for is still a write; a refusal writes nothing.
const SetVisibility = Target.extend({ visibility: z.enum(["INTERNAL", "CLIENT_VISIBLE"]) });

/** The canonical state the picker replaces its optimistic slice with. */
export type StateCommitted = {
  stateId: string;
  stateCategory: string;
  /** Resolved HERE: the work module has no locale, the action does. */
  stateName: string;
  /** False when the item was already in that state — nothing was written. */
  changed: boolean;
};
export type PriorityCommitted = { priority: Priority; changed: boolean };
export type EstimateCommitted = { estimateMinutes: number | null; changed: boolean };
export type DueDateCommitted = {
  /** ISO date, never a `Date` — the column is `@db.Date`. */
  targetDate: string | null;
  /** Formatted on the SERVER, so the adopted label cannot flicker between Node's and the browser's ICU. */
  dueLabel: string | null;
  changed: boolean;
};
/** The service's canonical rows minus the id the caller already holds — one contract, not a second copy of it. */
export type AssigneeCommitted = Omit<AssignmentCommitted, "id">;
export type ContactAssigneeCommitted = Omit<ContactAssignmentCommitted, "id">;
export type MilestoneCommitted = Omit<MilestoneAssigned, "id">;
/** The service's own contract — the list as it now stands, the label acted on and the verb — not a second copy of it. */
export type LabelsChanged = LabelsCommitted;
export type VisibilityCommitted = Omit<WorkVisibilityCommitted, "id">;
/** The one make-private door's answer (slice 72): the single flip's contract, plus what else went private with it. */
export type ItemPrivateResult = Omit<ItemPrivateCommitted, "id">;
/** The service's setting as it now stands, with the next day formatted on the SERVER (the Due date's rule). */
export type RepeatSettingCommitted = RepeatCommitted & { nextLabel: string | null };

const FAILED = {
  state: "state.failed",
  priority: "priority.failed",
  estimate: "estimate.failed",
  dueDate: "dueDate.failed",
  assignee: "assignee.failed",
  visibility: "visibility.failed",
  milestone: "milestone.failed",
  labels: "labels.failed",
  repeat: "repeat.failed",
} as const;

/**
 * The refusal names the surface the member is looking at. Takes the RAW
 * surface (`unknown`), because it also speaks for input that did not
 * parse — and only an exact `"backlog"` picks the table's sentence.
 */
async function failureText(surface: unknown, prop: keyof typeof FAILED): Promise<string> {
  if (surface === "backlog") return (await getTranslations("projects.backlog"))("actionFailed");
  return (await getTranslations("projects.item"))(FAILED[prop]);
}

/** A server action receives whatever was posted — read `surface` without trusting the type. */
const rawSurface = (input: unknown): unknown =>
  typeof input === "object" && input !== null ? (input as { surface?: unknown }).surface : undefined;

/**
 * State (`S`). It calls `changeState`, never `moveItemAction`: that
 * action with a `stateId` and no anchor resolves both anchors to null
 * and re-ranks the item to the BOTTOM of the project. `changeState` has
 * no rank parameter at all, so this path physically cannot re-rank —
 * which is also why the rank-only audit carve-out is never in play. A
 * state change is never a routine edit: `transitionState` writes the
 * activity row and `work_item.state_changed` in the same transaction.
 */
export async function setItemStateAction(
  input: z.input<typeof SetState>,
): Promise<ActionResult<StateCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetState.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "state") };
  const { itemId, projectKey, itemNumber, surface, stateId } = parsed.data;
  const tSeed = await getTranslations("projects.states.seed");
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await changeState(ctx, itemId, stateId);
    return {
      stateId: c.stateId,
      stateCategory: c.stateCategory,
      stateName: stateLabel({ name: c.stateName, seedKey: c.stateSeedKey }, (k) => tSeed(k)),
      changed: c.changed,
    };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/** Priority (`P`) — a routine edit: an INTERNAL activity row, never audit. */
export async function setItemPriorityAction(
  input: z.input<typeof SetPriority>,
): Promise<ActionResult<PriorityCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetPriority.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "priority") };
  const { itemId, projectKey, itemNumber, surface, priority } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await updateItemFields(ctx, itemId, { priority });
    return { priority: c.priority, changed: c.changed };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/** Estimate (`E`) — whole minutes, or null to clear. Routine: activity, never audit. */
export async function setItemEstimateAction(
  input: z.input<typeof SetEstimate>,
): Promise<ActionResult<EstimateCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetEstimate.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "estimate") };
  const { itemId, projectKey, itemNumber, surface, estimateMinutes } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await updateItemFields(ctx, itemId, { estimateMinutes });
    return { estimateMinutes: c.estimateMinutes, changed: c.changed };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * Due date (`D`) — an ISO date ("2026-09-15") or null to clear. Routine,
 * so no audit; but `targetDate` IS on the portal-safe list (activity.ts),
 * so on a client-visible item its activity row is CLIENT_VISIBLE.
 */
export async function setItemDueDateAction(
  input: z.input<typeof SetDueDate>,
): Promise<ActionResult<DueDateCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetDueDate.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "dueDate") };
  const { itemId, projectKey, itemNumber, surface, targetDate } = parsed.data;
  const locale = await getLocale();
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    // `dateColumn` = UTC midnight, matching the `@db.Date` column and
    // updateItemFields' own `toISOString().slice(0, 10)` diff. What comes
    // back is what the column STORED, not what was sent.
    const c = await updateItemFields(ctx, itemId, {
      targetDate: targetDate === null ? null : dateColumn(targetDate),
    });
    return {
      targetDate: c.targetDate ? isoDateOf(c.targetDate) : null,
      dueLabel: c.targetDate ? formatDay(locale, c.targetDate) : null,
      changed: c.changed,
    };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * Repeat (slice 127, founder decision C103): start, change or stop a task's
 * repeat, or move its next copy's day. `setItemRepeat` decides everything —
 * who (edit + create), the day's bounds by the WORKSPACE's day, an older copy
 * refused — and its refusals reach the toast as their own sentences. The next
 * day comes back formatted here, as the Due date's label does.
 */
export async function setItemRepeatAction(
  input: z.input<typeof SetRepeat>,
): Promise<ActionResult<RepeatSettingCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetRepeat.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "repeat") };
  const { itemId, projectKey, itemNumber, surface, repeat } = parsed.data;
  const locale = await getLocale();
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await setItemRepeat(ctx, itemId, repeat);
    return { ...c, nextLabel: c.nextOn ? formatDay(locale, dateColumn(c.nextOn)) : null };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * Assignee (`A`) — a member's id, or null to unassign. A routine edit:
 * an INTERNAL activity row (`assignee` is not portal-safe), never audit;
 * a real assignment notifies the member (debounced email).
 *
 * IT IS ALSO HOW A TASK COMES BACK FROM THE CLIENT: `assignItem` nulls
 * `assigneeContactId` and any claim on it in the same statement, so
 * picking a colleague — or Unassigned — takes a handed-over task back.
 * Handing one OUT is `setItemContactAssigneeAction` below, which is a
 * different function because it is a different permission.
 */
export async function setItemAssigneeAction(
  input: z.input<typeof SetAssignee>,
): Promise<ActionResult<AssigneeCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetAssignee.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "assignee") };
  const { itemId, projectKey, itemNumber, surface, memberId } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await assignItem(ctx, itemId, memberId);
    return { assigneeMemberId: c.assigneeMemberId, assigneeName: c.assigneeName, changed: c.changed };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * HAND THE TASK TO SOMEBODY AT THE CLIENT — the same `A` picker, its
 * other group (Phase 3 slice 6c).
 *
 * **IT PUBLISHES THE TASK**, because `work_item_contact_assignee_visible`
 * admits no other answer, so the service demands
 * `work_item:change_visibility` on top of `work_item:edit` when the row
 * is INTERNAL and audits `work_item.visibility_changed` with
 * `via: contact_assignment`. The picker says so before the member picks
 * and the committed `shared` flag says so after — a member must never
 * learn that this was a share by seeing it on the client's screen.
 *
 * `revalidate` on `changed`, the file's rule — but note what changed is
 * not only the assignee: on an INTERNAL row the visibility badge moved
 * too, and both live on surfaces this call's own optimistic slice does
 * not own.
 */
export async function setItemContactAssigneeAction(
  input: z.input<typeof SetContactAssignee>,
): Promise<ActionResult<ContactAssigneeCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetContactAssignee.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "assignee") };
  const { itemId, projectKey, itemNumber, surface, contactId } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await assignItemToContact(ctx, itemId, contactId);
    return {
      assigneeContactId: c.assigneeContactId,
      assigneeName: c.assigneeName,
      visibility: c.visibility,
      shared: c.shared,
      changed: c.changed,
    };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * Milestone (`M`) — one of the item's own project's phases, or null to
 * take it out of the one it is under. A ROUTINE edit (founder decision
 * 2026-09-12): an activity row, never an audit event. `milestoneId` IS
 * on the portal-safe list (activity.ts), so on a client-visible task
 * that row is client-visible — and it carries the phase's ID, never its
 * name, so what a reader is told the phase is called is always their own
 * RLS's answer (items.ts, `setItemMilestone`).
 */
export async function setItemMilestoneAction(
  input: z.input<typeof SetMilestone>,
): Promise<ActionResult<MilestoneCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetMilestone.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "milestone") };
  const { itemId, projectKey, itemNumber, surface, milestoneId } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await setItemMilestone(ctx, itemId, milestoneId);
    return {
      milestoneId: c.milestoneId,
      milestoneName: c.milestoneName,
      milestoneStatus: c.milestoneStatus,
      changed: c.changed,
    };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * Labels (`L`), the toggle: ONE label on or off the task. Routine — an
 * INTERNAL history row, never audit (`labels` is not portal-safe). The
 * answer is the whole list as it then stands, so two members labelling
 * one task never overwrite each other.
 */
export async function setItemLabelAction(input: z.input<typeof SetLabel>): Promise<ActionResult<LabelsChanged>> {
  const ctx = await ctxOf();
  const parsed = SetLabel.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "labels") };
  const { itemId, projectKey, itemNumber, surface, labelId, on } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), () => setItemLabel(ctx, itemId, labelId, on));
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * Labels (`L`), the typed row: a NEW tenant-wide label with the typed
 * name, put on this task in the same transaction — `label:manage` for
 * the word (audited `label.created`), `work_item:edit` for the task, and
 * nothing created when either is refused.
 */
export async function createItemLabelAction(
  input: z.input<typeof CreateLabel>,
): Promise<ActionResult<LabelsChanged>> {
  const ctx = await ctxOf();
  const parsed = CreateLabel.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "labels") };
  const { itemId, projectKey, itemNumber, surface, name } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await createLabel(ctx, { name, applyTo: itemId });
    return { labels: c.labels, label: c.label, verb: "created" as const, changed: true };
  });
  if (r.ok) revalidate(projectKey);
  return r;
}

/**
 * Visibility (`V`) — SAFETY-CRITICAL (UI.md §10.4), and never routine:
 * an activity row and `work_item.visibility_changed` in the same
 * transaction. A downgrade over a subtask, comment or file the client can
 * still see is refused by the database and reaches the caller as the
 * typed `HAS_VISIBLE_CHILDREN` sentence, which says what to make private
 * first — the surface toasts it and keeps showing the value the row
 * still holds.
 */
export async function setItemVisibilityAction(
  input: z.input<typeof SetVisibility>,
): Promise<ActionResult<VisibilityCommitted>> {
  const ctx = await ctxOf();
  const parsed = SetVisibility.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "visibility") };
  const { itemId, projectKey, itemNumber, surface, visibility } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await changeItemVisibility(ctx, itemId, visibility);
    // `endedContactAssignment` rides along from slice 6c: making a
    // contact-assigned task private also takes it off the client, and
    // the surface that can say so is the one that will draw a contact
    // assignee at all (the next slice). Carried here rather than
    // dropped, so that surface does not have to change this action to
    // find out.
    return {
      id: c.id,
      visibility: c.visibility,
      endedContactAssignment: c.endedContactAssignment,
      changed: c.changed,
    };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

export async function setItemArchivedAction(
  itemId: string,
  projectKey: string,
  archived: boolean,
): Promise<FormResult> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.backlog");
  const id = uuid.safeParse(itemId);
  const key = keyShape.safeParse(projectKey);
  if (!id.success || !key.success) return { ok: false, message: t("invalidTitle") };
  let changed = false;
  const r = await runForm(backlogPath(key.data), async () => {
    // The sentence names the item's STATE — archived, restored — which is
    // true whether this call wrote it or a colleague's did a moment ago.
    ({ changed } = await setItemArchived(ctx, id.data, archived));
    return archived ? t("archivedToast") : t("restoredToast");
  });
  // Nothing to re-render for a write that did not happen.
  if (r.ok && changed) revalidate(key.data);
  return r;
}

/** What a delete tells the surface: the sentence, and the deletion's stamp — what its Undo names (slice 126). */
export type DeletedView = { readonly message: string; readonly deletedAt: string };

export async function deleteItemAction(itemId: string, projectKey: string): Promise<ActionResult<DeletedView>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.backlog");
  const id = uuid.safeParse(itemId);
  const key = keyShape.safeParse(projectKey);
  if (!id.success || !key.success) return { ok: false, message: t("invalidTitle") };
  const r = await runAction(backlogPath(key.data), async (): Promise<DeletedView> => {
    const { deletedAt } = await deleteItem(ctx, id.data);
    return { message: t("deletedToast"), deletedAt: deletedAt.toISOString() };
  });
  if (r.ok) revalidate(key.data);
  return r;
}

/* -------------------------------------------------------------- *
 * COPY A TASK (slice 129, founder decision C106 (a), (b)): the Copy
 * dialog's read and its verb. `Target` names the task and the surface the
 * dialog was opened on (the step-up's return address); the service
 * decides everything else — create + edit, both projects in scope, the
 * target open, the bounds.
 * -------------------------------------------------------------- */

const CopyTask = Target.extend({
  projectId: uuid,
  title: z.string().min(1).max(MAX_TITLE_LENGTH),
  // Each part at most once; an unknown one is refused, never ignored.
  bring: z.array(z.enum(COPY_PARTS)).max(COPY_PARTS.length).refine((a) => new Set(a).size === a.length),
}).strict();

export async function copySourceAction(input: z.input<typeof Target>): Promise<ActionResult<CopySource>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.copy");
  const parsed = Target.safeParse(input);
  if (!parsed.success) return { ok: false, message: t("failed") };
  const { itemId, projectKey, itemNumber, surface } = parsed.data;
  return runAction(itemReturnTo(surface, projectKey, itemNumber), () => readCopySource(ctx, itemId));
}

export async function copyItemAction(input: z.input<typeof CopyTask>): Promise<ActionResult<CopyDone>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.copy");
  // The title trimmed and capped before the shape is judged (the create's rule).
  const title =
    typeof input === "object" && input !== null && typeof input.title === "string"
      ? input.title.trim().slice(0, MAX_TITLE_LENGTH)
      : undefined;
  const parsed = CopyTask.safeParse(typeof input === "object" && input !== null ? { ...input, title } : input);
  if (!parsed.success) return { ok: false, message: t("failed") };
  const { itemId, projectKey, itemNumber, surface, projectId, bring } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), () =>
    copyItem(ctx, itemId, { projectId, title: parsed.data.title, bring: new Set(bring) }),
  );
  if (r.ok) {
    // The source's history gained a row; the chosen project gained tasks.
    revalidate(projectKey);
    if (r.value.projectKey !== projectKey) revalidate(r.value.projectKey);
  }
  return r;
}

/* -------------------------------------------------------------- *
 * MOVE A TASK (slice 131, founder decision C108): the Move dialog's read and
 * its verb. `Target` names the task and the surface the dialog was opened on
 * (the step-up's return address); the service decides everything else —
 * view + create + edit, both projects in scope and of one client, neither
 * archived, the refusals.
 * -------------------------------------------------------------- */

const MoveFactsInput = Target.extend({ projectId: uuid.nullable() }).strict();
const MoveTask = Target.extend({ projectId: uuid }).strict();

export async function moveFactsAction(input: z.input<typeof MoveFactsInput>): Promise<ActionResult<MoveFacts>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.move");
  const parsed = MoveFactsInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: t("failed") };
  const { itemId, projectKey, itemNumber, surface, projectId } = parsed.data;
  return runAction(itemReturnTo(surface, projectKey, itemNumber), () => readMoveFacts(ctx, itemId, projectId));
}

export async function moveTaskToProjectAction(input: z.input<typeof MoveTask>): Promise<ActionResult<MoveDone>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.move");
  const parsed = MoveTask.safeParse(input);
  if (!parsed.success) return { ok: false, message: t("failed") };
  const { itemId, projectKey, itemNumber, surface, projectId } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), () => moveItemToProject(ctx, itemId, projectId));
  if (r.ok) {
    // The task left one project and arrived in the other.
    revalidate(projectKey);
    revalidate(r.value.projectKey);
  }
  return r;
}

/** What a Bring back tells the surface: the sentence, and the task's number for the toast's Open. */
export type RestoredView = {
  readonly message: string;
  readonly number: number;
  readonly changed: boolean;
  /** The sentence is a long one (what stays private) and wants a longer toast. */
  readonly madePrivate: boolean;
  /** An Undo for a deletion that no longer stands — told as information, never as a success. */
  readonly superseded: boolean;
};

/**
 * BRING BACK a deleted task (slice 126, founder decision C102) — from the
 * project's bin (`via: "bin"`) or the Undo on "Task deleted" (`"undo"`).
 * One service either way; it comes back hidden from the client, and the
 * sentence says so when the client could see it. Positional and closed at
 * the boundary, like the rest: `restoreDeletedItem` gates and scopes.
 */
export async function restoreDeletedItemAction(
  itemId: string,
  projectKey: string,
  via: "bin" | "undo",
  /** An Undo's: the stamp its delete returned — a later deletion is not this Undo's to bring back. */
  deletedAt?: string,
): Promise<ActionResult<RestoredView>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.bin");
  const id = uuid.safeParse(itemId);
  const key = keyShape.safeParse(projectKey);
  const how = z.enum(["bin", "undo"]).safeParse(via);
  const stamp = z.iso.datetime().optional().safeParse(deletedAt);
  // An Undo always names the deletion it undoes (the security review's NIT):
  // without it, the "brought back and deleted again" protection is opt-in.
  if (!id.success || !key.success || !how.success || !stamp.success || (how.data === "undo" && !stamp.data)) {
    return { ok: false, message: t("failed") };
  }
  const r = await runAction(binPath(key.data), async (): Promise<RestoredView> => {
    const done = await restoreDeletedItem(
      ctx,
      id.data,
      how.data,
      stamp.data === undefined ? undefined : new Date(stamp.data),
    );
    const message = done.superseded
      ? t("undoStale")
      : !done.changed
        ? t("alreadyBack")
        : done.madePrivate
          ? t("restoredPrivate")
          : t("restored");
    return {
      message,
      number: done.number,
      changed: done.changed,
      madePrivate: done.madePrivate,
      superseded: done.superseded,
    };
  });
  if (r.ok) {
    revalidate(key.data);
    revalidatePath(binPath(key.data));
  }
  return r;
}

/**
 * Board: title-only create straight into a column (UI rule 2). The id +
 * number come back for a caller that wants them; the board itself keeps
 * its optimistic card until the revalidated page replaces it, which is
 * the same round trip. `visibility` as `createItemAnywhereAction`'s.
 */
export async function createItemInStateAction(
  projectId: string,
  projectKey: string,
  stateId: string,
  title: string,
  visibility: "INTERNAL" | "CLIENT_VISIBLE",
): Promise<ActionResult<ItemCreated>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.backlog");
  const parsed = z
    .object({
      projectId: uuid,
      projectKey: keyShape,
      stateId: uuid,
      title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
      visibility: visibilityShape,
    })
    .safeParse({ projectId, projectKey, stateId, title, visibility });
  if (!parsed.success) return { ok: false, message: t("invalidTitle") };
  const input = parsed.data;
  const r = await runAction(boardPath(input.projectKey), () =>
    createItem(ctx, {
      projectId: input.projectId,
      title: input.title,
      stateId: input.stateId,
      visibility: input.visibility,
    }),
  );
  if (r.ok) revalidate(input.projectKey);
  return r;
}

/**
 * Board drop / "Move on the board…" (UI.md §7.1): the client sends ids — a target
 * state and at most the neighbour it lands after/before — never a rank.
 * The service computes the rank under lock and runs the state machine
 * in the same transaction; the canonical row comes back so the
 * optimistic card is replaced, not merged (§7.2).
 */
export async function moveItemAction(input: {
  itemId: string;
  projectKey: string;
  /**
   * Which surface asked. It is ONLY the return address: `runAction`'s
   * first argument is what `handleAuthzRedirect` sends a member back to
   * after a step-up, and this action hardcoded the board — so a move
   * that hit MFA_REQUIRED from the backlog returned the member to a
   * different page than the one they were working on. It is validated
   * as an enum and never used to build a path from caller-supplied
   * text.
   */
  surface?: "board" | "backlog";
  stateId?: string;
  afterId?: string | null;
  beforeId?: string | null;
}): Promise<ActionResult<MovedItem>> {
  const ctx = await ctxOf();
  // The refusal has to name the surface the member is looking at: the
  // board's string ends "the board shows the current state", which is
  // the wrong sentence to show someone reordering a list.
  const [tBoard, tView] = await Promise.all([
    getTranslations("projects.board"),
    getTranslations("projects.workView"),
  ]);
  const invalid = () => ({
    ok: false as const,
    message: input.surface === "backlog" ? tView("move.failed") : tBoard("moveFailed"),
  });
  const parsed = z
    .object({
      itemId: uuid,
      projectKey: keyShape,
      surface: z.enum(["board", "backlog"]).default("board"),
      stateId: uuid.optional(),
      afterId: uuid.nullable().optional(),
      beforeId: uuid.nullable().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return invalid();
  const { itemId, projectKey, surface, stateId, afterId, beforeId } = parsed.data;
  const returnTo = surface === "backlog" ? backlogPath(projectKey) : boardPath(projectKey);
  const r = await runAction(returnTo, () =>
    moveItem(ctx, {
      itemId,
      ...(stateId ? { stateId } : {}),
      afterId: afterId ?? null,
      beforeId: beforeId ?? null,
    }),
  );
  if (r.ok) revalidate(projectKey);
  return r;
}

/**
 * MAKE PRIVATE, THE ONE DOOR (Phase 3 slice 72) — the rail's `V` and the
 * backlog's cell, for "Private to team" on one task. The service tries
 * the plain one-row flip and, when something below the task is still
 * client-visible, runs the cascade (visibility.ts `makeItemPrivate`): the
 * surfaces ASK first when their preview counts something below, and this
 * is what makes the answer hold when the preview was stale. SAFETY-
 * CRITICAL and never routine: history and audit in the same transaction.
 */
export async function makeItemPrivateAction(
  input: z.input<typeof Target>,
): Promise<ActionResult<ItemPrivateResult>> {
  const ctx = await ctxOf();
  const parsed = Target.safeParse(input);
  if (!parsed.success) return { ok: false, message: await failureText(rawSurface(input), "visibility") };
  const { itemId, projectKey, itemNumber, surface } = parsed.data;
  const r = await runAction(itemReturnTo(surface, projectKey, itemNumber), async () => {
    const c = await makeItemPrivate(ctx, itemId);
    return {
      visibility: c.visibility,
      endedContactAssignment: c.endedContactAssignment,
      changed: c.changed,
      alsoPrivate: c.alsoPrivate,
    };
  });
  if (r.ok && r.value.changed) revalidate(projectKey);
  return r;
}

/**
 * What a make-private of these tasks would ALSO take out of the client's
 * view — the counts the rail and the selection bar ask about ("Make 3
 * tasks private, with 2 tasks under them, 5 comments and 1 file?").
 * Read-only; the write recomputes everything under its locks.
 */
export async function previewMakePrivateAction(
  itemIds: string[],
  projectKey: string,
): Promise<ActionResult<PrivacyPreview>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.workView");
  const parsed = bulkShape.safeParse({ itemIds, projectKey });
  if (!parsed.success) return { ok: false, message: t("bulk.failed") };
  const input = parsed.data;
  return runAction(backlogPath(input.projectKey), () => previewMakePrivate(ctx, input.itemIds));
}

/** The selection bar's make-private — `changed` is the count the bar's toast and `runBulk` read. */
export type BulkPrivateResult = { changed: number; skipped: number } & Omit<MakePrivateResult, "tasks" | "alreadyPrivate">;

export async function bulkMakePrivateAction(
  itemIds: string[],
  projectKey: string,
): Promise<ActionResult<BulkPrivateResult>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.workView");
  const parsed = bulkShape.safeParse({ itemIds, projectKey });
  if (!parsed.success) return { ok: false, message: t("bulk.failed") };
  const input = parsed.data;
  const r = await runAction(backlogPath(input.projectKey), async () => {
    const { tasks, alreadyPrivate, ...rest } = await makePrivateWithChildren(ctx, input.itemIds);
    return { changed: tasks, skipped: alreadyPrivate, ...rest };
  });
  if (r.ok && r.value.changed > 0) revalidate(input.projectKey);
  return r;
}

/** The selection bar's "Show to client" (C35). */
export async function bulkShareAction(
  itemIds: string[],
  projectKey: string,
): Promise<ActionResult<BulkShareResult>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.workView");
  const parsed = bulkShape.safeParse({ itemIds, projectKey });
  if (!parsed.success) return { ok: false, message: t("bulk.failed") };
  const input = parsed.data;
  const r = await runAction(backlogPath(input.projectKey), () => bulkShare(ctx, input.itemIds));
  if (r.ok && r.value.changed > 0) revalidate(input.projectKey);
  return r;
}

/**
 * The selection bar's three verbs (2W-F slice 4). Each parses, calls the
 * one bulk service and revalidates both work surfaces; the service owns
 * the transaction, the gates and the audit rows.
 *
 * The id list is validated as UUIDs and capped HERE as well as in the
 * service — the cap is a contract, not a performance guess, and a
 * server action is a public entry point.
 */
const bulkShape = z.object({
  itemIds: z.array(uuid).min(1).max(MAX_BULK_ITEMS),
  projectKey: keyShape,
});

export async function bulkChangeStateAction(
  itemIds: string[],
  projectKey: string,
  stateId: string,
): Promise<ActionResult<BulkResult>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.workView");
  const parsed = bulkShape.extend({ stateId: uuid }).safeParse({ itemIds, projectKey, stateId });
  if (!parsed.success) return { ok: false, message: t("bulk.failed") };
  const input = parsed.data;
  const r = await runAction(backlogPath(input.projectKey), () =>
    bulkChangeState(ctx, input.itemIds, input.stateId),
  );
  if (r.ok) revalidate(input.projectKey);
  return r;
}

export async function bulkSetPriorityAction(
  itemIds: string[],
  projectKey: string,
  priority: string,
): Promise<ActionResult<BulkResult>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.workView");
  const parsed = bulkShape.extend({ priority: z.enum(PRIORITIES) }).safeParse({ itemIds, projectKey, priority });
  if (!parsed.success) return { ok: false, message: t("bulk.failed") };
  const input = parsed.data;
  const r = await runAction(backlogPath(input.projectKey), () =>
    bulkSetPriority(ctx, input.itemIds, input.priority),
  );
  if (r.ok) revalidate(input.projectKey);
  return r;
}

export async function bulkSetArchivedAction(
  itemIds: string[],
  projectKey: string,
  archived: boolean,
): Promise<ActionResult<BulkResult>> {
  const ctx = await ctxOf();
  const t = await getTranslations("projects.workView");
  const parsed = bulkShape.extend({ archived: z.boolean() }).safeParse({ itemIds, projectKey, archived });
  if (!parsed.success) return { ok: false, message: t("bulk.failed") };
  const input = parsed.data;
  const r = await runAction(backlogPath(input.projectKey), () =>
    bulkSetArchived(ctx, input.itemIds, input.archived),
  );
  if (r.ok) revalidate(input.projectKey);
  return r;
}
