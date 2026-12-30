/**
 * The vault module (Phase 3V; DATA_MODEL.md §6.17; plan §3.4). Imported
 * through this file only. Direction: `vault → core`, never another module.
 */
export {
  ASSET_FIELDS,
  ASSET_TYPES,
  isAssetStatus,
  isAssetType,
  type AssetFieldKind,
  type AssetFieldSpec,
  type AssetStatus,
  type AssetType,
} from "./asset-fields";
export {
  createAsset,
  deleteAsset,
  listAssets,
  updateAsset,
  type AssetFieldValue,
  type AssetFieldValues,
  type AssetPatch,
  type AssetView,
  type CreateAssetInput,
} from "./assets";
export type { VaultCtx } from "./ctx";
export {
  EXPIRATIONS_DAYS,
  expirationsFeed,
  expirationsGlance,
  GLANCE_DAYS,
  type ExpirationEntry,
  type ExpirationKind,
  type ExpirationsFeed,
  type ExpirationsGlance,
  type LoginExpirations,
} from "./expirations";
export { openVault, type OpenVault, type VaultAbilities } from "./door";
export {
  EXPORT_HISTORY_DAYS,
  EXPORT_HISTORY_LIMIT,
  EXPORT_MAX,
  EXPORT_STEP_UP_MINUTES,
  exportCredentials,
  listVaultExports,
  type ExportScope,
  type VaultExportFile,
  type VaultExportHistory,
  type VaultExportRecord,
} from "./export";
export { MAIN_SECRET, type ExportLabels } from "./export-csv";
export { REMINDER_BANDS, isReminderBand, type ReminderBand } from "./reminder-bands";
export {
  REMINDER_KINDS,
  isReminderKind,
  reminderSubjects,
  type ReminderKind,
  type ReminderRef,
  type ReminderSubject,
} from "./reminder-subjects";
export { sendExpirationReminders, type ReminderRun } from "./reminders";
export { CREDENTIAL_TYPES, SECRET_FIELDS, isCredentialType, type CredentialType } from "./fields";
export {
  createCredential,
  deleteCredential,
  getCredential,
  listAllCredentials,
  listCredentials,
  replaceCredentialSecret,
  updateCredential,
  vaultIndex,
  VAULT_LIST_LIMIT,
  type CreateCredentialInput,
  type CredentialFilter,
  type CredentialListing,
  type CredentialPatch,
  type CredentialView,
  type VaultIndex,
} from "./items";
export { sealedMailsStillTrue, stillAskedForALogin } from "./mail-stands";
export { flagLoginsKnownBy, revokeShareLinksMadeBy, revokeShareLinksTo, ROTATION_WINDOW_DAYS } from "./offboarding";
export { copyCredentialField, generateCredentialTotp, revealCredentialField, type RevealKind } from "./reveal";
export {
  createShareLink,
  listShareLinks,
  revokeShareLink,
  SHARE_LIST_LIMIT,
  SHARE_STEP_UP_MINUTES,
  type CreatedShareLink,
  type CreateShareLinkInput,
  type ShareLinkStatus,
  type ShareLinkView,
} from "./share-links";
export {
  openShareLink,
  previewShareLink,
  sendShareCode,
  type ShareCodeMail,
  type ShareCodeOutcome,
  type SharedSecret,
  type ShareOpenOutcome,
  type SharePreview,
} from "./share-open";
export {
  hideLoginFromClient,
  showLoginToClient,
  SHOW_STEP_UP_MINUTES,
} from "./visibility";
export { sealLogin, unsealLogin } from "./seal";
export { liveLoginHits, vaultSearchGate, type LoginHit, type VaultSearchGate } from "./search";
export {
  approveSealedAsk,
  denySealedAsk,
  getSealedAsk,
  listLiveSealedAsks,
  sealedAsksToAnswer,
  type SealedAskSummary,
  type SealedAskView,
} from "./sealed-requests";
export {
  askToOpenSealedLogins,
  confirmSealedAsk,
  listSealedPortalLogins,
  lookAtSealedLogin,
  portalHasSealedLogins,
  readSealedPortalState,
  SEALED_ASKS_PER_DAY,
  withdrawSealedAsk,
  type SealedActOutcome,
  type SealedAskOutcome,
  type SealedLookOutcome,
  type SealedPortalAsk,
  type SealedPortalState,
} from "./sealed-portal-writes";
export { owedMailWhere as owedSealedMailWhere, sendSealedAskMail, type SealedMailRun } from "./sealed-reminders";
export { SEALED_REASON_MAX, SEALED_RULES } from "./sealed-rules";
export { listPortalLogins, PORTAL_LOGIN_LIMIT, portalLoginsShown, type PortalLogin } from "./portal";
export {
  LOGINS_CODES_PER_HOUR,
  LOGINS_UNLOCKS_PER_DAY,
  LOGINS_UNLOCKS_PER_HOUR,
  lookAtPortalLogin,
  openPortalLoginsDoor,
  readPortalLoginsDoor,
  resendPortalLoginsCode,
  startPortalLoginsDoor,
  type DoorOpenOutcome,
  type DoorResendOutcome,
  type DoorStartOutcome,
  type LoginsCodeMail,
  type OpenPortalDoor,
  type PasswordCheck,
  type PortalDoorState,
  type PortalLoginsCtx,
  type PortalLookOutcome,
} from "./portal-writes";
export {
  countPortalLoginAsks,
  DECLINE_NOTE_MAX,
  declinePortalLoginAsk,
  listPortalLoginAsks,
  PORTAL_ASK_LIMIT,
  portalCanSendLogins,
  readPortalLoginAsk,
  readPortalSubmissions,
  SENT_LIST_LIMIT,
  submitPortalCredential,
  SUBMISSIONS_PER_DAY,
  SUBMISSIONS_PER_HOUR,
  type PortalLoginAsk,
  type PortalLoginInput,
  type PortalSubmissions,
  type SentLogin,
} from "./submission-portal-writes";
export {
  ASK_HISTORY_DAYS,
  ASK_LIST_LIMIT,
  ASK_MAIL_EVERY_HOURS,
  ASK_NOTE_MAX,
  askForLogin,
  ASKS_OPEN_PER_CONTACT,
  ASKS_PER_CONTACT_PER_DAY,
  cancelLoginAsk,
  listLoginAsks,
  loginAskTargets,
  openLoginAsks,
  type AskForLoginInput,
  type AskPlace,
  type AskTarget,
  type AskTargets,
  type LoginAskFilter,
  type LoginAskState,
  type LoginAskView,
  type OpenLoginAsks,
} from "./asks";
export { askDeclineSubjects, isAskDeclineKind } from "./ask-subjects";
// For the one other place that asks a client's person for their password: a contract's signature (slice 159).
export { raiseDoorAlarm } from "./door-alarm";
export { DOOR_ALARM_KIND, doorAlarmSubjects, isDoorAlarmKind, type DoorAlarmRef, type DoorAlarmSubject } from "./door-alarm-subjects";
export { BIN_DAYS, purgeVaultRetention, SHARE_LINK_KEPT_MONTHS, type RetentionRun } from "./retention";
export {
  isSubmissionKind,
  SUBMISSION_KIND,
  submissionSubjects,
  type SubmissionRef,
  type SubmissionSubject,
} from "./submission-subjects";
