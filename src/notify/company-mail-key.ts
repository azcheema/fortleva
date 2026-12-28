/**
 * The mail every OWNER gets when what the workspace's clients read it is called
 * changes, or the privacy page their portal links to (slice 151; founder
 * decision C119 (a)). A template key, not a notification kind, enqueued by
 * `src/preferences/company.ts`, and a SECURITY NOTICE for the reason the
 * invoice details' is (`invoice-details-mail-key.ts`): the name is the sender of
 * every mail a client gets and stands at the top of the page where they give
 * their password, so somebody in a colleague's sign-in could make both read as
 * another company's. It goes whatever the owner's email level, is a LINK and
 * never data (ARC-09), and carries no `Reply-To` (`MAIL_WITHOUT_REPLY_TO`).
 */
export const COMPANY_CHANGED_MAIL = "workspace.company_changed" as const;
