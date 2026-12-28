/**
 * Classification of every Prisma model for tenancy enforcement
 * (TENANCY.md §11: an unclassified model fails the build — see
 * model-registry.test.ts, which cross-checks this list against
 * prisma/schema.prisma and fails on any model missing here).
 *
 * Prisma 7 removed runtime DMMF, so the census is a checked constant:
 * the test parses the schema and verifies (a) every model is listed,
 * (b) every model listed as tenant-scoped really has tenant_id,
 * (c) nothing tenant-scoped is misfiled as global.
 */

/** Prisma client property names (camelCase model names). */
export const MODEL_CLASSES = {
  // Tenant root: RLS keys on id, not tenant_id
  tenantRoot: ["tenant"],
  // Tenant-scoped: carry tenantId; where-injection + tenant_isolation RLS
  tenant: [
    "member",
    "memberInvite",
    "contactInvite",
    "role",
    "rolePermission",
    "memberRole",
    "tenantPreference",
    "tenantCounter",
    "tenantKey",
    "client",
    "contact",
    "memberClient",
    "memberProject",
    "project",
    "projectVersion",
    "milestone",
    "service",
    "document",
    "fileVersion",
    "fileObject",
    // 2W — work + notifications core:
    "workflowState",
    "workflowPreset",
    "workItem",
    "workItemActivity",
    "label",
    "workItemLabel",
    "workItemCollaborator",
    "workItemSubscriber",
    "comment",
    "mention",
    "projectTemplate",
    "notification",
    "subscription",
    "notificationPreference",
    "emailOutbox",
    // Phase 5 slice 106 — the devices that get a member's phone notifications:
    "pushSubscription",
    // 2T — time (DATA_MODEL.md §6.15):
    "timeEntry",
    "rateCard",
    "projectBudget",
    "budgetAlert",
    "projectTimeSummary",
    "staffNotice",
    "staffNoticeAcknowledgment",
    "shift",
    "shiftBreak",
    "timeReport",
    "workType",
    // Phase 3 — progress updates (DATA_MODEL.md §6.16):
    "projectUpdate",
    "projectUpdateInternalSnapshot",
    // Phase 5 slice 102 — the progress-update reminders' dedupe:
    "projectUpdateReminderSent",
    // Phase 5 slice 105 — the workspace's progress-update layouts:
    "projectUpdateTemplate",
    // Phase 3V — the vault (DATA_MODEL.md §6.17):
    "credentialItem",
    "credentialSecret",
    "credentialVersion",
    "clientAsset",
    "expirationReminderSent",
    "credentialShareLink",
    "contactVaultUnlock",
    "sealedOpenRequest",
    "credentialAsk",
    // Phase 4 — invoicing (DATA_MODEL.md §6.7):
    "invoice",
    "invoiceLine",
    "invoiceSeries",
    "invoiceDelivery",
    "invoicePaymentNote",
    "invoiceLineTimeEntry",
    // Phase 4 slice 111 — the bookkeeping file (C82).
    "invoiceExport",
    "invoiceExportEntry",
    // Phase 4 slice 114b — what the nightly send owes Fortnox, and what it booked (C89 (b)).
    "invoiceExportDelivery",
    // Phase 4 slice 112 — contracts (C84).
    "contractTemplate",
    "contract",
    // Phase 4 slice 112b — signatures (C84 (b)–(d), C85).
    "contractSignature",
    "contractSignatureEvidence",
    // Phase 4 slice 114 — the direct Fortnox connection (C89).
    "integrationConnectAttempt",
    "integrationConnection",
    // Phase 6 slice 118 — the website speed charts (C94): Google's weekly
    // numbers for a project's site, and when Google was last asked.
    "websiteSpeedWeek",
    "websiteSpeedCheck",
    // Phase 7 slice 119 — the monthly report Fortleva makes (C95): the record
    // of a made report beside its REPORT document.
    "madeReport",
    // Phase 7 slice 120 — the drafter's ledger (C96): one outcome per client
    // and month the job considered for a self-drafted report.
    "monthlyReportDraft",
    // Phase 6 slice 121 — imports (C97): one row per import, and one per
    // task an import wrote.
    "importJob",
    "importJobItem",
    // Slice 127 — repeating tasks (C103): one row per series, and one per
    // task of a series.
    "workItemRepeat",
    "workItemRepeatItem",
    "workItemAlias",
    // Slice 136 — saved views (C113): one member's named filters.
    "savedView",
  ],
  // Audit: tenantId nullable, append-only, reads injected, writes via audit.record()
  audit: ["auditEvent"],
  // Global/auth/catalog: no tenantId by design (TENANCY.md §6.3 allowlist)
  global: [
    "user",
    "session",
    "account",
    "verification",
    "twoFactor",
    "passkey",
    // C30 — the member plane's per-recipient auth-mail ledger. AUTH class
    // like `verification` beside it: no tenant (an unconfirmed person has
    // none), grants + allow_runtime/portal_deny, never tenant-exported.
    "authMail",
    // Phase 3 — portal identity (DATA_MODEL.md §6.4). AUTH class, like
    // their member counterparts: no tenant column by design, because
    // the portal auth flow runs before tenant context exists. They are
    // protected by grants + allow_runtime/portal_deny, and a contact
    // principal can never read them.
    "contactSession",
    "contactAccount",
    "contactVerification",
    "permission",
    "featureFlag",
    // Platform-owned suppression list (no tenant column by design —
    // SES reputation is shared; DATA_MODEL §6.18):
    "emailSuppression",
  ],
} as const;

export type ModelClass = keyof typeof MODEL_CLASSES;

/**
 * RLS subclass of every tenant-scoped model (TENANCY.md §1 amendment,
 * DATA_MODEL.md §2.3). Each subclass implies a column set and policy
 * names that the posture dbtest (isolation.dbtest.ts) checks against
 * pg_policies / information_schema:
 *   A               — portal_deny; NEVER a visibility column
 *   B_clientScoped  — client_id + visibility; portal_gate (two-term)
 *   B_projectScoped — + portal_enabled; portal_gate (three-term, qual
 *                     contains portal_enabled)
 *   principalScoped — per-principal carve-out (Notification, later)
 * model-registry.test.ts asserts every MODEL_CLASSES.tenant model is in
 * exactly one subclass. Structural exceptions to the visibility term are
 * declared in PORTAL_GATE_VARIANTS — never implied.
 */
export const RLS_CLASSES = {
  A: [
    "member",
    "memberInvite",
    "contactInvite",
    "role",
    "rolePermission",
    "memberRole",
    "tenantPreference",
    "tenantCounter",
    "tenantKey",
    "memberClient",
    "memberProject",
    "fileVersion",
    "fileObject",
    // 2W:
    "workflowState",
    "workflowPreset",
    "label",
    "workItemLabel",
    "workItemCollaborator",
    "workItemSubscriber",
    "mention",
    "projectTemplate",
    "subscription",
    "notificationPreference",
    "emailOutbox",
    // Phase 5 slice 106 — one browser that gets ONE member's phone
    // notifications (C74): a push service's endpoint and the browser's
    // encrypted keys. Beside portal_deny, a RESTRICTIVE `own_device` policy
    // gives the member their own rows and the SYSTEM principal (the drain)
    // all of them; `isolation.dbtest.ts` pins it by name.
    "pushSubscription",
    // 2T (never portal-reachable; the never-list is enforced by
    // absence of columns AND by portal_deny here):
    "timeEntry",
    "rateCard",
    "projectBudget",
    "budgetAlert",
    "staffNotice",
    "staffNoticeAcknowledgment",
    "shift",
    "shiftBreak",
    "workType",
    // Phase 3 — the per-member / cost / budget half of a published
    // update, 1:1 with the class-B row and NEVER contact-reachable
    // (DATA_MODEL.md §6.16, SECURITY.md §T9 "ProjectUpdate snapshots").
    "projectUpdateInternalSnapshot",
    // Phase 5 slice 102 — the progress-update reminders' dedupe (a project
    // id, a day, a step): staff bookkeeping no contact has any business
    // reading.
    "projectUpdateReminderSent",
    // Phase 5 slice 105 — the workspace's progress-update LAYOUTS (C73): a
    // workspace setting (headings and numbers a new update opens with). A
    // client reads the posts written from one, never the layout itself.
    "projectUpdateTemplate",
    // Phase 3V — a credential's SECRET and its history (DATA_MODEL.md
    // §6.17): the ciphertext twin of the class-B metadata row, so a
    // contact principal gets zero rows here even for a CLIENT_VISIBLE item.
    "credentialSecret",
    "credentialVersion",
    // Phase 3V slice 89 — the renewal reminders' dedupe (ids, a day, a
    // band): staff bookkeeping no contact has any business reading.
    "expirationReminderSent",
    // Phase 3V slice 90 — share links: a token HASH, a code hash, the
    // recipient's address and the counters. Read by members and by the
    // share page's SYSTEM principal; a contact gets zero rows.
    "credentialShareLink",
    // Phase 3V slice 91 — a client's door to the logins shown to them: a
    // code hash, the counters and the open window, written only by the
    // portal's vault broker as SYSTEM; the contact it belongs to gets zero
    // rows of it like everyone on their plane.
    "contactVaultUnlock",
    // Phase 3V slice 93 — a client asking to open their SEALED logins: the
    // reason, the answers and the timers. Written by the portal's vault
    // broker as SYSTEM, the daily job and an answering member; the client
    // reads it only through the broker (a brokered read), never as rows.
    "sealedOpenRequest",
    // Phase 3V slice 98 — the agency asking ONE contact for a named login:
    // what the team wrote (shown to that contact) and how it ended. Written
    // by a member (the ask, a cancellation) and by the portal's broker as
    // SYSTEM (a send, a decline); the contact reads it only through the
    // broker (a brokered read), never as rows.
    "credentialAsk",
    // Phase 4 slice 107 — an invoice's lines. STILL CLASS A after slice 109
    // moved `invoice` to B (the design review's answer to its Q4): the
    // client's copy of the lines is the PDF, and the portal shows an
    // invoice's totals and dates, never line rows.
    "invoiceLine",
    // Phase 4 slice 108 — the workspace's ONE invoice-number series; no
    // client ever reads it (a number reaches a client on its invoice).
    "invoiceSeries",
    // Phase 4 slice 109 — a send's record (C79): emailed to whom, or marked
    // as sent, by whom. The agency's record, never the client's.
    "invoiceDelivery",
    // …and the agency's own note on a payment marked by hand ("USD 15 short,
    // bank fee") — on its own row because `invoice` is a client's to read once
    // sent (the pre-apply migration review's medium).
    "invoicePaymentNote",
    // Phase 4 slice 110 — which time entries an invoice line billed, as a
    // snapshot of each (C80): the agency's record behind its lines. The
    // client's copy of an invoice is its PDF; no contact reads these rows.
    "invoiceLineTimeEntry",
    // Phase 4 slice 111 — the bookkeeping files a member made and what each
    // booked (C82): the agency's books, never a client's.
    "invoiceExport",
    "invoiceExportEntry",
    // Phase 4 slice 114b — what the nightly send owes the workspace's Fortnox
    // and what Fortnox booked (C89 (b)): the agency's books, never a client's.
    "invoiceExportDelivery",
    // Phase 4 slice 112 — the company's contract templates (C84 (g)): staff
    // wording; a client reads a contract, never the template it came from.
    "contractTemplate",
    // Phase 4 slice 112b — the client signer's IP address and browser: the
    // evidence of a simple electronic signature, never a client's to read
    // (moved here from the signature row by a SECURITY DEFINER trigger).
    "contractSignatureEvidence",
    // Phase 4 slice 114 — the workspace's connection to its Fortnox company
    // and each press of Connect (C89): the agency's books, never a client's.
    "integrationConnectAttempt",
    "integrationConnection",
    // Phase 6 slice 118 — when Google was last asked about a project's site
    // and what came of it (C94): the team's card reads it for its empty
    // states; a contact has no business reading it.
    "websiteSpeedCheck",
    // Phase 7 slice 119 — what a made monthly report was made FROM (C95):
    // the language, the team's two texts, the ids it names, whose view it
    // was read as and the fingerprint the publish check compares. The client
    // reads the PDF (a REPORT document, class B); never this row.
    "madeReport",
    // Phase 7 slice 120 — the drafter's ledger (C96): what the job decided
    // for a client and a month. The job's own record; never a client's.
    "monthlyReportDraft",
    // Phase 6 slice 121 — imports (C97): who brought tasks into a project,
    // from which file NAME, and the stamps an undo and a Bring back go by.
    // The tasks themselves are `work_item` rows (class B, born INTERNAL).
    "importJob",
    "importJobItem",
    // Slice 127 — repeating tasks (C103): a series' rhythm, its next day and
    // which task the next copy is made from, and which tasks are its copies.
    // The agency's routine; the copies are `work_item` rows, born INTERNAL.
    "workItemRepeat",
    "workItemRepeatItem",
    // Slice 131 — a moved task's old key (C108 (c)): the agency's own
    // bookkeeping, so an old link still finds the task. Never a client's.
    "workItemAlias",
    // Slice 136 — a member's saved views (C113 (a)): only theirs. Beside
    // portal_deny, a RESTRICTIVE `own_view` policy gives the member principal
    // its own rows and nobody else any (not even SYSTEM); pinned by name in
    // `isolation.dbtest.ts`.
    "savedView",
  ],
  // credentialItem and clientAsset (Phase 3V): `projectId` is an anchor
  // and a filter, never a portal gate, so both are clientScoped with no
  // portal_enabled. `clientAsset` is INTERNAL-only in the database; a
  // `credentialItem` may be CLIENT_VISIBLE since slice 91, read by a
  // contact only while the tenant's switch is on (`portal_vault_switch`).
  //
  // `invoice` (Phase 4 slice 109, C79 (b)): client-level money, read by a
  // MAIN contact of its client once it is issued and SENT — a status-
  // structural gate (no `visibility`: being sent IS the client's), with a
  // RESTRICTIVE `portal_invoice_primary` belt (CONTACT_PRIMARY only) pinned
  // by name in `isolation.dbtest.ts`. Shown even when its project's portal is
  // off: the client already has it.
  //
  // `contract` (Phase 4 slice 112, C84): client-level, read by a MAIN contact
  // of its client once it is not a draft and is sent (or, signed elsewhere,
  // shown — 112c) — status-structural like `invoice`, with the RESTRICTIVE
  // `portal_contract_primary` belt pinned by name in `isolation.dbtest.ts`.
  //
  // `contractSignature` (slice 112b): structural — a contact reads the rows of
  // a contract they can see (an EXISTS on `contract` under their own RLS), main
  // contacts only (`portal_signature_primary`), and decides their own pending
  // row: the census write (`portal_signature_decide`).
  B_clientScoped: ["client", "contact", "credentialItem", "clientAsset", "invoice", "contract", "contractSignature"],
  B_projectScoped: [
    "project",
    "projectVersion",
    "milestone",
    "service",
    "document",
    // 2W (comment: nullable projectId — the stamp trigger derives
    // portal_enabled TRUE when projectId is NULL, like document):
    "workItem",
    "workItemActivity",
    "comment",
    // 2T — the ONLY portal time surfaces (member-free by construction):
    // project_time_summary (visibility derived from hoursSharingMode)
    // and time_report (4-term gate: + status = PUBLISHED).
    "projectTimeSummary",
    "timeReport",
    // Phase 3 — the portal centrepiece (4-term gate: + status = PUBLISHED,
    // like time_report). Its per-member / cost twin is class A below.
    "projectUpdate",
    // Phase 6 slice 118 — Google's weekly speed numbers for a project's
    // site (C94): the standard three-term gate; `visibility` is DERIVED by
    // trigger from the project's `portal_show_speed` switch (the
    // project_time_summary / hours_sharing_mode shape), so a contact reads a
    // row only while the switch AND the project's portal are on.
    "websiteSpeedWeek",
  ],
  // Receiver-bound rows: tenant_isolation + a RESTRICTIVE principal_scope
  // policy binding SELECT/UPDATE to the receiver (member => own MEMBER
  // rows, contact => own CONTACT rows of its client, system passes);
  // INSERT is any non-contact principal (notify.emit fans out — and must
  // use createMany: INSERT..RETURNING would trip the SELECT binding).
  principalScoped: ["notification"],
} as const satisfies Record<string, readonly string[]>;

export type RlsClass = keyof typeof RLS_CLASSES;

/**
 * Class-B rows whose portal_gate does NOT use the `visibility` column
 * (TENANCY.md §7.1 "structural rows"; DATA_MODEL.md §2.3/§6.5). Every
 * other class-B model carries `visibility` and the standard term. The
 * posture test requires these tables to have NO visibility column (a
 * structural row that grows one must move out of this map, deliberately)
 * and, for projectScoped ones, still checks portal_enabled + gate qual.
 *   client         — the client-root: gate is `id = app.client_id`
 *   contact        — client match only
 *   project        — client match AND its own portal_enabled
 *   projectVersion — client match AND (status = 'SHIPPED' OR the client was
 *                    asked to approve it) AND portal_enabled (slice 152)
 *   invoice        — client match AND status <> 'DRAFT' AND sent_at set
 *                    (slice 109, C79 (b))
 *   contract       — client match AND status <> 'DRAFT' AND (written and
 *                    sent_at set, or uploaded and shown_to_client) (slice 112)
 *   contractSignature — client match AND its contract visible (slice 112b)
 */
export const PORTAL_GATE_VARIANTS = {
  client: { clientColumn: "id", term: "structural" },
  contact: { clientColumn: "client_id", term: "structural" },
  project: { clientColumn: "client_id", term: "portal_enabled" },
  projectVersion: { clientColumn: "client_id", term: "status" },
  invoice: { clientColumn: "client_id", term: "status" },
  contract: { clientColumn: "client_id", term: "status" },
  contractSignature: { clientColumn: "client_id", term: "structural" },
} as const satisfies Record<
  string,
  { clientColumn: "id" | "client_id"; term: "structural" | "portal_enabled" | "status" }
>;

/**
 * Tables the `project.portal_enabled` fan-out trigger must reach: every
 * B_projectScoped model except `project` itself. The trigger body in the
 * migration is checked against this list by the posture dbtest so a new
 * projectScoped table cannot be forgotten (TENANCY.md §7.2).
 */
export const PORTAL_ENABLED_FANOUT_TARGETS = RLS_CLASSES.B_projectScoped.filter(
  (m) => m !== "project",
);

/** Physical table name of a Prisma model (all models @@map to snake_case). */
export const tableNameOf = (model: string): string =>
  model.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/^_/, "");

const lookup = new Map<string, ModelClass>();
for (const [cls, models] of Object.entries(MODEL_CLASSES) as [ModelClass, readonly string[]][]) {
  for (const m of models) lookup.set(m, cls);
}

export const classOf = (model: string): ModelClass | undefined =>
  lookup.get(model.charAt(0).toLowerCase() + model.slice(1));

export const allClassifiedModels = (): string[] => [...lookup.keys()];
