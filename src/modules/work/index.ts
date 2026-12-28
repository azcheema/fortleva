/**
 * Public API of the work module (ARC-16: cross-module imports go
 * through this barrel only; direction time → work → core).
 */
export {
  assignItem,
  // Phase 3 slice 6c (second commit): the hand-over reaches the barrel
  // with the surface that calls it. The first commit deliberately left
  // it off — nothing outside the dbtest could reach it, which bounded
  // the blast radius of a writer that publishes a task to a client.
  assignItemToContact,
  changeItemVisibility,
  createItem,
  deleteItem,
  getItemDetail,
  listAssignableMembers,
  listItems,
  projectWorkVersion,
  resolveItemDetail,
  resolveRowState,
  resolveStateNames,
  resolveStates,
  setItemArchived,
  setItemMilestone,
  updateItemFields,
  type AssignmentCommitted,
  type ContactAssignmentCommitted,
  type ItemBirthFields,
  type ItemCreated,
  type ItemDetail,
  type ItemDetailCaps,
  type ItemDetailResult,
  type ItemFieldsCommitted,
  type ItemList,
  type ItemListEntry,
  type MilestoneAssigned,
  type MilestoneEntry,
  type MilestoneStatus,
  type ResolvedItemDetail,
  type ResolvedItemDetailResult,
  type ResolvedItemList,
  type ResolvedItemSubtasks,
  type ResolvedSubtaskEntry,
  type ResolvedWorkflowState,
  type VisibilityCommitted,
  type WorkCtx,
  type WorkflowStateEntry,
} from "./items";
export {
  bulkChangeState,
  bulkSetArchived,
  bulkSetPriority,
  type BulkResult,
} from "./bulk";
export {
  bulkShare,
  makeItemPrivate,
  makePrivateWithChildren,
  previewMakePrivate,
  type BulkShareResult,
  type ItemPrivateCommitted,
  type MakePrivateResult,
  type PrivacyPreview,
} from "./visibility";
export { listMyWork } from "./my-work";
// The bin for deleted tasks (slice 126, founder decision C102).
export {
  listDeletedItems,
  restoreDeletedItem,
  type BinEntry,
  type BinPage,
  type ItemRestored,
  type RestoreVia,
} from "./bin";
export { BIN_DAYS, BIN_PAGE_SIZE, type BinBlock } from "./bin-rules";
// The project's row-lock queue, for ANOTHER module's writer that locks
// many work_item rows of one project (rank-lock.ts: "a new multi-row
// writer MUST take it") — the time reports' publish check, slice 72.
export { lockProjectRanks } from "./rank-lock";
// Phase 3, the invite slice: the work module's half of "remove this
// contact's portal access". It takes the CALLER's transaction and
// authorizes nothing — see its docblock for why that is safe and who
// the one legitimate caller is.
export { releaseContactAssignments } from "./contact-release";
// Phase 3 slice 6c (third commit): `/home`'s "waiting on client", the
// last of UI.md rule 8's cards and the one that has had no writer to
// draw since 2W. A MEMBER-plane projection, and its own file for the
// reason `triage-lane.ts` is: which plane a piece of code serves should
// be a property of where it lives.
export {
  WAITING_GLANCE_LIMIT,
  waitingOnClient,
  type WaitingOnClient,
  type WaitingRow,
} from "./waiting-on-client";
export { moveItem, rebalanceProjectRanks, type MoveInput, type MovedItem } from "./ordering";
export { changeState, ensureProjectStates, type StateChange, type TriageWrite } from "./states";
// Phase 3 slice 6b — the triage lane (`work_item:triage`). The member
// side of the portal's request intake: Accept / Decline / Duplicate /
// Snooze, with the client-readable reason a decline must carry.
export { triageItem, type TriageInput, type TriageOutcome } from "./triage";
// The lane's READ is a MEMBER-plane projection and lives apart from the
// verbs, because `triage.ts` is inside the portal tripwire's structural
// tier and this read legitimately names columns that tier forbids. See
// `triage-lane.ts`'s header — the split is the tripwire's doing, and it
// is the right shape rather than a workaround.
export {
  TRIAGE_GLANCE_PROJECTS,
  TRIAGE_LANE_LIMIT,
  listTriage,
  triageGlance,
  type TriageEntry,
  type TriageGlance,
  type TriageGlanceProject,
  type TriageLane,
} from "./triage-lane";
// The verb list and the two caps come from the LEAF, never from
// `./triage`: the lane's `"use client"` dialog needs them and
// `./triage` reaches `@/db`. Same arrangement, same reason, as
// `request-limits.ts` — see that file's header and this one's.
export {
  TRIAGE_REASON_MAX,
  TRIAGE_SNOOZE_MAX_DAYS,
  TRIAGE_VERBS,
  type TriageVerb,
} from "./triage-limits";
export { updateItemDescription, type DescriptionSaved } from "./description";
// Slice 127 — repeating tasks (C103): the member's verb and the panel's
// shape. The copier (`repeat-copies.ts`) stays off the barrel: only the jobs
// route and the harness run it.
export { setItemRepeat, type ItemRepeat, type RepeatCommitted } from "./repeat";
// Slice 129 (C106) — copying a task.
export {
  COPY_PARTS,
  copyItem,
  readCopySource,
  type CopyDone,
  type CopyPart,
  type CopySource,
} from "./copy";
// Slice 128 — the calendar of tasks (C105): its one read.
export { readCalendar, type CalendarCopy, type CalendarEntry, type CalendarRead } from "./calendar";
// Slice 130 — every task in one list (C107): its one read.
export { listAllTasks, type TaskListEntry, type TaskListRead } from "./all-tasks";
export {
  readActivityFeed,
  type ActivityFeedRead,
  type FeedActor,
  type FeedEvent,
  type FeedPlace,
  type FeedSubject,
} from "./activity-feed";
// Slice 131 — moving a task to another project of its client (C108).
export { followMovedKey, moveItemToProject, readMoveFacts, type MoveDone, type MoveFacts, type MoveTarget } from "./move";
export { ACTIVITY_PAGE_SIZE, type ActivityActor, type ActivityEntry, type ItemActivityPage } from "./activity";
// Types only — `readItemSubtasks` stays off the barrel for the reason `readItemActivity` does (subtasks.ts).
export { type ItemSubtasks, type SubtaskEntry } from "./subtasks";
// The writers; `readItemComments` stays off the barrel for the same reason (comments.ts).
export {
  COMMENT_LIST_LIMIT,
  createComment,
  deleteComment,
  setCommentVisibility,
  updateComment,
  type CommentAuthor,
  type CommentCreated,
  type CommentEdited,
  type CommentEntry,
  type CommentVisibilityCommitted,
  type ItemComments,
} from "./comments";
// Slice 125: the composer's @ list. The rule itself (`mentionableMembers`)
// stays off the barrel — the writers call it from comments.ts.
export { listMentionable, type Mentionable } from "./mentions";
export { descriptionToken } from "./description-token";
// The writers; `readItemLabels` stays off the barrel for the same reason (labels.ts).
// Slice 123's labels page adds four writers, all under `label:manage`; its
// READ (`listWorkspaceLabels`) stays off the barrel with the module's other
// reads, for the same reason — the Settings page imports it from labels.ts.
export {
  createLabel,
  deleteLabel,
  mergeLabel,
  renameLabel,
  setItemLabel,
  setLabelColor,
  type ItemLabels,
  type LabelCreated,
  type LabelEntry,
  type LabelVerb,
  type LabelsCommitted,
} from "./labels";
// Slice 123's stage editors (C99 (a)): the workspace default and a project's own.
export {
  addProjectStage,
  addWorkspaceStage,
  getProjectStages,
  getWorkspaceStages,
  moveProjectStage,
  moveWorkspaceStage,
  removeProjectStage,
  removeWorkspaceStage,
  renameProjectStage,
  renameWorkspaceStage,
  restoreWorkspaceStages,
  setProjectDefaultStage,
  setProjectStageApproval,
  setWorkspaceDefaultStage,
  setWorkspaceStageApproval,
  type ProjectStageRow,
  type WorkspaceStages,
} from "./stage-editor";
export type { PresetStage } from "./stage-preset";
// Phase 3 — the portal projections (reads only; the brokered writes are
// below). Exported from the barrel because the portal PAGES are the
// callers and ARC-16 routes every cross-boundary import through here.
export {
  PORTAL_TASK_CATEGORIES,
  PORTAL_TASK_LIMIT,
  listPortalTasks,
  isWaitingOnYou,
  type PortalProjectTasks,
  type PortalTask,
  type PortalTaskCategory,
  type PortalTaskList,
  type PortalTaskListOptions,
  // Phase 3 — the published updates a contact reads.
  PORTAL_UPDATE_LIMIT,
  listPortalUpdates,
  type PortalUpdate,
  type PortalUpdateListOptions,
  // Phase 3 — the Client Timeline, a union over updates, milestones and
  // shipped versions (DATA_MODEL §6.16), for the one-screen project page.
  PORTAL_TIMELINE_LIMIT,
  listPortalTimeline,
  type PortalTimeline,
  type PortalTimelineEntry,
  // Phase 3 slice 75 — one shared task and its conversation, for the
  // portal's task page (C41).
  PORTAL_COMMENT_LIMIT,
  readPortalTask,
  type PortalComment,
  type PortalTaskPage,
  // Phase 3 slice 76 — "Your agency replied" on the action cards (C45).
  PORTAL_REPLY_WINDOW_DAYS,
  listPortalAgencyReplies,
  type PortalAgencyReply,
} from "./portal";
// Phase 3 slice 75 — a contact's comment: a CENSUS write under their own
// principal (`portal-comment.ts`), not a broker. The input cap is NOT
// re-exported, for the reason the request form's caps are not (below):
// the composer island imports `@/modules/work/portal-comment-input`, the
// leaf, directly.
export { createPortalComment, type PortalCommentCreated } from "./portal-comment";
// Phase 3 — progress updates (DATA_MODEL.md §6.16). The body vocabulary
// and the snapshot's allow-list are leaf modules a client component may
// import directly (`update-body.ts`, `update-metrics.ts` types); the
// services below carry `withTenant` and stay server-side.
export {
  annotateUpdate,
  archiveUpdate,
  createUpdateDraft,
  discardUpdateDraft,
  getUpdate,
  latestPublishedHealth,
  listUpdates,
  publishUpdate,
  readComposerContext,
  retractUpdate,
  scheduleUpdate,
  setUpdateVisibility,
  unscheduleUpdate,
  updateUpdateDraft,
  privateWorkNamed,
  type ComposerContext,
  type InternalView,
  type UpdateCaps,
  type UpdateDetail,
  type UpdateDraftInput,
  type UpdateList,
  type UpdateListEntry,
  type UpdatePublished,
  type UpdateSchedule,
  type UpdateStatus,
  type UpdateVisibility,
} from "./updates";
// Slice 135 (C112): the hourly job's publish of scheduled updates.
export { publishScheduledUpdates } from "./scheduled-updates";
export {
  ALL_METRICS_INCLUDED,
  UPDATE_EDIT_NOTE_MAX,
  UPDATE_METRIC_GROUPS,
  UPDATE_RETRACT_WINDOW_MS,
  UPDATE_SCHEDULE_MAX_DAYS,
  UPDATE_SECTION_KEYS,
  UPDATE_TITLE_MAX,
  readUpdateBody,
  type UpdateBody,
  type UpdateMetricGroup,
  type UpdateMetricsInclude,
  type UpdateSection,
  type UpdateSectionKey,
} from "./update-body";
export {
  type ChangesSinceLast,
  type InternalSnapshot,
  type MetricsWindow,
  type PortalSnapshot,
} from "./update-metrics";
// Phase 5 slice 105 — the workspace's progress-update LAYOUTS (C73). The
// rules (`update-layout.ts`) are a leaf a client component imports directly.
export {
  createUpdateTemplate,
  deleteUpdateTemplate,
  listUpdateTemplates,
  setDefaultUpdateTemplate,
  updateUpdateTemplate,
  type UpdateTemplateInput,
  type UpdateTemplateRow,
} from "./update-templates";
// Phase 3 — the brokered writes (`portal-writes.ts`: authorize under
// the contact's own principal, write under a system one). The row
// shaping they delegate to (`requests.ts`) is deliberately NOT on the
// barrel: `createRequest` forces the columns a submitter may not choose
// and takes a caller-supplied transaction, so the only safe caller is
// the broker next door.
export {
  createPortalRequest,
  // Slice 153: a client's reply with files, or files on a task without a word.
  replyWithPortalFiles,
  // Phase 3 slice 6c (third commit): the contact's tick reaches the
  // barrel with the surface that calls it, the rule the hand-over
  // followed one commit earlier. Until now nothing outside its dbtest
  // could reach it, which bounded the blast radius of a writer a
  // client's browser can trigger.
  setPortalTaskDone,
  type PortalReplySent,
  type PortalRequestCreated,
  type PortalRequestInput,
  type PortalTaskClaim,
} from "./portal-writes";
// The two length caps are NOT re-exported here, and that is deliberate:
// the portal's request form is a client component, and anything it
// imports from this barrel drags `portal-writes.ts` → `withTenant` →
// `pg` into the browser graph (measured — the build failed on
// `util/types`). It imports `@/modules/work/request-limits` directly,
// the leaf, exactly as `src/config/view-as.ts` is imported in slice 48.
