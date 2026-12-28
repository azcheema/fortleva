import {
  AtSignIcon,
  BookAlertIcon,
  BookCheckIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  ClipboardCheckIcon,
  FileChartColumnIcon,
  FileClockIcon,
  FileInputIcon,
  FileSignatureIcon,
  FileXIcon,
  GaugeIcon,
  InboxIcon,
  KeyRoundIcon,
  KeySquareIcon,
  MailWarningIcon,
  MegaphoneIcon,
  MegaphoneOffIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  ReceiptTextIcon,
  ShieldAlertIcon,
  UserRoundPlusIcon,
  type LucideProps,
} from "lucide-react";

import type { NotificationKind } from "./catalog";

/**
 * One glyph per kind (UI.md §10) — the inbox's rows and `/home`'s inbox
 * card draw the same one. A row written by a newer deploy (`kind: null`)
 * takes the generic bell at the call site. A `Record`, so a kind added
 * without a glyph is a type error, the discipline `kind-copy.ts` records.
 */
export const KIND_ICON: Record<NotificationKind, React.ComponentType<LucideProps>> = {
  "work_item.assigned": UserRoundPlusIcon,
  "comment.mentioned": AtSignIcon,
  "work_item.commented": MessageSquareIcon,
  "work_item.request_received": InboxIcon,
  "work_item.completed_by_contact": CircleCheckIcon,
  "work_item.client_commented": MessagesSquareIcon,
  // A file coming in, beside the signed, the refused and the clocked ones.
  "file.client_sent": FileInputIcon,
  "approval.decided": ClipboardCheckIcon,
  "budget.threshold_reached": GaugeIcon,
  // The Renewals rail entry's glyph, so the reminder and the page match.
  "expiration.asset_due": CalendarClockIcon,
  "expiration.agreement_ending": FileClockIcon,
  // An ending, as an agreement's — never the signed glyph, which would make
  // "a contract is ending" look like "a client signed" (the code review's nit).
  "expiration.contract_ending": FileClockIcon,
  "expiration.logins_expiring": KeyRoundIcon,
  "credential.submitted": KeySquareIcon,
  "credential.ask_declined": KeySquareIcon,
  "contact.logins_alarm": ShieldAlertIcon,
  // The Updates tab's own glyph (its empty state), so the reminder and the tab match.
  "project_update.due": MegaphoneIcon,
  // The same megaphone, silenced: a scheduled update that did not go out (slice 135).
  "project_update.schedule_failed": MegaphoneOffIcon,
  // The Contracts nav's own glyph for a signature; a crossed file for a refusal.
  "contract.signed": FileSignatureIcon,
  "contract.declined": FileXIcon,
  // The Invoices nav's own glyph (slice 113b).
  "invoice.renewal_drafted": ReceiptTextIcon,
  // The Reports tab's own glyph (slice 120).
  "report.drafted": FileChartColumnIcon,
  // The bookkeeping that stopped reaching Fortnox, and works again (slice 114c).
  "integration.fortnox_stopped": BookAlertIcon,
  "integration.fortnox_still_stopped": BookAlertIcon,
  "integration.fortnox_restored": BookCheckIcon,
  // Mail that was given up (slice 146).
  "mail.given_up": MailWarningIcon,
};
