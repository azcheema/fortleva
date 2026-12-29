/**
 * Public API of the time module (ARC-16: cross-module imports go
 * through this barrel only; direction time → work → core).
 */
export type { TimeCtx } from "./ctx";
export { ensureTimeDefaults, resetTimeDefaultsMemo } from "./bootstrap";
export {
  STAFF_NOTICE_PURPOSES,
  STAFF_NOTICE_SEED,
  acknowledgeNotice,
  getCurrentNoticeTexts,
  getNoticeStatus,
  listNoticeAcknowledgments,
  publishNotice,
  type NoticeStatus,
  type NoticeTexts,
  type NoticeView,
} from "./notice";
export {
  WORK_TYPE_SEEDS,
  createWorkType,
  listWorkTypes,
  setWorkTypeArchived,
  updateWorkType,
  type WorkTypeRow,
} from "./work-types";
export {
  COST_REVEAL_WINDOW_MINUTES,
  closeRateCard,
  createRateCard,
  listBillRateCards,
  listCostRateCards,
  repriceRateCard,
  revealCostRates,
  type RateCardView,
  type RateKind,
  type RateScope,
  type RateSnapshot,
  type RateSource,
  type Repriced,
} from "./rates";
export {
  UNDO_WINDOW_SECONDS,
  continueEntry,
  getCurrentTimer,
  getCurrentTimerOnce,
  startTimer,
  stopTimer,
  undoStart,
  type CurrentTimer,
  type TimerEntry,
} from "./timer";
export {
  canTrackTime,
  copyWeek,
  createEntry,
  deleteEntry,
  hasFinishedEntries,
  listMyEntries,
  listTeamEntries,
  myTimeTotals,
  splitEntry,
  updateEntry,
  type CopyWeekResult,
  type CreateEntryInput,
  type EntryListRow,
  type EntryPatch,
  type MyTimeTotals,
} from "./entries";
export {
  clockIn,
  clockOut,
  getCurrentShift,
  listMyShifts,
  listTeamShiftTotals,
  startBreak,
  stopBreak,
  type CurrentShift,
  type ShiftBreakRow,
  type ShiftRow,
  type TeamDayTotal,
} from "./shifts";
export { addShift, changeShift, deleteShift, listUnconfirmedShifts, UNCONFIRMED_SHOWN } from "./shift-edits";
export { lacksBreak, type ShiftChange } from "./shift-times";
export { settleMember, settleMemberOnce, settleTenant, type SettleResult } from "./settle";
export { recomputeProjectMonth } from "./summary";
export type { EntryTargetInput, ResolvedTarget } from "./target";
export {
  archiveBudget,
  checkBudgetAlerts,
  createBudget,
  currentPeriod,
  getProjectBudget,
  updateBudget,
  type BudgetBurn,
  type BudgetInput,
  type BudgetKind,
  type BudgetPeriod,
  type BudgetView,
  type BillingModel,
} from "./budgets";
export {
  agreementConsumption,
  projectRollup,
  teamRollup,
  type ProjectRollup,
  type Range,
  type RollupLine,
  type TeamRollupLine,
} from "./rollup";
export { projectMoney, type MoneyLine, type MoneyTotals, type ProjectMoney } from "./money";
export type { Amounts, CurrencyAmount } from "./amounts";
export { projectItemSpent, type ItemSpent } from "./spent";
export {
  entriesCsv,
  exportEntries,
  exportProjectRollup,
  exportStatement,
  isMonth,
  rollupCsv,
  statementCsv,
  workingTimeStatement,
  type EntriesExport,
  type EntriesExportFilter,
  type EntryExportRow,
  type ExportRange,
  type RollupExport,
  type RollupExportLine,
  type StatementDay,
  type StatementShift,
  type WorkingTimeStatement,
} from "./export";
export {
  archiveReport,
  deleteReport,
  generateReport,
  getReport,
  listReports,
  publishReport,
  regenerateReport,
  unpublishReport,
  type ReportGroupBy,
  type ReportLine,
  type ReportSnapshot,
  type ReportStatus,
  type ReportView,
} from "./reports";
// Phase 3 — the portal projection (a read only; the portal never
// writes time). Exported from the barrel because the portal PAGE is
// its consumer and ARC-16 routes cross-module imports through here.
export {
  PORTAL_HOURS_MONTHS,
  PORTAL_REPORT_LIMIT,
  readPortalHours,
  type PortalHours,
  type PortalHoursLive,
  type PortalHoursMonth,
  type PortalTimeReport,
} from "./portal";
