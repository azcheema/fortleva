# DATA_MODEL.md — Fortleva

**Status:** Phase 0 draft (spec artifact — no migration has been run, no application code exists). **Amended 2026-08-16 (work-management plan, decisions 11–13):** schema version 0.2 — Work (§6.14), Time (§6.15), Progress updates (§6.16), Vault & assets (§6.17), Notifications & email (§6.18), Search (§6.19) added; `Issue`/`IssueComment` superseded by `WorkItem(kind=REQUEST)` + `Comment`; the `portal_enabled` refinement of class B (§2.3); crypto v2 + `TenantKey` (§4). Every amendment is dated in place; nothing pre-existing was deleted silently. Authority: `PLAN.md` §3 (phases 1b/2W/2T/3V), `OPEN_QUESTIONS.md` decisions 11–13, `docs/research/2026-08-16-work-management-synthesis.md` §4.
**Date:** 2026-08-03 (v0.1) · 2026-08-16 (v0.2). **Owner docs upstream:** `TENANCY.md` (enforcement mechanics), `AUTHZ.md` (permission catalog, gates), `SECURITY.md` (threat model, key handling), `CONTINUITY_BOX.md` (box protocol).
**This document is the canonical naming authority.** Every other doc uses the entity names defined here, exactly.

---

## 1. Conventions

### 1.1 Vocabulary (brief §1 — law)

| Term | Meaning | Schema entity |
|---|---|---|
| **Tenant** | A company that subscribes | `Tenant` |
| **Member** | A person working at a tenant | `Member` (tenant-scoped) on top of `User` (global identity) |
| **Client** | A customer *of a tenant*; a company record, never a login | `Client` |
| **Contact** | A person at a client; the portal principal | `Contact` (separate identity, own credential/session tables) |
| **Platform** | The layer above all tenants | No table; `AuditEvent.visibility = PLATFORM`, **`User.platformRole = "SUPERADMIN"`** — the authoritative platform flag (AUTHZ.md §9). The Better Auth admin-plugin column `User.role` is vendor plumbing mirrored from it, never read by authorization |

"User" appears in exactly one place: the **auth identity table for members** is called `User` because Better Auth requires it (final decision #6). Nowhere else does "user" mean "member or contact".

*(added 2026-08-16 — work-management plan §3.1)* **Task** is the UI word for a `WorkItem` row (any level); the levels are **Epic / Task / Subtask** (`WorkItem.type`); "Request" is a `WorkItem` with `kind = REQUEST`. "Issue" is no longer a product word (§1.2 superseded note). Namespaces stay distinct: permission codes `resource:verb` (`work_item:edit`), audit actions `entity.verb` (`work_item.state_changed`), portal capabilities `portal.area.verb` (`portal.work_item.act`).

### 1.2 Canonical entity names

`Tenant, User, Member, Role, Permission, RolePermission, MemberRole, MemberClient, MemberProject, Client, Contact, Project, ProjectVersion, Milestone, Service, Contract, ContractSignature, InvoiceSeries, Invoice, InvoiceLine, Document, FileObject, FileVersion, ~~Issue, IssueComment~~ (superseded 2026-08-16, below), ~~PerformanceReport~~ *(not built — slice 118's `WebsiteSpeedWeek` + `WebsiteSpeedCheck`, §6.10)*, AuditEvent, ContinuityBox, ContinuityOpenRequest, TenantPreference, FeatureFlag`.

Supporting models (this doc's additions, still canonical): `Session, Account, Verification, TwoFactor, Passkey` (Better Auth, member side), `AuthMail` (the member plane's per-recipient auth-mail ledger, C30), `ContactSession, ContactAccount, ContactVerification` (portal auth), `MemberInvite`, `ContactInvite` (the portal's own invitation — Phase 3, the invite slice; it names a `Contact` row the agency has already recorded, where `MemberInvite` names an email and creates the `Member` on acceptance), `TenantCounter`, `StripeWebhookEvent` (webhook idempotency ledger, §6.2), `IntegrationConnection` (v2). Tenant entitlements are a **versioned JSON column `entitlements` on `Tenant`**, not a table (§4).

**Amended 2026-08-16 (work-management plan).** Added canonical names, by module:

- **Work** (`work`, Phase 2W — §6.14): `WorkItem` (**UI word: "Task"**; levels Epic / Task / Subtask via `WorkItem.type`), `WorkflowState`, `WorkflowPreset`, `WorkItemActivity`, `Comment` (polymorphic; **replaces `IssueComment`**), `Mention`, `Label`, `WorkItemLabel`, `WorkItemCollaborator`, `WorkItemSubscriber`, `ProjectTemplate`, `WorkItemRepeat` + `WorkItemRepeatItem` *(slice 127 — repeating tasks, §6.14's note)*, `WorkItemAlias` *(slice 131 — a moved task's old key, §6.14's note)*, `SavedView` *(slice 136 — a member's own named filters, §6.14's note)*.
- **Time** (`time`, Phase 2T — §6.15): `TimeEntry`, `RateCard`, `ProjectBudget`, `BudgetAlert`, `ProjectTimeSummary`, `StaffNotice`, `StaffNoticeAcknowledgment`, `Shift`, `ShiftBreak`, `TimeReport`, `WorkType` *(last four added 2026-08-20 — founder time-tracking extensions)*; Phase 4: `RoundingRule`, `InvoiceLineTimeEntry`, `RetainerPlan`, `RetainerPeriod`, `HourBankTransaction`.
- **Progress updates** (rides on `work`, Phase 3 — §6.16): `ProjectUpdate`, `ProjectUpdateInternalSnapshot`; Phase 5: `ProjectUpdateSchedule`, `ProjectUpdateTemplate`.
- **Vault & assets** (`vault`, Phase 3V — §6.17): `TenantKey` (Phase 1b, core), `CredentialItem`, `CredentialSecret`, `CredentialVersion`, `CredentialAccessGrant`, `CredentialShareLink`, `ClientAsset`, `ExpirationReminderSent`; later: `AssetCheck`.
- **Notifications & email** (core, never entitlement-gated, Phase 2W — §6.18): `Notification`, `Subscription`, `NotificationPreference`, `EmailOutbox`, `EmailSuppression`, `PushSubscription` (Phase 5 slice 106); later: `InboundEmail`.
- **Search** (core, Phase 2W — §6.19): `search_index` (deliberately a lower-case physical name — hand-written DDL, generated column, no Prisma model semantics beyond a thin read mapping).

**Superseded 2026-08-16:** ~~`Issue`, `IssueComment`~~ — absorbed by `WorkItem(kind=REQUEST)` + `Comment(subjectType=WORK_ITEM)` (plan §3.1). The §6.9 draft is kept for history under a superseded header; the `issues` entitlement key remains as a deprecated alias and the five `issue:*` permission codes stay in the catalog (immutable) but are unseeded from `TEMPLATE_VERSION` 2 (AUTHZ.md — first deprecation). No table named `issue` or `issue_comment` is created.

### 1.3 Scalar conventions

- **IDs:** `String @id @default(uuid(7))` everywhere (Prisma ≥ 5.19). UUIDv7 is time-ordered — b-tree-friendly inserts, sortable by creation, no per-tenant hotspot. No serial integers as PKs; human-facing sequence numbers (invoices, work-item numbers ~~issues~~) are separate columns.
- **Timestamps:** `DateTime @db.Timestamptz(6)`. `createdAt @default(now())` (DB-side default), `updatedAt @updatedAt`. `AuditEvent.createdAt` is always DB `now()` — never app-supplied.
- **Money:** `Decimal @db.Decimal(12, 2)`; FX rates `@db.Decimal(12, 6)`; VAT rates `@db.Decimal(5, 2)`. Never floats.
- **Currency:** ISO 4217 `String @db.Char(3)`.
- **Emails:** stored lowercase-normalized at write; uniqueness is on the normalized value.
- **Enums:** Prisma enums, `SCREAMING_SNAKE` values. Statuses are enums, not strings, except where a tenant defines the taxonomy (e.g. `Project.type` is free text — nothing Naxdor-specific may be baked in, §12). **Enum *values* defined here are canonical, not illustrative** — every SQL policy, sketch, or prose reference in the other seven docs must quote them exactly as spelled here (`'CLIENT_VISIBLE'`, never `'client_visible'`).
- **Physical naming (decided):** every model gets `@@map` and every field `@map` to **snake_case** physical names (`Project` → `project`, `tenantId` → `tenant_id`, `InvoiceSeries` → `invoice_series`). The mappings are mechanical and are elided from the §6 draft exactly like back-relation fields (see the draft-readability note); the generated Phase-1 schema carries them. Consequence, and the reason the choice is made here: every RLS policy, `FORCE ROW LEVEL SECURITY` statement, `REVOKE`, and trigger in `TENANCY.md` §6–§8 is written against unquoted snake_case identifiers and resolves as written. Prisma's PascalCase defaults are **not** used — they would force quoted, case-sensitive identifiers into every migration artifact.

### 1.4 Per-model annotation legend

Every model in §6 carries a doc-comment trailer:

```
/// scope=…  rls=…  ret=…  enc=…
/// audit: event.one | event.two
```

- **scope** — `platform` (no tenantId), `tenant` (tenantId, staff plane), `client` (tenantId + clientId, portal-relevant), `global-identity` (auth tables), `mixed` (AuditEvent).
- **rls** — RLS class from §2.3.
- **ret** — retention class from §5.
- **enc** — fields encrypted with the app AES-256-GCM field service (`v1.<keyId>.<iv>.<ct>.<tag>` format; key in env v1, seam for per-tenant DEK + KMS later — see `SECURITY.md`). **Amended 2026-08-16 (decision 12):** new ciphertext is written in the **v2 format** `v2.<rootKeyId>.<tenantKeyId>.<iv>.<ct>.<tag>` with AAD `tenantId:model:rowId:field` under a per-tenant DEK (`TenantKey`, §6.17); v1 stays decryptable. See §4.
- **Class-B refinement (amended 2026-08-16):** every model whose `rls=B` line says `projectScoped` also carries the trigger-maintained `portal_enabled` column (§2.3); it is elided from the field lists below (mechanical, like `@@map`) except where a model is new in this amendment and the column is spelled out for emphasis.
- **audit** — events this model's mutations emit (namespaced `entity.verb`, from the static catalog, §3).

---

## 2. Tenancy strategy in the schema (§5)

Full enforcement design lives in `TENANCY.md`; the schema commitments are:

1. **Shared database, shared schema.** Every tenant-owned row carries a scalar `tenantId`. No schema-per-tenant (Prisma has no dynamic-schema support), no database-per-tenant in v1 — but `Tenant.cell` / `Tenant.databaseUrl` exist from day 1 so a demanding tenant can later be extracted to its own Neon project mechanically (per-tenant client factory resolves the connection; every row already carries `tenantId`).
2. **Two boundaries.** Tenant ↔ tenant via `tenantId`; client ↔ client inside a tenant via `clientId` + the **`visibility` dimension** (`INTERNAL | CLIENT_VISIBLE`, default `INTERNAL` at the column level — the DB default, not a UI convention). Accidental exposure of an internal file to a contact is the worst bug this product can have (§5); the default is therefore fail-closed in the schema itself.
3. **Composite foreign keys.** Client-scoped children reference `(tenantId, clientId) → Client(tenantId, id)`, project children `(tenantId, projectId) → Project(tenantId, id)`, etc. Parents expose `@@unique([tenantId, id])` as the FK target. This closes Prisma's known nested-write/`connect` escape hatch — a cross-tenant `connect` fails at the constraint, even if the ORM scoping layer slips ([Prisma's own RLS extension example is explicitly not production-grade](https://github.com/prisma/prisma-client-extensions/tree/main/row-level-security)).
4. **RLS as defense in depth** (classes below), evaluated from `set_config('app.tenant_id', $1, true)` inside the `withTenant()` interactive transaction (`true` = transaction-local — mandatory under Neon's transaction-mode pooler). Policies use the `(select current_setting('app.tenant_id', true))` InitPlan form and fail closed on NULL. The runtime role is created via SQL without `BYPASSRLS` ([Neon console roles bypass RLS silently](https://neon.com/docs/manage/roles)) and every tenant table gets `FORCE ROW LEVEL SECURITY`.
5. **Denormalized `tenantId` on every junction and child row** — even where derivable through a join — because RLS policies and leading-`tenantId` indexes need the column on the row itself.

### 2.3 RLS classes

| Class | Policy shape | Models |
|---|---|---|
| **P — platform/global** | No TENANT RLS. Global reference or platform-owned data; never exposed to tenant/portal queries directly. `User`, `Permission` and `FeatureFlag` carry the same AUTH-class template as the row below — ENABLE + FORCE, `allow_runtime`, restrictive `portal_deny` (`20260808191500_security_foundations`) *(corrected 2026-09-24: this said "No RLS" too)*. | `Permission`, `FeatureFlag`, `User`, `StripeWebhookEvent` |
| **AUTH — auth-managed** | No TENANT RLS. Touched only by the auth layer (runs before tenant context exists). Locked down by role grants, plus the AUTH-class template every one of them carries — ENABLE + FORCE, a blanket `allow_runtime` for `app_runtime` and a restrictive `portal_deny`, so a contact-principal transaction reads none of them *(corrected 2026-09-24: this said "No RLS", which `20260808191500_security_foundations` contradicted from the start)*. | `Session`, `Account`, `Verification`, `TwoFactor`, `Passkey`, `ContactSession`, `ContactAccount`, `ContactVerification`, `AuthMail` *(C30)* |
| **A — tenant-strict** | Permissive policy: `tenantId = app.tenant_id`. Staff plane only; a portal principal (`app.principal = 'contact'`) gets zero rows via a restrictive deny policy. | `Member`, `MemberInvite`, `ContactInvite`, `Role`, `RolePermission`, `MemberRole`, `MemberClient`, `MemberProject`, `TenantPreference`, `TenantCounter`, `InvoiceSeries`, `FileObject`, `FileVersion`, `IntegrationConnection` |
| **B — client-scoped** | Class A policy **plus** a RESTRICTIVE portal policy: when `app.principal = 'contact'`, row must satisfy `clientId = app.client_id` AND (where the model has `visibility`) `visibility = 'CLIENT_VISIBLE'`. Restrictive (AND-ed), never permissive (OR-ed) — permissive policies OR together, which is the footgun. | `Client`, `Contact`, `Project`, `ProjectVersion`, `Milestone`, `Service`, `Contract`, `ContractSignature`, `Invoice`, `InvoiceLine`, `Document`, ~~`Issue`, `IssueComment`~~ *(superseded 2026-08-16 — `WorkItem`, `Comment` below)*, ~~`PerformanceReport`~~ `WebsiteSpeedWeek` *(slice 118, projectScoped)*, `ContinuityBox`, `ContinuityOpenRequest` |
| **AU — audit** | Append-only: runtime role has INSERT + SELECT only (`REVOKE UPDATE, DELETE`) plus a raise-exception trigger. Tenant reads filter `tenantId = app.tenant_id AND visibility = 'TENANT'`. | `AuditEvent` |
| **T — tenant root** | The `Tenant` row itself: platform plane writes it; tenant plane reads its own row (policy on `id = app.tenant_id`). | `Tenant` |

**Amended 2026-08-16 (work-management plan §3.2) — class-B refinement and registry subclasses.** The two-term portal gate above is unchanged for client-scoped rows without a project. Project-scoped class-B rows gain a third term:

| Registry subclass (`src/db/model-registry.ts`) | Class | Required columns / policy | Models |
|---|---|---|---|
| `principalScoped` | A | `portal_deny`; **never a `visibility` column** — a class-A table carrying one is a posture-test failure (it invites a later "just gate it" shortcut). | all class-A models above + `WorkflowState`, `WorkflowPreset`, `Label`, `WorkItemLabel`, `WorkItemCollaborator`, `WorkItemSubscriber`, `Mention`, `ProjectTemplate`, `WorkItemRepeat`, `WorkItemRepeatItem`, `WorkItemAlias`, `TimeEntry`, `RateCard`, `ProjectBudget`, `BudgetAlert`, `StaffNotice`, `StaffNoticeAcknowledgment`, `RoundingRule`, `ProjectUpdateInternalSnapshot`, `TenantKey`, `CredentialSecret`, `CredentialVersion`, `CredentialAccessGrant`, `CredentialShareLink`, `ExpirationReminderSent`, `Subscription`, `NotificationPreference`, `EmailOutbox`, `PushSubscription`, `SavedView` |
| `clientScoped` | B | `client_id`, `visibility`, RESTRICTIVE `portal_gate` in the two-term form `client_id = app.client_id AND visibility = 'CLIENT_VISIBLE'`. | `Client`, `Contact` (structural — client match only), `Document` without `projectId`, `Contract`, `ContractSignature`, `Invoice`, `InvoiceLine`, ~~`PerformanceReport`~~ *(slice 118: `WebsiteSpeedWeek` is projectScoped, below)*, `ContinuityBox`, `ContinuityOpenRequest`, `CredentialItem`, `ClientAsset` |
| `projectScoped` | B | `client_id`, `visibility`, **`portal_enabled boolean NOT NULL DEFAULT false`** (denormalised from `Project.portalEnabled`, maintained by an `AFTER UPDATE OF portal_enabled ON project` trigger fanning out to every projectScoped table in the same transaction, and set on INSERT by a BEFORE trigger reading the parent project — *since slice 74, 2026-09-28, that trigger only TRIES the project's switch gate and writes FALSE while a switch is in flight, re-derived at the writer's commit or by the switch's reconcile (TENANCY.md §7.2), so the copy can lag the switch toward FALSE — transiently, except the recorded residuals (the migration header's list: rows left FALSE until the project is next switched) — and never toward TRUE; before it, a row written during a DISABLE kept `true`*), RESTRICTIVE `portal_gate` in the **three-term form** `portal_gate = client_id = app.client_id AND visibility = 'CLIENT_VISIBLE' AND portal_enabled`. | `Project` (its own row: `client_id` + `portal_enabled` — a project row is a structural row, so the visibility term is replaced by `portal_enabled`), `Milestone`, `ProjectVersion`, `Service`, `Document` with `projectId`, `WorkItem`, `WorkItemActivity`, `Comment`, `ProjectUpdate`, `ProjectTimeSummary`, `search_index` rows with `project_id` |
| (special) | — | `Notification`: contact rows readable/updatable (`read_at`, `archived_at` only) under `receiver_type='CONTACT' AND receiver_id = app.principal_id AND client_id = app.client_id`. | `Notification` |

- **`app.principal_id` GUC** (Phase 1b): `withTenant()` sets `app.principal_id` (Member.id or Contact.id) transaction-locally alongside `app.tenant_id` / `app.principal` / `app.client_id`, so contact-authored `WITH CHECK` clauses can bind the author column (`author_contact_id = app.principal_id`) and `Notification` rows can bind the receiver.
- **Posture test** (CI): for every registered model the subclass implies its column set and policy names; a projectScoped table missing `portal_enabled`, or a principalScoped table carrying `visibility`, fails the build. Behavioural test: flipping `Project.portalEnabled=false` ⇒ 0 rows for a contact principal across every projectScoped table. *(Over rows committed before the flip; a row written DURING it is the switch gate's case — migration `20260928180000`, slice 74.)*
- **Contact-writable census (amended 2026-08-16, replaces the list in the note below):** exactly `Comment` (INSERT, `WITH CHECK visibility='CLIENT_VISIBLE' AND client_id=app.client_id AND author_contact_id=app.principal_id`), `ProjectVersion` approval columns, `Document` approval columns *(both ENFORCED and first WRITTEN 2026-09-27, Phase 3 slice 70 — migration `20260927120000`: `portal_no_update` dropped on both tables, `portal_approval_update` + `portal_contact_columns_only(<cols…>)` + `portal_approval_decision` in its place; `withCensusWrite` is the seam, `src/projects/portal-signoff.ts` and `src/documents/portal-signoff.ts` the writers)*, `Notification.read_at/archived_at` on contact-receiver rows, `ContinuityOpenRequest`. **Every other contact-caused write** (REQUEST creation, completing an own-assigned task, credential submission, uploads) is brokered under `withTenant(tenantId, {type:'system'})` after `authorizePortal()`, in `src/modules/*/portal.ts`. Portal *reads* always run under the RLS-scoped contact principal — never a system principal.
- **The `portal_gate` shapes above govern READS. Contact WRITES are a separate, named set of policies** *(added 2026-09-20, Phase 3 slice 2 — migrations `20260920230000` + `20260920233000`)*. `tenant_isolation` is PERMISSIVE **FOR ALL**, and `portal_gate`'s WITH CHECK only pins the row to the contact's own client, so on its own the class-B template ADMITS a contact write. Every class-B table except `comment` therefore carries `portal_no_insert` / `portal_no_update` / `portal_no_delete` — three named RESTRICTIVE policies, so that opening one is a visible `DROP POLICY` rather than an edit inside a boolean. **`portal_no_update` is a `WITH CHECK` deny with no `USING`, and the shape is load-bearing:** Postgres applies the UPDATE policies to a row LOCK, so a `FOR UPDATE … USING` deny also makes `SELECT … FOR SHARE` return nothing — which breaks `comment_denorm_guard`, and with it the one permitted contact write. `portal_no_delete` stays a USING deny (DELETE has no WITH CHECK; a row lock consults UPDATE policies only). The resulting set is computed and pinned per column in `src/portal/census.dbtest.ts`; `TENANCY.md` §7.2 carries the full account.
- Why a column and not a subquery: under FORCE RLS a `project.portal_enabled` subquery inside a RESTRICTIVE policy re-evaluates `project`'s own policies per row for the contact principal — the same footgun family as `ProjectTimeSummary`-as-view (§11). A trigger-fanned boolean keeps `portal_gate` a pure column comparison, which is the only shape TENANCY.md §7.2's template has ever had.

Notes:
- `FileVersion`/`FileObject` are deliberately class A even though portal downloads exist: the portal never queries the file layer. A portal download resolves through `Document` (class B, visibility-checked), then the server issues an audited, short-lived presigned URL. Signed URLs are authorization-checked at issue time (§9), which is the real gate for bytes.
- **Contacts never write the file layer — uploads are brokered** (decided; stated identically in `TENANCY.md` §7.2 and `SECURITY.md` §5; built 2026-12-28, slice 153, without a migration: the three attribution columns below stood since Phase 1. A file sent with a request or an answer is attached to the TASK, `attachedToType = WORK_ITEM`; whose it is on both sides is read from `FileVersion.uploadedByContactId` of its NEWEST version, so one the agency has put a new version on is the agency's from then on). A contact's ~~issue~~ request/comment attachment is not a contact-principal INSERT: the server action runs `authorizePortal(contact, ~~'portal.issue.create'~~ 'portal.request.create' | 'portal.comment.create'…)` *(capability names amended 2026-08-16, AUTHZ.md §8)* first, then re-enters `withTenant()` as the **`system` principal** to create the `Document` (forced `clientId` = the contact's client, forced `CLIENT_VISIBLE`), `FileVersion` and `FileObject` rows. `FileObject`/`FileVersion` therefore keep the `portal_deny` RESTRICTIVE policy with no INSERT exception, and `Document.createdByContactId` / `FileVersion.uploadedByContactId` / `FileObject.createdByContactId` are **attribution columns only** — they record who caused the upload, never who performed the write. ~~The contact-writable set is exactly `Issue`, `IssueComment`, `ContinuityOpenRequest`, plus the approval columns of `ProjectVersion` (decision #7 sign-off)~~ **(superseded 2026-08-16 — see the amended census above: `Comment` INSERT, `ProjectVersion` + `Document` approval columns, `Notification.readAt/archivedAt`, `ContinuityOpenRequest`; REQUEST creation is brokered, not a contact INSERT)**; CI asserts that set (`TENANCY.md` §11).
- Member↔client/project **assignment scoping (decision #5: deny-default + `client:view_all`) is app-layer**, not RLS — RLS enforces the tenant and portal boundaries; the staff assignment filter is `authorizedClientIds()` in the authorization seam (see `AUTHZ.md`). Fields that are internal-only *within* a client-visible row (e.g. `Client.internalNotes`, `Project.hostingNotes`) are enforced by the portal read-model projection (explicit `select`), since RLS is row-level, not column-level; `TENANCY.md` §column-privileges covers the optional second belt.

---

## 3. Audit strategy in the schema (§9)

One event model, one capture mechanism, two audiences (brief §9):

- **Single `AuditEvent` table.** UUIDv7 id, nullable `tenantId` (NULL = platform-plane event), `actorType` (`MEMBER | CONTACT | PLATFORM_ADMIN | SYSTEM`), `impersonatorId` (set whenever a platform admin acts as a member — both identities always recorded), namespaced `action` from a **static event catalog** that fixes write-time `visibility` (`TENANT | PLATFORM`) per event type — never decided ad hoc at a call site. `metadata` JSONB carries the diff/context; `requestId` is propagated via AsyncLocalStorage; `createdAt` defaults to DB `now()`.
- **Capture:** explicit `audit.record(event)` calls in the service layer, inside the **same `$transaction`** as the mutation they describe. Prisma `$extends` auto-capture is rejected — documented rollback/interactive-transaction problems and CRUD noise that can't drive a tenant-visible activity feed ([prisma/prisma#20016](https://github.com/prisma/prisma/discussions/20016)).
- **Append-only enforcement:** the runtime DB role has no UPDATE/DELETE on the table, plus a `BEFORE UPDATE OR DELETE` raise-exception trigger; Prisma Migrate runs on separate owner credentials (`DIRECT_URL`). Set up early — Neon's default role is owner-level.
- **No foreign keys, by design.** `tenantId`, `actorId`, `targetId` are plain columns. Audit rows must survive deletion of their targets, their actors, and (for `visibility = PLATFORM` events) even the tenant. Referential lookups are by convention.
- **Retention** (class R3, §5): auth events 12 months, admin/impersonation/permission events 24 months ([CNIL's logging recommendation](https://www.cnil.fr/fr/la-cnil-publie-une-recommandation-relative-aux-mesures-de-journalisation) is the only EU-DPA concrete number; IMY publishes none — what matters is a documented, enforced schedule), continuity-box events retained for the life of the box + 24 months. Enforced by a Vercel-cron job under a privileged role (pg_cron does not fire on scale-to-zero). GDPR erasure **pseudonymizes the actor and keeps the event** — never cascade-deletes audit rows.
- **No partitioning** at tens of tenants; `(tenantId, createdAt)` b-tree carries tens of millions of rows. Escape hatch documented in `TENANCY.md`.

### 3.1 Must-capture catalog (write-time visibility in brackets)

| Domain | Events |
|---|---|
| Auth | `auth.login_succeeded`, `auth.login_failed`, `auth.mfa_enabled`, `auth.mfa_disabled`, `auth.mfa_verification_failed`, `auth.backup_codes_reissued`, `auth.factor_replaced`, `auth.sessions_revoked`, `auth.password_changed`, `auth.email_changed` [TENANT] *(the second and third added 2026-10-02, slice 84 — C50: a member replacing their own authenticator, and signing devices out from "Your devices"; an owner's reset and sign-out of a teammate are `member.two_factor_reset` and `member.signed_out_everywhere`)* |
| Platform auth | `platform.login_succeeded`, `platform.login_failed`, `platform.mfa_verification_failed`, `platform.mfa_enabled`, `platform.mfa_disabled`, `platform.password_changed`, `platform.email_changed`, `platform.factor_replaced`, `platform.backup_codes_reissued`, `platform.sessions_revoked` [PLATFORM] — **added 2026-09-11** (the last three 2026-10-02, slice 84: an account-level change made on the member plane's `/account`, written here too for a console principal or an account no workspace recorded — `src/auth/audit-hooks.ts`, `recordAccountEvent`). The ops console recorded nothing at all before that: its Better Auth instance carried no `auditPlugin` and `databaseHooks` holding only the session stamp, so sign-ins, failures and second-factor changes on the plane that reaches `app_platform` left no trace. They are `platform.*` rather than `auth.*` because they are a different KIND of row — `tenant_id` is NULL (there is no tenant, not an unknown one), the actor id lives in the global `user` namespace rather than a tenant's `member` namespace, and the audience is the operator. Writing them as `auth.*` would also route them through `recordForUserMemberships`, which fans out per ACTIVE membership and therefore writes ZERO rows, silently, for a platform admin who is a member of no tenant. Written by `recordPlatformEvent()` (`src/db/platform-audit.ts`) under `app_platform`, because `audit_tenant_insert`'s `WITH CHECK (tenant_id = app.tenant_id)` forbids `app_runtime` from inserting a NULL tenant at all. **The operator's scripts write here too, as SYSTEM with `via: "operator"`** *(slice 147, C118)*, each in the transaction of what it did: `platform.first_accounts_made` (who was given the console, and what the new workspace starts without), `platform.two_factor_reset` (and `member.two_factor_reset` in each of the person's workspaces), `platform.password_link_made`, and `platform.password_changed` since C30. |
| Impersonation | `impersonation.started`, `impersonation.ended` — both identities, always [TENANT] (visible to the tenant in their own log, §7) |
| Membership & authz | `member.invited`, `member.joined`, `member.suspended`, `member.removed`, `member.two_factor_reset`, `member.signed_out_everywhere` *(the two added 2026-10-02, slice 84 — an owner's reset of a teammate's two-factor and sign-out everywhere; actor the owner, target the teammate)*, `member.password_link_made` *(slice 147, C118: the operator made them a link to a new password because no mail went out; as SYSTEM, `via: "operator"`, in each of their workspaces, as that operator's own two-factor reset is)*, `role.created`, `role.updated`, `role.deleted`, `permission.granted`, `permission.revoked`, `assignment.client_added/removed`, `assignment.project_added/removed` [TENANT] |
| Contacts & portal | `contact.created`, `contact.invited`, `contact.invite_withdrawn` (slice 144: its mail did not go, so the link nobody has was withdrawn), `contact.activated`, `contact.suspended`, `contact.access_restored`, `contact.access_revoked`, `contact.updated`, `contact.deleted`, `contact.summary_stopped`, `contact.summary_started` *(the two added 2026-10-07 — Phase 5 slice 101: a person's own weekly summary stopped or started again from its link; actor SYSTEM, target the Contact, metadata `{ via }` only)* [TENANT] |
| Files & visibility | `file.uploaded`, `file.downloaded` (incl. every portal download), `document.visibility_changed` (INTERNAL↔CLIENT_VISIBLE flips are privileged), `document.deleted`, `document.restored` *(slice 126 — a file a task's deletion took, back with the task from the bin; files have no bin of their own)* [TENANT] |
| Money | `contract.sent`, `contract.signed`, `contract.declined`, `invoice.issued`, `invoice.sent`, `invoice.paid`, `invoice.credited`, `series.created` [TENANT] |
| Data egress | `export.requested`, `export.generated`, `export.downloaded` [TENANT] |
| Continuity box | `continuity_box.sealed`, `.resealed`, `.beneficiary_changed`, `.trustee_changed`, `.open_requested`, `.request_withdrawn`, `.vetoed`, `.escalated`, `.opened` (the once), `.download_issued` (every presign), `.closed` [TENANT] |
| Platform plane | `tenant.provisioned`, `tenant.suspended`, `tenant.offboarded`, `entitlements.changed`, `plan.changed`, `flag.changed`, `platform.tenant_access` (reason-logged support access, §7) [PLATFORM; `entitlements.changed`, `plan.changed`, `platform.tenant_access` mirrored TENANT]; *(slice 148, C118 — as SYSTEM, by the operator's scripts:)* `platform.backup_made` and `platform.brought_back` [PLATFORM], and `tenant.brought_back` in every workspace's own log when the database was brought back as it was at an earlier time [TENANT] |

*(rows below added 2026-08-16 — work-management plan; per-phase in PLAN.md. Routine field edits on a WorkItem are `WorkItemActivity` history, not audit — only privileged/state-changing operations are catalogued.)*

| Domain | Events |
|---|---|
| Work (2W) | `work_item.created`, `work_item.repeat_changed` *(slice 127 — a person starts, changes or stops a task's repeat, `{ from, to }`; each copy the jobs route makes audits `work_item.created` as SYSTEM with `repeatId`, `madeFor`, `nextOn` and `repeatedFromId` or `copyOf`; slice 129 — a task made through the "New task" form adds `fields`, the NAMES of what was set at birth; a member's copy audits `work_item.created` for each task it makes, as the member, with `copiedFromId` and `brought` on the copy (`labelsLeftOff` / `assigneesLeftOff` when another project could not take them) or `copyOf` on a copied subtask — no new action, no new column; its history rows are `copiedFrom` / `copiedTo`, each the other task's id in `oldRef` / `newRef` — resolved to a key when read, and only for a task of the same project — always INTERNAL)*, `work_item.deleted`, `work_item.restored` *(slice 121 — an import's Bring back; slice 126 — the project's bin and the Undo on "Task deleted", `reason: "bin" | "undo"`, with the files and comments that came back and `madePrivate` / `endedContactAssignment` when the client could see it; each file and comment that came back writes `document.restored` / `comment.restored`)*, `comment.restored`, `work_item.state_changed`, `work_item.visibility_changed`, `work_item.triaged`, `work_item.archived`, `work_item.bulk_edited`, `comment.deleted`, `comment.visibility_changed`, `comment.edited_by_other` *(added 2026-09-15 — founder decision 2026-09-12: one's own comment is routine and writes a history row only; editing someone else's is `comment:edit_any` and audits)*, `workflow.changed`, `label.created`, `label.deleted`, `project_template.applied`, `project_template.created|replaced|renamed|deleted` *(slice 124 — the name, the source project and the counts, never a task's words; a project made from a template also audits `project.created`, each `milestone.created` and each `work_item.created` with `templateId`)*, `notification.preference_changed`, `reply_address.requested|request_cancelled|confirmed|removed` *(Phase 5 slice 100 — the workspace's reply address; each with the address in its metadata; `confirmed` is a SYSTEM row naming the member who asked)*, `search.index_rebuilt` [TENANT] |
| Time (2T) | `timer.started`, `timer.stopped`, `timer.auto_stopped`, `time_entry.created`, `time_entry.edited_by_other`, `time_entry.deleted`, `time_entry.locked`, `time_entry.unlocked`, `time_entry.repriced`, `time.exported`, `rate_card.created`, `rate_card.closed`, `rate_card.cost_revealed` (aggregate, per session — never per row), `budget.created`, `budget.changed`, `budget.alert_sent`, `staff_notice.published`, `staff_notice.acknowledged` [TENANT]. **Metadata never contains a cost amount** — card id + field only. |
| Portal & sharing (2, 3) | `project.portal_enabled`, `project.portal_disabled`, `project.portal_stamp_alarm` *(added 2026-09-28, Phase 3 slice 74: actor SYSTEM; written whenever a reconcile pass reads the project's switch OFF and finds rows of that project disagreeing with it — in the pass's own transaction when it corrects them, so the correction and its record commit together, and once more after the last pass if rows are still held disagreeing. The gate should make that impossible, so the row is the durable trace of a possible exposure, never a routine event. It follows the switch the pass READ, which need not be the press that ran it. Metadata ids and counts only — `src/projects/portal-gate.ts`)*, `project.hours_sharing_changed`, `project.portal_section_changed` *(added 2026-09-30, Phase 3 slice 80: a section of the project shown or hidden on the client’s portal — layout, not a gate; metadata `{section, shown}`)*, `project.key_changed`, `project.viewed_as_contact`, `project_update.published`, `project_update.archived`, `project_update.visibility_changed`, `portal.request_created`, `portal.comment_created`, `portal.task_completed`, `portal.upload_started` and `portal.files_sent` *(slice 153: a client's file, first its door and then its sending; ids and sizes, never a name)*, `document.approval_requested`, `document.approval_decided` [TENANT] |
| Vault & assets (3V) | `credential.created`, `credential.updated`, `credential.deleted`, `credential.revealed`, `credential.copied`, `credential.totp_generated`, `credential.visibility_changed`, `credential.shared`, `credential.share_revoked`, `credential.share_viewed`, `credential.exported`, `credential.rotation_flagged`, `asset.created`, `asset.updated`, `asset.deleted`, `tenant_key.created`, `tenant_key.rotated`, `expiration.reminder_sent`, `vault.step_up_required`, `vault.reveal_budget_exceeded` [TENANT]. Metadata: credential id + field name only, never a secret, never a username. |
| Auth (1b) | `auth.step_up_required` — the ✦ step-up *challenge* (`MFA_REQUIRED` with `stepUp`), never audited as `authz.escalation_denied` (AUTHZ.md §7.5); the vault path uses `vault.step_up_required` (row above) [TENANT] |
| Jobs (2W+) | `job.run` — **one summary event per job run** (job name, counts, duration), not one per invocation (TENANCY.md §12 amendment) [PLATFORM; mirrored TENANT when the run touched exactly one tenant] |

---

## 4. Field-level encryption inventory (§9)

Mechanism: own ~80-line AES-256-GCM service (`v1.<keyId>.<iv>.<ct>.<tag>`), key in env var at v1, `keyId` in the format so rotation and a later per-tenant-DEK/KMS upgrade are additive. `prisma-field-encryption` rejected (year-stale, Prisma-version-pinned, single maintainer). Encryption is a one-way door for search — the list below is deliberate and closed; adding a field later is easy, removing one is a migration project.

| Field | Why | Notes |
|---|---|---|
| `TwoFactor.secret`, `TwoFactor.backupCodes` | TOTP material | Better Auth stores these; fold into our key inventory, verify hashed/encrypted config |
| `Tenant.bankgiro`, `Tenant.plusgiro`, `Tenant.iban`, `Tenant.bic` | Bank details (printed on invoices via snapshot at issuance) | Decrypt only in the invoice-issuance path *(amended 2026-10-09, Phase 4 slice 107: and on Settings → Invoicing, where `settings:view` reads them — they are printed on every invoice. Written v2 under the tenant's key, AAD `tenantId:tenant:<tenantId>:<field>`; read as v2 only — these columns never had a v1 writer, so a v1 value found there reads as unset. A change needs a fresh second factor and mails every owner, C75 (h).)* |
| `Tenant.databaseUrl` | Connection string = credentials | Unused in v1 (cell escape hatch); see Pushback P3 |
| `ContinuityBox.shareBCiphertext` | Shamir share B | A single share is information-theoretically useless alone; wrapping it is defense in depth, not the guarantee |
| `IntegrationConnection.credentialsCiphertext` (v2) | OAuth refresh tokens, API keys (Fortnox, Google, tenant Stripe) | One row per connection; never in logs |

**Amended 2026-08-16 (decisions 11–12; ARC-20).** *Format upgrade — one-way door, lands in Phase 1b before any encrypted app data exists:* new ciphertext is **v2** `v2.<rootKeyId>.<tenantKeyId>.<iv>.<ct>.<tag>` — the field is encrypted under a per-tenant DEK, itself wrapped by the env root keyring (`TenantKey(tenantId, keyId, wrappedDek, rootKeyId, status)`, §6.17; no KMS at v1 — a stated deviation from SECURITY.md §6's KMS seam, the seam being `rootKeyId`). **AAD is mandatory: `tenantId:model:rowId:field`** (SECURITY.md §6 already specified AAD; the v1 code lacked it) — a ciphertext moved to another row, tenant or column fails to decrypt. v1 rows stay decryptable (`v1.` prefix dispatches to the env key); re-encryption to v2 is lazy on write plus a one-off job for the five v1 fields above. `TenantKey` is back-filled for existing tenants before 3V. New inventory rows:

| Field | Why | Notes |
|---|---|---|
| `RateCard.amountCiphertext` (COST kind only, 2T) | Internal cost rate = salary-grade personal data (IMY; plan §2 legal) | AAD `tenantId:rate_card:<id>:amount`. Encrypted **on the card only** — `TimeEntry` stores `costRateCardId`, never the amount; aggregation is `SUM(seconds) GROUP BY cost_rate_card_id` → decrypt a handful of cards behind `rate:view_cost` ✦ + recent MFA. Prisma `omit` globally; never in CSV by default, never in `AuditEvent.metadata`. |
| `CredentialSecret.secretCiphertext` (3V) | The vault: type-specific secret fields as one JSON blob | AAD `tenantId:credential_secret:<credentialId>:secret`. Class-A row (§6.17) — a contact principal cannot SELECT it even for a CLIENT_VISIBLE item. Decrypted one field at a time by the reveal endpoint, audited in the same tx. |
| `CredentialSecret.totpSecretCiphertext` (3V) | Per-item TOTP seed; codes generated server-side | AAD `…:totp_secret`. Never returned — only the 6-digit code, itself audited (`credential.totp_generated`) — except in the plaintext export (`credential:export` ✦, slice 95), whose file carries it as an `otpauth://` URI, audited `credential.exported` per login. |
| `CredentialVersion.secretCiphertext` (3V) | Last-N history of the above | Same AAD scheme keyed on the version row; pruned with the item. |
| `Invoice.paymentSnapshot` (Phase 4 slice 108) | The bank details an issued invoice printed (bankgiro, plusgiro, IBAN, BIC) | The TENANT's v2 ciphertexts, **copied verbatim by the issue guard** — never re-encrypted, so they keep the tenant row's AAD (`tenantId:tenant:<tenantId>:<field>`) and decrypt under it; the database cannot read them and the application cannot forge them. An issued row is frozen, so it can never be re-keyed: **its tenant DEK stays referenced for as long as the invoice is kept (R1, seven years)** — a DEK rotation's reference census must count this column, and a DEK compromise cannot be answered by re-encrypting these rows (SECURITY §6.1). Excluded from the tenant export (its archived PDF, always bundled, carries them in print). |
| `PushSubscription.keysCiphertext` (Phase 5 slice 106) | Web Push `p256dh`/`auth` keys | AAD `tenantId:push_subscription:<id>:keys`; payloads name nothing, so the keys (and the endpoint they pair with) are the sensitive part. Decrypted by the push drain only, a device at a time (`src/jobs/push.ts`); a row that will not decrypt is skipped, never blocks the rest. |

Not encrypted, on purpose: `WorkItem`/`Comment` bodies, `TimeEntry.billRate` (a bill rate is a commercial fact shown to managers and, via `ProjectTimeSummary`, optionally to the client), `CredentialItem` metadata (name, username, url, tags — searchable, non-secret by contract; a tenant who considers a username secret puts it in the secret blob), `ClientAsset` fields. **E2EE for the vault was rejected** (§11, P8): it breaks search-by-name, share links, server TOTP, portal submission and export, and strands 3-person agencies with a lost passphrase.

**Deliberately NOT encrypted:** `Tenant.orgNr` / `Client.orgNr` and VAT numbers — Swedish organisationsnummer are public registry data (Bolagsverket) and must be printed on invoices ([ML 2023:200 17 kap. 24 §](https://www.skatteverket.se/foretag/moms/saljavarorochtjanster/momslagensregleromfakturering.4.58d555751259e4d66168000403.html)). **Caveat (enskild firma):** a sole trader's orgnr *is* the owner's personnummer. It stays unencrypted (it must appear on invoices and in exports), but is classified as personal data: excluded from logs and `AuditEvent.metadata`, included in GDPR export/erasure accounting, and flagged in the ROPA. **No personnummer column exists anywhere in this schema by design**; if one is ever added (e.g. BankID evidence), it must be encrypted — but the v1.5 BankID design keeps evidence packages in R2 (EU), referenced by `ContractSignature.evidenceFileId`, precisely so personnummer never enters Postgres.

---

## 5. Retention classes

| Class | Rule | Applies to |
|---|---|---|
| **R1 — bookkeeping** | Retained until the end of the **7th year after the calendar year in which the tenant's fiscal year ended** ([BFL 1999:1078 7 kap.](https://www.bfn.se/fragor-och-svar/arkivering/)). Issued invoices are the tenant's räkenskapsinformation; Fortleva is a försystem holding it. **Carved out of GDPR deletion** (Art. 17(3)(b), legal obligation — the tenant's, which we support contractually): tenant offboarding and client deletion never delete issued `Invoice`/`InvoiceLine`/`InvoiceSeries` rows or invoice PDF `FileObject`s inside the window; offboarding produces the promised archive export instead. EU storage (Neon Frankfurt, R2 EU) is lawful with Skatteverket notification by the tenant (BFL 7 kap. 3a §) — surfaced in ToS/DPA, see `SECURITY.md`. *(Slice 111, 2026-10-10: the bookkeeping files' records — `InvoiceExport`, `InvoiceExportEntry` — are the transfer's processing history (behandlingshistorik, BFL 5 kap. 11 §): kept on the same clock as the invoices they booked.)* | `Invoice`, `InvoiceLine`, `InvoiceSeries`, `InvoiceExport`, `InvoiceExportEntry`, `InvoiceExportDelivery` (slice 114b — what was booked in Fortnox, by which voucher), invoice-PDF and signed-contract `FileObject`s |
| **R2 — tenant-lifecycle** | Live for the tenancy; exported then hard-deleted after the offboarding grace period (platform plane, §7). Client-level deletion honors per-client GDPR erasure except R1/R3 carve-outs. | All domain models not listed elsewhere |
| **R3 — audit** | Category schedules per §3 (12/24 months; continuity = box life + 24 months); pseudonymize-don't-delete on erasure requests. | `AuditEvent` |
| **R4 — ephemeral** | TTL'd by expiry columns + sweep jobs: sessions and verifications per auth config, invites per `expiresAt`, `PENDING` FileObjects swept (with the R2 abort-incomplete-multipart lifecycle rule; the reconciliation job is not built yet). `AuthMail` rows older than its one-hour window are pruned by the next reservation for the same person, and cascade with the user. | `Session`, `ContactSession`, `Verification`, `ContactVerification`, `MemberInvite`, `ContactInvite`, `FileObject(PENDING)`, `AuthMail` |
| **R5 — continuity** | Sealed blob + box rows survive subscription lapse (deliberate entitlement exemption — a continuity box that seals itself on non-payment defeats its purpose). Exact post-lapse retention window is an open question (`OPEN_QUESTIONS.md`, "can wait"). Post-open: blob retained through the 7-day download window, then per `CONTINUITY_BOX.md` retention. | `ContinuityBox`, `ContinuityOpenRequest`, the R2 blob |

*(rows below added 2026-08-16 — decision 11 time tracking, decision 12 vault, notifications; legal basis in SECURITY.md §9.7 and the plan's legal track)*

| Class | Rule | Applies to |
|---|---|---|
| **R1 (extended)** — invoiced time | A `TimeEntry` with `invoiceLineId IS NOT NULL` (or `lockedReason ∈ {INVOICED, BILLED_EXTERNAL}`) is räkenskapsinformation underpinning an issued invoice ([BFL 1999:1078 7 kap. 2 §](https://www.bfn.se/fragor-och-svar/arkivering/)) — retained on the R1 clock, carved out of GDPR erasure. On a member's erasure request the entry survives with **`memberId` re-pointed to a per-tenant pseudonymous Member tombstone** and description scrubbed of names; hours, rate, dates stay. `InvoiceLineTimeEntry` follows the invoice. | `TimeEntry` (invoiced), `InvoiceLineTimeEntry`, `RateCard` rows referenced by an invoiced entry (`billRateCardId`), tidrapport PDFs attached to an invoice (a `Document` of a NEW kind when built — `REPORT` is the client report file since slice 115, §6.8's enum note) |
| **HR — un-invoiced time** | Employee working-time records are HR data, not bookkeeping: **tenant-configurable retention, default 2 years (SE — preskription/ATL 11 §-adjacent practice) / 3 years (US — FLSA 29 CFR 516.5)** by `Member.workCountry`; preference `time.retentionMonths.<country>`. Sweep job soft-deletes then hard-deletes; member erasure pseudonymises like R1 if the tenant has flagged the entries as evidence, else deletes. Timer telemetry (`skewMs`, `clientEventId`) is dropped at 90 d regardless. | `TimeEntry` (un-invoiced), `BudgetAlert` |
| **R2 + finance carve-out** — cost rates | `RateCard(kind=COST)` rows are salary-grade personal data: kept while any entry references them, hard-deleted 24 months after `effectiveTo` when unreferenced; **never exported to the client, never in the offboarding archive's client-facing part**, present in the tenant's own archive export (encrypted at rest there too). | `RateCard` (COST) |
| **R2 — staff notice evidence** | `StaffNoticeAcknowledgment` rows are the tenant's evidence of information duty (Art. 13 GDPR; MBL 19 §) — retained for the membership + 24 months, pseudonymised (not deleted) on erasure, like audit. `StaffNotice` versions immutable, never deleted. | `StaffNotice`, `StaffNoticeAcknowledgment` |
| **R4 (extended)** — notifications & mail | `Notification`: auto-archived at **500 per receiver** (oldest first) or **90 days** after `createdAt`, hard-deleted 12 months after archive; contact-receiver rows deleted with the contact. *(BUILT 2026-10-08 — Phase 5 slice 104, the daily `notification-retention` job; founder decision C72 (f): the 90 days run from the later of `createdAt` and `snoozedTill`, and a row snoozed into the future is never archived — §6.18 item 12.)* `EmailOutbox`: `params` (recipient-addressed template inputs) nulled at **90 days**, metadata (status, timestamps, `sesMessageId`) kept **12 months**; `EmailSuppression` kept while the address is suppressed (bounce/complaint) — it is what keeps us off SES blocklists. `PushSubscription` deleted on unsubscribe or after 3 consecutive delivery failures. `InboundEmail` raw MIME 30 d (later). | `Notification`, `EmailOutbox`, `EmailSuppression`, `PushSubscription`, `InboundEmail` |
| **R3 (refined)** — audit request fields | `AuditEvent.ip` / `userAgent` are **pseudonymised at 90 days** (ip → /24 (v4) / /48 (v6) truncation, UA → family+major) by the audit-retention cron; the event itself keeps its 12/24-month schedule. `credential.revealed` and `rate_card.cost_revealed` events are 24-month class. | `AuditEvent` |
| **R2 — vault** | `CredentialSecret` and `CredentialVersion` are hard-deleted with their `CredentialItem` (soft-delete window 30 d, then purge including versions); `CredentialShareLink` rows kept 12 months after expiry as evidence (token hash only). *(BUILT 2026-10-07 — slice 99, the daily `vault-retention` job; founder decision C67 (a), (f): after the 30 days the secret and versions are erased; the login's row is deleted, or kept bare (`purged_at`, a tombstone) — for good when a client's contact SENT it (their name for it and the date: their own "what we sent you" list stays true), or under its own name while one of its share links' records is within its 12 months, which a login's erasure never cuts short. §6.17's slice-99 note.)* `TenantKey` rows are never deleted while any v2 ciphertext under them exists; retired keys marked `RETIRED`. | `CredentialItem`, `CredentialSecret`, `CredentialVersion`, `CredentialShareLink`, `TenantKey` |

---

## 6. Draft Prisma schema

**Draft-readability note:** Prisma requires back-relation fields on both sides of every relation and disambiguated relation names where FK columns overlap (they overlap everywhere here, because composite FKs share `tenantId`). Those back-relation arrays and `@relation("name")` labels are **elided** below to keep the spec readable; the generated Phase-1 schema will include them. The same applies to the `@@map`/`@map` snake_case physical mappings fixed in §1.3 — mechanical, elided here, present in the generated schema. Column lists, keys, uniques, indexes and enums below are normative.

```prisma
// ═══════════════════════════════════════════════════════════════════
// Fortleva — draft schema v0.1 (Phase 0 spec artifact)
// Postgres 16 on Neon, region aws-eu-central-1 (Frankfurt — the only
// true EU region; London is UK; region is immutable per project).
// ═══════════════════════════════════════════════════════════════════

datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")   // Neon pooled (-pooler), runtime, restricted non-BYPASSRLS role
  directUrl = env("DIRECT_URL")     // unpooled, owner role, Prisma Migrate only
}

generator client {
  provider = "prisma-client-js"
}

// ───────────────────────────────────────────────────────────────────
// 6.1 IDENTITY & AUTH — member side (Better Auth, primary instance)
//
// Better Auth (self-hosted, >= 1.7.16, data in Neon EU) manages these
// tables: User, Session, Account, Verification (core), TwoFactor
// (twoFactor plugin), Passkey (passkey plugin). The admin plugin adds
// User.role/banned/banReason/banExpires and Session.impersonatedBy.
// Plugins deliberately NOT enabled: organization (membership lives in
// OUR schema below — the org plugin's comma-separated role storage is
// not relational), sso, scim, oidcProvider, deviceAuthorization (the
// 2026 CVE surface; enable nothing unused). Invitations are ours
// (MemberInvite / Contact invite state), not Better Auth's.
// ───────────────────────────────────────────────────────────────────

/// User — global member identity (§3: identity is global, membership is
/// tenant-scoped). One person, one login, several tenants via Member.
/// `platformRole` is THE authoritative platform-plane flag and the field
/// `authorizePlatform()` reads (AUTHZ.md §9): "SUPERADMIN" | null, never
/// a tenant Role. `role` is the Better Auth ADMIN-PLUGIN column, kept
/// only because the plugin's impersonation/ban machinery requires it;
/// it is MIRRORED from platformRole ("admin" when platformRole is set)
/// and is never read by any authorization path, tenant or platform.
/// The two names are deliberately distinct because §1.1's vocabulary law
/// forbids an ambiguous "role" on User.
/// scope=global-identity  rls=P  ret=R2 (erased when last Member link goes)  enc=none
/// audit: auth.login_succeeded | auth.login_failed | auth.password_changed | auth.email_changed
model User {
  id            String    @id @default(uuid(7))
  name          String
  email         String    @unique              // lowercase-normalized
  emailVerified Boolean   @default(false)
  image         String?
  locale        String?                        // UI language pref (sv/en/…; never assume two — §12)
  // Platform plane (ours — authoritative; AUTHZ.md §9):
  platformRole  String?                        // "SUPERADMIN" | null — platform plane only; NEVER a tenant Role
  // Better Auth admin plugin fields (vendor plumbing, mirrored from platformRole):
  role          String?                        // "admin" | null — plugin-required mirror, never read by authorization
  banned        Boolean   @default(false)
  banReason     String?
  banExpires    DateTime? @db.Timestamptz(6)
  createdAt     DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt     DateTime  @updatedAt @db.Timestamptz(6)
}

enum SessionPlane {
  MEMBER     // tenant plane
  PLATFORM   // platform console (own host: ops.naxdor.com in v1, separate ops apex from Phase 7 — ARCHITECTURE.md ARC-11)
}

/// Session — member sessions. `impersonatedBy` (admin plugin) carries the
/// platform admin's User.id during support impersonation; every request
/// under it also writes AuditEvent.impersonatorId (§7: support access is
/// not a backdoor). `activeTenantId` is a UX pointer only — authorization
/// always re-derives membership; never trust the cookie alone.
/// `plane` is the second structural barrier between planes (SECURITY.md
/// §3.3, brief §2): each route group's middleware accepts only its own
/// cookie AND its own plane value, so a member session presented on a
/// platform route is rejected on the row, not just on the cookie name.
/// Portal sessions live in ContactSession, whose plane is fixed CONTACT
/// by table identity (no column needed — that table has no other
/// audience).
/// `viewAsContactId` (Phase 3 slice 5) is the View-as-Contact MODE
/// pointer and is a UX pointer of exactly the same standing as
/// `activeTenantId`: `/view-as` re-runs `project:manage_portal`, the
/// client-scope check and the contact's own portal admission on EVERY
/// render, so a stale or forged pointer renders nothing. It is a
/// database column rather than a cookie for one reason —
/// `project.viewed_as_contact` is an AUDITED act, its only writer is the
/// server action that records the row, and a client-held pointer would
/// let a member be inside the mode with no trail.
/// scope=global-identity  rls=AUTH  ret=R4  enc=none
model Session {
  id             String       @id @default(uuid(7))
  token          String       @unique
  userId         String
  plane          SessionPlane @default(MEMBER)   // MEMBER | PLATFORM — SECURITY.md §3.3
  expiresAt      DateTime     @db.Timestamptz(6)
  ipAddress      String?
  userAgent      String?
  impersonatedBy String?                         // platform admin User.id, when impersonating
  activeTenantId String?                         // last-used tenant (UX), re-validated per request
  viewAsContactId String?                        // View-as-Contact mode (UX), re-authorized per render
  createdAt      DateTime     @default(now()) @db.Timestamptz(6)
  updatedAt      DateTime     @updatedAt @db.Timestamptz(6)

  @@index([userId])
  @@index([expiresAt])                         // sweep job
}

/// Account — Better Auth credential/provider rows (providerId
/// "credential" for password; OAuth providers later). Passwords are
/// hashed (scrypt, Better Auth default) — hashed, never reversible.
/// scope=global-identity  rls=AUTH  ret=R2  enc=none
model Account {
  id                    String    @id @default(uuid(7))
  userId                String
  accountId             String
  providerId            String
  password              String?                // hash, credential provider only
  accessToken           String?
  refreshToken          String?
  idToken               String?
  accessTokenExpiresAt  DateTime? @db.Timestamptz(6)
  refreshTokenExpiresAt DateTime? @db.Timestamptz(6)
  scope                 String?
  createdAt             DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt             DateTime  @updatedAt @db.Timestamptz(6)

  @@unique([providerId, accountId])
  @@index([userId])
}

/// Verification — Better Auth's short-lived rows for the member and
/// platform planes: the two-factor sign-in challenge (`2fa-…`, value = the
/// user id, 10 min), its attempt counter (`2fa-attempts-…`, value = the
/// COUNT, not a user id) and trusted devices (`trust-device-…`, value = the
/// user id, 30 days). Stored PLAIN — the identifier is the lookup key a
/// signed cookie carries. *(Corrected 2026-09-24, slice 58: this said
/// "email verify, reset — token hashes". Email verification is a JWT and
/// writes no row; reset rows were stored VERBATIM, and neither plane issues
/// them any more — both refuse the reset endpoints. The portal's own table,
/// `ContactVerification`, is the one that holds hashed reset tokens.)*
/// **And since C30 (2026-09-24) the MEMBER plane's reset links, HASHED
/// under a prefix of their own: `pwreset#<base64url sha256 of
/// "reset-password:<token>">`, value = the user id, 1 h** — a
/// `storeIdentifier` override for the `reset-password:` prefix only, so
/// every other row keeps its plain identifier. The prefix is what lets a
/// purge of "this member's reset links" say so without also reaching the
/// challenges and trusted devices beside them under the same user id; it
/// must never be `reset-password:` itself, which the library's plain
/// fallback would let anybody who can READ the table redeem. **Never count
/// or purge by `value` alone.** The per-recipient mail cap is counted in
/// `AuthMail`, not here. TTL'd by Better Auth, whose `findVerificationValue`
/// deletes every expired row each time it runs (consuming a row deletes only
/// that row).
/// scope=global-identity  rls=AUTH  ret=R4  enc=none
model Verification {
  id         String   @id @default(uuid(7))
  identifier String
  value      String
  expiresAt  DateTime @db.Timestamptz(6)
  createdAt  DateTime @default(now()) @db.Timestamptz(6)
  updatedAt  DateTime @updatedAt @db.Timestamptz(6)

  @@index([identifier])
  @@index([expiresAt])
}

/// AuthMail — the MEMBER plane's per-recipient auth-mail ledger (C30,
/// 2026-09-24): one row per reset or confirmation mail the plane DECIDED to
/// send, which SECURITY.md §4's "3 / h per recipient" counts. A table of its
/// own because neither mail can be counted where it lives — a confirmation
/// link is a JWT and writes no row, and a reset link shares `Verification`
/// with the two-factor rows. Counts ATTEMPTS, so using or purging a link
/// cannot refill the budget; a declined request writes nothing and a failed
/// send deletes its own row. The reservation takes the user row's lock (`FOR
/// NO KEY UPDATE`) and the database clock in one statement, so a burst mails
/// exactly three. Pruned past the window by the next reservation; cascades
/// with the user. No token, no address, no link.
/// scope=global-identity  rls=AUTH  ret=R4  enc=none
model AuthMail {
  id        String       @id @default(uuid(7))
  userId    String
  kind      AuthMailKind // PASSWORD_RESET | EMAIL_VERIFICATION, budgeted separately
  createdAt DateTime     @default(now()) @db.Timestamptz(6)

  @@index([userId, kind, createdAt])
}

/// TwoFactor — Better Auth twoFactor plugin (TOTP + backup codes).
/// MFA mandatory for platform admins and tenant owner-equivalent roles
/// (§9) — enforced in policy (AUTHZ.md), stored here.
/// scope=global-identity  rls=AUTH  ret=R2  enc=secret,backupCodes
/// audit: auth.mfa_enabled | auth.mfa_disabled | auth.mfa_verification_failed | auth.backup_codes_reissued
model TwoFactor {
  id          String @id @default(uuid(7))
  userId      String @unique
  secret      String                           // ENCRYPTED by Better Auth under BETTER_AUTH_SECRET — NOT the app field key (corrected 2026-09-24)
  backupCodes String                           // ENCRYPTED, the same way
}

/// Passkey — Better Auth passkey plugin (WebAuthn). Shape per plugin docs.
/// scope=global-identity  rls=AUTH  ret=R2  enc=none (public keys only)
model Passkey {
  id           String   @id @default(uuid(7))
  userId       String
  name         String?
  publicKey    String
  credentialID String   @unique
  counter      Int
  deviceType   String
  backedUp     Boolean
  transports   String?
  createdAt    DateTime @default(now()) @db.Timestamptz(6)

  @@index([userId])
}

// ───────────────────────────────────────────────────────────────────
// 6.2 TENANT ROOT & PLATFORM CONFIG
// ───────────────────────────────────────────────────────────────────

enum TenantStatus {
  TRIALING
  ACTIVE
  PAST_DUE      // dunning; features degrade per entitlements, continuity box exempt
  SUSPENDED     // platform action; read-only
  OFFBOARDING   // export window running
  CLOSED        // grace elapsed; R1 archive only
}

/// Tenant — a subscribing company (§1). The aggregate root of everything.
/// - entitlements: versioned JSON resolved from Stripe webhooks into
///   { schemaVersion, planCode, source, modules: { invoicing, contracts,
///   reports, issues, documentation, continuity_box, portal },
///   limits: { maxMembers, maxClients, maxStorageBytes, maxCustomRoles },
///   addons: { bankidSigning } } (§4). The seven module keys are exactly
///   the entitlement keys in AUTHZ.md §5 and the module table in
///   ARCHITECTURE.md §3, character for character — `Permission.module`
///   resolves into this object by string equality, so `reports` (never
///   "performance") and `continuity_box` (never "continuityBox") are
///   load-bearing spellings. BankID signing is an ADD-ON key, not an
///   eighth module: it gates a capability inside `contracts` (v1.5).
///   AMENDED 2026-08-16: schemaVersion → 2 adds exactly three module
///   keys — `work`, `time`, `vault` (defaults on in the v1→v2 upgrade);
///   `issues` stays as a DEPRECATED ALIAS resolved to `work`.
///   Notifications and search are core, never entitlement keys.
///   Stripe stays source of truth for exactly one fact — which Price is
///   paid — because Stripe's Entitlements API is boolean-only and cannot
///   express numeric limits (https://docs.stripe.com/billing/entitlements).
///   Read per request (~1 ms); never baked into a long-lived JWT.
///   Downgrades: read-only grandfathering — block creation past the new
///   limit, never delete or hide existing data.
/// - permissionsVersion: bumped in the same transaction as ANY role/
///   permission/assignment change; cache-invalidation stamp (AUTHZ.md).
/// - slug: reserved NOW for v2 subdomains (decision #8: single app
///   domain in v1; hostname→tenantId resolver stubbed). DNS-safe,
///   lowercase, <=63 chars, reserved-word list enforced at creation.
/// - cell / databaseUrl: physical-isolation escape hatch (§2, TENANCY.md).
/// - orgNr…bic: invoice-issuer identity, snapshotted onto every issued
///   invoice. orgNr may be a personnummer for enskild firma (§4 caveat).
/// scope=tenant-root  rls=T  ret=R2 (R1 outlives via snapshots/archive)  enc=databaseUrl,bankgiro,plusgiro,iban,bic
/// audit: tenant.provisioned | tenant.suspended | tenant.offboarded | entitlements.changed | plan.changed
model Tenant {
  id                 String       @id @default(uuid(7))
  name               String                        // display name
  legalName          String?                       // as printed on invoices, if different
  slug               String       @unique          // v2 subdomain; reserved from day 1
  status             TenantStatus @default(TRIALING)

  // Commercial (Phase 7 fills these; the SHAPE exists from Phase 1 — §4)
  entitlements          Json                       // versioned JSON — see model comment
  entitlementsUpdatedAt DateTime?  @db.Timestamptz(6)
  planCode              String?                    // convenience mirror; entitlements JSON is authoritative
  stripeCustomerId      String?    @unique         // OUR billing of the tenant. Nothing anticipates Stripe Connect.
  stripeSubscriptionId  String?
  billingCurrency       String?    @db.Char(3)     // SEK/USD — sticky per Stripe customer; day-1 decision, OPEN_QUESTIONS
  trialEndsAt           DateTime?  @db.Timestamptz(6)

  // AuthZ cache stamp
  permissionsVersion Int           @default(1)

  // Physical-isolation escape hatch (unused v1)
  cell        String?
  databaseUrl String?                              // ENCRYPTED; see Pushback P3

  // Invoice-issuer identity (seller side; snapshotted at issuance)
  orgNr          String?                           // public registry data; enskild-firma caveat §4
  vatNumber      String?                           // SE + orgnr + 01
  seat           String?                           // säte (ABL 28 kap. 5 §)
  fSkattApproved Boolean @default(false)           // "Godkänd för F-skatt" line
  addressLine1   String?
  addressLine2   String?
  postalCode     String?
  city           String?
  countryCode    String? @db.Char(2)
  bankgiro       String?                           // ENCRYPTED
  plusgiro       String?                           // ENCRYPTED
  iban           String?                           // ENCRYPTED
  bic            String?                           // ENCRYPTED

  // Storage quota metering (transactional counter; its reconciliation job is not built yet)
  storageUsedBytes BigInt @default(0)

  defaultLocale String  @default("sv")             // per-tenant, never hardcoded (§12)

  suspendedAt  DateTime? @db.Timestamptz(6)
  offboardedAt DateTime? @db.Timestamptz(6)
  deleteAfter  DateTime? @db.Timestamptz(6)        // hard-delete grace deadline (§7)
  createdAt    DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt    DateTime  @updatedAt @db.Timestamptz(6)
}

/// TenantPreference — "entitled but disabled by choice" (§4 gate 2) plus
/// misc tenant settings. Keyed rows (not one JSON blob) so every flip is
/// individually audited and re-enabling never needs platform involvement.
/// Keys from a typed catalog: module.invoicing.enabled,
/// module.portal.enabled, module.continuity_box.enabled, locale.default, …
/// Slice 151 (C119 (a)): portal.privacyUrl, the agency's own privacy page,
/// https only, linked from the foot of the portal; no row = none. The name
/// the clients read is Tenant.name. The two are changed together on one card
/// (`settings:edit` and the member's code typed in the form; audited
/// `tenant.company_changed` with the old and the new value; every owner mailed).
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: preference.changed
model TenantPreference {
  id                String   @id @default(uuid(7))
  tenantId          String
  key               String
  value             Json
  updatedByMemberId String?
  updatedAt         DateTime @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, key])
}

/// TenantCounter — small monotonic counters for human-facing numbers with
/// NO legal gap-free requirement (work-item numbers, update seq). Invoices
/// do NOT use this — they use InvoiceSeries (§6.7 + §9 of this doc) with
/// stricter rules.
/// AMENDED 2026-08-16: keys are namespaced per project — `work_item:
/// <projectId>` (WorkItem.number, displayed `<Project.key>-<number>`) and
/// `project_update:<projectId>` (ProjectUpdate.seq) — allocated by ONE
/// helper `counters.next(tx, key)` = `INSERT … ON CONFLICT (tenant_id,
/// key) DO UPDATE SET value = tenant_counter.value + 1 RETURNING value`
/// inside the creating transaction (§9). Gaps on rollback are acceptable.
/// scope=tenant  rls=A  ret=R2  enc=none
model TenantCounter {
  tenantId String
  key      String                               // "work_item:<projectId>" | "project_update:<projectId>" | …
  value    Int    @default(0)

  @@id([tenantId, key])
}

/// FeatureFlag — engineering-owned, temporary, never monetization (§4
/// gate 4; evaluation order: flag-killswitch → entitlement → preference
/// → permission). `removeBy` nudges the post-rollout deletion the brief
/// demands. Platform-plane data; tenants never see it.
/// scope=platform  rls=P  ret=R2  enc=none
/// audit: flag.changed [PLATFORM]
model FeatureFlag {
  id              String    @id @default(uuid(7))
  key             String    @unique             // e.g. "new-portal-timeline"
  description     String
  defaultOn       Boolean   @default(false)
  tenantOverrides Json?                         // { "<tenantId>": true|false } — fine at tens of tenants
  removeBy        DateTime? @db.Timestamptz(6)  // flags are temporary by definition
  createdAt       DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt       DateTime  @updatedAt @db.Timestamptz(6)
}

/// StripeWebhookEvent — the idempotency ledger ARCHITECTURE.md §5 and
/// ARC-07 name. Platform-scoped (no tenantId: an event may arrive before
/// its tenant is resolvable, and platform-plane rows must survive tenant
/// deletion). The handler INSERTs `eventId` first; a unique violation
/// means "already processed" — the whole idempotency guarantee, enforced
/// by the constraint rather than by a read-then-write race. `payloadDigest`
/// (SHA-256 of the raw body) detects replayed-but-altered payloads;
/// `processedAt` NULL means received-but-not-finished, which the nightly
/// billing-reconciliation job sweeps. Lands with Phase 7 (Stripe), shape
/// fixed here because it is referenced by ARCHITECTURE.md.
/// scope=platform  rls=P  ret=R2 (pruned after 90 days)  enc=none
model StripeWebhookEvent {
  id            String    @id @default(uuid(7))
  eventId       String    @unique              // Stripe evt_… — the idempotency key
  type          String                         // e.g. "customer.subscription.updated"
  payloadDigest String                         // sha256 of the raw body
  receivedAt    DateTime  @default(now()) @db.Timestamptz(6)
  processedAt   DateTime? @db.Timestamptz(6)   // NULL = in flight / failed; reconciliation sweeps
  error         String?

  @@index([type, receivedAt])
  @@index([processedAt])
}

// ───────────────────────────────────────────────────────────────────
// 6.3 MEMBERSHIP & AUTHORIZATION (tenant plane — §3)
// Permissions are the atomic unit; roles are named bundles; assignment
// (member↔client/project) is a relationship, not a role. Every check
// goes through authorize(actor, action, resource) — see AUTHZ.md.
// ───────────────────────────────────────────────────────────────────

enum MemberStatus {
  ACTIVE
  SUSPENDED
}

/// Member — a User's membership in one Tenant (§3: membership is
/// tenant-scoped, identity is global). Role is NEVER a column here —
/// many-to-many via MemberRole from day one. App invariants (AUTHZ.md,
/// transactional): at least one member always holds the owner-equivalent
/// system role; no self-escalation; grant-subset rule.
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: member.joined | member.suspended | member.removed
model Member {
  id          String       @id @default(uuid(7))
  tenantId    String
  userId      String
  status      MemberStatus @default(ACTIVE)
  title       String?                            // display title, no semantics
  invitedById String?                            // Member.id of inviter
  // Added 2026-08-16 (decision 11, Phase 1b): the three facts the time
  // module needs about a person, and nothing more (never location, never
  // device). timezone = IANA name for localDate/week grids; workCountry =
  // ISO 3166-1 alpha-2, selects the staff-notice jurisdiction tags and the
  // HR retention default (§5); hoursPerDay = optional planning capacity
  // (7.5/8), used only for "estimate remaining" hints — never for
  // utilisation reports or comparisons (never-list, PLAN.md skip-list).
  timezone    String?                            // IANA, e.g. "Europe/Stockholm"; NULL → Tenant preference
  workCountry String?      @db.Char(2)           // ISO 3166-1 alpha-2
  hoursPerDay Decimal?     @db.Decimal(4, 2)     // planning capacity only
  joinedAt    DateTime     @default(now()) @db.Timestamptz(6)
  suspendedAt DateTime?    @db.Timestamptz(6)
  createdAt   DateTime     @default(now()) @db.Timestamptz(6)
  updatedAt   DateTime     @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, userId])
  @@unique([tenantId, id])                       // composite-FK target
  @@index([userId])                              // "my tenants" lookup
}

enum InviteStatus {
  PENDING
  ACCEPTED
  EXPIRED
  REVOKED
}

/// MemberInvite — our invitation flow (Better Auth org plugin not used).
/// Stores a token HASH, never the raw token. Accepting creates/links a
/// User and creates Member + MemberRole rows in one transaction.
/// scope=tenant  rls=A  ret=R4  enc=none
/// audit: member.invited | member.invite_revoked
model MemberInvite {
  id                String       @id @default(uuid(7))
  tenantId          String
  email             String                       // lowercase-normalized
  proposedRoleIds   Json                         // Role.id[] granted on accept (subset-checked against inviter, then and there: slice 144)
  tokenHash         String       @unique
  status            InviteStatus @default(PENDING)
  invitedByMemberId String
  expiresAt         DateTime     @db.Timestamptz(6)
  acceptedAt        DateTime?    @db.Timestamptz(6)
  createdAt         DateTime     @default(now()) @db.Timestamptz(6)

  @@index([tenantId, email])
  @@index([expiresAt])
}

/// Permission — GLOBAL seeded catalog; the atomic unit (§3). Codes are
/// immutable identifiers, forever, in the format `resource:verb` (the
/// brief's own style): invoice:create, client:delete, continuity_box:edit,
/// client:view_all (decision #5), …
/// **AUTHZ.md §3.1 is the normative source for the code format and the
/// closed 64-code catalog**; this model only stores it.
/// THREE NAMESPACES, DELIBERATELY DISTINCT — do not "harmonize" them:
///   1. permission codes      `resource:verb`      (this table)
///   2. audit actions         `entity.verb`        (AuditEvent.action, §3.1)
///   3. portal capabilities   `portal.area.verb`   (code only, AUTHZ.md §8 —
///      never rows in this table)
/// Colon vs dot is how a reader tells a member permission from an audit
/// action at a glance; codes are immutable, so this is fixed before the
/// Phase-1 seed migration and never revisited.
/// `module` ties a permission to an entitlement module so gates compose
/// (§4); it is NOT nullable — `core` permissions carry the literal string
/// "core" (AUTHZ.md §3.1), never NULL, so gate composition is a plain
/// lookup with no null branch.
/// `requiresMfa` is the storage for AUTHZ.md §7.5's permission-attached
/// MFA mandate (the ✦ set): it drives enrollment enforcement, step-up
/// gating, and the §3.5 rule that ✦ codes are never auto-propagated to
/// custom clones. The brief §9 "MFA mandatory for owner-equivalent roles"
/// requirement has no other storage anywhere — attaching it to permissions
/// rather than role names is what makes it survive role cloning.
/// Portal contacts NEVER enter this machinery (separate principal,
/// hardcoded capability set — §3, decision #6).
/// scope=platform (global reference)  rls=P  ret=permanent  enc=none
model Permission {
  id          String  @id @default(uuid(7))
  code        String  @unique                    // immutable, resource:verb
  description String
  module      String                             // "core" | "invoicing" | "contracts" | "reports" | "issues" (deprecated alias 2026-08-16) | "documentation" | "continuity_box" | "portal" | "work" | "time" | "vault" (the last three added 2026-08-16)
  requiresMfa Boolean @default(false)            // ✦ in AUTHZ.md §3.2 — §7.5 mandate + step-up
}

/// Role — tenant-scoped named bundle of permissions (§3). System role
/// templates live in CODE as seed constants; provisioning stamps them as
/// rows with isSystem=true. System roles are protected: not deletable,
/// owner-equivalent role not de-fangable (app invariant).
/// TEMPLATE KEYS ARE THE CANONICAL ONES FROM AUTHZ.md §3.3 —
/// "owner" | "manager" | "admin" | "employee". "CEO" is the seeded
/// display *name* of the owner template only; AUTHZ §7.3 pins the
/// last-owner invariant to templateKey = 'owner', so a row keyed "ceo"
/// would silently disarm that invariant.
/// LINEAGE + DRIFT (AUTHZ.md §3.5, OPEN_QUESTIONS B3 — blocks Phase 1):
/// `templateKey` marks a row derived from a template; `clonedFromKey`
/// records which template a custom clone came from; `templateVersion`
/// records the template generation the row was last reconciled against.
/// Per-permission tenant intent lives on RolePermission.source, so a
/// propagated grant is distinguishable from a tenant's own grant and a
/// tenant's explicit revoke is never re-added.
/// **This shape ships in the FIRST migration regardless of which drift
/// policy the founder picks (B3 Option A frozen clones or Option B
/// tracked-diff-additive)** — Option A simply never runs the propagation
/// job. Retrofitting diff-tracking after tenants hold custom roles is the
/// expensive direction; carrying three unused columns is not.
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: role.created | role.updated | role.deleted
model Role {
  id             String   @id @default(uuid(7))
  tenantId       String
  name           String
  description    String?
  isSystem       Boolean  @default(false)
  templateKey    String?                         // "owner" | "manager" | "admin" | "employee" — system-role identity
  clonedFromKey  String?                         // template a custom clone descends from (AUTHZ §3.3)
  templateVersion Int?                           // template generation last reconciled against (AUTHZ §3.5)
  createdAt      DateTime @default(now()) @db.Timestamptz(6)
  updatedAt      DateTime @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, name])
  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, templateKey])               // last-owner invariant lookup (AUTHZ §7.3)
}

enum RolePermissionSource {
  TEMPLATE       // came from the role's template (seed or propagated grant, actor = SYSTEM)
  TENANT_GRANT   // the tenant added it deliberately — never removed by propagation
  TENANT_REVOKE  // tombstone: the tenant removed a template permission — propagation must skip this code forever
}

/// RolePermission — role ↔ permission junction. tenantId denormalized
/// for RLS + leading-tenantId index (§2.5). Every grant/revoke bumps
/// Tenant.permissionsVersion in the same transaction and is
/// subset-guarded (cannot grant what you do not hold).
/// `source` is the override-tracking structure AUTHZ.md §3.5 and
/// OPEN_QUESTIONS B3 require from the first migration: TENANT_REVOKE rows
/// are tombstones (the permission is NOT effective) whose only job is to
/// make a tenant's deliberate trim survive template propagation; the
/// effective permission set is rows where source != TENANT_REVOKE.
/// Ships whichever drift policy the founder picks — Option A just never
/// writes TEMPLATE rows after provisioning.
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: permission.granted | permission.revoked
model RolePermission {
  tenantId     String
  roleId       String
  permissionId String
  source       RolePermissionSource @default(TENANT_GRANT)
  createdAt    DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, roleId, permissionId])
  @@index([tenantId, permissionId])
}

/// MemberRole — member ↔ role junction; multiple holders of any role,
/// multiple roles per member (§3).
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: member.role_assigned | member.role_removed
model MemberRole {
  tenantId     String
  memberId     String
  roleId       String
  assignedById String?                           // Member.id
  createdAt    DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, memberId, roleId])
  @@index([tenantId, roleId])
}

/// MemberClient — explicit member↔client assignment (§3 "the harder
/// half"). Decision #5: deny-default — zero assignments means the member
/// sees no clients unless a role grants client:view_all (seeded on
/// CEO/Manager/Admin templates only). Fail-closed.
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: assignment.client_added | assignment.client_removed
model MemberClient {
  tenantId     String
  memberId     String
  clientId     String
  assignedById String?
  createdAt    DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, memberId, clientId])
  @@index([tenantId, clientId])
}

/// MemberProject — explicit member↔project assignment; refines client
/// assignment where a member should see only some of a client's projects.
/// Semantics (union vs intersection with MemberClient) defined in AUTHZ.md.
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: assignment.project_added | assignment.project_removed
model MemberProject {
  tenantId     String
  memberId     String
  projectId    String
  assignedById String?
  createdAt    DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, memberId, projectId])
  @@index([tenantId, projectId])
}

// ───────────────────────────────────────────────────────────────────
// 6.4 CLIENTS & CONTACTS (§6) — and the portal principal (§3)
// ───────────────────────────────────────────────────────────────────

enum ClientStatus {
  ACTIVE
  ARCHIVED
}

enum VatProfile {
  SE_DOMESTIC          // Swedish VAT 25/12/6
  EU_REVERSE_CHARGE    // EU B2B, VIES-validated, "Omvänd betalningsskyldighet", box 39
  OUTSIDE_SCOPE        // non-EU B2B (e.g. US), outside scope of EU VAT, box 40
}

/// Client — a customer of a tenant; a company record, never a login (§1).
/// internalNotes is INTERNAL-ONLY: never selected by the portal read
/// model (column-level rule — RLS is row-level; see §2.3 note), never in
/// exports to the client, never in AuditEvent.metadata.
/// vatProfile is the default applied to new invoices (derived from
/// country + VAT number; overridable per invoice at draft time).
/// scope=client-root  rls=B (portal restrictive: id = app.client_id)  ret=R2 (R1 survives via invoice snapshots)  enc=none (orgNr enskild-firma caveat §4)
/// audit: client.created | client.updated | client.archived | client.deleted | client.note_updated
model Client {
  id                    String       @id @default(uuid(7))
  tenantId              String
  name                  String
  orgNr                 String?                  // org.nr / company reg no; may be personnummer (enskild firma)
  vatNumber             String?                  // buyer VAT id for reverse charge (EN 16931 BT-48)
  vatNumberValidatedAt  DateTime?    @db.Timestamptz(6)  // last successful VIES check
  vatProfile            VatProfile?              // default; per-invoice override allowed
  countryCode           String?      @db.Char(2)
  addressLine1          String?
  addressLine2          String?
  postalCode            String?
  city                  String?
  billingEmail          String?
  invoiceLocale         String?                  // sv/en — per client, not per tenant
  status                ClientStatus @default(ACTIVE)
  internalNotes         String?                  // INTERNAL-ONLY (§5) — excluded from every portal projection
  archivedAt            DateTime?    @db.Timestamptz(6)
  createdAt             DateTime     @default(now()) @db.Timestamptz(6)
  updatedAt             DateTime     @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])                       // composite-FK target for ALL client-scoped children
  @@index([tenantId, status])
  @@index([tenantId, name])
}

/// Fixed portal capability profiles. Names and split come from AUTHZ.md
/// §8, which is the source of truth for WHICH capabilities each profile
/// carries — do not restate the split here, it drifts.
/// CONTACT_FINANCE (invoices + contracts only) is reserved for v2.
enum ContactPortalProfile {
  CONTACT_PRIMARY        // all v1 capabilities: projects, documents, issues, invoices, contracts, signing, continuity
  CONTACT_COLLABORATOR   // projects, documents, issues. No money, no signatures, no continuity
}

enum ContactPortalStatus {
  NO_ACCESS  // contact record exists; no portal login
  INVITED
  ACTIVE
  SUSPENDED
  REVOKED
}

/// Contact — a person at a client; the ONLY portal principal (§1, §3).
/// Decision #6: a fully separate identity from User — its own credential/
/// session/verification tables below, its own Better Auth instance
/// (modelName-mapped user→Contact etc.), its own cookie prefix and route
/// group (/portal), own session audience. A member and a contact with
/// the same email are two unrelated accounts, by design.
/// Invite-only, enforced in our code: no public portal signup path
/// exists; ContactAccount rows are only ever created through invite
/// acceptance. portalProfile is a HARDCODED enum, not the Role machinery —
/// contacts never enter tenant RBAC (see Pushback P1).
/// email is globally unique in v1 (single app domain — decision #8 —
/// makes portal login email-keyed); relaxes to (tenantId, email) when
/// Host-based tenant resolution lands in v2 (see Pushback P2).
/// scope=client  rls=B (restrictive: clientId = app.client_id)  ret=R2 (identity fields erasable on GDPR request; audit pseudonymized)  enc=none
/// audit: contact.created | contact.invited | contact.invite_withdrawn | contact.activated | contact.suspended | contact.access_restored | contact.access_revoked
///
/// HOW THE PORTAL INSTANCE ACTUALLY REACHES THIS TABLE (added
/// 2026-09-20, Phase 3 slice 1 — the pin above says the Better Auth
/// instance is "modelName-mapped user→Contact" and stops there, which
/// is not implementable as written). `contact` is class B: its
/// `tenant_isolation` policy is `tenant_id = app.tenant_id`, and
/// sign-in has no tenant — the tenant is what an email lookup is FOR.
/// With the GUC unset the comparison is NULL, so a mapped instance
/// reads zero rows and nobody can sign in. The member plane never meets
/// this because `user` is global with a blanket `allow_runtime`.
/// Resolved with the `withUser()` pattern, not a blanket policy and not
/// a BYPASSRLS connection: `contact_auth_lookup` (migration
/// 20260920210000) admits the single row named by a transaction-local
/// `app.auth_contact_email` or `app.auth_contact_id`, set only by
/// src/db/portal-identity.ts. It is SELECT-only — invite-only is
/// therefore a database fact, not just `disableSignUp` — and auth-path
/// WRITES are brokered through `withTenant(..., {type:'system'})`,
/// because a tenant-less UPDATE here fails on the `search_index` feed
/// trigger. `contact_auth_path_immutable` keeps tenancy, client,
/// portalProfile and portalStatus unchangeable on that path.
model Contact {
  id            String              @id @default(uuid(7))
  tenantId      String
  clientId      String
  // Better Auth identity-required fields (portal instance):
  name          String
  email         String              @unique      // v1 global; v2 relax to (tenantId,email) — P2
  emailVerified Boolean             @default(false)
  image         String?
  // Domain fields:
  title         String?
  phone         String?
  portalProfile ContactPortalProfile @default(CONTACT_COLLABORATOR)  // capability set per AUTHZ.md §8
  portalStatus  ContactPortalStatus @default(NO_ACCESS)
  invitedAt     DateTime?           @db.Timestamptz(6)
  invitedById   String?                          // Member.id
  activatedAt   DateTime?           @db.Timestamptz(6)
  locale        String?                          // sv | en, set on the Contacts tab (slice 151). NULL: the portal follows their browser, their mails the workspace
  createdAt     DateTime            @default(now()) @db.Timestamptz(6)
  updatedAt     DateTime            @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, email])                    // permanent tenant-scoped unique (v1 also has global)
  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, clientId])
}

/// ContactSession — portal sessions (second Better Auth instance).
/// Separate cookie name/prefix and audience from member Session — a
/// portal token is rejected on tenant routes by table + audience alone,
/// before any role check (§2 "three planes"). Its plane is fixed
/// `CONTACT` by table identity (SECURITY.md §3.3): no column exists
/// because no other value is representable — the barrier is the table.
/// scope=client (via contact)  rls=AUTH  ret=R4  enc=none
model ContactSession {
  id        String   @id @default(uuid(7))
  token     String   @unique
  contactId String
  expiresAt DateTime @db.Timestamptz(6)
  ipAddress String?
  userAgent String?
  createdAt DateTime @default(now()) @db.Timestamptz(6)
  updatedAt DateTime @updatedAt @db.Timestamptz(6)

  @@index([contactId])
  @@index([expiresAt])
}

/// ContactAccount — portal credentials (credential provider only in v1;
/// no social login for contacts). Created exclusively via invite accept.
/// scope=client (via contact)  rls=AUTH  ret=R2  enc=none (password hashed)
model ContactAccount {
  id         String   @id @default(uuid(7))
  contactId  String
  accountId  String
  providerId String                              // "credential" only in v1
  password   String?                             // hash
  createdAt  DateTime @default(now()) @db.Timestamptz(6)
  updatedAt  DateTime @updatedAt @db.Timestamptz(6)

  @@unique([providerId, accountId])
  @@index([contactId])
}

/// ContactVerification — portal password-reset tokens, stored as a SHA-256 of the
/// identifier (`verification.storeIdentifier: "hashed"`, since 2026-09-24 — until then
/// they were stored verbatim, and this line said "hashes" over rows that were not).
/// `value` is the contact id. Invitation tokens are NOT here: they live, hashed, in
/// `ContactInvite`. Email verification writes no row — it is a self-contained JWT.
/// Contact MFA (TOTP) is v2 — see Pushback P5.
/// scope=client (via contact)  rls=AUTH  ret=R4  enc=none
///
/// `updatedAt` CORRECTED IN 2026-09-20 (Phase 3 slice 1): the column
/// was missing from this listing and is REQUIRED. Unlike `session` and
/// `account`, whose `updatedAt` carries only `onUpdate` and is skipped
/// on create, Better Auth's core `verification.updatedAt` has a
/// `defaultValue` (@better-auth/core .../db/get-tables.mjs), so
/// transformInput emits it on EVERY create. Against a table without the
/// column, the first token written here would have died on an
/// unknown-argument error (written when invitation tokens were expected in
/// this table; they live in `ContactInvite`, and only reset tokens come here). The member `Verification` has always had it.
model ContactVerification {
  id         String   @id @default(uuid(7))
  identifier String
  value      String
  expiresAt  DateTime @db.Timestamptz(6)
  createdAt  DateTime @default(now()) @db.Timestamptz(6)
  updatedAt  DateTime @updatedAt @db.Timestamptz(6)

  @@index([identifier])
  @@index([expiresAt])
}

// ───────────────────────────────────────────────────────────────────
// 6.5 PROJECTS, VERSIONS, MILESTONES (§6)
// The portal's main surface: timeline = Milestones + ProjectVersions
// (a list with approvals, not a Gantt — competitive research).
// ───────────────────────────────────────────────────────────────────

enum ProjectStatus {
  PLANNED
  ACTIVE
  PAUSED
  COMPLETED
  CANCELLED
  ARCHIVED
}

/// Project — belongs to exactly one Client (§6). `type` is free text
/// (tenant-defined taxonomy; an enum here would smuggle in one agency's
/// vocabulary — §12). Portal projection exposes: name, type, status,
/// dates, productionUrl, stagingUrl, current version, milestones,
/// versions. INTERNAL-ONLY fields (excluded from portal projection):
/// repoUrl, hostingNotes, internalNotes. "Current version" is derived
/// (latest ProjectVersion with shippedAt set) — no denormalized pointer
/// to keep write paths single-sourced.
/// AMENDED 2026-08-16 (work-management plan §3.1–3.3; lands Phase 2):
/// - key: <= 8 chars, [A-Z][A-Z0-9]*, unique per tenant, the human prefix
///   of every WorkItem ("ACME-12"). Changing it is audited
///   (project.key_changed) and old keys are NOT redirected in v1.
/// - portalEnabled: THE project-level portal gate (§2.3 refinement).
///   Default false. Fanned out by trigger to `portal_enabled` on every
///   projectScoped table; flipping it is project:manage_portal + audited
///   (project.portal_enabled/disabled). Turning it off hides everything
///   in the project from every contact at the RLS layer — per-item
///   visibility decisions are preserved, not cascaded. "Everything"
///   includes a row written WHILE the switch runs only since slice 74
///   (2026-09-28, migration 20260928180000's gate: such a row is stamped
///   FALSE while the switch is in flight and re-derived after it; before
///   slice 74 it kept `true`).
///   It does not reach a presigned download link already minted — that
///   lives out its 60 s.
/// - hoursSharingMode: what the portal's hours widget may show
///   (CONTACT_PRIMARY only): NONE (default) | HOURS | BILLABLE_AMOUNT.
///   Drives ProjectTimeSummary.visibility (§6.15). Never per-member.
/// - portalShowTasks / portalShowUpdates / portalShowMilestones /
///   portalShowFiles [ADDED 2026-09-30, Phase 3 slice 80, founder
///   decision C47]: which parts of the project the client's portal DRAWS
///   — its one-screen page and its card on the portal's home. NOT NULL
///   DEFAULT true. LAYOUT, NOT A GATE: no policy reads them, no trigger
///   fans them out, no child row copies them, and a hidden section's rows
///   stay reachable by link, "Waiting on you" and the Files page, and the
///   all-updates page opens at its address (C47b); taking a row away is making it INTERNAL.
///   The portal's projections read them off this row under the contact
///   principal (`followSectionSwitches` on the task and update lists; the
///   timeline always). Tasks hidden keeps the client's own `kind =
///   REQUEST` rows, filtered in the `where`, never selected (C47c).
///   Written by `setPortalSection` under project:manage_portal.
/// - billingCurrency / defaultBillable: what the project is billed in. Its
///   hours keep the currency of the rate they were written with, which may
///   be another, and nothing is converted in time money (§6.15 "AS BUILT —
///   slice 141"); defaultBillable seeds TimeEntry.billable.
/// - leadMemberId: the accountable member (shown to staff, not portal).
///   Whoever makes the project, until it is changed on the Overview
///   (slice 142); hears its client first (§6.18, item 15).
/// - updateCadence {NONE, WEEKLY, BIWEEKLY, MONTHLY}: intent only in
///   Phase 3; ProjectUpdateSchedule (Phase 5) enforces reminders.
/// - autoArchiveMonths?: explicit, tenant-chosen archive of DONE items —
///   never ADO's silent 183-day disappearance; NULL = never.
/// - autoStartParent / autoCompleteParent: WorkItem parent rollup rules
///   executed by the state service (child IN_PROGRESS ⇒ parent
///   IN_PROGRESS; all children DONE/CANCELLED ⇒ parent DONE).
/// - roundingRuleId? [Phase 4]: → RoundingRule (§6.15); applied at
///   invoice-line creation only. Column reserved, NULL until Phase 4.
/// - defaultServiceId? [ADDED 2026-08-20, D4]: → Service (§6.6, the
///   "agreement") — seeds TimeEntry.serviceId when the member picks
///   none (the whole-project-under-one-agreement case); the per-entry
///   picker overrides. Managed with service:* + rate:manage_bill.
/// - hostingNotes: still POINTERS only. Live credentials now have a home
///   (CredentialItem/CredentialSecret, §6.17); hostingNotes stays free
///   text for provider/plan/where-to-look and is never a secret field.
/// rls=B projectScoped on ITS OWN ROW: portal_gate for `project` is
/// `client_id = app.client_id AND portal_enabled` (a project row is
/// structural — it has no visibility column of its own).
/// scope=client  rls=B (projectScoped)  ret=R2  enc=none
/// audit: project.created | project.updated | project.status_changed | project.archived | project.key_changed | project.portal_enabled | project.portal_disabled | project.portal_stamp_alarm (slice 74, actor SYSTEM — §3.1) | project.hours_sharing_changed | project.portal_section_changed (slice 80, `{section, shown}`) | project.viewed_as_contact
model Project {
  id            String        @id @default(uuid(7))
  tenantId      String
  clientId      String
  key           String                           // ADDED 2026-08-16 — <= 8 chars, unique per tenant, WorkItem prefix
  name          String
  type          String?                          // free text: "website", "crm", …
  scopeSummary  String?                          // short client-visible scope description
  status        ProjectStatus @default(PLANNED)
  startDate     DateTime?     @db.Timestamptz(6)
  launchDate    DateTime?     @db.Timestamptz(6)
  productionUrl String?                          // client-visible; also CrUX subject (§6.10)
  stagingUrl    String?                          // client-visible
  repoUrl       String?                          // INTERNAL-ONLY
  hostingNotes  String?                          // INTERNAL-ONLY (provider, plan, credentials POINTERS only — never secrets; live secrets → CredentialItem §6.17)
  internalNotes String?                          // INTERNAL-ONLY
  // ADDED 2026-08-16 (work-management plan):
  portalEnabled      Boolean          @default(false)   // the project-level portal gate; trigger fans out to portal_enabled
  hoursSharingMode   HoursSharingMode @default(NONE)    // portal hours widget mode (CONTACT_PRIMARY only)
  portalShowTasks      Boolean @default(true)           // ADDED 2026-09-30 (C47): layout only — see above
  portalShowUpdates    Boolean @default(true)
  portalShowMilestones Boolean @default(true)
  portalShowFiles      Boolean @default(true)
  billingCurrency    String?          @db.Char(3)       // what the project is billed in; its hours may be priced in another (§6.15, slice 141)
  defaultBillable    Boolean          @default(true)    // seeds TimeEntry.billable
  leadMemberId       String?                            // accountable member (staff-only projection)
  updateCadence      UpdateCadence    @default(NONE)    // intent; enforced by ProjectUpdateSchedule (Phase 5)
  autoArchiveMonths  Int?                               // explicit archive of DONE items; NULL = never
  autoStartParent    Boolean          @default(true)    // WorkItem rollup rule
  autoCompleteParent Boolean          @default(false)   // WorkItem rollup rule
  roundingRuleId     String?                            // Phase 4 → RoundingRule (§6.15); NULL until then
  defaultServiceId   String?                            // ADDED 2026-08-20 (D4) → Service (tenantId, id); seeds TimeEntry.serviceId
  archivedAt    DateTime?     @db.Timestamptz(6)
  createdAt     DateTime      @default(now()) @db.Timestamptz(6)
  updatedAt     DateTime      @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])                       // composite-FK target
  @@unique([tenantId, key])                      // ADDED 2026-08-16 — human key
  @@index([tenantId, clientId, status])
  @@index([tenantId, status])
}

/// ADDED 2026-08-16. What the portal hours widget may show; drives
/// ProjectTimeSummary.visibility (§6.15). Never per-member.
enum HoursSharingMode {
  NONE               // default: the client sees no hours
  HOURS              // billable / non-billable hours per month
  BILLABLE_AMOUNT    // hours + billable amount, in the currency the hours were priced in
}

/// ADDED 2026-08-16. Progress-update cadence intent (§6.16).
enum UpdateCadence {
  NONE
  WEEKLY
  BIWEEKLY
  MONTHLY
}

enum ProjectVersionStatus {
  DRAFT      // staff authoring release notes
  SHIPPED    // shippedAt set; visible on portal timeline
}

enum ApprovalStatus {
  NOT_REQUESTED
  PENDING            // sign-off requested from client (decision #7, v1-lite)
  APPROVED
  CHANGES_REQUESTED
}

/// ProjectVersion — what shipped when, with release notes (§6 timeline).
/// releaseNotes are client-visible once SHIPPED. Sign-off (decision #7,
/// v1-lite): approval fields inline — a portal contact approves or
/// requests changes on a shipped version; that is the whole v1 feature
/// (no separate approval entity, no reminders engine until v2).
/// LANDED 2026-09-27 (Phase 3 slice 70): staff ask with
/// `project:manage_versions` (SHIPPED, portal on, not archived; never an
/// open ask, never a standing approval — a version gains no new bytes,
/// so an approval is final), the contact decides under their own
/// principal (the four decision columns are the census entry, enforced
/// as §6.8's "LANDED" note describes on the same migration), a re-ask
/// clears the previous decision and its note. Three CHECKs carry the
/// shape; the policies carry no archive term (the writer and every
/// projection do — measured and pinned in `signoff.dbtest.ts`).
/// AMENDED 2026-08-16: rls subclass projectScoped — gains the trigger-
/// maintained `portal_enabled` column (elided below, §1.4); a SHIPPED
/// version of a portal-disabled project is invisible to contacts.
/// `visibility` remains implicit (SHIPPED ⇒ client-visible): the
/// portal_gate for this table uses `status = 'SHIPPED'` in place of the
/// visibility term (TENANCY.md §7.2 structural variant). WorkItem.
/// fixedInVersionId (§6.14) keeps the "issue → fixing release" link.
/// AMENDED 2026-12-28 (slice 152, C119; migration 20261228120000): THE
/// CLIENT IS ASKED BEFORE THE LAUNCH. A draft may be put to them, and is
/// theirs to see from that moment and not before: the gate's term is
/// `status = 'SHIPPED' OR approval_status <> 'NOT_REQUESTED'`. Staff's ask
/// is the only way out of NOT_REQUESTED, so nothing else shows them a
/// draft; and it goes out with the words the member had read, and no
/// others: `requestVersionSignoff` is given the label, the title and the
/// notes its dialog showed, they are terms of the UPDATE, and
/// VERSION_CHANGED says that a colleague has written something else since.
/// A LAUNCH puts the same words before them and is held to it as well
/// (`shipVersion`); and both name the answer of theirs that the member had read
/// (`VersionSeen.answeredAt`), so that neither goes out over one that came in
/// meanwhile (SIGNOFF_ALREADY_ANSWERED).
/// A question taken back (`withdrawVersionSignoff`: PENDING →
/// NOT_REQUESTED; refused with SIGNOFF_ALREADY_ANSWERED when the client was
/// quicker) puts the draft out of their sight again. So does hiding a draft
/// they SENT BACK (CHANGES_REQUESTED → NOT_REQUESTED, naming the answer the
/// member had read, whose words go with it). `approvalUrl` is the
/// page they are asked to look at. It belongs to an ask (CHECK
/// `project_version_approval_url_shape`: none without one, http or https,
/// 500 characters at most, no name, password or space in it; the service's
/// `src/lib/web-address.ts` is stricter), and the portal hands it out while
/// the question is open and not after. WHAT THEY WERE ASKED ABOUT STANDS:
/// the trigger `project_version_words_stand` refuses a new label, title or
/// note while the ask is open and once it is approved, whoever writes
/// (`VERSION_WORDS_STAND`; the service says VERSION_ASKED or
/// VERSION_APPROVED before it comes to that). Sent back, the title and the
/// notes are staff's again, and the client is shown neither of a draft's
/// until they are asked anew or it is launched; its label stands still
/// (VERSION_NAME_STANDS),
/// for it heads the words they wrote. A launch waits for no answer, and
/// leaves an open question open. `comment_denorm_guard` still wants SHIPPED: a comment for
/// the client on a draft is refused (no screen writes one on a version).
/// scope=client  rls=B (projectScoped; portal sees its client's rows that are SHIPPED or were put to it, in portal-enabled projects)  ret=R2  enc=none
/// audit: project_version.created | project_version.updated | project_version.shipped | project_version.approval_requested | project_version.approval_withdrawn | project_version.approved | project_version.changes_requested
model ProjectVersion {
  id                  String               @id @default(uuid(7))
  tenantId            String
  clientId            String                     // denormalized for portal RLS (§2.5)
  projectId           String
  version             String                     // "1.4.0" / "2026-05 release" — tenant convention
  title               String?
  releaseNotes        String?                    // client-visible when SHIPPED, or once they are asked about it (slice 152)
  status              ProjectVersionStatus @default(DRAFT)
  shippedAt           DateTime?            @db.Timestamptz(6)
  // Sign-off, v1-lite (decision #7):
  approvalStatus      ApprovalStatus       @default(NOT_REQUESTED)
  approvalRequestedAt DateTime?            @db.Timestamptz(6)
  approvalDecidedAt   DateTime?            @db.Timestamptz(6)
  approvalByContactId String?                    // who signed off
  approvalNote        String?                    // contact's comment
  approvalUrl         String?                    // slice 152: the page they are asked to look at; only with an ask (CHECK)
  createdByMemberId   String?
  createdAt           DateTime             @default(now()) @db.Timestamptz(6)
  updatedAt           DateTime             @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, projectId, version])
  @@unique([tenantId, id])                       // composite-FK target (~~Issue~~ WorkItem.fixedInVersionId — amended 2026-08-16)
  @@index([tenantId, clientId, shippedAt])
}

/// AMENDED 2026-08-16: SKIPPED → CANCELLED, PAUSED added — one spelling
/// of "done"/"cancelled" across Milestone and StateCategory (§6.14),
/// so the portal timeline and rollups share vocabulary.
enum MilestoneStatus {
  PLANNED
  IN_PROGRESS
  PAUSED        // added 2026-08-16
  DONE
  CANCELLED     // added 2026-08-16 — replaces SKIPPED
  // SKIPPED    — removed 2026-08-16 (never shipped; no data migration needed)
}

/// Milestone — stage view of a project (§6). Client-visible by nature —
/// but see the amendment: it is projectScoped, so it carries a
/// `visibility` column (default INTERNAL like everything else; the
/// project template flips milestones to CLIENT_VISIBLE on creation when
/// the project is portal-enabled) and `portal_enabled`. This is the
/// agency "phase" unit: WorkItem.milestoneId groups tasks under it and
/// the portal shows "Phase: Design · Next milestone: Launch due 12 Sep".
/// AMENDED 2026-08-16: `sortOrder Int` → `rank text COLLATE "C"`
/// (fractional-indexing, same ordering service as WorkItem — one
/// ordering mechanism in the product); `@@unique([tenantId, id])` added
/// as the composite-FK target for WorkItem.milestoneId; `visibility`
/// added; status enum widened.
/// scope=client  rls=B (projectScoped)  ret=R2  enc=none
/// audit: milestone.created | milestone.updated | milestone.completed
model Milestone {
  id          String          @id @default(uuid(7))
  tenantId    String
  clientId    String                             // denormalized for portal RLS
  projectId   String
  name        String
  description String?
  status      MilestoneStatus @default(PLANNED)
  dueAt       DateTime?       @db.Timestamptz(6)
  completedAt DateTime?       @db.Timestamptz(6)
  rank        String                             // ADDED 2026-08-16 — text COLLATE "C" (hand-written SQL); replaces sortOrder
  visibility  Visibility      @default(INTERNAL) // ADDED 2026-08-16 — projectScoped rows carry it
  // sortOrder Int — REMOVED 2026-08-16 (superseded by rank)
  createdAt   DateTime        @default(now()) @db.Timestamptz(6)
  updatedAt   DateTime        @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])                       // ADDED 2026-08-16 — composite-FK target (WorkItem.milestoneId)
  @@unique([tenantId, projectId, rank])          // ADDED 2026-08-16 — one position per milestone
  @@index([tenantId, clientId, visibility])
}

// ───────────────────────────────────────────────────────────────────
// 6.6 SERVICES & CONTRACTS (§6)
// ───────────────────────────────────────────────────────────────────

enum ServiceKind {
  ONE_TIME
  RECURRING
}

enum BillingInterval {
  MONTHLY
  QUARTERLY
  YEARLY
}

enum ServiceStatus {
  ACTIVE
  PAUSED
  ENDED
}

/// Service — what the client buys: builds, retainers, hosting, SEO,
/// maintenance (§6). v1 is a RECORD with renewal dates that power
/// reminders and invoice-line links; it is NOT a billing engine —
/// auto-generated recurring invoices are v2 (deliberate omission §11).
/// Client-visible in the portal (Phase 3 read surface) minus
/// internalNotes.
/// AMENDED 2026-08-16: rls subclass projectScoped when projectId is set
/// (gains `portal_enabled` — trigger sets it from the project, TRUE-
/// irrelevant/false when projectId is NULL, in which case the two-term
/// clientScoped gate applies); gains `visibility Visibility
/// @default(INTERNAL)` like every other class-B row (previously implied
/// client-visible — the default is now fail-closed, and the service form
/// asks). Also a source row of the Expirations feed (§6.17: renewsAt /
/// endsAt).
/// AMENDED 2026-08-20 (D4 — founder decision, time-tracking session):
/// Service IS the commercial "agreement" (UI label: Agreement / sv
/// Avtal; Phase 4's signed Contract stays a distinct legal document). A
/// client holds several concurrently (development @ X kr/h, maintenance
/// @ Y kr/h). Hourly rates NEVER live as columns here — they are
/// RateCard rows with scope SERVICE (§6.15): immutable, effective-
/// dated, snapshotted onto entries at write. TimeEntry.serviceId points
/// here (picked at start/during/after); Project.defaultServiceId seeds
/// it. The agreement page shows a consumption strip ("X h this period",
/// a SUM — the retainer LEDGER stays Phase 4). priceExVat/currency
/// below remain the fixed/recurring FEE of the service (e.g. hosting
/// per month) — distinct from the hourly rate cards.
/// scope=client  rls=B (projectScoped when projectId set, else clientScoped)  ret=R2  enc=none
/// audit: service.created | service.updated | service.ended
model Service {
  id              String           @id @default(uuid(7))
  tenantId        String
  clientId        String
  projectId       String?                        // optional link
  name            String
  description     String?                        // client-visible
  kind            ServiceKind
  billingInterval BillingInterval?               // RECURRING only
  priceExVat      Decimal?         @db.Decimal(12, 2)
  currency        String?          @db.Char(3)
  status          ServiceStatus    @default(ACTIVE)
  startedAt       DateTime?        @db.Timestamptz(6)
  renewsAt        DateTime?        @db.Timestamptz(6)   // next renewal — reminder driver
  endsAt          DateTime?        @db.Timestamptz(6)
  internalNotes   String?                        // INTERNAL-ONLY
  visibility      Visibility       @default(INTERNAL)  // ADDED 2026-08-16 — fail-closed like every class-B row
  createdAt       DateTime         @default(now()) @db.Timestamptz(6)
  updatedAt       DateTime         @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])                       // composite-FK target (InvoiceLine.serviceId)
  @@index([tenantId, clientId, status])
  @@index([tenantId, renewsAt])                  // renewal sweep
}

enum ContractStatus {
  DRAFT
  SENT       // out for signature / review
  SIGNED     // all required signatures collected (or signed PDF uploaded)
  DECLINED
  EXPIRED    // expiresAt passed without full signature, or term ended
  VOIDED     // withdrawn by tenant before signature
}

/// Contract — uploaded or generated, versioned, dated (§6, §10.3).
/// Versioning: a new version is a NEW row with version = n+1 and
/// supersedesId pointing at the old row (which becomes VOIDED/EXPIRED);
/// signed contracts are never edited. Files: sourceFileId = the PDF sent
/// for signature; sealedFileId = the sealed signed PDF + embedded audit
/// trail (SES flow) or the uploaded wet-ink scan. documentSha256 is the
/// hash of the EXACT bytes presented for signature — what each
/// ContractSignature attests to.
/// Portal: visible to contacts of its client on the CONTACT_PRIMARY
/// profile (AUTHZ.md §8: portal.contract.view / .sign).
/// scope=client  rls=B  ret=R2, but signed PDFs follow R1-adjacent
///   contractual retention (avtal are räkenskapsinformation when they
///   underpin bookkeeping — keep with the archive export)
/// enc=none (files live in R2; evidence never in DB)
/// audit: contract.created | contract.sent | contract.signed | contract.declined | contract.voided | contract.superseded
model Contract {
  id                String         @id @default(uuid(7))
  tenantId          String
  clientId          String
  projectId         String?
  title             String
  status            ContractStatus @default(DRAFT)
  version           Int            @default(1)
  supersedesId      String?                      // self-reference: previous version
  effectiveAt       DateTime?      @db.Timestamptz(6)
  expiresAt         DateTime?      @db.Timestamptz(6)
  sourceFileId      String?                      // FileObject: PDF as sent
  sealedFileId      String?                      // FileObject: sealed signed PDF
  documentSha256    String?                      // hash of signed bytes
  sentAt            DateTime?      @db.Timestamptz(6)
  signedAt          DateTime?      @db.Timestamptz(6)  // fully executed
  createdByMemberId String?
  createdAt         DateTime       @default(now()) @db.Timestamptz(6)
  updatedAt         DateTime       @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, clientId, status])
  @@index([tenantId, expiresAt])                 // expiry sweep
}

enum SignatureParty {
  TENANT
  CLIENT
}

enum SignatureLevel {
  SES          // v1: native click-to-accept by authenticated portal contact — legally
               // sufficient for B2B service contracts in Sweden (formfrihet, eIDAS Art. 25)
               // and the US (ESIGN/UETA):
               // https://www.docusign.com/products/electronic-signature/legality/sweden
  AES_BANKID   // v1.5: pooled broker (Idura), platform entitlement; evidence in R2 EU
  QES          // skip: not required for these contracts; enum value reserved
}

enum SignatureStatus {
  PENDING
  SIGNED
  DECLINED
}

enum SignatureConfirmation {     // slice 159, C121 (c): how the app made sure that it is the signer who signs
  PASSWORD                       // their portal password, typed once more; another way is a value added then
}

/// ContractSignature — one row per required signer per contract version.
/// Mixed levels PER PARTY by design: e.g. client signs SES in v1, later
/// AES_BANKID, while the tenant party countersigns SES — level is a
/// row attribute, not a contract attribute. The SES audit trail is
/// exactly: signer identity (member/contact link + name + email),
/// ip, userAgent, signedAt, documentSha256 — that trail is what makes
/// SES defensible (NJA 2017 s. 1105 burden-of-proof logic).
/// BankID evidence (v1.5) goes to R2 EU as an evidence package
/// (evidenceFileId) because it contains personnummer — NEVER stored in
/// Postgres (§4).
/// scope=client  rls=B (portal sees its own client's rows)  ret=R2 (follows contract archive)  enc=none (by exclusion of evidence from DB)
/// audit: contract.signature_requested | contract.signature_signed | contract.signature_declined
model ContractSignature {
  id              String          @id @default(uuid(7))
  tenantId        String
  clientId        String                         // denormalized for portal RLS
  contractId      String
  party           SignatureParty
  signerMemberId  String?                        // TENANT party
  signerContactId String?                        // CLIENT party
  signerName      String
  signerEmail     String?                        // slice 112b2: NULL on the agency's row without a confirmed reply address (C85 (e)); a client's row is signed only while this is still their address (slice 144)
  level           SignatureLevel  @default(SES)
  status          SignatureStatus @default(PENDING)
  confirmedWith   SignatureConfirmation?         // slice 159: on a client's SIGNED row and on no other (CHECK), required there by the guard; NULL on one from before
  signedAt        DateTime?       @db.Timestamptz(6)
  ip              String?
  userAgent       String?
  documentSha256  String                         // what was signed
  providerRef     String?                        // broker transaction id (v1.5)
  evidenceFileId  String?                        // FileObject: evidence package in R2 EU (v1.5)
  createdAt       DateTime        @default(now()) @db.Timestamptz(6)

  @@index([tenantId, contractId])
  @@index([tenantId, clientId])
}

// AS BUILT — Phase 4 slice 112, 2026-10-10 (founder decision C84; migration
// 20261011120000_contracts; the design and its reviews:
// docs/research/2026-10-10-slice-112-contracts-design.md, whose §10 overrides
// its body). The sketch above is SUPERSEDED where they differ:
//   - Contracts are WRITTEN IN FORTLEVA (C84 (a)) from `ContractTemplate`
//     (class A, owners and admins — `contract:manage_templates`): a ProseMirror
//     body in the contract schema (`contractExtensions` — no code, no
//     checklist), with `{{key}}` fill-ins from a fixed list filled ONCE when a
//     contract is started (C84 (e)). A template's `body` is NULLABLE (blank).
//   - `Contract`: client-level (no projectId); `origin` WRITTEN | UPLOADED
//     (signed elsewhere, 112c); status DRAFT | SENT | SIGNED | DECLINED |
//     WITHDRAWN (no EXPIRED/VOIDED: an end date is a record field for
//     Expirations, a withdrawal is WITHDRAWN); `startsOn`/`endsOn` dates;
//     `signerContactId` a DRAFT's choice with NO foreign key (a deleted contact
//     leaves a draft naming nobody; the send re-checks); `parties` and
//     `contentSha256` written BY THE GUARD at sending (112b) — the signatures
//     attest to the FROZEN RECORD's fingerprint (a jsonb_build_object of the
//     contract's fields, hashed in Postgres), not to a PDF's bytes (react-pdf
//     embeds a creation date; the e2e harness has no file storage);
//     `pdfFileId`/`signedPdfFileId` the archived PDFs. Class B,
//     status-structural (`PORTAL_GATE_VARIANTS.contract`): a contact reads one
//     of their own client once it is not a DRAFT and is sent (or uploaded and
//     shown), MAIN contacts only (`portal_contract_primary`); never writes.
//   - In slice 112 the guard refused every status move. SLICE 112b (migration
//     20261012090000, C85): the guard owns `updated_at`; SEND (the sender's typed
//     name is the agency's signature, C84 (b)) writes `parties` and
//     `contentSha256`; WITHDRAW; a NEW VERSION of a declined/withdrawn one.
//     `ContractSignature` (class B structural): one row per side, written by
//     the send (names, emails, hash copied by its guard); the client's decided
//     ONCE by that signer — a CENSUS WRITE (`portal_signature_decide` + the
//     column trigger), which a SECURITY DEFINER trigger turns into the contract's
//     SIGNED/DECLINED (`WHERE status = 'SENT'`). `ContractSignatureEvidence`
//     (class A): the client signer's IP and browser, moved off the readable row
//     by a second definer. A WITHDRAWN contract's client row stays PENDING:
//     every "waiting for a signature" read joins `contract.status = 'SENT'`.
//   - SLICE 112b2 (migration 20261013090000, C85 (e)): `signerEmail` is NULLABLE
//     on the agency's row — the guard copies the workspace's CONFIRMED reply
//     address (`mail.replyTo`), else NULL, never the sender's login email (the
//     owner fallback the mails' Reply-To uses is a login email and is not
//     read); a client row's stays NOT NULL (a CHECK). The portal reads the
//     contract and both signatures under the contact (`src/modules/contracts/
//     portal.ts`: names, typed names, moments, a decline's reason — no email,
//     no member id); the client signer signs or declines under their own
//     principal (`portal-sign.ts`), the sender is told and the signed copy
//     drawn and mailed by an announcer (`sign-announce.ts`).
//   - SLICE 112c (migration 20261014090000, C84 (f), C86): a contract SIGNED
//     ELSEWHERE is put in as `origin = UPLOADED`, born SIGNED and NOT shown,
//     with no signatures — its `signed_pdf_file_id` (a COMMITTED CONTRACT_PDF
//     the putting-in member recorded, at a key no presigned URL names: the
//     server re-writes the bytes it checked) is the record. Its title, signing
//     day and term stay editable (`contract:edit`); `shown_to_client` is the
//     client-facing switch (`contract:send`); a wrong one is deleted with its
//     file (`contract:delete`). CHECKs `contract_upload_bare` (nothing of a
//     written contract's life) and `contract_signing_day_floor`; the file
//     guard now freezes a contract PDF's recorder and dates too.
//   - SLICE 159 (migration 20261230090000, C121 (c)): `confirmedWith` says how
//     the app made sure that it is the client's signer who signs (PASSWORD).
//     The guard clears it on every row as it is written and takes no signature
//     without it from then on; the contact's column rule admits it, the
//     seventh of a decision's columns. The database cannot check a password:
//     it holds the app to saying that one was checked. Signatures from before
//     keep NULL, and nothing rewrites them.

// ───────────────────────────────────────────────────────────────────
// 6.7 INVOICING (§6, §10.2) — an invoice LEDGER, not an accounting
// system (decision #3). Modeled on EN 16931 / Peppol BIS Billing 3
// semantics so Peppol transmission is a v2+ adapter, never a remodel
// (ViDA makes intra-EU e-invoicing mandatory 2030-07-01):
// https://sfti.se/sfti/standarder/peppolbisehandel/peppolbisbilling3.49021.html
//
// SELLER-SIDE SCOPE, STATED HONESTLY (brief §10.2 asks for exactly this):
// v1 supports **Swedish-established issuing tenants only**. The whole
// issuer model is Swedish: one issuer-identity block on Tenant (orgNr,
// vatNumber, säte, F-skatt, bankgiro/plusgiro), three hard-coded VAT
// profiles, the SEK-VAT rule (vatTotalSek/fxRateToSek), and R1 retention
// keyed to BFL.
// - Selling TO US / non-EU clients is fully supported — that is the
//   OUTSIDE_SCOPE profile (Art. 44, box 40). "Swedish tenant, US client"
//   is a v1 case and Naxdor's own case.
// - A **US-established issuing entity is OUT OF SCOPE for v1**: there is
//   no sales-tax/nexus concept, no US issuer identity block, and no
//   second tax regime. A tenant operating from both Sweden and the US
//   invoices through the product from its **Swedish entity only** in v1
//   (Naxdor included); US-entity invoicing stays in whatever the tenant
//   uses today.
// - Extension path when a US-established tenant is worth building for:
//   a tenant-level tax-regime enum (SE | US | …) selecting a per-regime
//   issuer-identity profile set, since VatProfile is already per-invoice
//   and sellerSnapshot already freezes issuer identity per invoice — the
//   model bends, it does not break. Flagged in OPEN_QUESTIONS.md.
// ───────────────────────────────────────────────────────────────────

/// InvoiceSeries — per-tenant, per-fiscal-year numbering series.
/// Swedish law requires a löpnummer in one or more series uniquely
/// identifying the invoice (ML 2023:200 17 kap. 24 §); Skatteverket's
/// ställningstagande (2023-06-26, dnr 8-2362095) expects each series
/// UNBROKEN through the fiscal year:
/// https://www.faronline.se/dokument/skatteverket/stallningstaganden2/2023/skvst20230626c/
/// Therefore: `lastNumber` is a transactional counter row — NOT a
/// Postgres SEQUENCE (sequences are non-transactional; a rolled-back
/// issuance would burn a number and leave a gap). Allocation is atomic —
/// see §9 of this doc. Multiple series per tenant are legal and
/// supported (e.g. one per brand); credit notes draw from the same
/// series by default. fiscalYearStart/End support brutet räkenskapsår
/// and drive the R1 retention clock.
/// scope=tenant  rls=A (portal never reads series)  ret=R1  enc=none
/// audit: series.created
model InvoiceSeries {
  id              String   @id @default(uuid(7))
  tenantId        String
  code            String                         // series label, e.g. "A" or "2026"
  fiscalYearLabel Int                            // e.g. 2026
  fiscalYearStart DateTime @db.Timestamptz(6)
  fiscalYearEnd   DateTime @db.Timestamptz(6)
  lastNumber      Int      @default(0)           // transactional counter; see §9
  displayFormat   String   @default("{code}-{number}")  // rendering template only
  createdAt       DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, code, fiscalYearLabel])
  @@unique([tenantId, id])                       // composite-FK target
}

enum InvoiceKind {
  INVOICE
  CREDIT_NOTE   // corrections happen ONLY via credit notes — issued invoices are never edited or deleted
}

enum InvoiceStatus {
  DRAFT      // no number, fully editable, deletable
  ISSUED     // number allocated, content frozen (immutability trigger)
  SENT
  PAID
  CREDITED   // fully offset by credit note(s)
}

/// Invoice — immutable once ISSUED. Content requirements from ML
/// 2023:200 17 kap. 24 § (17-point list) + ABL 28 kap. 5 § (orgnr, säte)
/// + "Godkänd för F-skatt":
/// https://www.skatteverket.se/foretag/moms/saljavarorochtjanster/momslagensregleromfakturering.4.58d555751259e4d66168000403.html
/// - Three hard-coded VAT profiles (vatProfile) drive line tax
///   categories, legal wording, and report-box metadata (39/40).
/// - vatTotalSek: VAT amount MUST be stated in SEK whenever Swedish VAT
///   is due on a foreign-currency invoice (fxRateToSek = ECB/Riksbanken
///   rate at issuance) — the classic compliance miss.
/// - EU_REVERSE_CHARGE requires buyerVatNumber (VIES-validated;
///   viesConsultationNumber stored as proof) and the exact wording
///   "Omvänd betalningsskyldighet" in legalNotes; OUTSIDE_SCOPE gets
///   the Art. 44 outside-scope notation. Reverse-charge sales also feed
///   the tenant's periodisk sammanställning (metadata, not filing — the
///   tenant files; we are a ledger).
/// - sellerSnapshot/buyerSnapshot: full party identity frozen at
///   issuance (name, orgnr, säte, VAT no, F-skatt, addresses) so later
///   edits to Tenant/Client never mutate an issued invoice.
/// - Credit notes: kind=CREDIT_NOTE + creditsInvoiceId self-reference,
///   positive amounts, own löpnummer from the same series.
/// - Immutability enforcement: app-layer + DB trigger rejecting UPDATE
///   of ISSUED+ rows except the whitelist { status, sentAt, paidAt,
///   paidAmount, stripeCheckoutSessionId, stripePaymentIntentId,
///   externalPaymentRef, pdfFileId (set-once) } — status may only move
///   forward (ISSUED→SENT→PAID / →CREDITED).
/// - Pay-now (decision #7): paymentLinkUrl / Stripe refs; settlement
///   rails are tenant-owned — see §11 (no Stripe Connect).
/// Portal: visible to contacts of the client on the CONTACT_PRIMARY
/// profile (AUTHZ.md §8: portal.invoice.view / .pay).
/// scope=client  rls=B  ret=R1 (7-year BFL carve-out from GDPR deletion — §5)  enc=none
/// audit: invoice.created | invoice.issued | invoice.sent | invoice.paid | invoice.credited | invoice.pdf_generated
model Invoice {
  id                      String        @id @default(uuid(7))
  tenantId                String
  clientId                String
  seriesId                String?                // required at issuance; drafts may pre-select
  kind                    InvoiceKind   @default(INVOICE)
  creditsInvoiceId        String?                // CREDIT_NOTE → the invoice it credits
  status                  InvoiceStatus @default(DRAFT)
  number                  Int?                   // allocated at issuance ONLY; null while DRAFT
  displayNumber           String?                // rendered via series.displayFormat, frozen at issuance
  vatProfile              VatProfile
  issueDate               DateTime?     @db.Date // fakturadatum (law: issue date)
  supplyDate              DateTime?     @db.Date // leveransdatum if determinable & different
  dueDate                 DateTime?     @db.Date
  currency                String        @db.Char(3)
  fxRateToSek             Decimal?      @db.Decimal(12, 6)  // required when currency != SEK and Swedish VAT due
  subtotalExVat           Decimal       @db.Decimal(12, 2)
  vatTotal                Decimal       @db.Decimal(12, 2)
  vatTotalSek             Decimal?      @db.Decimal(12, 2)  // ML SEK rule
  total                   Decimal       @db.Decimal(12, 2)
  buyerVatNumber          String?                // EN 16931 BT-48; required for EU_REVERSE_CHARGE
  buyerReference          String?                // EN 16931 BT-10
  viesValidatedAt         DateTime?     @db.Timestamptz(6)
  viesConsultationNumber  String?                // VIES proof for reverse charge
  sellerSnapshot          Json?                  // frozen at issuance — see comment
  buyerSnapshot           Json?
  legalNotes              String?                // generated wording (reverse charge / outside scope / F-skatt)
  paymentTermsDays        Int?
  paymentDetailsSnapshot  Json?                  // bankgiro/IBAN as printed (decrypted → snapshotted at issuance)
  paymentLinkUrl          String?                // pay-now target (tenant rails)
  stripeCheckoutSessionId String?
  stripePaymentIntentId   String?
  externalPaymentRef      String?                // manual reconciliation note
  paidAt                  DateTime?     @db.Timestamptz(6)
  paidAmount              Decimal?      @db.Decimal(12, 2)
  pdfFileId               String?                // FileObject: archived rendering (R1)
  issuedByMemberId        String?
  issuedAt                DateTime?     @db.Timestamptz(6)
  createdAt               DateTime      @default(now()) @db.Timestamptz(6)
  updatedAt               DateTime      @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, seriesId, number])         // gap-free uniqueness; NULL numbers (drafts) are distinct in PG
  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, clientId, status])
  @@index([tenantId, status, dueDate])           // overdue sweep (overdue is derived, not a status)
}

enum TaxCategory {
  S    // standard rate (SE 25/12/6)
  AE   // reverse charge (EN 16931 category AE)
  O    // outside scope
  E    // exempt — reserved v2 (momsfri supplies); not used by the three v1 profiles
}

/// InvoiceLine — line items, linked to services/projects (§6). Amounts
/// are line-level per rate/category so per-rate taxable-amount totals
/// (ML requirement) are derivable exactly. Frozen with the invoice.
/// scope=client  rls=B  ret=R1  enc=none
model InvoiceLine {
  id             String      @id @default(uuid(7))
  tenantId       String
  clientId       String                          // denormalized for portal RLS
  invoiceId      String
  position       Int
  description    String
  quantity       Decimal     @db.Decimal(12, 3)
  unit           String?                         // "h", "st", "mo"
  unitPriceExVat Decimal     @db.Decimal(12, 2)
  discountPct    Decimal?    @db.Decimal(5, 2)
  taxCategory    TaxCategory
  vatRatePct     Decimal     @db.Decimal(5, 2)   // 25.00 / 12.00 / 6.00 / 0.00
  amountExVat    Decimal     @db.Decimal(12, 2)
  vatAmount      Decimal     @db.Decimal(12, 2)
  serviceId      String?                         // link to what was bought
  projectId      String?
  createdAt      DateTime    @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, invoiceId, position])
  @@index([tenantId, serviceId])
}

// AS BUILT — Phase 4 slice 107 (2026-10-09; founder decision C75;
// migration 20261009120000_invoice_drafts). The draft above was refined:
//  - BOTH tables are class A (portal_deny) until slice 109 builds the
//    client's view and reclasses them to B with a status gate (AMENDED by
//    slice 109: only `invoice` moved to B; `invoice_line` stays A — the PDF
//    is the client's copy of the lines); the line
//    carries its invoice's client_id through a composite FK
//    (tenant_id, client_id, invoice_id) → invoice(tenant_id, client_id, id),
//    so that reclass needs no backfill through frozen rows.
//  - The line has NO taxCategory, NO discountPct, NO serviceId/projectId,
//    NO lineVatAmount: the category is the invoice's vatProfile's, a
//    discount is a negative line, and VAT is computed ONCE PER RATE on the
//    rate's sum (EN 16931 BR-CO-17), never summed from lines. Amount CHECK:
//    amount_ex_vat = round(quantity × unit_price_ex_vat, 2) (half away from
//    zero; src/modules/invoicing/money.ts agrees), quantity > 0 and never
//    NaN; vat_rate_pct ∈ {0, 6, 12, 25} and one the invoice's treatment has
//    (invoice_line_guard; SE_DOMESTIC 25/12/6, the others 0).
//  - The invoice gained period_start/period_end (the work period),
//    our_reference, note, created_by_member_id; its totals are NULL on a
//    DRAFT (computed on read) and, from issue on, equal to what the lines
//    say — the guard recomputes them. series_id has no FK yet (the series
//    table is slice 108's); the snapshots, fx/SEK VAT, legal notes, VIES and
//    pdf columns arrive with issuing (108), the payment ones with 109.
//  - invoice_guard: a draft is a member's; it leaves DRAFT only to ISSUED,
//    by a member as themselves holding invoice:issue, dated today (±1 day of
//    UTC), due = issue_date + payment_terms_days, with ≥ 1 line, every rate
//    allowed, totals = lines, total ≥ 0; an issued row is frozen
//    (to_jsonb(NEW) − {status, updated_at}), its status only forward
//    (ISSUED → SENT|PAID|CREDITED, SENT → PAID|CREDITED, PAID → CREDITED),
//    each step by a member holding its code (send / record_payment /
//    credit); never deleted except under app.invoice_maintenance by the
//    app_platform role. Client, kind, credits and creation never change. A
//    credit note's FK binds it to an invoice of the SAME client.
//  - C75 (a): billed hours are never LOCKED by invoicing — the
//    INVOICE_DRAFT / INVOICED lock reasons are not set; the issued invoice
//    (and its frozen lines and, later, its time report) is the record.
//  - Tenant gained invoice_footer_note (the note printed on every invoice).
//    It, the four bank columns and the ten company columns (legal name, org.
//    nr, VAT nr, seat, F-skatt, address ×5) are what every invoice prints, and
//    are protected together by tenant_payment_details_guard (widened by
//    20261009150000; on app_runtime only an active member holding
//    settings:edit changes any of the fifteen); the app adds the code typed in
//    the form (a one-minute window) and mails every owner (C75 (h)–(j)).
//
// AS BUILT — Phase 4 slice 108 (2026-10-09; founder decision C76; migration
// 20261009200000_invoice_issuing). Issuing:
//  - InvoiceSeries is ONE per workspace (unique tenant_id): first_number,
//    next_number, created_by_member_id — NO fiscal-year columns, code or
//    display format: numbers are plain digits that never restart (C76 (a)),
//    credit notes draw from the same series (C76 (c)), the workspace sets the
//    first number before its first invoice (invoice:manage_series ✦, C76 (b))
//    and it is fixed once next_number has moved (invoice_series_guard; the
//    platform/owner roles are not judged — fixtures). display_number =
//    number::text.
//  - THE GUARD ALLOCATES (§9 rewritten): invoice_guard's leaving-DRAFT branch,
//    as its LAST step, increments the series row and writes number and
//    display_number — the app's values are overwritten; invoice_series_guard
//    accepts a +1 only from inside another trigger (pg_trigger_depth() > 1),
//    and a unit test (`series-census.test.ts`) holds invoice_guard as the only
//    writer of invoice_series in any migration.
//  - The guard WRITES THE SNAPSHOTS from the live rows: seller_snapshot (the
//    tenant's legal name, org nr, VAT nr, säte, F-skatt, address, footer note —
//    never tenant.name), payment_snapshot (the tenant's bank-column v2
//    CIPHERTEXTS copied verbatim — §4), buyer_snapshot (the client's name,
//    org nr, VAT nr, address). Before that it requires the seller's legal name,
//    org nr, VAT nr, address and a way to pay (the säte of an aktiebolag), the
//    buyer's name, address line and city, a country unless SE_DOMESTIC, a VAT
//    number on a reverse charge — and the treatment fitting the country
//    (reverse charge: ANOTHER member state, the VAT prefix its own, Greece EL;
//    outside scope: a non-EU buyer).
//  - locale (sv|en; NULL on a draft = the client's invoice_locale, else by
//    country — C76 (e)) fixed at issue; client.invoice_locale accepts only
//    sv/en from slice 108.
//  - VAT in SEK: fx_rate_to_sek numeric(12,6), fx_rate_date, vat_total_sek —
//    all three iff currency <> SEK and VAT <> 0; the ECB's latest file (C76,
//    the law permits it), dated within ten days before the issue date; the SEK
//    VAT is each rate's VAT × the rate, rounded, summed — recomputed by the
//    guard. No VIES columns (C76 (h)), no legal_notes column (the PDF words
//    them from vat_profile), no supply date (the work period is it).
//  - pdf_file_id → file_object (composite FK, RESTRICT, unique): set ONCE after
//    issue, a COMMITTED INVOICE_PDF; the file row frozen by
//    file_object_invoice_pdf_guard. The PDF is drawn once from the frozen
//    record (`src/modules/invoicing/pdf/`), never re-rendered; the jobs route
//    makes any one its issue did not.
//
// AS BUILT — Phase 4 slice 108b (2026-10-09; founder decisions C76 (c), (f),
// C77, C78 (a); migration 20261010090000_credit_notes). Credit notes and the
// rate's day:
//  - A CREDIT NOTE is an invoice row, kind CREDIT_NOTE, credits_invoice_id →
//    an issued INVOICE of the same client (107's composite FK). STORED
//    POSITIVE — quantities, prices, totals, as an invoice (EN 16931 type 381);
//    the PRINT negates amounts and quantities (C77 (a); `print.ts`'s `signed`,
//    the one sign rule — the list, slice 109's portal and outstanding amounts
//    and the Fortnox file (negate ONE of quantity and price) must use it; any
//    SUM over invoices must too). New columns: credit_reason (1–500, NULL on
//    an invoice, required once a credit note is issued — C77 (b)),
//    credits_display_number and credits_issue_date (written by the GUARD at
//    issue from the original: ML's unambiguous reference, in the record
//    itself). CHECK: a credit note's payment_terms_days = 0.
//  - The guard: a credit-note draft is made by a member holding invoice:credit
//    AND invoice:issue, of an ISSUED/SENT/PAID INVOICE, carrying its
//    vat_profile, currency, locale, project, period and series — kept in every
//    state; only a member holding invoice:credit edits its draft's ROW. Its
//    LINES are held by the app (openDraft takes invoice:credit; a line keeps
//    to the original's VAT rates), the issue's fingerprint and the over-credit
//    rule at issue — invoice_line_guard is 107's, unchanged (any non-contact
//    principal writes a draft's lines; the security review's nit). Issuing it:
//    its reason, a total above zero, dated no earlier than the original, the
//    ORIGINAL locked and still open, and the OVER-CREDIT RULE
//    (`invoice_credit_within`, VOLATILE so a credit note committed during the
//    lock wait is seen): at every VAT rate, signed, its own net and the
//    cumulative net of the original's issued credit notes lie between 0 and
//    the original's net there; no line at a rate the original lacks. Its
//    seller/buyer snapshots are COPIED from the original (it names the parties
//    as that invoice did); payment_snapshot = '{}' (it asks no one to pay; no
//    bank ciphertext copied); its VAT in SEK at the original's rate and date.
//    The number from the same series, last. An issued credit note's status
//    never moves (slice 109 decides "sent"). An invoice reaches CREDITED only
//    when issued credit notes' nets equal its own at every rate (and at least
//    one exists); "partly credited" is derived, never a status. VAT is per rate
//    per document (BR-CO-17), so part credits may together reverse an öre more
//    VAT than was charged — accepted (the design review's low).
//  - LOCK ORDER: a credit note's issue takes its ORIGINAL, then itself, then
//    the series; crediting in full takes the original, writes the corrected
//    copy and the credit note, issues it, and moves the original — one order.
//  - Slice 109's portal view must gate credit notes too (they stay ISSUED).
//  - C78 (a): an invoice's VAT in SEK is at the ECB rate of the day the work
//    ENDED — least(coalesce(period_end, issue_date), issue_date) — the latest
//    published on or before it (the 90-day history file for an earlier day);
//    the guard's window is the ten days before that day; a day older than
//    the history (90 days) is refused in a sentence.
//
// AS BUILT — Phase 4 slice 109 (2026-10-09; founder decision C79 (a)–(h);
// migration 20261010120000_invoice_sending; the design and its three reviews:
// docs/research/2026-10-09-slice-109-sending-design.md). Sending, the client's
// portal, Pay now, paid by hand:
//  - `invoice` gains pay_link_url (a DRAFT's, an INVOICE's only; CHECK
//    `invoice_pay_link`: https, Stripe's or PayPal's own hosts exactly —
//    buy.stripe.com, invoice.stripe.com, www.paypal.com, paypal.com,
//    paypal.me, www.paypal.me — printable ASCII, ≤ 500; `src/config`'s
//    `payLinkUrl` is the same list; frozen at issue, and the issue itself
//    never sets or changes it), sent_at (the FIRST send, emailed or marked —
//    THE PORTAL'S GATE) and paid_on (a payment marked by hand). CHECKs: for an
//    unpaid invoice ISSUED ⇔ unsent and SENT ⇔ sent; PAID has its day; a day
//    only on PAID or CREDITED (a refund keeps it).
//  - `invoice_delivery` (class A): one row per send — EMAIL (1–3 lower-cased
//    addresses that took it) or MARKED (none) — by whom, when; written only by
//    a member holding invoice:send, of an issued invoice; never changed (no
//    UPDATE grant, and its guard); cascades with its invoice.
//  - `invoice_payment_note` (class A, one per invoice): the AGENCY's note on a
//    payment — not a column of `invoice`, because `invoice` is a client's to
//    read once sent (the pre-apply review's medium). Written only by a member
//    holding invoice:record_payment right after THIS transaction moved the
//    invoice to PAID (a transaction-local `app.invoice_paid_now` marker the
//    guard sets, and the row's xmin); deleted by the invoice's own guard when a
//    payment is undone, or by its cascade; never changed.
//  - invoice_guard (replaced): sent_at set once, now, by a member holding
//    invoice:send, only beside a delivery row by that member written in the
//    same transaction (xmin; no savepoint between them); a credit note moves
//    only ISSUED → SENT; PAID needs its day (≤ tomorrow UTC, ≥ a year before
//    the invoice date); PAID → SENT|ISSUED is the reversal (C79 (h)); a
//    payment is recorded or undone, never rewritten; the code for a move is
//    keyed on (OLD, NEW): →SENT invoice:send, →PAID and the reversal
//    invoice:record_payment, →CREDITED invoice:credit. (Slice 140 below: a
//    CREDITED invoice may give its payment up too; its status stays.)
//  - `invoice` is CLASS B (B_clientScoped, PORTAL_GATE_VARIANTS status): a
//    contact reads a row of their own client that is not a draft and has been
//    SENT — invoices AND credit notes, each on its own send; shown whatever its
//    project's portal switch (C79 (b)); RESTRICTIVE `portal_invoice_primary`
//    holds it to a MAIN contact (pinned by name in isolation.dbtest.ts); the
//    census's three named denies; WITH CHECK denies contacts outright.
//    `invoice_line` STAYS CLASS A (107's note said both would move): the PDF is
//    the client's copy of the lines. RLS hands a main contact every column of a
//    sent invoice — the projection (`src/modules/invoicing/portal.ts`) owns
//    which it reads. What a raw read could see beyond the PDF: the pay link
//    (shown to them anyway, while payable), opaque member and project ids and
//    timestamps; `payment_snapshot` is ciphertext they cannot read. Nothing of
//    the agency's own (the payment note, the sends' recipients) is on the row.
//  - Sending is SYNCHRONOUS from the member's click (not the outbox): the PDF
//    read from storage and its sha-256 checked against the file row; a
//    RESERVATION (`invoice.send_attempted`, an address count and a digest of
//    the list) committed under a per-workspace advisory lock BEFORE any mail —
//    the budget (30 addresses per member per hour, 300 per workspace per day)
//    and the double-click guard (the same invoice to the same addresses within
//    a minute, and since slice 146 twenty seconds more for each address: as long
//    as the send itself may take) count the committed reservations, so they hold
//    under concurrency; emailed to each address in turn (C79 (a), (e)) — ARC-09's one
//    exception to "no attachments" — then recorded in a further transaction; a
//    send that reached nobody VOIDS its reservation
//    (`invoice.send_attempt_voided`) and records nothing else. (Slice 146: one
//    whose mail was never ANSWERED may have arrived; it records nothing either
//    and KEEPS its reservation.)
//  - Overdue is DERIVED (an unpaid INVOICE past its due date in the
//    workspace's zone, or the portal's), never a status.

// AS BUILT — Phase 4 slice 110 (2026-10-10; founder decisions C75 (a), (b),
// C80 (a)–(g); migration 20261010180000_hours_onto_invoices; the design and its
// reviews: docs/research/2026-10-10-slice-110-hours-onto-invoices-design.md —
// its §9 overrides its body). Hours onto invoices:
//  - BILLED HOURS ARE MARKED, NEVER LOCKED (C75 (a)). `time_entry` carries at
//    most ONE billing mark (CHECK `time_entry_one_billing_mark`):
//    invoice_line_id (the line it is on NOW — a draft's, or an issued
//    invoice's until a credit frees it; FK RESTRICT, cleared before its line
//    or draft is deleted — Prisma cannot say `SET NULL (column)` on the
//    composite key), billed_externally_at ("Billed elsewhere") or
//    written_off_at ("Won't invoice", C80 (g)). `locked_reason` is never set
//    by invoicing; the hour stays editable. A mark-only update of a LOCKED
//    entry (a lock date or approval, when one ships) must be exempted from
//    `time_entry_lock_guard` then (the design review's low).
//  - `invoice_line_time_entry` (class A) — which entries a line billed, as a
//    SNAPSHOT of each when it was added (day, project, task, tracked and billed
//    seconds, rate). PK (tenant, line, entry); UNIQUE (tenant, invoice, entry);
//    cascades with its line and its invoice; RESTRICTs the entry. Written only
//    with a line made in the same transaction, on a DRAFT INVOICE, by a holder
//    of invoice:generate_from_time, of a finished billable unmarked hour of the
//    invoice's client and currency, billed at its project's rounding (the
//    guard recomputes it) — or, under `app.invoice_copy_of`, as an exact copy
//    of the record of an invoice credited in full in the same transaction (the
//    corrected copy, by a holder of invoice:credit). Never changed; deleted
//    only with its line or invoice. An issued invoice's record is the
//    bookkeeping record of its hours, for good — a freed or re-billed hour
//    leaves it standing.
//  - `time_entry_billing_guard`: a new row is never born marked, except a
//    split's second half carrying its first half's mark (`app.time_split_of`,
//    same member, project, billability; never onto a draft's line or a
//    credited invoice's); the two marks set (now) or cleared by a holder of
//    time:write_off; leaving a line: a draft's (invoice:edit or :delete), a
//    CREDITED invoice's (invoice:credit), a partly credited one's
//    (invoice:generate_from_time AND invoice:credit), never any other issued
//    invoice's (INVOICE_HOURS_KEPT); joining a draft invoice's line with its
//    record already written (invoice:generate_from_time); moving between lines
//    only onto the corrected copy (`app.invoice_copy_of`).
//    ("Made in this transaction" is `xmin = pg_current_xact_id()`, which a
//    row merely UPDATED in the transaction also matches — the original made
//    CREDITED, the copy, the first half of a split are each updated or
//    inserted here; no app path exploits the difference (the security
//    review's nit).)
//  - `invoice_billed_hours_guard` (BEFORE UPDATE OF status, currency — sorts
//    BEFORE invoice_guard, so it refuses before a number is taken): a draft
//    holding hours keeps its currency (INVOICE_HAS_HOURS); leaving DRAFT needs
//    every hour its record names marked on that line (INVOICE_HOURS_MISMATCH).
//  - `project` gains invoice_rounding_step (1/6/10/15/30/60 min; NULL = off),
//    invoice_rounding_mode (UP/NEAREST/DOWN) and invoice_rounding_minimum
//    (1–480 min or none); CHECK `project_invoice_rounding`; INTERNAL-ONLY
//    (`PORTAL_NEVER_SELECTED`). Set only through `setProjectRounding`
//    (`rate:manage_bill` — owners and admins, C80 (h); audited with the rule
//    from and to), never through `updateProject`. EACH ENTRY is rounded (C80 (c)) —
//    `time_billed_seconds()` in SQL, `billedSeconds` in hours-lines.ts, held
//    equal by a dbtest matrix; a line's quantity is the sum converted once to
//    hours at three decimals.
//  - The ready list's partial index `time_entry_ready (tenant, client,
//    local_date)` replaces 2T's never-read `time_entry_uninvoiced`.
//  - A full credit FREES the hours (invoice.credited's `hoursFreed`) — or,
//    with the corrected copy, MOVES them onto it as billed; a part credit
//    keeps them, returned by hand (invoice.hours_returned). An issued
//    invoice's hours are locked FOR UPDATE right after the invoice when one of
//    its credit notes is issued, before the series is taken.
//  - What a client can read: only the PDF (the lines' text). Task titles are
//    printed only for tasks the client may see (`namedTaskShared`, the time
//    report's rule) and refused at issue if a line still names one made
//    private since; CLIENT_VISIBLE task and agreement names reach the client
//    by email even when a project's portal is off — the invoice is theirs.

// AS BUILT — Phase 4 slice 110b (2026-10-10; founder decisions C80 (d), C81;
// migration 20261010210000_invoice_hours_page; the design and its reviews:
// docs/research/2026-10-10-slice-110b-hours-page-design.md — its §10 overrides
// its body). The TIME BREAKDOWN page on an invoice's PDF:
//  - `invoice.include_hours` (bool, default false) — the draft's tick, an
//    INVOICE's only (CHECK `invoice_include_hours_kind`); set by
//    `updateDraftDetails` (invoice:edit, audited invoice.draft_edited);
//    refused in the statement that leaves DRAFT (`invoice_billed_hours_guard`);
//    frozen after with every other column. The corrected copy carries it.
//  - `invoice.hours_page` (jsonb) — WRITTEN BY THE DATABASE as the invoice
//    leaves DRAFT (`invoice_billed_hours_guard` → `invoice_hours_page()`),
//    NULL on a draft (CHECK `invoice_hours_page_issued`), frozen after.
//    Shape: {"version":1,"lines":[{"lineId","rows":[{"date","task"|null,
//    "seconds"}]}]} — one row per line, day and printed task, from the
//    invoice's RECORD (`invoice_line_time_entry`), never the live entries;
//    zero-second rows left out. `task` is the title (trimmed, at most 500
//    code points) of a task OF THE INVOICE'S CLIENT the client may see now —
//    `work_item_named_to_client()`, the SQL twin of `namedTaskShared`, held
//    equal by a dbtest matrix — else NULL, printed "Other work". Never a
//    member, a note (C81 (a)), a rate or a project key.
//  - ONE implementation: the same function serves the draft's preview card,
//    the issue fingerprint (its ::text, appended only when ticked) and the
//    guard; `issueLocked` compares the text it hashed with `hours_page::text`
//    as stored and refuses (INVOICE_CHANGED) a difference.
//  - Read by `readHoursPage` (hours-page.ts) by SHAPE only — never stricter
//    than the SQL writes; strict for the PDF, tolerant for the page.
//  - Printed in hours and minutes (C81 (b)), with seconds throughout when any
//    row is not whole minutes (a project that does not round). At most
//    HOURS_PAGE_ROWS_MAX = 1 000 rows (react-pdf's layout time grows faster
//    than the rows): past it the issue is refused (`hoursPageTooLong`). The
//    PDF's template version is 3 (4 since slice 138's react-pdf 4.9.2).
//  - `invoice` is class B: a main contact's RLS reads the column on a sent
//    invoice; it holds nothing beyond the PDF's rows, each such task's
//    title in full (the PDF prints at most PRINTED_TASK_MAX = 120 characters
//    of it, whitespace collapsed — `printedTask`), and the invoice's own
//    line ids (no projection selects it).

// AS BUILT — Phase 4 slice 111 (2026-10-10; founder decision C82 (a)–(f);
// migration 20261010230000_invoice_bookkeeping_export; the design and its
// reviews: docs/research/2026-10-10-slice-111-fortnox-file-design.md — its
// §10 overrides its body). THE BOOKKEEPING FILE for Fortnox (or any program
// reading SIE 4I):
//  - `invoice.book_rate_to_sek` / `book_rate_date` — the rate the file
//    converts an invoice in another currency at: the ECB's on the invoice
//    date (C82 (d)), or its VAT's own rate when it carries Swedish VAT (C82
//    (f)); a credit note its original's, WRITTEN BY `invoice_book_rate_guard`.
//    Set at issue on every issued invoice in another currency, NULL otherwise
//    (CHECKs `invoice_book_rate_pair`, `invoice_book_rate_when`); frozen.
//    Internal: on `PORTAL_NEVER_SELECTED` (`invoice` is class B).
//  - The workspace's METHOD is a setting (TenantPreference
//    `invoice.bookkeeping`, with the year's first month, the voucher series
//    and ten BAS accounts held to their classes): INVOICE (fakturametoden —
//    each invoice and credit note on its issue date, to 1510) or CASH
//    (kontantmetoden, C82 (e) — Naxdor: each payment marked in Fortleva on
//    its day, to the bank 1930, less the credit notes issued on or before it
//    that existed when it was marked; a payment unmarked after its file
//    reversed on the file's day; each credit note listed, never booked).
//    Chosen before the first file; fixed once one exists (the app and
//    `invoice_export_guard`). The year's first month is changed only by a
//    holder of `invoice:export` too (slice 111b).
//  - `invoice_export` (class A) — one row per file: NUMBERED by its guard
//    under `invoice_export_lock(tenant)` (the ONE advisory key every maker and
//    both guards take), its method (every file of a workspace has the first's),
//    series, day, maker. Never changed; deleted only by platform maintenance.
//  - `invoice_export_entry` (class A) — one row per BOOKED EVENT (ISSUE,
//    PAYMENT, PAYMENT_UNDONE, CREDIT_NOTED) with its voucher FROZEN as jsonb
//    `{text, rows:[{account, amount}]}` (NULL — nothing to book) and the list's
//    facts in `detail`. Written only in its file's own transaction by its
//    maker (xmin); ISSUE and CREDIT_NOTED once per document (partial
//    UNIQUEs); a PAYMENT only for an invoice paid on that day with none
//    booked, an UNDONE only negating the booked one row by row; every voucher
//    ≤ 50 characters of text (Fortnox), no quote or control character, rows
//    non-zero to two decimals, balancing. One file = one financial year and
//    one seller (the invoices' frozen seller snapshot names `#FNAMN`/`#ORGNR`).
//  - Both files are REGENERATED from these rows on every download, so a
//    re-download is the same bytes; `invoice_export.downloaded` records their
//    SHA-256. R1: these rows are the transfer's processing history (BFL 5 kap.
//    11 §) — kept with the invoices.
//
// Slice 111b (founder decision C83, migrations 20261011090000 +
// 20261011090100; design docs/research/2026-10-10-slice-111b-year-end-design.md
// §13–§14) — THE CASH METHOD'S YEAR END:
//  - `invoice_export.year_end DATE NULL` — a YEAR-END FILE: made by Book the
//    year end (`bookYearEnd`, `invoice:export` + `invoice:view` + every
//    client), holding a `YEAR_END` entry for each invoice unpaid on the
//    financial year's last day E (receivables debited, sales and VAT
//    credited: the invoice less its credit notes dated by then, at its
//    booking rate). CHECKs: the CASH method's only; made from the second day
//    after E (`made_on > year_end + 1` — no issue dated E is still in
//    flight); E a month's last day. One per workspace and year (partial
//    UNIQUE), each after every earlier one (the guard). Year ends go in
//    order; a year with nothing unpaid still gets its (empty) file.
//  - "Unpaid on E" reads the BOOKS: issued by E, not marked paid by E, and
//    no payment standing in the files at E (`invoice_export_paid_in_books` —
//    PAYMENTs less PAYMENT_UNDONEs booked by E). Only the year's company:
//    the seller org. number of the newest invoice issued on or before E;
//    others are named on the page and left out, never refused.
//  - `invoice_export_entry.year_end DATE NULL` — set on exactly the four
//    year-end events (CHECK), each once per invoice and year (partial
//    UNIQUE), always with a voucher: `YEAR_END` (on E, only in E's file),
//    `YEAR_END_REVERSED` (on E + 1, the exact negation, while it stands and
//    the invoice was not paid by E), `YEAR_END_UNDONE` (on E, the negation —
//    a payment on or before E marked since, or one standing in the books at
//    E), `YEAR_END_REVERSAL_UNDONE` (the reversal negated, on a day of E + 1's
//    year up to the file's, never past the next booked year end).
//  - A PAYMENT is refused while the invoice's year end at the workspace's
//    earliest booked year end on or after its day stands: the withdrawal and
//    the payment are filed TOGETHER (`selectForFile`'s units). A
//    PAYMENT_UNDONE may be dated back inside an ended year: re-marked to
//    another day of it — the last day of the LATER day's month; unmarked, or
//    moved to another year, while its year end is not yet booked — the last
//    day of the BOOKED day's month. The database admits exactly those two
//    days before the file's (migration 20261011090200; "ended" and "the
//    same year" are the app's choice between them, as it alone knows the
//    financial year).
//  - Size: a year end reads and books every unpaid invoice of its year in one
//    transaction (the page lists the first 50). Thousands would outlast the
//    30-second budget — far beyond any agency's year; not split, not capped.
//  - `invoice_closed_year_guard` (BEFORE UPDATE OF status on `invoice`,
//    before `invoice_guard` by name, only raises or returns NEW): nothing
//    leaves DRAFT dated on or before a booked year end.
//  - Edges not guarded, written down: an 18-month transition year is not
//    offered; after a booked year end, an unmarked payment re-marked into
//    that year books it twice there (warned at Mark as paid and on the file);
//    a prepayment dated in an earlier year than its year end, marked late and
//    unmarked between the two files, leaves that year short until the next
//    year end.

// AS BUILT — slice 140 (2026-12-25; founder decision C116; migration
// 20261225150000_corrected_copy_payment). A CORRECTED COPY, AND THE PAYMENT
// THE INVOICE IT CORRECTS ALREADY HAS. Until this slice, a corrected copy of
// an invoice the client had paid, marked as paid too, booked the one payment
// twice in the cash method's file, and the first could not be taken back:
//  - `invoice.corrects_invoice_id` — the invoice a corrected copy was made
//    from (108b's "Make a corrected copy"; NULL on every other). Written as
//    the copy is made, by a member holding invoice:credit, of an issued
//    INVOICE of the same client (composite FK), one copy per invoice (UNIQUE);
//    it never changes. Copies made before this slice have none: nothing was
//    guessed for them.
//  - `invoice.paid_with_original` — this copy is PAID WITH the payment its
//    original still holds, in whole or in part. The payment never moves: the
//    original stays CREDITED and keeps its `paid_on`, its note and its
//    bookkeeping. Said only in the statement that moves the copy to PAID,
//    while the original (held FOR SHARE) is CREDITED with a `paid_on`, in the
//    same currency and from the same company (`invoice_org_digits` of the two
//    seller snapshots); taken back only with the payment. CHECK
//    `invoice_paid_with_original`: never without the link, never on an unpaid
//    one.
//  - HOW MUCH it covers is the app's rule (`correction.ts`), not the
//    database's: the original's total against what is left to pay of the copy
//    (less the credit notes issued on it). Covered, no new money came in, so
//    no day is asked for: the copy is paid on its own issue date, or its
//    newest credit note's if that is later (a payment deducts only the credit
//    notes dated by its day). Not covered, the day is when the REST arrived.
//    Mark as paid sends back what the member was SHOWN (`ShownPayment`: that
//    day, or that the rest's was asked for; what is to be paid back; what is
//    left to pay) and is refused when it no longer holds
//    (INVOICE_PAYMENT_NOT_COUNTABLE): a credit note issued on the copy since
//    would turn "the rest came in on the 20th" into "nothing more came in", or
//    leave the client owed money nobody was told of.
//    A copy issued as paid (`issueInvoice`'s `payWithOriginal`) takes
//    invoice:issue AND invoice:record_payment, in one transaction: a payment
//    that no longer counts issues nothing.
//  - A PAYMENT THAT CANNOT BE COUNTED IS NAMED ALL THE SAME
//    (`readEarlierPayments`): one in another currency or to another company,
//    and one further back, behind a copy credited before anybody marked it
//    paid. Marking this copy paid as well would record the same money twice,
//    so its page, and its Mark as paid…, name the invoice the payment stands
//    on, and the way out: that one marked unpaid first, then this one paid
//    WITH TODAY'S DATE (`earlierAgainst`: what is still to come, or to be paid
//    back; neither in another currency). Today's, never the day the money
//    came: `paymentUndoDay` takes the payment out of the books on the file's
//    day once its year end is booked, so entered again on its old day it would
//    stand in that year twice; and in a year that has ended with no year end
//    booked yet, the original, unpaid again, is booked by the year end when it
//    was credited only after it. Dated today the sale is in the books ONCE IN
//    ALL, always, and once in its year too but for the two edges below. A
//    draft has nothing to mark: its page says to write in the note what was
//    paid. The page of the invoice the payment stands on says how the money is
//    moved once its copy was credited in its turn (`correctedBy.credited`) —
//    or, while a copy is open further on (`correctedBy.ahead`, read by
//    `readStillOpen`), sends the member to that one's page, which says when as
//    well as how. A payment that was itself an earlier invoice's comes off
//    each in turn: the later one's page sends the member on to the earlier's.
//    The year end's card names every copy it would book as unpaid with a
//    payment behind it — one it can be paid with as well
//    (`yearEnd.paidBefore`) — and links the copy. A payment taken off since is
//    named all the same while the BOOKS hold it on that day
//    (`readEarlierPayments`' `inBooksOn`, asked once nothing waits for a
//    file): with its own year end booked it comes out on the file's day, later
//    than the day this year end books. The copy's page says what to do with the
//    payment while the copy is unpaid and the payment's mark stands (`open`);
//    without either it says nothing, and the card says to ask the accountant —
//    of one credited since the year ended too, though the page of its own open
//    copy, further on, says how the payment is moved.
//    An unpaid copy's Send… says that neither the email nor the portal takes
//    off what was paid.
//  - A WAY BACK from a mark found wrong after the credit: `paid_on` may be
//    cleared on a CREDITED invoice, its note with it, by a member holding
//    invoice:record_payment. It stays CREDITED and is never paid again.
//    Refused while its copy is paid with it (INVOICE_PAYMENT_COUNTED): the
//    copy's mark is taken back first. LOCK ORDER: the original, then the
//    copy, then the series.
//  - THE CASH METHOD'S FILE books the client's money ONCE. A PAYMENT entry
//    carries `paid_with_original` as its invoice's mark says; its voucher is
//    then the DIFFERENCE between copy and original, account by account
//    (`paymentDifference`), or none when nothing differs. In another currency
//    both sides are put in kronor at the rate the money was booked at — the
//    original's, or the first invoice's in a chain of copies
//    (`detail.bookRate`) — so an exchange difference is never invented. The
//    guard refuses one until the original's PAYMENT stands in the books
//    (PAYMENTs less PAYMENT_UNDONEs = 1); both may be in one file, the
//    original's first. A PAYMENT_UNDONE is also filed when the same day was
//    marked again with the other say. A payment that books nothing is left out
//    of what the night sends and never reopens a booked year (`books`); it is
//    an entry all the same: the next file counts it, and a year end waits for
//    it. In the list, a credit note whose invoice's payment MAY still be used
//    for an unpaid copy, however far on in the line of copies
//    (`readStillOpen`), says so (`afterPaymentCopy`): a refund booked from the
//    bank on that row's word would otherwise be booked again with the copy.
//  - Edges not guarded, written down:
//    · a copy still UNPAID on a financial year's last day is booked by the
//      year end in full beside its original's payment. The card names each
//      one; marked paid with that payment it leaves the list, or is withdrawn
//      after, when the day it is then paid on falls in that year. One whose
//      rest arrived in the new year, or that a credit note of the new year
//      brought down to what was paid, stays, and is the accountant's.
//    · a copy that comes to less books the rest out of the bank on the COPY's
//      day, not on the day it was paid back.
//    · the PDF of a copy issued as paid still prints its amount and due date,
//      and of one partly paid the PDF, the email and the portal ask for the
//      whole total: the draft's page says to write it in the note, and while a
//      copy is unpaid its Send… says that the email and the portal don't take
//      it off.
//    · under the cash method a copy whose payment books nothing sends Fortnox
//      no voucher, so its PDF does not reach Fortnox either (under the invoice
//      method its issue does, with its PDF).
//    · the difference is booked on the accounts set when the file is made.
//      Accounts changed between two files leave the original's rows on the old
//      ones (the totals are right); taking the stored voucher's instead would
//      move the money between two bank accounts.
//    · in another currency the copy's VAT in kronor stays at the rate the money
//      was booked at, while its PDF states its own: a question for the
//      accountant, as one payment has one rate.
//    · deleting the copy's draft gives the payment up for good, as a credited
//      invoice makes no second copy: the question says so, and the credited
//      invoice's page says how the money is then moved.
//    · of a copy of a copy, the paid line names the invoice it corrects, its
//      total and its day, not the first one's in the chain.
//    · a payment moved to another invoice and given its old day there, instead
//      of today's as the page says, can count the sale twice in a year that has
//      ended (slice 111b's edge; Mark as paid… warns once its year end is
//      booked).
//    · moved with today's date, its own year end booked, a payment stands in a
//      second year when that year ends before the file that takes it off: the
//      year books the copy too, as unpaid on its last day or as paid on the
//      day of the move, and the file's year takes one out. The card names the
//      first; the second (moved in December, the next file made in January)
//      nobody does.
//    · moved with today's date once the payment's year has ended, its year end
//      not booked yet, and none of its invoices open on that year's last day
//      (each credited in full by then, or issued after it): the sale leaves
//      the year the client paid in, and stands in a later one — the year of the
//      move, or an ended one before it whose last day finds a copy unpaid.
//    · the card names a payment made to another company as well (the workspace
//      changed its company between the two invoices), though it stands in that
//      company's books, and each company's have the sale once.
//    · a payment made up of an earlier invoice's and a rest of its own comes
//      off one mark at a time: with the later one's off and the earlier one's
//      still on, the copy's page names the earlier one's alone, and counts the
//      rest that had come as still to come.
//    · a payment unmarked and marked again on the SAME day, with a credit note
//      issued in between and no file between the marks, is not booked again
//      (true of every invoice since slice 111).

// ───────────────────────────────────────────────────────────────────
// 6.8 DOCUMENTS & FILES (§5, §6) — three layers:
//   Document   = logical, visibility-carrying, attachable entity
//   FileVersion= ordered versions of a Document
//   FileObject = physical immutable blob in R2 (quota unit)
// R2 has no object versioning — versioning is app-level by design
// (immutable objects + version rows), which also keeps us portable:
// https://developers.cloudflare.com/r2/pricing/
// Attachment pattern: soft polymorphism — justified in §10 of this doc.
// ───────────────────────────────────────────────────────────────────

enum Visibility {
  INTERNAL         // tenant staff only — THE DEFAULT, everywhere (§5)
  CLIENT_VISIBLE   // visible in the portal to the row's client
}

enum AttachableType {
  CLIENT
  PROJECT
  PROJECT_VERSION
  MILESTONE
  SERVICE
  CONTRACT
  INVOICE
  ISSUE            // DEPRECATED 2026-08-16 — never used; kept only so the enum is additive. New anchors use WORK_ITEM.
  // ADDED 2026-08-16 (work-management plan):
  WORK_ITEM        // 2W — attachments on a Task/Epic/Subtask (visibility defaulted from the item; child <= parent guard, §10)
  COMMENT          // 2W — paste-upload inside a comment
  PROJECT_UPDATE   // 3  — files shared with a progress update (+ pdfDocumentId)
  CREDENTIAL       // 3V — non-secret attachments (setup guides); NEVER the secret itself
  ASSET            // 3V — invoices/certificates for a ClientAsset
}

/// ADDED 2026-08-16. What kind of file a Document is — drives the portal
/// "Files & deliverables" grouping, the Client Timeline (DELIVERABLE |
/// REPORT versions appear), retention (REPORT tidrapporter attached to an
/// invoice follow R1) and the approval flow (DELIVERABLE only).
/// *(Amended 2026-10-13, Phase 6 slice 115 — founder decision C91: REPORT is
/// now the CLIENT REPORT FILE — a monthly report the agency uploads and
/// publishes to the client's Reports page — and nothing else. It is always
/// the client's (no project, no anchor) and carries `report_month`, both held
/// by CHECKs (below). Nothing had ever written the kind, so the reading cost
/// nothing; but it closes REPORT to the GENERATED documents this comment
/// listed — the progress-update PDF (`ProjectUpdate.pdfDocumentId`, §6.16) and
/// a tidrapport attached to an invoice (R1): both are project-level or
/// monthless, which the CHECKs refuse. When either is built it takes a NEW
/// enum value — a two-migration job, since Postgres refuses a value added in
/// the same transaction that uses it — and its retention rule moves with it.
/// The Client Timeline's DELIVERABLE | REPORT is per project, so a report
/// (never on a project) is not on it.)* *(Amended 2026-10-15, Phase 7 slice
/// 119, C95: the MONTHLY REPORT FORTLEVA MAKES is a REPORT too — the client's,
/// for one month, on the same Reports page — with a `MadeReport` row beside
/// it (below) saying it was made and from what; it takes no new kind. The
/// progress-update PDF and the tidrapport still do.)* *(Amended 2026-10-15,
/// Phase 7 slice 120, C96: the DRAFTER makes the same REPORT by itself on
/// the 1st for the month that just ended — every maker column NULL
/// (`created_by_member_id`, `uploaded_by_member_id`, `made_by_member_id`:
/// NULL = the job), audited `document.created` as SYSTEM with `drafted:
/// true` — and keeps a LEDGER, `monthly_report_draft` (class A, migration
/// 20261025090000): one row per client and month considered, with the
/// verdict (DRAFTED with the document's id, EXISTS, NO_AUDIENCE, EMPTY,
/// TOO_LARGE, FAILED tried three times and since slice 146 every six hours
/// from then on, for as long as the month is the last one), the UNIQUE (tenant,
/// client, month) being the guard against two kicks drafting one month twice — a
/// DRAFTED row is written in the draft's own transaction. Unaudited: the
/// job's own record. A client whose report would find no room in the
/// workspace's storage gets no row (slice 146), nor do those after it that hour:
/// they are drafted once there is room, and until then whoever runs Fortleva is
/// told. The same migration widened `notification_reason_known`
/// by `REPORT_ACCESS` for the inbox notice `report.drafted` (COALESCED, no
/// mail) to the people who may publish the client's reports. Making the
/// month again by hand soft-deletes a never-published job draft of it
/// (`document.deleted` with `reason: "replaced_draft"`, under the make
/// codes — AUTHZ §3).)*
enum DocumentKind {
  GENERAL
  DELIVERABLE      // client-approvable output (design, build, copy…)
  REPORT           // the client's monthly report file (slice 115, C91) — was "generated: progress-update PDF, tidrapport, performance report"
  EXPORT           // tenant/client data export
}

/// Document — the logical file entity (§6). clientId is NULLABLE:
/// tenant-internal documents (templates, playbooks — the "Documentation"
/// module §4) have no client; client/project documents carry it.
/// visibility defaults INTERNAL at the DB level; flipping to
/// CLIENT_VISIBLE is a permission-gated, audited action (the worst-bug
/// guard, §5). A CLIENT_VISIBLE document with clientId NULL is
/// impossible (CHECK constraint: visibility = 'CLIENT_VISIBLE' requires
/// clientId IS NOT NULL). Contact uploads (issue attachments) are forced
/// CLIENT_VISIBLE + clientId = uploader's client at the app layer.
/// (attachedToType, attachedToId) is a presentation anchor only —
/// AUTHORIZATION NEVER TRAVERSES IT; it reads tenantId/clientId/
/// visibility on this row (§10). Tags over folders in v1.
/// AMENDED 2026-08-16 (Phase 2/3):
/// - kind DocumentKind (GENERAL default; DELIVERABLE | REPORT | EXPORT).
/// - Approval columns mirroring ProjectVersion's v1-lite sign-off
///   (decision #7): DELIVERABLE documents can be sent for client
///   approval; a portal contact APPROVES / REQUESTS CHANGES; a new
///   FileVersion resets approvalStatus to NOT_REQUESTED and records
///   approvalVersionNumber so "what exactly was approved" is answerable.
///   These columns are in the contact-writable census (§2.3): a
///   contact may UPDATE only them, only on CLIENT_VISIBLE rows of its
///   client with approvalStatus = 'PENDING' (WITH CHECK). Generalised
///   ApprovalRequest is Phase 5.
/// LANDED 2026-09-27 (Phase 3 slice 70, migration 20260927120000), with
///   three readings: (a) the PENDING precondition is the OLD row's, which
///   a WITH CHECK cannot see and a USING deny must not carry (it would
///   make the row unlockable, TENANCY §7.2), so it lives in a BEFORE
///   UPDATE trigger (`portal_approval_decision`) beside the column
///   allow-list (`portal_contact_columns_only`, whose ARGUMENTS the
///   census test reads back) and a NEW-row policy
///   (`portal_approval_update`: a decision, by the principal, dated, on a
///   DELIVERABLE that is not deleted); (b) `approvalVersionNumber` is
///   stamped by STAFF at the ask, to the newest COMMITTED version, and
///   a contact may not write it; (c) a new FileVersion resets to
///   NOT_REQUESTED only from PENDING — an open ask is voided because the
///   client must not approve bytes they never saw — while a DECISION
///   stands, pinned to its number (the column's stated purpose), until
///   staff ask again; staff may re-ask an APPROVED document only once
///   the newest version is newer than the approved one. Five CHECKs
///   carry the shape. The member's ask is `document:edit`. THE ASK NAMES
///   WHAT WAS READ (slice 153, as a version's does since 152): the newest
///   version and the answer on the member's page. A colleague's newer
///   version, or an answer that came meanwhile, refuses it (FILE_CHANGED,
///   SIGNOFF_ALREADY_ANSWERED), and the client's words stand.
/// - rls subclass: projectScoped when projectId IS NOT NULL (gains
///   `portal_enabled` — set from the project by trigger; a document on a
///   portal-disabled project is invisible to contacts even if
///   CLIENT_VISIBLE), clientScoped otherwise. The posture test covers
///   both shapes via a CHECK: `project_id IS NULL OR portal_enabled IS
///   NOT NULL` is trivially true — instead the trigger guarantees
///   `portal_enabled = false` whenever `project_id IS NULL`, and the
///   policy for this table is `client_id = app.client_id AND visibility
///   = 'CLIENT_VISIBLE' AND (project_id IS NULL OR portal_enabled)`.
///   *(Corrected 2026-09-28, slice 74: the last sentence is wrong on both
///   counts. The table is `projectScoped` in the registry and ONE policy
///   covers both shapes: the stamp sets `portal_enabled = TRUE` when
///   `project_id IS NULL` — a client-level document has no switch to
///   honour (20260816180000, `stamp_portal_enabled`) — and the policy is
///   the plain three-term `client_id = app.client_id AND visibility =
///   'CLIENT_VISIBLE' AND portal_enabled`. The `(project_id IS NULL OR
///   portal_enabled)` form is `search_index`'s (§6.19), not this table's.)*
/// - Attached to WORK_ITEM / COMMENT / PROJECT_UPDATE: visibility is
///   defaulted from the parent at creation and the child <= parent guard
///   applies (§10); a parent cannot be flipped to INTERNAL while an
///   attached CLIENT_VISIBLE document exists (downgrade refusal).
/// - CLIENT REPORTS (2026-10-13, Phase 6 slice 115, C91; migration
///   20261022090000): `reportMonth date?` (the month a report covers, as its
///   first day) and `reportPublishedAt timestamptz?` (when it was last made
///   CLIENT_VISIBLE — the portal shows it, the clients' weekly summary counts
///   a report as new by it). Five CHECKs: `document_report_month_shape`
///   (`(kind = 'REPORT') = (report_month IS NOT NULL)`),
///   `document_report_month_first` (the 1st, 2000–2099),
///   `document_report_company_level` (a REPORT has a client and no project or
///   anchor — so `portal_enabled` is TRUE by the stamp's rule),
///   `document_report_published_shape` (the stamp on a REPORT only) and
///   `document_report_published_when_shared` (a CLIENT_VISIBLE REPORT carries
///   its stamp). `search_feed_document()` treats a REPORT as deleted: no
///   search row. ONE WRITER, `src/documents/reports.ts`; the Files paths
///   answer NOT_FOUND for a REPORT row and never list one. Every report verb
///   asks its document code AND its report code (AUTHZ.md §3). A contact
///   writes neither column (`portal_contact_columns_only`).
/// - WHEN IT CAME TO THE CLIENT (2026-12-28, slice 152, C119 (c); migration
///   20261228121000): `sharedAt timestamptz?`, the moment it was last made
///   CLIENT_VISIBLE. That is not when it was uploaded: a file is often
///   checked first and shared days later. THE TRIGGER
///   `document_shared_stamp` keeps it, whoever writes: NULL while INTERNAL,
///   `clock_timestamp()` when it is shared, and a value written by hand is
///   replaced (it stands aside under `app.work_maintenance` alone, which
///   nothing in the app sets). A file shared before the migration keeps
///   NULL. To a client a file is new from the later of this and its newest
///   version's day (`cameAt`, `src/documents/portal.ts`): §6.18, items 9
///   and 19.
/// - THE QUESTION ABOUT A FILE CAN BE TAKEN BACK (slice 152):
///   `withdrawDocumentSignoff`, PENDING → NOT_REQUESTED, `document:edit`.
///   The file stays where the client sees it.
/// scope=client (clientId nullable ⇒ tenant-internal)  rls=B (projectScoped when projectId set, else clientScoped)  ret=R2 (invoice/contract PDFs referenced via R1 parents survive)  enc=none
/// audit: document.created | document.version_added (a new version from the agency, slice 153) | document.visibility_changed | document.renamed | document.deleted | document.approval_requested | document.approval_withdrawn (slice 152) | document.approval_decided | document.approval_voided (a new version voided an open ask, 2026-09-27) | document.report_edited (a report's name or month, slice 115) | file.uploaded | file.downloaded
model Document {
  id                 String          @id @default(uuid(7))
  tenantId           String
  clientId           String?                     // NULL = tenant-internal
  projectId          String?                     // convenience scope (indexed listing)
  name               String
  kind               DocumentKind    @default(GENERAL)   // ADDED 2026-08-16
  tags               String[]        @default([])
  visibility         Visibility      @default(INTERNAL)
  attachedToType     AttachableType?             // soft anchor — see §10
  attachedToId       String?
  // ADDED 2026-08-16 — approval, v1-lite (mirrors ProjectVersion):
  approvalStatus        ApprovalStatus @default(NOT_REQUESTED)
  approvalRequestedAt   DateTime?      @db.Timestamptz(6)
  approvalDecidedAt     DateTime?      @db.Timestamptz(6)
  approvalByContactId   String?                  // who decided
  approvalNote          String?                  // contact's comment
  approvalVersionNumber Int?                     // FileVersion.versionNumber the decision applies to
  sharedAt              DateTime?      @db.Timestamptz(6)  // slice 152: when it was last shown to the client (trigger)
  createdByMemberId  String?
  createdByContactId String?                     // portal uploads (attribution only — brokered write, §2.3)
  deletedAt          DateTime?       @db.Timestamptz(6)  // soft delete; hard delete via retention job
  createdAt          DateTime        @default(now()) @db.Timestamptz(6)
  updatedAt          DateTime        @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, clientId, visibility])
  @@index([tenantId, projectId, kind])           // AMENDED 2026-08-16 — kind added for the portal Files grouping
  @@index([tenantId, attachedToType, attachedToId])
  @@index([tenantId, tags], type: Gin)
}

/// FileVersion — ordered versions of a Document; current = max
/// versionNumber. Portal downloads resolve Document (visibility check)
/// → latest FileVersion → audited presign of FileObject; the file layer
/// itself is never portal-queried (§2.3 note).
/// scope=tenant  rls=A  ret=R2  enc=none
/// audit: (covered by file.uploaded on Document)
model FileVersion {
  id                  String   @id @default(uuid(7))
  tenantId            String
  documentId          String
  versionNumber       Int
  fileObjectId        String
  note                String?                    // "what changed"
  uploadedByMemberId  String?
  uploadedByContactId String?
  createdAt           DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, documentId, versionNumber])
  @@index([tenantId, fileObjectId])
  @@index([tenantId, createdAt])                 // slice 152: what the mail of the same day asks for (§6.18 item 19)
}

enum FileObjectStatus {
  PENDING     // presigned PUT issued; quota reserved; not yet verified
  COMMITTED   // HEAD-verified size + existence; counted in storageUsedBytes
  DELETED     // given up: an upload nobody finished, once its bytes were gone; or a contract's placeholder, whose bytes go right after
}

enum ScanStatus {
  UNSCANNED   // v1 default (allowlist + attachment disposition are the v1 mitigations)
  CLEAN
  INFECTED    // quarantined; never served
}

enum FileKind {
  GENERAL
  INVOICE_PDF
  CONTRACT_PDF
  SIGNATURE_EVIDENCE
  THUMBNAIL
  EXPORT              // tenant/client data exports
}

/// FileObject — one immutable blob in the R2 EU-jurisdiction bucket
/// (jurisdiction fixed at bucket creation; presigned URLs via the
/// <account>.eu.r2.cloudflarestorage.com endpoint, max 7 days:
/// https://developers.cloudflare.com/r2/reference/data-location/).
/// Key layout: {tenantId}/{fileObjectId} — single bucket, tenant prefix.
/// sizeBytes is THE quota-metering unit: presign checks quota and
/// creates PENDING (reserving size), R2 PUT signs Content-Length and the
/// sha256 (slice 153; R2 has no presigned POST / content-length-range),
/// server HEAD-verifies,
/// then COMMITTED + Tenant.storageUsedBytes increment in one
/// transaction. What is refused at COMMITTED stays PENDING (slice 146) until
/// the hourly run releases it, its bytes first; the DELETED row keeps neither
/// `originalFilename` nor `createdByContactId` (slice 153), and one still PENDING is
/// no history of a contact's (`deleteContact`). A reconciliation job (not built
/// yet) + the R2 abort-incomplete-multipart
/// lifecycle rule close the drift (§10.6 research).
/// sha256 enables integrity checks and dedupe-by-reference (multiple
/// FileVersions may point at one FileObject).
/// NOTE: the continuity-box blob is deliberately NOT a FileObject — it
/// lives under its own key + bucket-lock rules on ContinuityBox (§6.11).
/// scope=tenant  rls=A (never portal-queried)  ret=R2, except R1 when referenced by an issued Invoice/signed Contract; PENDING rows are R4
/// audit: (file.uploaded / file.downloaded recorded against Document; export.generated for EXPORT kind)
model FileObject {
  id                 String           @id @default(uuid(7))
  tenantId           String
  r2Key              String           @unique
  kind               FileKind         @default(GENERAL)
  sha256             String
  sizeBytes          BigInt
  contentType        String                      // from server-side allowlist, never trusted from client
  originalFilename   String?
  status             FileObjectStatus @default(PENDING)
  scanStatus         ScanStatus       @default(UNSCANNED)
  createdByMemberId  String?
  createdByContactId String?
  committedAt        DateTime?        @db.Timestamptz(6)
  createdAt          DateTime         @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, status])                    // PENDING sweep
  @@index([tenantId, sha256])                    // dedupe lookup
  @@index([tenantId, kind])
}

// ───────────────────────────────────────────────────────────────────
// 6.9 ISSUES (§6) — lightweight client request queue, not Jira.
// Decision #7: this IS the v1 intake surface (subsumes forms).
//
// ╔═══════════════════════════════════════════════════════════════════╗
// ║ SUPERSEDED 2026-08-16 (work-management plan §3.1) by             ║
// ║ WorkItem(kind = REQUEST) + Comment(subjectType = WORK_ITEM) —     ║
// ║ see §6.14. The two models below are KEPT AS WRITTEN for history   ║
// ║ and are NOT materialised: no `issue` / `issue_comment` table is   ║
// ║ ever created. Mapping: Issue.type BUG→kind BUG; IDEA/REQUIREMENT  ║
// ║ →kind REQUEST; IssueStatus NEW→TRIAGE category, TRIAGED→TODO,     ║
// ║ IN_PROGRESS→IN_PROGRESS, RESOLVED/CLOSED→DONE, DECLINED→          ║
// ║ CANCELLED (+ triageStatus DECLINED); Issue.number → per-project   ║
// ║ WorkItem.number; fixedInVersionId carried over 1:1; the "issue    ║
// ║ attachment" anchor becomes AttachableType.WORK_ITEM. Decision #7  ║
// ║ ("issue queue IS v1 intake") still holds — the intake surface is  ║
// ║ now the portal REQUEST form landing in the hidden Triage state.   ║
// ║ The `issues` entitlement key remains a deprecated alias of `work`; ║
// ║ issue:* permission codes remain in the catalog, unseeded from     ║
// ║ TEMPLATE_VERSION 2 (AUTHZ.md — first deprecation).                ║
// ╚═══════════════════════════════════════════════════════════════════╝
// ───────────────────────────────────────────────────────────────────

enum IssueType {
  BUG
  IDEA
  REQUIREMENT
}

enum IssuePriority {
  LOW
  MEDIUM
  HIGH
  URGENT
}

enum IssueStatus {
  NEW
  TRIAGED
  IN_PROGRESS
  RESOLVED
  CLOSED
  DECLINED
}

/// Issue — reported by a contact (portal) or a member (staff).
/// `number` is a per-tenant friendly number from TenantCounter (gaps
/// acceptable — no legal requirement, unlike invoices).
/// visibility: DB default INTERNAL per the global rule (§5); the app
/// sets CLIENT_VISIBLE on contact-created issues (they must see their
/// own reports). Staff can keep internal issues invisible to the portal.
/// fixedInVersionId links the fixing release (§6: "link an issue to the
/// release that fixes it") — composite FK to ProjectVersion.
/// Attachments: Documents anchored (ISSUE, issueId) — §10.
/// scope=client  rls=B  ret=R2  enc=none
/// audit: issue.created | issue.triaged | issue.status_changed | issue.assigned | issue.linked_version | issue.closed
model Issue {
  id                  String        @id @default(uuid(7))
  tenantId            String
  clientId            String                     // reporter's client; scoping anchor
  projectId           String?
  number              Int                        // per-tenant friendly number (TenantCounter)
  type                IssueType
  title               String
  body                String?
  priority            IssuePriority @default(MEDIUM)
  status              IssueStatus   @default(NEW)
  visibility          Visibility    @default(INTERNAL)  // app forces CLIENT_VISIBLE for contact-created
  reportedByContactId String?
  reportedByMemberId  String?
  assigneeMemberId    String?
  fixedInVersionId    String?                    // → ProjectVersion (tenantId, id)
  resolvedAt          DateTime?     @db.Timestamptz(6)
  closedAt            DateTime?     @db.Timestamptz(6)
  createdAt           DateTime      @default(now()) @db.Timestamptz(6)
  updatedAt           DateTime      @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, number])
  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, clientId, status])
  @@index([tenantId, status, priority])
  @@index([tenantId, assigneeMemberId, status])
}

/// IssueComment — the thread. THE key visibility case: staff write
/// INTERNAL comments on CLIENT_VISIBLE issues (triage notes the client
/// must never see). DB default INTERNAL; contact comments forced
/// CLIENT_VISIBLE at app layer. The portal RLS restrictive policy
/// filters on (clientId, visibility) exactly as for Document.
/// This model is also the v2 seam for "messaging as threaded comments"
/// (competitive research) — no new tables needed later.
/// scope=client  rls=B  ret=R2  enc=none
/// audit: issue.comment_added | issue.comment_visibility_changed
model IssueComment {
  id              String     @id @default(uuid(7))
  tenantId        String
  clientId        String                         // denormalized for portal RLS
  issueId         String
  authorMemberId  String?
  authorContactId String?
  body            String
  visibility      Visibility @default(INTERNAL)  // app forces CLIENT_VISIBLE for contact comments
  editedAt        DateTime?  @db.Timestamptz(6)
  createdAt       DateTime   @default(now()) @db.Timestamptz(6)

  @@index([tenantId, issueId, createdAt])
  @@index([tenantId, clientId])
}

// ───────────────────────────────────────────────────────────────────
// 6.10 WEBSITE SPEED (§6, §10.5) — AS BUILT, Phase 6 slice 118
// (2026-10-14; founder decision C94; migration 20261023090000_website_speed;
// design docs/research/2026-10-14-slice-118-website-speed-design.md).
//
// THE SKETCH THAT STOOD HERE — `PerformanceReport` with a `kind`
// (MANUAL_UPLOAD / CRUX_SNAPSHOT / GSC_SYNC / GA4_SYNC), `metrics` JSON and
// a `visibility` of its own — is NOT built. Slice 115 made an uploaded
// report a `Document` of kind REPORT (§6.8); slice 118 keeps Google's
// Chrome UX Report numbers in TYPED columns, one row per project × device
// kind × rolling 28-day period, with `visibility` DERIVED from the
// project's "Show to the client" switch rather than written per row. The
// GSC / GA4 syncs stay v2 (an IntegrationConnection, §10.5).
//
// WHAT IS KEPT: the whole site behind `Project.productionUrl` (its ORIGIN —
// a page URL is reduced to its site; the row records the origin it
// measured, so a project whose URL changes starts a new series and the old
// rows stay as history nobody draws), phones and computers as two series,
// the three Core Web Vitals' 75th percentiles (LCP, INP in whole ms; CLS to
// three decimals) and the share of visits in each of Google's bands (nine
// DECIMAL(5,4) columns). Up to 40 periods a fetch (Google's history), only
// the period ends not yet held inserted — the composite unique is the
// dedupe, PER SITE since 20261023100000 (named by hand,
// `website_speed_week_project_site_kind_period_key`: Prisma's default
// would be over Postgres's 63 characters).
//
// THE SWITCH: `Project.portalShowSpeed` (false at birth — C94 (a)). A BEFORE
// INSERT OR UPDATE OF project_id, visibility trigger
// (`website_speed_week_stamp_visibility`) derives `visibility` from it —
// a direct write is overwritten, like `portal_enabled` — and
// `project_speed_sharing_fanout` (AFTER UPDATE OF portal_show_speed ON
// project) re-derives the project's rows; the `project_time_summary` /
// `hours_sharing_mode` shape. The one writer, the weekly job
// (`src/modules/reports/speed-fetch.ts`), takes `SELECT … FOR SHARE` on the
// project row before it inserts, so a press and a write are serialised in
// either order. SINCE 20261023110000 THE SITE IS PART OF THE RULE (the
// slice's security review): a row is CLIENT_VISIBLE only while the switch
// is on AND its `origin` is the origin of the project's CURRENT Production
// URL (`website_speed_origin_of`, IMMUTABLE SQL: scheme + host lower-cased,
// a default port dropped), the fan-out firing on a change of either
// column — a URL move makes the previous site's rows INTERNAL in the same
// transaction; an IDN host (punycode in `new URL`, unicode in SQL) matches
// nothing and stays INTERNAL, fail closed; a URL with a credential or
// whitespace before its path is no origin at all (20261023120000 — what
// `originOf` refuses, the database refuses). `portal_enabled` is the project switch's, as on every
// projectScoped row: the stamp, the heal, the twelfth leg of the fan-out
// and of the reconcile (TENANCY.md §7.2).
//
// WHO READS: the team with `report:view` on the project's Overview
// (`readWebsiteSpeed`); the client under `portal.report.view` on the
// portal's Reports page (`src/modules/reports/portal.ts` — never the row's
// `origin`, which is on the never-list; the project's current origin is a
// `where` term). The `website_speed_check` row — when Google was last asked
// and what came of it (OK / NO_DATA / REFUSED / FAILED, a short token) — is
// class A: the team's card reads it for its empty states. `updateProject`
// deletes it when the Production URL moves to another site (the weekly
// job re-creates it on its next run — the new site asked at once).
//
// The job: `POST /api/jobs/run` → `runWebsiteSpeed` (`src/jobs/website-speed.ts`)
// while `CRUX_TRANSPORT` is `live`; off by default everywhere, `fake` in the
// harnesses. Google's quota is 150 queries a minute per Google project.
// ───────────────────────────────────────────────────────────────────

enum SpeedFormFactor {
  PHONE
  DESKTOP
}

enum SpeedCheckOutcome {
  OK
  NO_DATA
  REFUSED
  FAILED
}

/// WebsiteSpeedWeek — one of Google's rolling 28-day periods for one
/// project's site on one device kind. CHECKs: the period 28 days; p75s ≥ 0;
/// shares in 0..1; a metric's four values all set or all NULL; at least one
/// metric; the origin an http(s) origin (no path, query, fragment or
/// credential), ≤ 2048.
/// scope=project  rls=B (projectScoped)  ret=with the project (cascade)  enc=none
/// audit: none of its own — `project.speed_sharing_changed` is the switch's
model WebsiteSpeedWeek {
  id            String          @id @default(uuid(7))
  tenantId      String
  clientId      String                          // denormalised for portal RLS
  projectId     String
  origin        String                          // what Google was asked about
  formFactor    SpeedFormFactor
  periodStart   DateTime        @db.Date
  periodEnd     DateTime        @db.Date
  lcpP75Ms      Int?
  inpP75Ms      Int?
  clsP75        Decimal?        @db.Decimal(6, 3)
  lcpGood       Decimal?        @db.Decimal(5, 4)  // … lcpNeedsWork, lcpPoor, inp×3, cls×3
  visibility    Visibility      @default(INTERNAL)  // trigger-derived from Project.portalShowSpeed
  portalEnabled Boolean         @default(false)     // trigger-maintained
  fetchedAt     DateTime        @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, projectId, origin, formFactor, periodEnd], map: "website_speed_week_project_site_kind_period_key")
  @@index([tenantId, clientId, visibility])
}

/// WebsiteSpeedCheck — when Google was last asked about a project's site
/// and what came of it. Staff bookkeeping; never a contact's.
/// scope=tenant  rls=A  ret=with the project (cascade)  enc=none
model WebsiteSpeedCheck {
  id        String            @id @default(uuid(7))
  tenantId  String
  projectId String
  origin    String?
  checkedAt DateTime          @db.Timestamptz(6)
  outcome   SpeedCheckOutcome
  detail    String?           @db.VarChar(40)   // bad_url | bad_request | key | network | shape | rate

  @@unique([tenantId, projectId])
}

// ───────────────────────────────────────────────────────────────────
// 6.11 AUDIT (§9, strategy in §3 of this doc)
// ───────────────────────────────────────────────────────────────────

enum ActorType {
  MEMBER
  CONTACT
  PLATFORM_ADMIN
  SYSTEM           // cron jobs, webhooks, auto-grants
}

enum AuditVisibility {
  TENANT     // appears in the tenant's own activity log (and platform's)
  PLATFORM   // platform log only
}

/// AuditEvent — THE audit table: one event model, one capture mechanism,
/// two audiences via write-time visibility (§9). Append-only (runtime
/// role: INSERT+SELECT only, plus raise-exception trigger). NO foreign
/// keys — rows must survive their actors, targets, and (for PLATFORM
/// events) the tenant itself; tenantId/actorId/targetId are plain
/// columns. createdAt is DB now(), never app-supplied. id is UUIDv7 —
/// time-ordered inserts. action comes from the static event catalog
/// (§3.1) which also fixes visibility per event type.
/// impersonatorId: set on every event performed under impersonation —
/// both identities, always (§7).
/// metadata: minimized — never plaintext of encrypted fields, never
/// document contents, never personnummer (§4).
/// scope=mixed (tenantId nullable)  rls=AU  ret=R3  enc=none
model AuditEvent {
  id             String          @id @default(uuid(7))   // UUIDv7
  tenantId       String?                        // NULL = platform-plane event
  actorType      ActorType
  actorId        String?                        // User.id | Contact.id | null for SYSTEM
  impersonatorId String?                        // platform admin User.id when impersonating
  action         String                         // namespaced, from static catalog: "invoice.issued"
  targetType     String?                        // "Invoice", "ContinuityBox", …
  targetId       String?
  metadata       Json?                          // JSONB; minimized diff/context
  requestId      String?                        // AsyncLocalStorage-propagated
  ip             String?
  userAgent      String?
  visibility     AuditVisibility
  createdAt      DateTime        @default(now()) @db.Timestamptz(6)  // DB now()

  @@index([tenantId, createdAt(sort: Desc)])
  @@index([tenantId, targetType, targetId])
  @@index([actorType, actorId, createdAt(sort: Desc)])
  @@index([requestId])
}

// ───────────────────────────────────────────────────────────────────
// 6.12 CONTINUITY BOX (§8) — schema only; full protocol, crypto and
// legal framing in CONTINUITY_BOX.md. Decisions #1 (2-of-3 Shamir) and
// #2 (open-once + 7-day window) are settled.
// The database NEVER holds plaintext contents or a usable key:
// contents are sealed client-side with age (typage:
// https://github.com/FiloSottile/typage/blob/main/README.md) into ONE
// blob in the R2 EU bucket (bucket-locked); the age key is split 2-of-3
// (audited https://github.com/privy-io/shamir-secret-sharing):
//   Share A — printed continuity card, client-held, never touches server
//   Share B — below, ciphertext at rest (one share alone is useless)
//   Share C — trustee (client's lawyer or second contact)
// A DB dump plus the R2 bucket together still reveal nothing. Trigger
// model = Bitwarden-style request + veto window with auto-grant:
// https://bitwarden.com/help/emergency-access/
// ───────────────────────────────────────────────────────────────────

/// Box status. OPEN_REQUESTED EXISTS (stated identically in
/// CONTINUITY_BOX.md §3.2): it is a display/query convenience meaning "a
/// PENDING ContinuityOpenRequest exists", not a crypto state — the box is
/// still sealed and a veto returns it to SEALED. The exactly-once
/// transition guarded in §6.13 is (SEALED | OPEN_REQUESTED) → OPENED.
enum ContinuityBoxStatus {
  SEALED           // the steady state; reseals stay SEALED (sealVersion++)
  OPEN_REQUESTED   // a PENDING ContinuityOpenRequest exists; still sealed
  OPENED           // irreversible; download window running or elapsed
  CLOSED           // retired: window elapsed, client offboarded, or tenant closed per retention
}

enum TrusteeKind {
  CONTACT    // second contact at the client
  EXTERNAL   // client's lawyer etc. — name/email only, no login
}

/// ContinuityBox — one sealed box per client (§8): @@unique(tenantId,
/// clientId). Authored/resealed only by members holding
/// continuity_box:edit (trigger/trustee/fallback config requires
/// continuity_box:configure); opened exactly once (atomic conditional
/// transition — §6.13); survives billing lapse (R5 — deliberate
/// entitlement exemption). resealDueAt drives the quarterly reseal
/// ritual (content rot is the real product risk); contact offboarding
/// forces a reseal (card holder change).
/// contentChecklist is METADATA ONLY (which checklist categories the
/// blob covers — domain/DNS, hosting, repo, vault pointers…), never
/// content. Contents are pointers + recovery instructions, not live
/// credentials (§8, founder lean confirmed).
/// scope=client  rls=B (portal sees status of its own box; beneficiary
///   gating is app-layer)  ret=R5  enc=shareBCiphertext
/// audit: continuity_box.sealed | .resealed | .beneficiary_changed | .trustee_changed | .opened | .download_issued | .closed
model ContinuityBox {
  id                   String              @id @default(uuid(7))
  tenantId             String
  clientId             String
  status               ContinuityBoxStatus @default(SEALED)  // row exists only once first sealed
  // Blob (R2 EU-jurisdiction bucket, bucket-locked; NOT a FileObject):
  blobKey              String?             @unique
  blobSha256           String?
  blobSizeBytes        BigInt?
  sealedAt             DateTime?           @db.Timestamptz(6)
  sealedByMemberId     String?
  sealVersion          Int                 @default(0)       // increments per CONTENT reseal; old blob destroyed
  templateVersion      Int?                                  // contents-template generation sealed (CONTINUITY_BOX.md §2.6)
  attachmentCount      Int                 @default(0)       // COUNT ONLY — never a file list; the manifest lives inside the ciphertext
  resealDueAt          DateTime?           @db.Timestamptz(6) // quarterly ritual reminder
  // Key custody (decision #1):
  keyScheme            String              @default("age-x25519+shamir-2of3.v1")
  recipientPublicKey   String?                               // age1… recipient — printed on the cards as the key fingerprint
  keyGeneration        Int                 @default(1)       // increments per RE-KEY only; matches a card to a generation (§2.7)
  rekeyRequired        Boolean             @default(false)   // flag, not a status: cardholder offboarded / card lost / trustee changed (§7)
  shareBCiphertext     String?                               // ENCRYPTED platform share — useless alone
  beneficiaryContactId String?                               // CARDHOLDER OF RECORD (holds the Share A card). NOT the gate on who may request — see ContinuityOpenRequest
  trusteeKind          TrusteeKind?
  trusteeContactId     String?                               // when trusteeKind = CONTACT
  trusteeName          String?                               // when EXTERNAL
  trusteeEmail         String?
  // Fallback notification target (brief §8 "plus any nominated fallback
  // contact") — a notification target, never a principal: no login, no veto:
  fallbackContactName  String?
  fallbackContactEmail String?
  fallbackContactPhone String?                               // SMS dispatch is v2; the number is recorded from v1
  // Trigger config (per-box, tenant-set within platform bounds):
  vetoWindowDays       Int                 @default(21)      // 7–60 configurable, 21 default per CONTINUITY_BOX.md §3.2
  cooldownDays         Int                 @default(30)      // after a veto
  nextRequestAllowedAt DateTime?           @db.Timestamptz(6) // cooldown gate
  // Open-once + window (decision #2):
  openedAt             DateTime?           @db.Timestamptz(6)
  openedByContactId    String?
  downloadWindowEndsAt DateTime?           @db.Timestamptz(6) // openedAt + 7 days (R2 presign max)
  closedAt             DateTime?           @db.Timestamptz(6)
  contentChecklist     Json?                                  // metadata only — categories covered
  createdAt            DateTime            @default(now()) @db.Timestamptz(6)
  updatedAt            DateTime            @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, clientId])                 // ONE box per client
  @@unique([tenantId, id])                       // composite-FK target
  @@index([tenantId, status])
  @@index([resealDueAt])                         // reseal-reminder sweep (cross-tenant SYSTEM job)
}

/// The eight states of CONTINUITY_BOX.md §3.2, spelled identically there.
enum ContinuityOpenRequestState {
  PENDING      // veto window running; all tenant admins notified, escalating
  WITHDRAWN    // requester cancelled
  VETOED       // any tenant admin vetoed in time → box back to SEALED, cooldown armed
  GRANTED      // window expired unvetoed (SYSTEM auto-grant), or approved early, or dispute upheld the request
  ESCALATED    // vetoed-but-disputed → platform-mediated human review (hostile-veto path)
  DENIED       // ESCALATED resolved in favor of the veto; extended cooldown
  CONSUMED     // the open ceremony ran — this request is what opened the box
  LAPSED       // GRANTED but not opened within 30 days; box stays SEALED, a new request restarts the procedure
}

/// ContinuityOpenRequest — the trigger state machine (§8). Created by
/// **any active Contact of the client whose portalProfile is
/// CONTACT_PRIMARY** (app-gated via the portal capability
/// portal.continuity.request_open — AUTHZ.md §8), only when
/// nextRequestAllowedAt allows. Deliberately NOT restricted to
/// beneficiaryContactId: that field records who holds the Share A card,
/// and the dead-cardholder recovery path (CONTINUITY_BOX.md §8) requires
/// another CONTACT_PRIMARY contact to be able to request. Per-contact
/// toggles are v2. State transitions (all audited, all transactional):
///   PENDING → WITHDRAWN | VETOED | GRANTED | ESCALATED(after veto dispute)
///   VETOED → ESCALATED (requester disputes; platform human review)
///   ESCALATED → GRANTED | DENIED (platform review outcome)
///   GRANTED → CONSUMED (open ceremony ran) | LAPSED (grantLapsesAt passed)
///   CONSUMED ⇒ box SEALED→OPENED atomically (see §6.13 / CONTINUITY_BOX.md)
/// corroboration snapshots platform-observed dead-man signals AT REQUEST
/// TIME (subscription lapsed? days since last staff login?) — signals
/// may badge/shorten, NEVER auto-open (§8 research). Veto sets box
/// cooldown; repeated vetoes with lapsed subscription auto-suggest
/// escalation.
/// scope=client  rls=B  ret=R5  enc=none
/// audit: continuity_box.open_requested | .request_withdrawn | .vetoed | .escalated | .granted
model ContinuityOpenRequest {
  id                   String                     @id @default(uuid(7))
  tenantId             String
  clientId             String                     // denormalized for portal RLS
  boxId                String
  state                ContinuityOpenRequestState @default(PENDING)
  requestedByContactId String
  reason               String?                    // free-text, shown to tenant admins in notifications
  corroboration        Json?                      // dead-man signal snapshot at request time
  requestedAt          DateTime                   @default(now()) @db.Timestamptz(6)
  vetoDeadlineAt       DateTime                   @db.Timestamptz(6)  // requestedAt + box.vetoWindowDays
  vetoedAt             DateTime?                  @db.Timestamptz(6)
  vetoedByMemberId     String?
  vetoReason           String?
  withdrawnAt          DateTime?                  @db.Timestamptz(6)
  grantedAt            DateTime?                  @db.Timestamptz(6)
  grantLapsesAt        DateTime?                  @db.Timestamptz(6)  // grantedAt + 30 days → LAPSED if unopened (§3.2)
  escalatedAt          DateTime?                  @db.Timestamptz(6)
  deniedAt             DateTime?                  @db.Timestamptz(6)  // ESCALATED → DENIED
  consumedAt           DateTime?                  @db.Timestamptz(6)  // the open ceremony ran
  resolutionNote       String?                    // platform-mediation outcome (ESCALATED path)
  createdAt            DateTime                   @default(now()) @db.Timestamptz(6)
  updatedAt            DateTime                   @updatedAt @db.Timestamptz(6)

  @@index([tenantId, boxId, state])
  @@index([state, vetoDeadlineAt])               // auto-grant sweep (SYSTEM, cross-tenant)
  @@index([state, grantLapsesAt])                // lapse sweep (SYSTEM, cross-tenant)
}

// ───────────────────────────────────────────────────────────────────
// 6.13 INTEGRATIONS (v2 — placeholder shape; the encrypted-credentials
// home demanded by §4 of this doc)
// ───────────────────────────────────────────────────────────────────

enum IntegrationProvider {
  FORTNOX                  // v2: invoice push (self-serve dev portal; marketplace review)
  GOOGLE_SEARCH_CONSOLE    // v2: GSC_SYNC
  GOOGLE_ANALYTICS         // v2: GA4_SYNC
  STRIPE_TENANT            // v1.5 option: tenant's own Stripe key for pay-now rails (§11)
}

enum IntegrationStatus {
  CONNECTED
  ERRORED
  REVOKED
}

/// IntegrationConnection — v2 (STRIPE_TENANT possibly v1.5). One row per
/// tenant per provider (per-client property mapping for GSC/GA4 lives in
/// connection config JSON until it earns a table).
/// scope=tenant  rls=A  ret=R2 (credentials hard-deleted on revoke)  enc=credentialsCiphertext
/// audit: integration.connected | integration.errored | integration.revoked
model IntegrationConnection {
  id                    String              @id @default(uuid(7))
  tenantId              String
  provider              IntegrationProvider
  status                IntegrationStatus   @default(CONNECTED)
  credentialsCiphertext String                       // ENCRYPTED (refresh token / API key)
  config                Json?                        // non-secret config (property ids, scopes)
  connectedByMemberId   String?
  lastSyncAt            DateTime?           @db.Timestamptz(6)
  lastErrorAt           DateTime?           @db.Timestamptz(6)
  createdAt             DateTime            @default(now()) @db.Timestamptz(6)
  updatedAt             DateTime            @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, provider])
}
```

**As built, Phase 4 slice 114 (2026-10-13; founder decision C89; design and reviews `docs/research/2026-10-12-slice-114-fortnox-connection-design.md`, §10 overriding its body; migration `20261019090000_fortnox_connection`) — the FORTNOX row of this placeholder made real, and differently.** A Fortnox **service account** needs NO stored credential: its tokens come from the app's client secret (environment only — `src/config`, `FORTNOX_CLIENT_*`) plus the company's TenantId (Fortnox's DatabaseNumber) — so there is **no `credentialsCiphertext`**, and the placeholder's other columns gave way to:

- `IntegrationConnection` (`integration_connection`, CLASS A) — `provider` (`FORTNOX`), `status` (`ACTIVE` | `BROKEN` | `DISCONNECTED` — never `CONNECTED`/`ERRORED`/`REVOKED`), `transport` + `app_client_id` (the transport and the Fortnox APP that made it — never a tenant's Client; a sender skips rows not its own — the design review's S2), `external_tenant_id` (DatabaseNumber), `company_name`, `company_org_nr` (NNNNNN-NNNN — equal to the workspace's company card's at connect, both normalised), `connect_attempt_id` (UNIQUE with the tenant; the attempt that (re)connected it), who/when connected and disconnected, `broken_since` + `broken_reason {kind, …}`, `last_ok_at`, `last_night` (the connect day at connect — the first night is the next), the sender's lease (`send_lease_until`, `send_run_id`), `stop_told_at` (slice 114c, migration 20261021090000: when the owners were last told it is stopped — the first notice once per breakage, `stop_told_at < broken_since`, then each Monday's reminder, C89 (e); NULL at connect). Partial uniques: ONE live (not DISCONNECTED) per workspace and provider, and ONE live per Fortnox company across every workspace (Q1). History is kept: a disconnected row never changes again; a BROKEN row to the SAME company is reconnected in place. The upkeep and lease columns are slice 114b's.
- `IntegrationConnectAttempt` (`integration_connect_attempt`, CLASS A) — one per press of Connect: the OAuth `state` as its SHA-256, the PKCE verifier until spent (cleared in the same write; never exported — nor the hash), `expires_at` = `created_at` + 10 min (both written by the guard), `used_at`, `outcome` (CONNECTED, RECONNECTED, or why not — `DENIED`, `NO_LICENCE`, `NO_ORG_NR`, `ORG_MISMATCH`, `NOT_SERVICE`, `ELSEWHERE`, `OTHER_COMPANY`, `ALREADY`, `BUSY`, `FAILED`), and for a mismatch the Fortnox company it met (`seen_company_name`, `seen_org_nr` — both or neither; `seen_org_nr` never exported: another company's, maybe a personnummer) — what the card renders, never the URL (S9).
- Guards (`integration_connect_attempt_guard`, `integration_connection_guard`), on the runtime role: an attempt started by a holder of `invoice:connect_bookkeeping` as themselves, spent once before it expires by that member, given its outcome once within 15 minutes; a connection INSERTed only by such a member through an attempt of theirs given outcome CONNECTED in the same transaction; a member UPDATE only a disconnect (nothing else changes) or the reconnect of a BROKEN row (outcome RECONNECTED in the same transaction; its breakage cleared); a SYSTEM update only behind `app.fortnox_sending` (slice 114b) and only the upkeep columns (slice 114c: `stop_told_at` among them — stamped by the guard's own clock whenever the sender changes it, never set back to NULL), never a disconnect, and never a stop only a person mends (CONSENT_GONE, NO_LICENCE, COMPANY_CHANGED — held whole: status, reason and start); who and which company never change; DELETE only under `app.invoice_maintenance` on `app_platform`. Every GUC through `coalesce(…, '')`.

**As built, Phase 4 slice 114b (2026-10-13; founder decision C89 (b), (c); the same design doc's §5 as amended by §10–§12, its §13 the build's record; migration `20261020090000_fortnox_send`) — THE NIGHTLY SEND.** While a workspace has a live Fortnox connection, the entries of the seller whose org. number is the connection's go to Fortnox — each a voucher with its invoice's PDF — and never into a download file; every other seller's only into one ("never both", PER SELLER — §10.3):

- `invoice_export` gains `destination` (`DOWNLOAD` — every file before; `FORTNOX` — sent by the night, its SIE never downloadable) and `connection_id` (iff FORTNOX — CHECK; FK to the connection), and `created_by_member_id` becomes NULLABLE: NULL is a file the nightly send made, as SYSTEM — always FORTNOX and never a year end (CHECK); a member's FORTNOX file is a year end (CHECK — the year's company's, `bookYearEnd`). `invoice_export_guard` re-created (every rule kept; "114b" hunks): the night's branch behind `app.fortnox_sending`, and a FORTNOX file only to the workspace's LIVE connection (read FOR SHARE) — the night's never to one stopped for a reason only a person mends. `invoice_export_lock` admits the night (SYSTEM exactly, with the GUC).
- `invoice_export_entry_guard` re-created (every rule kept): the night as an entry's maker, and the PER-SELLER rule — `invoice_org_digits(seller_snapshot ->> 'orgNr')` against the live connection's `company_org_nr` (ten digits; none is never a match; the app's twin `orgDigitsOf`, held equal by a dbtest).
- `InvoiceExportDelivery` (`invoice_export_delivery`, CLASS A) — one per entry WITH A VOUCHER in a FORTNOX file, made QUEUED with the file by its maker (a DEFERRED constraint trigger, `invoice_export_entry_owed`, refuses a commit that leaves one out). `state` QUEUED → SENDING (`attempted_at`, `fortnox_next_before` — the series' next number, where a reconcile looks) → BOOKED (`fortnox_year`, `fortnox_series` — the file's —, `fortnox_number`, `booked_at`: set once, never changed; one voucher one entry — partial UNIQUE per connection) → DONE (every PDF it owes connected: its document's and, for a payment, each credit note it deducted — `files` `[{invoiceId, fileId, connected}]`); SENDING → QUEUED (refused for certain, or reconciled and not found). The sender's moves only under `app.fortnox_run` = the connection's live `send_run_id` (the LEASE), the connection not disconnected, read FOR SHARE. A member holding `invoice:export` (slice 114c's acts — the app narrows them to the entry the line STOPPED at and a PDF a day overdue while the connection lives, `fortnox-acts.ts`; the hand-over of a file's QUEUED entries is one per file, oldest first, none SENDING): QUEUED/BOOKED → BY_HAND, and — only once the connection is DISCONNECTED — a SENDING one BY_HAND or back to QUEUED (while it lives, an unanswered voucher is the sender's to reconcile, never asked twice) and QUEUED → DOWNLOADED (`handled_by_member_id`, `handled_at`); never while a lease is live on a live connection. The night's FILE too only under its live lease (`invoice_export_guard`). `files` holds at most 100 PDFs (a voucher owing more is reported, never written). DONE, BY_HAND, DOWNLOADED are history. DELETE: platform maintenance only. R1 with the files.
- The connection's upkeep (slice 114's columns): `broken_since` + `broken_reason {kind, code?, message? (Fortnox's, ≤ 200), entryId?, invoice?, event?, day?, account?}` — kinds CONSENT_GONE, NO_LICENCE, COMPANY_CHANGED (only a reconnect mends them), NO_FINANCIAL_YEAR, SERIES, ACCOUNT, PDF_MISSING, REFUSED; `last_ok_at`; `last_night` (the night closes when a plan picks nothing); the lease (ten minutes).

### 6.14 Work — WorkItem, workflow states, activity, comments, labels, templates *(added 2026-08-16 — work-management plan §3.1; lands Phase 2W; entitlement `work`)*

The design in one line: **Azure DevOps' data model under Planner/Linear's surface** — one generic work-item row, tenant-named states inside fixed categories, one fractional rank, Epic → Task → Subtask, field-level history — and *nothing* of ADO's configuration surface (no process templates, area/iteration paths, sprints-by-default). UI word for a `WorkItem` is **"Task"**; `type` names the level.

Constraints that Prisma cannot express are **hand-written SQL in the 2W migration** (marked `SQL:` below) and every one has a data-layer test in the same commit. Pinned facts (plan §3.1): `depth` 0-indexed with `CHECK depth <= 2` (three levels); single assignee (member xor contact); `kind {TASK, BUG, REQUEST}`; `StateCategory {BACKLOG, TODO, IN_PROGRESS, DONE, CANCELLED, TRIAGE}`; `stateCategory` denormalised on the item; `rank text COLLATE "C"` unique per project; `Project.key` + `TenantCounter` numbering.

```prisma
// ───────────────────────────────────────────────────────────────────
// 6.14 WORK (Phase 2W) — module `work`
// Folder: src/modules/work/{items,states,ordering,activity,comments,
// labels,triage,rollup,templates,portal,actions}.ts
// ───────────────────────────────────────────────────────────────────

/// Fixed categories. Tenants name their states; categories never change
/// (immutable per state — trigger). Rollups, the portal, and the state
/// machine read ONLY the category. TRIAGE is the landing zone for
/// kind=REQUEST (portal / email intake); one hidden Triage state is
/// auto-created per project and shown only when it has items.
enum StateCategory {
  BACKLOG
  TODO
  IN_PROGRESS
  DONE
  CANCELLED
  TRIAGE
}

/// WorkflowState — per-project named states.
/// NAMING, AMENDED 2026-09-01 (founder decision 2026-08-31; the pin used
/// to read "tenant text, not i18n" flat): **translate-until-renamed**.
/// A seeded state is created with `name = NULL` and a durable `seedKey`,
/// and renders through i18n IN THE VIEWER'S LANGUAGE — an English
/// account no longer reads a Swedish tenant's board in Swedish. Writing
/// a name IS the rename: any non-NULL name is plain TENANT TEXT and is
/// never translated again. That makes "renamed ⇒ tenant text forever"
/// STRUCTURALLY true, which is why there is no boolean and no trigger.
/// The original pin still holds for every name a tenant ever typed; it
/// is amended ONLY for untouched seed names. Seven seedKeys against six
/// categories, for one narrow reason: the IN_PROGRESS category carries
/// TWO seeded defaults (In progress, then In review — 2W-R) while every
/// other carries one, so a seed key is not derivable from a category.
/// SCOPE: migration 20260901180000 backfills `seedKey` for canonical
/// projects — identity only — and touches NO name, so nothing on any
/// board changed on deploy. Existing projects therefore have the
/// identity but not yet the behaviour: they keep rendering their stored
/// names to every viewer. Opting one in is a single statement over
/// `seedKey`, but it discards names tenants typed, so it is a founder
/// decision (PLAN §0) rather than something a deploy does.
/// The "forever" half is enforced by the WRITE PATH, not the schema:
/// `SET name = NULL` returns a state to translate-mode, so the state
/// editor must refuse to clear a name (and to store a blank one).
/// CHECK workflow_state_name_or_seed_key: a row must carry at least one.
/// UNIQUE (tenantId, projectId, seedKey): one of each default per
/// project — and it is also what keeps the lazy seed's `skipDuplicates`
/// race-safe, since NULL names no longer collide.
/// DECIDED in the state editor (slice 123, design doc §3.6): the `name`
/// unique cannot see a clash between a RENAMED state and another state's
/// untouched seed LABEL (one side is NULL), so a tenant can produce two
/// columns reading "Done" for an English viewer — NOT refused: the member
/// sees the twin and renames it. Stored names ARE unique ignoring case
/// (`workflow_state_name_ci_key`, 20261027090000).
/// THE STATE EDITOR (slice 123, C99 (a); the rules are
/// `src/lib/stage-rules.ts`, the services `src/modules/work/stage-editor.ts`):
/// a project's states are seeded LAZILY from the workspace's default set
/// (`WorkflowPreset`, below) or, with none, Fortleva's built-in one =
/// Backlog / To do / In progress / In review / Done / Cancelled + hidden
/// Triage (2026-08-31, 2W-R: "In review" is an IN_PROGRESS-category
/// state — the ADO mapping; the portal keeps seeing categories only).
/// Each project then edits its own under `workflow:manage`: rename (one
/// way), add (at the end of its kind), move (within its kind — the kinds
/// stay in board order), remove (its tasks move to ANOTHER STATE OF THE
/// SAME CATEGORY, one set UPDATE, each task — the bin's too — given an
/// INTERNAL history row and a `work_item.state_changed` audit), "new tasks
/// start here", "needs approval". TRIAGE is fixed, hidden and never editable.
/// Invariants: every category but BACKLOG keeps >= 1 state (the last
/// BACKLOG may go only when no live task is in it and it is not the
/// default; its DELETED tasks then move to the default — a TODO state —
/// as BACKLOG → TODO with both stamps cleared, history INTERNAL: founder
/// decision C104, slice 126b); exactly one
/// isDefault per project, of category BACKLOG or TODO and NOT gated (services; the
/// database holds AT MOST one — `workflow_state_one_default` — and its
/// category — `workflow_state_default_kind`, load-bearing because create
/// and import put a task straight into the default without the state
/// machine); exactly one TRIAGE state; at most 20 others; a name is one
/// line of <= 40 characters, never blank (`workflow_state_name_not_blank`)
/// and never cleared once written (trigger `workflow_state_name_one_way`).
/// The editors and a FIRST seed serialise on the project's advisory key
/// `work_states:` (rank-lock.ts — taken before the counter and the rank
/// queue; a removal then takes the queue and the removed state's row).
/// APPROVAL GATE (2W-R): entering a `requiresApproval` state needs
/// `work_item:approve` IN ADDITION to `work_item:edit`, enforced inside
/// `transitionState` so every entry point (select, drag, picker,
/// create-into-column, future bulk) gates; leaving a gated state
/// (reopening) is free. The seeded Done carries the flag.
/// CLASS A: the portal never joins this table — it reads
/// WorkItem.stateCategory only (P10). Therefore no visibility column.
/// SQL: `rank text COLLATE "C"`; trigger workflow_state_category_immutable
///      (BEFORE UPDATE: NEW.category <> OLD.category ⇒ RAISE); slice 123
///      (20261027090000): trigger workflow_state_name_one_way, CHECKs
///      workflow_state_name_not_blank + workflow_state_default_kind,
///      partial UNIQUEs workflow_state_one_default (WHERE is_default) and
///      workflow_state_name_ci_key (lower(name) WHERE name IS NOT NULL);
///      20261027110000: CHECK workflow_state_default_ungated (NOT
///      (is_default AND requires_approval)) — where new tasks start is
///      never gated, because create and import put a task straight into
///      the default, past the state machine's approval check.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
/// audit: workflow.changed
model WorkflowState {
  id               String        @id @default(uuid(7))
  tenantId         String
  projectId        String
  name             String?                          // NULL = still wearing its seed ⇒ render seedKey in the VIEWER's locale
  seedKey          StateSeedKey?                    // which default this started as; NULL = tenant-created
  color            String?                          // hex, UI hint
  category         StateCategory                    // IMMUTABLE after insert (trigger)
  rank             String                           // text COLLATE "C" — column order on the board
  isDefault        Boolean       @default(false)    // where new items land (exactly one per project; BACKLOG or TODO)
  isHidden         Boolean       @default(false)    // TRIAGE state hidden until it has items
  wipLimit         Int?                             // stored, enforced v1.5 (soft warning only in v1)
  requiresApproval Boolean       @default(false)    // 2W-R: entering needs work_item:approve on top of work_item:edit
  definitionOfDone String?                          // v1.5 UI; column reserved
  createdAt        DateTime      @default(now()) @db.Timestamptz(6)
  updatedAt        DateTime      @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, projectId, name])            // NULLs do not collide — untouched seeds are all NULL
  @@unique([tenantId, projectId, seedKey])         // one of each default; also the lazy seed's race guard
  @@unique([tenantId, projectId, rank])
  @@unique([tenantId, id])                        // composite-FK target (WorkItem.stateId)
  @@index([tenantId, projectId, category])
}

/// WorkflowPreset — THE WORKSPACE'S DEFAULT STAGES (slice 123, C99 (a)):
/// ONE row per tenant, `name = 'default'` (never shown), `isDefault`
/// true, made on the first change on Settings → Stages and deleted by
/// its "Restore the original stages". No row = Fortleva's built-in set.
/// `states Json` = an ordered array of {key, name|null, seedKey|null,
/// category, isDefault, requiresApproval} — NO Triage entry (it is
/// appended last at copy time); `key` is the editor's address for an
/// entry (`seed-<KEY>` for a built-in one, else a uuid); an untouched
/// default keeps `name: null` + its seedKey, so a new project's board is
/// still in each viewer's language. Read DEFENSIVELY on every use: zod
/// plus the stage rules, anything invalid reads as the built-in set
/// (`stage-preset.ts`). CHECK workflow_preset_states_is_array. Copied into
/// a project only when that project has no states (`ensureProjectStates`),
/// so an edit reaches NEW projects only. (The original plan — several
/// named presets, a provisioning seed in the tenant's language, a
/// `work.defaultPreset` preference — was not built.)
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
/// audit: workflow.changed
model WorkflowPreset {
  id        String   @id @default(uuid(7))
  tenantId  String
  name      String
  states    Json                                   // [{key, name|null, seedKey|null, category, isDefault, requiresApproval}] — no TRIAGE
  isDefault Boolean  @default(false)               // true on the one 'default' row
  createdAt DateTime @default(now()) @db.Timestamptz(6)
  updatedAt DateTime @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, name])
}

/// The three levels. UI: Epic / Task / Subtask. No "Feature" level.
enum WorkItemType {
  EPIC      // depth 0 only
  TASK      // depth 0 or 1
  SUBTASK   // depth 1 or 2
}

/// What the row is about; orthogonal to type. REQUEST = portal/email-
/// submitted, starts in the TRIAGE-category state (absorbs Issue, §6.9).
enum WorkItemKind {
  TASK
  BUG
  REQUEST
}

enum WorkItemPriority {
  NONE
  LOW
  MEDIUM
  HIGH
  URGENT
}

/// Triage outcome for kind=REQUEST (and anything else parked in TRIAGE).
///
/// SHIPPED 2026-09-22 (Phase 3 slice 6b, `src/modules/work/triage.ts`).
/// Two amendments the implementation made to the note below, both
/// recorded here because they are now enforced rather than intended:
///
///  · `ACCEPTED` IS NEVER STORED as a STATUS. Accepting clears every
///    triage column (status included) as the row moves to the default
///    state, so an accepted request is indistinguishable from work that
///    was always ordinary — which is what it now is. The value stays in
///    the enum because dropping it is a migration for nothing; nothing
///    writes it. THE MOMENT IS STORED, since C31 (2026-09-25):
///    `WorkItem.acceptedAt`, stamped by `transitionState` on a request's
///    first arrival in live work, is what lets the portal call agreed
///    work that was later stopped "Cancelled" rather than "Declined".
///  · DECLINED AND DUPLICATE CARRY A CLIENT-READABLE REASON
///    (`triageReason`, added the same day). Founder decision: a client's
///    own request is never made to disappear without one. The portal
///    shows such a row as `DECLINED` with that text —
///    `modules/work/portal.ts` — where before it mapped CANCELLED to
///    nothing and the row silently vanished.
enum TriageStatus {
  PENDING
  ACCEPTED    // NEVER STORED — accepting clears the triage columns (see above)
  DECLINED    // moved to a CANCELLED-category state; triageReason required
  SNOOZED     // hidden from the triage lane until snoozedUntil
  DUPLICATE   // → CANCELLED-category state; duplicateOfId AND triageReason set
}

enum WorkItemSource {
  IN_APP
  PORTAL     // brokered contact write (system principal after authorizePortal)
  EMAIL      // Phase 5+, behind entitlement work.email_intake
  IMPORT     // ImportJob (Phase 6)
}

/// WorkItem — THE table. UI word "Task". One row per Epic/Task/Subtask;
/// `kind` says what it is about; `parentId` builds the (max three-level)
/// tree; `rank` is the ONE order used by both backlog and board columns
/// (ADO "maintain backlog order"): backlog = all open items by rank,
/// board column = that state's items by rank. Numbered per project
/// (`Project.key`-`number`, e.g. ACME-12) via counters.next().
///
/// DENORMALISED, ON PURPOSE (each is load-bearing for RLS or flat rollups):
///   clientId      — from the project; the portal_gate predicate.
///   stateCategory — kept in sync with WorkflowState.category by the
///                   state service AND a trigger (belt + braces): the
///                   portal never joins workflow_state (class A) and reads
///                   this column only.
///   rootId, depth — flat GROUP BY root_id replaces recursive CTEs for
///                   epic rollups (depth <= 2 ⇒ WHERE root_id = $1 is a
///                   plain index scan). rootId = self for depth 0.
///   checklistTotal/Done — counted from Tiptap taskList nodes on save
///                   (no ChecklistItem table; "convert to subtask" action).
///   portal_enabled — §2.3 (elided; trigger-maintained).
///
/// ASSIGNMENT: single assignee, member XOR contact (CHECK); a contact
/// assignee forces CLIENT_VISIBLE (CHECK) because a contact can only act
/// on what they can see. Collaborators are a join (WorkItemCollaborator).
/// No multi-assignee (§11).
///
/// VISIBILITY: own column, default INTERNAL, defaulted from the parent
/// at creation — and LOWERABLE at creation (Phase 3 slice 73, founder
/// decision (8)); a top-level row born CLIENT_VISIBLE takes
/// work_item:change_visibility (C38), and work_item.created's metadata
/// carries the STORED visibility; child <= parent enforced by trigger; flipping a parent to
/// INTERNAL is REFUSED while any child (item, comment, attached document)
/// is CLIENT_VISIBLE — a bulk "make private with N children" action
/// exists and is audited (work_item.bulk_edited + visibility_changed;
/// built in Phase 3 slice 72 — §10 has the closure and C37).
///
/// SQL (hand-written in the 2W migration; every line has a test):
///   rank text COLLATE "C"                       — fractional-indexing keys
///   CHECK (depth BETWEEN 0 AND 2)               — three levels
///   CHECK (type <> 'EPIC' OR (parent_id IS NULL AND depth = 0))
///   CHECK (type <> 'TASK' OR depth <= 1)
///   CHECK (type <> 'SUBTASK' OR depth >= 1)
///   CHECK (num_nonnulls(assignee_member_id, assignee_contact_id) <= 1)
///   CHECK (assignee_contact_id IS NULL OR visibility = 'CLIENT_VISIBLE')
///   CHECK (kind <> 'REQUEST' OR source IN ('PORTAL','EMAIL','IN_APP'))
///   CHECK (triage_status IS NOT NULL OR state_category <> 'TRIAGE') — an
///     item in TRIAGE always carries a triage status
///   CHECK (checklist_total >= 0 AND checklist_done >= 0
///     AND checklist_done <= checklist_total) — the panel's "n of m"
///     (20260912120000)
///   TRIGGER work_item_milestone_guard BEFORE INSERT OR UPDATE OF
///     milestone_id, project_id (20260912120000): the milestone must
///     belong to the item's OWN project — the composite FK binds only the
///     tenant, and a milestone carries its own visibility, so a borrowed
///     one would file the task under a heading its client never shares.
///     Token WORK_MILESTONE_PROJECT. The M-key slice (2026-09-15) looked
///     and left it UNMAPPED on purpose: `setItemMilestone` reads the
///     target BOUND to the item's own project and answers NOT_FOUND when
///     there is none, nothing moves a milestone or an item between
///     projects, and no service deletes a milestone — so a member cannot
///     reach the trigger and a raise that got through is a bug worth
///     seeing raw (src/modules/work/db-errors.ts).
///   TRIGGER work_item_parent_guard BEFORE INSERT OR UPDATE OF parent_id,
///     project_id, type, visibility: parent must exist in the same tenant
///     AND same project; parent.type strictly higher (EPIC > TASK >
///     SUBTASK); NEW.depth := parent.depth + 1 (0 when NULL); NEW.root_id
///     := parent.root_id (self when NULL); acyclic (walk <= 2 hops — depth
///     bound makes this O(1)); NEW.visibility = 'CLIENT_VISIBLE' ⇒
///     parent.visibility = 'CLIENT_VISIBLE'. 2026-09-11 (20260911200000):
///     the parent is read FOR SHARE when the write could break child ≤
///     parent — an insert, a changed parent_id, or a row CLIENT_VISIBLE
///     after the write — so a visible child and a concurrent downgrade of
///     its parent serialise instead of both passing blind (write-skew);
///     a child going or staying INTERNAL reads it unlocked and never
///     waits. A NEW parent must be live. Each RAISE leads with a stable
///     token (WORK_TREE_*); src/modules/work/db-errors.ts maps the ones a
///     service can reach to DomainErrors and leaves the rest unmapped.
///     The lock makes a subtask insert or raise a writer of two rows, so
///     every work service that locks more than one work_item row of a
///     project (create, move/rebalance, bulk edits, a subtask's raise, a
///     future restore) serialises on the project's rank advisory lock
///     first — none of them locks in tree order, so none could be
///     ordered. src/modules/work/rank-lock.ts lists the older lockers
///     outside that queue (the portal fan-out, copyWeek's foreign-key
///     locks, deleteItem's cascade).
///   TRIGGER work_item_visibility_downgrade_guard BEFORE UPDATE OF
///     visibility: OLD = CLIENT_VISIBLE AND NEW = INTERNAL AND EXISTS any
///     child work_item / comment(subject) / document(attached WORK_ITEM)
///     with visibility = 'CLIENT_VISIBLE' ⇒ RAISE (the bulk action
///     flips children first, in the same tx, deepest first). History
///     FOLLOWS the item (review 2026-08-21): the same trigger flips the
///     item's CLIENT_VISIBLE work_item_activity rows to INTERNAL (the
///     portal-safe field list is a CHECK on that table since
///     20260912120000: a row may be CLIENT_VISIBLE only about
///     stateCategory, title, targetDate, milestoneId or
///     assigneeContactId, and a move WITHIN a category writes an
///     INTERNAL row because the portal is shown categories, never state
///     names) — they
///     are tenant-owned, refusing would make every downgrade after a
///     safe-field edit impossible, and the portal_gate on activity keys
///     on the row's own visibility. Soft-deleted children do not block
///     the downgrade (soft delete is an application filter).
///   TRIGGER work_item_restore_guard / comment_restore_guard /
///     document_restore_guard BEFORE UPDATE OF deleted_at WHEN a restore
///     (deleted_at NOT NULL → NULL), 2026-09-11: the restored row needs a
///     LIVE parent / subject / anchor (read FOR SHARE); given one, a
///     CLIENT_VISIBLE row also needs it client-visible and an INTERNAL
///     row is always accepted — so a row that died under a shared item
///     cannot come back into view after the item went private. A soft
///     delete never fires them. *Amended 2026-10-17 (slice 126,
///     20261030090000, C102 (b)):* `work_item_restore_guard` first refuses
///     ANY task restored as anything but INTERNAL (`RESTORE_NOT_PRIVATE`),
///     so a deleted task always comes back private, whoever writes it; its
///     `RESTORE_VISIBILITY` branch is gone (subsumed). The comment and
///     document guards are unchanged — with the task private they refuse a
///     client-visible child. The bin's service (`src/modules/work/bin.ts`)
///     restores the task, then its files, then their comments and the
///     task's, each INTERNAL, under the project's rank queue.
///   TRIGGER work_item_activity_denorm_guard BEFORE INSERT OR UPDATE OF
///     visibility, work_item_id, client_id, project_id: derives
///     client_id / project_id from the item (never trusted from the
///     writer) and RAISEs on CLIENT_VISIBLE when the item is not
///     CLIENT_VISIBLE — the comment_denorm_guard twin for history rows.
///   TRIGGER work_item_state_sync BEFORE INSERT OR UPDATE OF state_id:
///     NEW.state_category := (SELECT category FROM workflow_state WHERE
///     id = NEW.state_id AND tenant_id = NEW.tenant_id AND project_id =
///     NEW.project_id) — RAISE if no row (cross-project state).
///   TRIGGER work_item_reparent_children AFTER UPDATE OF project_id: RAISE
///     — moving an item across projects is a service operation
///     (renumber, restate, re-rank, re-client), never a column update.
///   UNIQUE (tenant_id, project_id, number); UNIQUE (tenant_id,
///     project_id, rank) — collisions retried with jitter in ordering.ts.
///   Portal WITH CHECK (written in 2W, exercised by tests, enabled for the
///     REQUEST intake in Phase 3 — the intake is a BROKERED write, so this
///     policy is defence in depth, not the grant): a contact principal may
///     never INSERT/UPDATE work_item directly. The only contact-caused
///     mutations (REQUEST create, complete own-assigned) run under the
///     system principal in modules/work/portal.ts.
/// scope=client  rls=B (projectScoped)  ret=R2  enc=none
/// audit: work_item.created | work_item.deleted | work_item.restored (slices 121, 126) | work_item.state_changed | work_item.visibility_changed | work_item.triaged | work_item.archived | work_item.bulk_edited | portal.request_created | portal.task_completed
model WorkItem {
  id                 String           @id @default(uuid(7))
  tenantId           String
  clientId           String                       // denormalised from project — RLS predicate
  projectId          String
  number             Int                          // counters.next("work_item:<projectId>")
  type               WorkItemType     @default(TASK)
  kind               WorkItemKind     @default(TASK)
  title              String
  description        Json?                        // Tiptap ProseMirror JSON (checklist = taskList nodes; simple tables — table/tableRow/tableHeader/tableCell, spans only, no widths — since slice 132, C109: no column change, the normaliser's allow-list)
  descriptionText    String?                      // extracted plain text (search feed, previews)
  stateId            String                       // → WorkflowState (tenantId, id); same project (trigger)
  stateCategory      StateCategory                // DENORMALISED — the only state field the portal reads
  priority           WorkItemPriority @default(NONE)
  assigneeMemberId   String?                      // XOR assigneeContactId (CHECK)
  assigneeContactId  String?                      // ⇒ visibility = CLIENT_VISIBLE (CHECK); WRITTEN since 6c (assignItemToContact)
  parentId           String?                      // self FK (tenantId, id); same project, higher type (trigger)
  rootId             String                       // DENORMALISED — top of this item's tree (self at depth 0)
  depth              Int              @default(0) // 0-indexed; CHECK depth <= 2
  milestoneId        String?                      // → Milestone (tenantId, id) — the agency "phase"
  fixedInVersionId   String?                      // → ProjectVersion (tenantId, id) — "the release that fixes it"
  rank               String                       // text COLLATE "C"; UNIQUE per project
  estimateMinutes    Int?                         // hours in the UI; points later behind a preference
  remainingMinutes   Int?
  startDate          DateTime?        @db.Date
  targetDate         DateTime?        @db.Date
  startedAt          DateTime?        @db.Timestamptz(6)  // stamped on first IN_PROGRESS; cleared on regression
  completedAt        DateTime?        @db.Timestamptz(6)  // stamped on DONE; cleared when leaving DONE
  visibility         Visibility       @default(INTERNAL)
  // Triage (kind=REQUEST and anything parked in TRIAGE):
  triageStatus       TriageStatus?
  triageReason       String?          @db.VarChar(500) // 6b: the agency's words TO THE CLIENT; CHECK: set iff DECLINED|DUPLICATE
  snoozedUntil       DateTime?        @db.Timestamptz(6)
  duplicateOfId      String?                      // → WorkItem (tenantId, id) when triageStatus = DUPLICATE (CHECK)
  acceptedAt         DateTime?        @db.Timestamptz(6) // C31: when the agency took a REQUEST on; first arrival in live work, never cleared
  // ^ 20260925120000, backfilled from `work_item.state_changed` events. Stamped
  //   by `transitionState` when a `kind = REQUEST` row leaves TRIAGE or
  //   CANCELLED for BACKLOG/TODO/IN_PROGRESS/DONE — the lane's Accept, a drag
  //   out of the lane, a reopen of a declined request — and kept, like
  //   `startedAt`. The portal SELECTS it and never returns it: a cancelled
  //   request that had been accepted is "Cancelled", one turned down in triage
  //   is "Declined" (UI.md §11). No CHECK — the failure it guards is a wrong
  //   word, not a hidden row — and no index.
  contactCompletedAt DateTime?        @db.Timestamptz(6) // 6c: the CLIENT's claim that their part is done — NOT a state
  // ^ 20260922180000. Stamped by the assigned contact through the brokered
  //   toggle (`portal.work_item.act`) and NOTHING ELSE MOVES: `DONE` means work
  //   the AGENCY has accepted, for everyone (founder decision 2026-09-22 — the
  //   seeded Done carries requiresApproval, so a literal "brokered state change"
  //   let a contact enter a state an employee cannot). CHECK
  //   work_item_contact_completed_has_assignee: contact_completed_at IS NULL OR
  //   assignee_contact_id IS NOT NULL — a claim cannot outlive the assignment it
  //   answers, which is what makes the clear unforgettable rather than remembered.
  //   Cleared by: the contact retracting it, any writer that changes the contact
  //   assignee, and transitionState on ARRIVING at a DONE or CANCELLED category
  //   (an ordinary live move keeps it — the agency picking work up is not an answer).
  contactAskedAt     DateTime?        @db.Timestamptz(6) // slice 152: when it was given to the contact who holds it now, or was over and opened again for them
  requestAnsweredAt  DateTime?        @db.Timestamptz(6) // slice 152: when the agency last said yes or no to a REQUEST, or took a no back
  // ^ 20261228121000, for the mail of the same day (§6.18 item 19). THE TRIGGER
  //   `work_item_to_client_stamp` keeps both, never a writer: tasks are given, taken
  //   back and answered from a dozen places, and a stamp one of them forgot would
  //   be a client who is never told. A value written by hand is replaced (except
  //   under `app.work_maintenance`). `clock_timestamp()`, or a long bulk change
  //   would date its last row before a mail that is counting already. It reads the
  //   `state_category` that `work_item_state_sync` sets, and is NAMED to fire after
  //   it (triggers of one kind fire in the order of their names). The yes is the
  //   first `acceptedAt`, the no a `triageReason` where there was none, and a no
  //   taken back is an answer too: they may have been told of the no. A request filed for
  //   the client and taken on in the same INSERT was agreed by phone and has no
  //   answer to tell, and a task that is no REQUEST never has one. NULL on every
  //   row from before it. Both only narrow a portal list (`askedWithin`,
  //   `requestsAnsweredWithin`) and never leave one. Partial indexes in the
  //   migration, over the rows that have such a moment.
  source             WorkItemSource   @default(IN_APP)
  // Checklist counters (denormalised from description on save):
  checklistTotal     Int              @default(0)
  checklistDone      Int              @default(0)
  // Import provenance (reserved since 2W; WRITTEN since Phase 6 slice 121 — see "Imports" below):
  sourceSystem       String?                      // "csv" | "trello" (CHECK), with sourceId both-or-neither
  sourceId           String?                      // one LIVE task per (project, sourceSystem, sourceId) — partial UNIQUE
  importJobId        String?                      // the import that MADE it; set iff source = IMPORT (CHECK); attribution, no FK
  createdByMemberId  String?
  reportedByContactId String?                     // attribution for PORTAL/EMAIL requests (brokered write)
  archivedAt         DateTime?        @db.Timestamptz(6)  // explicit archive; never silent
  deletedAt          DateTime?        @db.Timestamptz(6)  // soft delete: 30 days in the project's bin, then KEPT (C102 (c), slice 126)
  createdAt          DateTime         @default(now()) @db.Timestamptz(6)
  updatedAt          DateTime         @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, projectId, number])        // human key ACME-12
  @@unique([tenantId, projectId, rank])          // one position per item (retry-with-jitter on collision)
  @@unique([tenantId, id])                        // composite-FK target (parent, duplicateOf, activity, comments, time entries)
  @@index([tenantId, projectId, stateId, rank])   // board column
  @@index([tenantId, projectId, stateCategory, rank]) // backlog (open by rank), rollups
  @@index([tenantId, assigneeMemberId, stateCategory, targetDate]) // /home: assigned/overdue/next-7
  @@index([tenantId, parentId])
  @@index([tenantId, rootId])                     // epic subtree rollups (flat)
  @@index([tenantId, milestoneId])
  @@index([tenantId, clientId, visibility, stateCategory]) // portal list + portal_gate
  @@index([tenantId, projectId, archivedAt])
  @@index([tenantId, projectId, triageStatus])    // triage lane
  @@index([tenantId, sourceSystem, sourceId])     // import idempotency
}

/// WorkItemActivity — field-level HISTORY of an item (who changed what,
/// from → to). This is not AuditEvent: AuditEvent stays for privileged
/// operations (state change, visibility flip, triage, delete are dual-
/// written); routine edits (title, priority, estimate, assignee, dates,
/// labels) live only here. Cycle/lead time (Phase 6) is computed from
/// state rows here.
/// visibility: INTERNAL unless the field is in the PORTAL-SAFE LIST —
/// {stateCategory, title, targetDate, milestoneId, assigneeContactId}
/// and the item is CLIENT_VISIBLE at write time; the service decides,
/// the row carries it, `work_item_activity_portal_safe_field` (a CHECK
/// since 20260912120000) refuses anything else, and portal_gate
/// enforces the rest. *(The list once carried a sixth member,
/// `visibility(→CLIENT_VISIBLE only)`; the code never implemented it —
/// `PORTAL_SAFE_FIELDS` has always held five — so a share flip has
/// always written an INTERNAL row, and the CHECK now pins that. A
/// client is told what changed by the STATE row, not by a row saying
/// their own access changed.)* A move WITHIN a category writes an
/// INTERNAL row: the portal is shown categories, never state names. Labels, links, estimates, priority, assigneeMemberId,
/// INTERNAL comments never produce a CLIENT_VISIBLE activity row.
/// *(6c: `assigneeContactId` got its first writer. It is the FIELD NAME a
/// contact assignment writes, never `assignee` — that is what keeps each
/// field's refs homogeneous, `assignee` refs being member ids and these
/// contact ids, which `readItemActivity` resolves against different tables
/// and would otherwise render as "Unknown". `contactCompletedAt` is
/// deliberately NOT on the portal-safe list: no portal history view exists
/// to read it, and whoever ships one adds it there rather than inheriting
/// it.)*
/// oldValue/newValue are display text; oldRef/newRef are ids for
/// re-rendering (a member id here is INTERNAL by construction). A
/// `milestoneId` row carries ONLY the two refs (2026-09-15, the M-key
/// slice): the phase's NAME is resolved by the read, per reader, so an
/// internal phase's name can never sit in a CLIENT_VISIBLE row that a
/// later change of the phase's own visibility would have to chase.
/// scope=client  rls=B (projectScoped)  ret=R2 (deleted with the item)  enc=none
/// audit: (dual-write of privileged transitions only)
model WorkItemActivity {
  id              String     @id @default(uuid(7))
  tenantId        String
  clientId        String                          // denormalised — RLS
  projectId       String                          // denormalised — RLS (portal_enabled fan-out)
  workItemId      String                          // → WorkItem (tenantId, id)
  actorMemberId   String?
  actorContactId  String?
  field           String                          // "stateCategory" | "title" | "priority" | "assignee" | "label" | "comment" | …
  oldValue        String?
  newValue        String?
  oldRef          String?                         // id form (state id, member id, label id…)
  newRef          String?
  commentId       String?                         // when field = "comment"
  visibility      Visibility @default(INTERNAL)  // CLIENT_VISIBLE only for portal-safe fields on CLIENT_VISIBLE items
  createdAt       DateTime   @default(now()) @db.Timestamptz(6)

  @@index([tenantId, workItemId, createdAt])
  @@index([tenantId, clientId, visibility])
  // Slice 133 (C110, migration 20261102090000): the Activity page reads work
  // events across a workspace BY TIME, so `(tenantId, createdAt)` here and on
  // `document` and `comment` too. No column changes.
  @@index([tenantId, createdAt])
}

/// Label — tenant-wide (optionally project-scoped) tags. INTERNAL-ONLY IN
/// v1: labels never reach the portal (one less leak vector), so this is
/// class A and carries no visibility. Planner's per-plan-label trap is
/// avoided by making them tenant-wide with an optional project filter.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
/// audit: label.created | label.renamed | label.color_changed | label.merged | label.deleted
/// THE LABELS PAGE (slice 123, C99 (b) — Settings → Labels, `label:manage`):
/// rename (audited {from, to}), colour (a palette TOKEN NAME — red,
/// orange, olive, teal, blue, purple, pink — or NULL, drawn as a dot
/// from the `--entity-*` identity hues inside the NEUTRAL outline chip,
/// never a fill; CHECK `label_color_token` holds the list and a unit test
/// pins it to `src/lib/label-colors.ts`), delete (the joins cascade —
/// the bin's tasks too; audited with the task count) and merge A into B
/// (every task wearing A wears B once, A deleted; both rows locked FOR
/// UPDATE in id order; audited {from, into, fromId, tasks}). None writes
/// per-task history rows: a history row holds the label id and the read
/// resolves it, so a rename shows everywhere and a deleted or merged label
/// reads as gone. A name is one line, <= 40, never blank
/// (`label_name_not_blank`). `updated_at` (20261027100000) exists so the
/// board's freshness token sees a rename or a colour.
/// SHIPPED 2026-09-15 (the L-key slice, src/modules/work/labels.ts):
/// `createLabel` (tenant-wide only, `label:manage`, audited) and
/// `setItemLabel` (one label on or off a task, `work_item:edit`,
/// routine — a history row `field = 'labels'` with the label id in
/// `new_ref` for an add and `old_ref` for a removal — the assignee's
/// shape — INTERNAL by construction; the name is resolved by the read,
/// never stored).
/// THE "APP ALSO CHECKS" IS NOW THE DATABASE'S: `(tenant_id, project_id,
/// name)` cannot refuse two tenant-wide labels named alike, because a
/// NULL project_id is distinct to a unique index, so 20260915180000 adds
/// the partial expression index `label_tenant_wide_name_key` on
/// (tenant_id, lower(name)) WHERE project_id IS NULL — two creators race
/// straight into it and the second is refused LABEL_TAKEN (dbtest-pinned;
/// the first cut's advisory lock was held to commit and covered only one
/// writer, the review showed). The join write
/// decides `changed` by its own row count (`createMany skipDuplicates`
/// against the composite PK / `deleteMany`), under FOR SHARE on the
/// task, so two adds of one label count once and a label never lands on
/// a task being deleted. A project-scoped label of ANOTHER project is
/// refused by the service (NOT_FOUND); no trigger belt yet, because
/// nothing creates a project-scoped label — it lands with whatever does.
model Label {
  id        String   @id @default(uuid(7))
  tenantId  String
  projectId String?                                // NULL = tenant-wide
  name      String
  color     String?                              // a palette token name or NULL (CHECK label_color_token)
  createdAt DateTime @default(now()) @db.Timestamptz(6)
  updatedAt DateTime @default(now()) @updatedAt @db.Timestamptz(6) // slice 123: the board's freshness token

  @@unique([tenantId, projectId, name])          // NULL projectId distinct in PG — label_tenant_wide_name_key decides tenant-wide names
  @@unique([tenantId, id])
}

/// WorkItemLabel — join. Class A like Label.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
model WorkItemLabel {
  tenantId   String
  workItemId String
  labelId    String
  createdAt  DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, workItemId, labelId])
  @@index([tenantId, labelId])
}

/// WorkItemCollaborator — extra members on an item (not the assignee).
/// Drives notifications (participating) and the "my work" collaborating
/// section. Members only — contacts participate via assignment/comments.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
model WorkItemCollaborator {
  tenantId   String
  workItemId String
  memberId   String
  addedById  String?
  createdAt  DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, workItemId, memberId])
  @@index([tenantId, memberId])
}

/// WorkItemSubscriber — explicit watch/mute per member per item; the
/// generic Subscription (§6.18) covers other entity types. Kept as its
/// own narrow table because it is the hottest fan-out lookup.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
model WorkItemSubscriber {
  tenantId   String
  workItemId String
  memberId   String
  level      SubscriptionLevel @default(WATCH)     // enum shared with §6.18
  createdAt  DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, workItemId, memberId])
  @@index([tenantId, memberId])
}

/// What a Comment hangs on. PROJECT_VERSION covers release-note threads
/// (the v0.1 "messaging as threaded comments" seam is now this table).
enum CommentSubjectType {
  WORK_ITEM
  PROJECT_UPDATE
  DOCUMENT
  FILE_VERSION
  PROJECT_VERSION
}

/// Comment — ONE polymorphic thread table (replaces IssueComment). THE
/// key visibility case survives unchanged: staff write INTERNAL comments
/// on CLIENT_VISIBLE items (triage notes the client must never see); DB
/// default INTERNAL; contact-authored comments are FORCED CLIENT_VISIBLE
/// (WITH CHECK). Two-mode composer in the UI ("Internal note" default /
/// "Reply to client").
/// This is the ONE table in the contact-writable census that a contact
/// INSERTs directly (§2.3): `WITH CHECK (visibility = 'CLIENT_VISIBLE'
/// AND client_id = current_setting('app.client_id') AND author_contact_id
/// = current_setting('app.principal_id') AND portal_enabled)`; UPDATE/
/// DELETE by contacts: none in v1 (edit-own is v1.5).
/// THE CONTACT WRITER SHIPPED 2026-09-28 (Phase 3 slice 75, founder
/// decisions C41–C43; no migration): `createPortalComment`
/// (src/modules/work/portal-comment.ts), on a WORK_ITEM subject only, the
/// task one the portal SHOWS. Plain text in, the document built on the
/// server; the project's portal gate entered shared before any write, the
/// task share-locked and re-read, then this INSERT under the contact's own
/// principal, and `portal.comment_created` audited as the CONTACT in the
/// same transaction. The history row (`field: "comment"`, the contact as
/// actor) and `work_item.client_commented` are written after the commit,
/// as system (`comment-announce.ts`) — a contact may insert neither. Read
/// back on `/portal/tasks/[id]` through `readPortalTask`: CLIENT_VISIBLE,
/// live, oldest first, the member author column never selected (a
/// member's comment is signed "Your agency", C42).
/// SQL: CHECK (num_nonnulls(author_member_id, author_contact_id) = 1);
///   CHECK (visibility <> 'CLIENT_VISIBLE' OR client_id IS NOT NULL);
///   TRIGGER comment_subject_guard BEFORE INSERT OR UPDATE OF visibility,
///   subject_id: subject looked up by subject_type in the same tenant;
///   NEW.client_id/project_id := subject's; NEW.visibility =
///   'CLIENT_VISIBLE' ⇒ subject visible to the client (WorkItem/Document/
///   ProjectUpdate: visibility = CLIENT_VISIBLE; ProjectVersion: status =
///   SHIPPED; FileVersion: its Document CLIENT_VISIBLE); parent comment
///   (thread) must share subject and tenant; downgrade of a subject is
///   refused while a CLIENT_VISIBLE comment exists (guard on the subject
///   tables checks this table). CLOSED 2026-09-15 (20260915120000, the
///   panel's comments slice — the first comment writer): the function
///   reads its subject FOR SHARE and refuses a soft-deleted one for an
///   INSERT and for any row CLIENT_VISIBLE after the write — the
///   write-skew work_item_parent_guard and document_anchor_guard close the
///   same way — while a flip to INTERNAL takes the plain lookup and never
///   waits on its subject. The service share-locks the task BEFORE any
///   comment row (deleteItem's order), so no cycle closes. Restores are
///   guarded by comment_restore_guard (§6.14).
///   FLAT IN 2W (founder decision 2026-09-12): no writer sets parent_id.
///   The trigger pins a reply to its parent's SUBJECT but does NOT keep it
///   no more visible than its parent — that guard comes before the first
///   threaded reply.
/// Mentions (slice 125, founder decision C101): the comment schema's
/// `mention` node stores a MEMBER id only (no name); the writers extract the
/// people on save into Mention rows and tell those ADDED (`comment.mentioned`,
/// reason MENTIONED). Teammates only, INTERNAL notes only — the CHECK
/// `comment_visible_no_mention` (20261029090000) refuses a CLIENT_VISIBLE row
/// whose body holds the node, whoever writes it; names are resolved at read
/// time for members, never on the portal.
/// Reactions: not in v1 (§11).
/// Activity (§6.14 WorkItemActivity, 2026-09-15): a member's own create
/// and edit write `field = "comment"` with the verb in newValue
/// (created | edited | deleted) and commentId as the soft pointer; a
/// visibility flip writes `field = "commentVisibility"` with the two
/// tokens. Neither field is portal-safe, so every such row is INTERNAL.
/// A comment lives the life of its subject (§10; 2026-09-07): the
/// subject's soft delete cascades to every live comment on it — and, for
/// a document, on its versions — under the SUBJECT's delete permission
/// (`src/comments/cascade.ts`), one `comment.deleted {reason,
/// workItemId|documentId}` per comment, ids only, one `deletedAt` for the
/// whole set. Soft delete is an application filter, never an RLS term:
/// every projection selects `deletedAt: null`. A later erase (C102 (c)
/// leaves it for later) must remove comments by (subjectType, subjectId)
/// itself — no FK will. The bin (slice 126, 2026-10-17) brings a comment
/// back with its task only when its `deletedAt` IS the task's stamp AND
/// its NEWEST `comment.deleted` record is the cascade's naming the task
/// (reason `work_item_deleted` / `document_deleted` — a comment deleted by
/// hand names its task too, with `removed_by_*`), always INTERNAL, audited
/// `comment.restored`.
/// SHOWN LATER THAN IT WAS WRITTEN (slice 152, 20261228121000): `sharedAt`
/// is when a comment kept to the team was made CLIENT_VISIBLE; NULL on one
/// that is INTERNAL, on one the client could read from the start, whose day
/// is `createdAt`, and on every row from before it. The trigger
/// `comment_shown_to_client_stamp` (`shown_to_client_stamp()`) keeps it,
/// whoever writes. The mail of the same day (§6.18 item 19) goes by it for
/// what the agency wrote; a client's own words, which come back with their
/// task (C37), keep the day they were written.
/// scope=client (clientId nullable only for tenant-internal DOCUMENT subjects)  rls=B (projectScoped when projectId set, else clientScoped; contact INSERT allowed by WITH CHECK)  ret=R2  enc=none
/// audit: comment.deleted | comment.restored (slice 126) | comment.visibility_changed | comment.edited_by_other | portal.comment_created
model Comment {
  id              String             @id @default(uuid(7))
  tenantId        String
  clientId        String?                         // denormalised from subject — RLS; NULL only for tenant-internal documents
  projectId       String?                         // denormalised from subject — RLS (portal_enabled)
  subjectType     CommentSubjectType
  subjectId       String                          // soft pointer (validated by trigger) — never used for authorization (§10)
  parentId        String?                         // threaded reply → Comment (tenantId, id), same subject
  authorMemberId  String?                         // XOR authorContactId
  authorContactId String?
  body            Json                            // Tiptap JSON
  bodyText        String                          // extracted text (search feed, email, previews)
  visibility      Visibility         @default(INTERNAL)  // contact-authored: forced CLIENT_VISIBLE when written; then follows its task (C37, slice 72)
  sharedAt        DateTime?          @db.Timestamptz(6)  // slice 152: when it was shown to the client, if that was later than it was written (trigger)
  editedAt        DateTime?          @db.Timestamptz(6)
  deletedAt       DateTime?          @db.Timestamptz(6)  // soft delete keeps the thread shape
  createdAt       DateTime           @default(now()) @db.Timestamptz(6)
  updatedAt       DateTime           @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, subjectType, subjectId, createdAt])
  @@index([tenantId, clientId, visibility])
  @@index([tenantId, projectId, createdAt])
}

/// Mention — extracted @-mentions (ids only) for notification fan-out.
/// Never rendered from here (the body carries the node). Written since
/// slice 125 (founder decision C101): one row per comment and MEMBER —
/// `mention_member_only` (a member, never a contact: only teammates can be
/// mentioned) and the UNIQUE `mention_member_once` (20261029090000); an edit
/// deletes the removed people's rows and adds the new ones. The Contact
/// warning this row was meant for is moot: no contact can be mentioned.
/// scope=tenant  rls=A (tenant_isolation + portal_deny)  ret=R2  enc=none
model Mention {
  id                 String   @id @default(uuid(7))
  tenantId           String
  commentId          String                       // → Comment (tenantId, id)
  mentionedMemberId  String?                      // XOR mentionedContactId
  mentionedContactId String?
  createdAt          DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, commentId, mentionedMemberId, mentionedContactId])
  @@unique([tenantId, commentId, mentionedMemberId], map: "mention_member_once") // slice 125; created by 20261029090000 (whose header predates modelling it here)
  @@index([tenantId, mentionedMemberId])
}

/// WorkItemRepeat + WorkItemRepeatItem — REPEATING TASKS (BUILT 2026-10-17,
/// slice 127, founder decision C103 (a)–(f); migration 20261031090000;
/// design docs/research/2026-10-17-slice-127-repeating-tasks-design.md).
/// Both class A (portal_deny), both cascading from `work_item`; `work_item`
/// itself is unaltered. ONE `work_item_repeat` row per series: `work_item_id`
/// (UNIQUE) is the task the NEXT copy is made from — always the newest, so
/// "edit the newest one" changes future copies; `rhythm` WEEKLY | BIWEEKLY |
/// MONTHLY | QUARTERLY | YEARLY (TEXT + CHECK); `anchor_day` 1–31 exactly
/// for the month rhythms (the day they were started on, kept between month
/// rhythms), and a CHECK that `next_on` lands on it or on a shorter month's
/// last day; `next_on` a workspace-local DATE. Stop repeating DELETES the
/// row. `work_item_repeat_item`: every task of a series — the one the repeat
/// was set on (`made_for` NULL, one per series, a partial UNIQUE) and each
/// copy with its repeat day; a task in at most one series (the key); UNIQUE
/// (series, day) — the database's belt against two copies for one day. The
/// jobs route (`repeat-copies.ts`) makes ONE copy for the latest day on or
/// before today (never a pile), INTERNAL, in the start stage, start date
/// its day, due the day before the next, with the holder's live subtasks
/// (no dates) — never priority, milestone, comments, files, time, a contact
/// hand-over — and moves the series onto it. Nesting is refused
/// (`REPEAT_NESTED`); no copies while the holder is deleted or the project
/// is paused, completed, cancelled or archived, or its client archived.
///
/// MOVING A TASK, and WorkItemAlias (BUILT 2026-10-18, slice 131, founder
/// decision C108 (a)–(c); migration 20261101090000; design
/// docs/research/2026-10-17-slice-131-move-a-task-design.md). A task's
/// project CAN change now — only through `moveItemToProject`
/// (`modules/work/move.ts`), which sets the transaction-local
/// `app.work_item_move` flag the replaced `work_item_no_move` asks for, and
/// only to a project of the SAME client (the trigger reads the target's
/// client); `client_id` never changes, flag or not. `work_item_parent_guard`
/// waives WORK_TREE_REPARENT under the same flag only for a row taken to the
/// TOP (the moved task leaves its parent; its children follow it). The move
/// carries the task and every row under it (deleted ones too), their
/// comments (and those on their attached documents and file versions), the
/// documents, the history rows and the time entries (re-priced for the new
/// project; refused while any is billed, billed elsewhere, written off or
/// locked) — every UPDATE naming `project_id`, so `stamp_portal_enabled`
/// re-derives each row's stamp from the target. A moved task gets a new
/// number, a rank at the bottom, a stage by name / seed / kind / default, no
/// milestone and no fixed-in version; project-only labels are dropped.
/// The review round's forward migration (20261101100000): under the same
/// flag `document_anchor_guard` lets a BINNED task's file follow it (its
/// anchor is soft-deleted but already in the new project); the time entry
/// scope guard reads the task `FOR KEY SHARE` so an hour saved during a move
/// waits and is refused; the re-parent waiver also needs the project to
/// change in the same statement.
/// `work_item_alias` (class A, tenant_isolation + portal_deny): PK
/// (tenant, project, number) → `work_item_id`, one row per moved task for its
/// OLD key, cascading with the project and with the task; the item page and
/// the board / backlog / Tasks peeks follow it (`followMovedKey`) only for a
/// reader who can open the task where it is now.
///
/// SavedView (BUILT 2026-10-19, slice 136, founder decision C113 (a)–(d);
/// migration 20261104090000; design
/// docs/research/2026-10-19-slice-136-saved-views-design.md). One MEMBER's
/// named filters of the Tasks page (`kind` TASKS) or of ONE project's backlog
/// (BACKLOG, `project_id` set — CHECK `saved_view_kind_project`), listed
/// under Tasks in their left menu. `query` = the list's filters in canonical
/// form (`src/lib/saved-view-plan.ts`: fixed key order, defaults as no key,
/// list values sorted, ids lower-cased; CHECK `saved_view_query_ok`:
/// `[A-Za-z0-9=&,_-]`, ≤ 4000) — "Update view" compares strings. `name` one
/// line ≤ 60 (CHECK), unique per member ignoring case (`lower(name)`
/// UNIQUE). At most 30 a member (the service, under an advisory lock). Class
/// A plus a RESTRICTIVE `own_view` policy: only the member principal, only
/// its own rows — no colleague, owner or job (not SYSTEM) reads or writes
/// another's; the export, run as the exporting member, carries only theirs.
/// Cascades with its member and its project; a backlog view whose project the
/// member no longer reaches stays theirs, in the menu greyed with no link or key.
/// Audit rows carry the act and the kind only — never the name, filters or project.
///
/// ProjectTemplate — "pick a template" is the ONLY process picker in the
/// product (UI.md rule 13). Tenant-owned rows only (no nullable tenantId —
/// keeps RLS and the census clean).
/// BUILT 2026-10-15 (slice 124, founder decision C100; migration
/// 20261028090000; design docs/research/2026-10-16-slice-124-project-
/// templates-design.md). Made ONLY by "Save as template" on a project
/// (`project_template:manage`); renamed and deleted in Settings →
/// Templates; never edited in place — saving a project again under the
/// same name replaces the document. definition Json (v1, written by
/// `modules/work/templates/definition.ts`, zod-parsed on EVERY use, never
/// trusted) = { v: 1, stages: [PresetStage — the source project's own,
/// Triage left out], milestones: [{key, name, description, dueDay}],
/// labels: [{key, id, name, color}], tasks: [{key, parent, type, kind,
/// title, description (ProseMirror, checklists UNTICKED), estimateMinutes,
/// stage (one new tasks may start in), milestone, labels, startDay,
/// targetDay}] } — days counted from the source project's start (or the
/// day it was made). NOT carried: assignees, priority, comments, files,
/// time, visibility (a project made from a template is born PRIVATE,
/// milestones included — the "flip milestones to CLIENT_VISIBLE" idea in
/// Milestone's note above was never built), the client, the project's
/// settings. Caps: 1 000 tasks, 100 milestones, 3 MiB by JSON.stringify
/// (the service), 4 MiB in jsonb text (CHECK). Applying makes the project,
/// its stages (the template's REPLACE the workspace default), milestones,
/// labels (the same label, else one of the same name, else made again under
/// `label:manage`, else left off) and tasks in ONE transaction, under
/// `project:create` + `work_item:create` + `work_item:edit`
/// (+ `project:manage_versions` with milestones). `description` and
/// `locale` are still unused.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
/// audit: project_template.created | replaced | renamed | deleted | applied
model ProjectTemplate {
  id                String   @id @default(uuid(7))
  tenantId          String
  name              String                        // one line, ≤ 80, trimmed (CHECK); unique per tenant ignoring case (lower() index)
  description       String?
  locale            String?                       // language of the seeded titles (informational)
  definition        Json                          // an object, ≤ 4 MiB as jsonb text (CHECK)
  taskCount         Int      @default(0)          // the document's list lengths, written with it — lists never read the document
  milestoneCount    Int      @default(0)
  savedAt           DateTime @default(now()) @db.Timestamptz(6) // last made or replaced; a rename does not move it
  sourceProjectId   String?                       // the project last saved from — attribution, no FK
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(6)
  updatedAt         DateTime @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, name])
}
```

**Ordering (`ordering.ts`).** `moveItem(tx, {id, stateId?, afterId?, beforeId?})`: `SELECT … FOR UPDATE` the two neighbours in the target container (same project; column = state), `generateKeyBetween(a, b)` (fractional-indexing 4.x), UPDATE; on unique-violation retry with jitter (max 5), rebalance the project's keys in one tx when any key exceeds 50 chars. Rank is never shown. `WorkItemPlacement`/sprint order tables: not in v1 (§11).

**Numbering.** `counters.next(tx, "work_item:<projectId>")` inside the item-creation tx (§9); display `<Project.key>-<number>`; monotonic per project under concurrency (row-level upsert lock), gaps on rollback acceptable.

**State machine (`states.ts`).** Invoked from every entry point (drag, inline, palette, bulk, triage, import). Transitions are free except out of TRIAGE (accept → default state and clear triage fields; decline/duplicate → CANCELLED-category state). Entering IN_PROGRESS stamps `startedAt` (first time), entering DONE stamps `completedAt`, leaving DONE clears it; parent rollup per `Project.autoStartParent/autoCompleteParent`; writes `WorkItemActivity`; dual-writes `work_item.state_changed`; `notify.emit()` in the same tx.

**Rollups.** progress % = `count(DONE) / count(all − CANCELLED)` per parent/milestone/project — flat `GROUP BY root_id` / `milestone_id` on the denormalised columns; a bounded CTE only in one item's subtree pane. No `RollupCache` table until a tenant exceeds ~10k open items.

**Portal projection (`modules/work/portal.ts`).** Allow-listed select. ~~`number, title, stateCategory, targetDate, milestoneId, assigneeContactId, visibility, updatedAt`~~ — **the draft list above was written before the projection existed and what shipped on 2026-09-21 (Phase 3 slice 3, `listPortalTasks`) is NARROWER, which a security review flagged as a document/implementation disagreement worth closing in the same commit.** What ships: `id, title, stateCategory, targetDate, completedAt` + the project's `id`/`name` + the milestone's `name`. Four differences and each is deliberate. **`number` is out**: the per-project counter tells a client how many items the project holds, including the ones they cannot see. **`milestoneId` became the milestone's NAME**, resolved by the same contact-principal read, so an INTERNAL milestone comes back null instead of handing over an id the client could correlate. **`visibility` and `updatedAt` are out**: every row on this surface is CLIENT_VISIBLE by construction, so the column says nothing, and a modification time exposes internal churn on a row whose content did not change. **`completedAt` is in**, which the draft did not have: it is only ever set on a row the client already sees as DONE, and "when was it finished" is the question a portal exists to answer without an email. CLIENT_VISIBLE comments and activity are still owed by their own slices. **Never:** state names, labels, links, priority, estimates, `rank` (position IS importance, §3.1), `assigneeMemberId`, INTERNAL rows. **The projection also filters an ARCHIVED project, and the founder confirmed that on 2026-09-21** (`project`'s `portal_gate` binds client + `portal_enabled` and has no archive term, and `archiveProject` leaves `portalEnabled` TRUE, so without this an agency that finished a project and moved on went on publishing its task list for ever). It is a projection decision, so **every portal projection that follows must repeat it** — there is no policy doing this for them. Reversible: unarchiving un-hides, nothing is written. *2026-09-21:* the function also takes an optional `{ projectId }`, which narrows the `where` AND names the project to `authorizePortal` — so a narrowed read is refused outright for a project whose portal switch is off, where the unnarrowed one merely filters its rows. Assignee (member) names are not shown in the portal in v1 (P10). A forbidden-columns grep test and the "no INTERNAL fact to a Contact" fixture suite ship with the feature. View-as-Contact calls the same functions (asserted by import graph).

**Imports (Phase 6 slice 121, 2026-10-15 — founder decision C97; migration `20261026090000_imports`; design `docs/research/2026-10-15-slice-121-imports-design.md`).** A member brings tasks into ONE project from a spreadsheet file (CSV) or a Trello board export, read in the member's browser — the file never reaches the server; the server receives plain rows in batches of at most 100 and re-checks every field (`src/modules/work/import/`). Two new tables, both class A (`tenant_isolation` + `portal_deny`), registered in `MODEL_CLASSES.tenant` and `RLS_CLASSES.A`:
- `ImportJob` — one row per import: project, source (`CSV` | `TRELLO`), the file's NAME (shown on the Import page, never in an audit row), the declared row count (1–2000), status (`RUNNING` | `DONE` | `UNDONE`), four counts (created, updated, kept, unchanged — never more than the declared rows, CHECK), who started it, `last_write_at` (the 7-day undo window runs from it), and the undo/restore stamps — `undone_at` is THE stamp the undo wrote on every task it removed, which is what a "Bring back" (30 days) restores by. The lifecycle CHECKs allow RUNNING → DONE → UNDONE → DONE (Bring back) and RUNNING → UNDONE; one undo per import is the service's rule.
- `ImportJobItem` — one row per task an import WROTE (`CREATED` | `UPDATED`), with `written_at` = the task's `updated_at` exactly as that write left it (written from SQL, `INSERT … SELECT w.updated_at`, never a Date read back). A RE-IMPORT (same project, same source id) overwrites a task only while it is still private, with no contact assignee, and SOME import write's `written_at` equals its `updated_at` — i.e. no person has changed it since; otherwise it is "kept". The undo and the Bring back are the import's own acts, so they move the matching `written_at` to their own stamp and an untouched task stays updatable.
Undo soft-deletes the tasks the import CREATED except any someone has worked on (a live comment, an attached file, a live time entry, a live subtask, a contact assignee, shared with the client) — so nothing cascades. Every imported task is born `INTERNAL`, `type TASK`, `kind TASK`, `source IMPORT`; nobody is notified of an assignment. No new permission code: import = `work_item:create` + `work_item:edit` (+ `work_item:approve` for a gated state, `label:manage` for a new label), undo / Bring back = `work_item:delete`. Audit: `import_job.started` / `.finished` / `.undone` / `.restored`, per task `work_item.created` (with `importJobId`), `work_item.deleted` (`reason: "import_undone"`) and the new `work_item.restored`.

### 6.15 Time — entries, rates, budgets, summary, staff notice *(added 2026-08-16 — decision 11 reverses the v0.1 skip; plan §3.3; lands Phase 2T; entitlement `time`; Phase 4 items marked)*

Posture first (SECURITY.md §9.7, PLAN.md skip-list): a **self-started/stopped timer with manager-visible totals** is ordinary *tidsredovisning* — permitted, contract-necessary (IMY; consent is not a valid basis in employment). It becomes *övervakning* the moment the system captures what the employee did not volunteer. Hence the **never-list** (idle detection, screenshots, app/URL/keystroke capture, presence/"who is working now" broadcast, per-minute heatmaps, leaderboards, geolocation, peer-visible timelines — of hours; C111, 2026-10-18, SECURITY.md §9.7.2) is enforced by *absence of columns*: `TimeEntry` has no IP, no location, no device, no activity fields, and no schema anywhere in this document may add them. Cost rates are salary-grade personal data — encrypted on the card, never fanned onto entry rows. Invoiced entries are räkenskapsinformation (R1, §5). `StaffNotice` + acknowledgment gate the first timer.

Pinned facts (plan §3.3): `TimeEntry` is **class A with no visibility column**; one running timer per member via partial unique index; `RateCard` rows immutable, COST amount encrypted on the card only, entry stores `costRateCardId`; `ProjectTimeSummary` is a **physical class-B table recomputed** per (project, month) in the entry transaction; the founder's "cost per hour" = project BILL rate.

**Amended 2026-08-20 (founder time-tracking session; three-track industry sweep in the session plan).** Six deltas join this section: **(D1)** `Shift` + `ShiftBreak` — a self-reported attendance layer (clock-in/out with breaks), class A, one open shift per member, reconciled against task time in the day view; team surfaces aggregate **closed** rows only — never a live "who is in" (never-list). **(D2)** ad-hoc "instant task" entries — `TimeEntry.clientId/projectId` become **nullable as a pair**; description-only, forced non-billable; categorize-later re-runs rate resolution. **(D3)** `TimeReport` — explicitly published, **immutable** client time reports (class B projectScoped; snapshot frozen at publish; INTERNAL names folded at generation). **(D4)** agreements — the existing `Service` (§6.6; UI label "Agreement"/"Avtal") becomes the rate carrier: `RateCard` scope `SERVICE`, `TimeEntry.serviceId` picked at start/during/after, resolution tier **above** PROJECT_MEMBER (an explicit pick outranks ambient defaults — the Productive/Accelo container semantics). **(D5)** `WorkType` — tenant-editable analytics dimension with `defaultBillable`; never rate-bearing. **(D6)** researched refinements: overlaps **allow + flag** by default (amendment below), one-click continue on recents, copy-last-week copies rows not hours, statutory-break warn flags (never auto-insert), monthly working-time statement export.

```prisma
// ───────────────────────────────────────────────────────────────────
// 6.15 TIME (Phase 2T) — module `time`
// Folder: src/modules/time/{timer,entries,shifts,rates,budgets,rollup,
// summary,reports,work-types,notice,portal,actions}.ts (shifts/reports/
// work-types ADDED 2026-08-20). Import direction: time → work → core.
// ───────────────────────────────────────────────────────────────────

enum TimeEntryMode {
  TIMER      // start/stop
  MANUAL     // start + end typed
  DURATION   // "1h 30m" / "90m" / "1,5"
}

enum TimeEntrySource {
  TIMER
  MANUAL
  IMPORT
  // API, OFFLINE_QUEUE — reserved (v1.5), not in the 2T enum
}

enum RateSource {
  SERVICE    // ADDED 2026-08-20 (D4) — resolved from the explicitly picked agreement's card
  PROJECT_MEMBER
  PROJECT
  MEMBER
  TENANT
  MANUAL     // rate typed on the entry by a rate:manage_bill holder
  NONE       // non-billable / no card resolved
}

/// Why an entry is frozen. Enum lands in 2T; invoicing sets INVOICED /
/// INVOICE_DRAFT in Phase 4; LOCK_DATE (tenant month-close) and APPROVED
/// (Phase 4/5 timesheet approve, if ever built) are reserved values.
enum TimeLockReason {
  INVOICED
  INVOICE_DRAFT
  LOCK_DATE
  APPROVED
  BILLED_EXTERNAL
  WRITTEN_OFF
}

enum TimeReviewReason {
  AUTO_STOPPED        // > time.autoStopHours (12) — needs a human look
  OVERLAP_TRUNCATED   // when the tenant allows overlaps and one was clipped
  STOP_BEFORE_START   // clock skew on the client; server clamped
  SKEW_CLAMPED
}

/// TimeEntry — one row per (member, interval). NULL stoppedAt = RUNNING.
/// Raw seconds stored; rounding is a Phase-4 invoice-line concern
/// (RoundingRule) — 2T reports show raw hours. Midnight-spanning stays
/// ONE row (localDate = the local start date in `timezone`).
/// CLASS A — the portal NEVER reads time_entry; the only portal time
/// surface is ProjectTimeSummary. No visibility column, by rule.
/// Money on the row: `billRate` is a PLAINTEXT SNAPSHOT resolved at WRITE
/// time (never at read) + `billRateCardId`; cost is `costRateCardId`
/// ONLY (never the amount — §4). Reprice = audited command.
/// Locks: lockedReason ⇒ BEFORE UPDATE/DELETE trigger raises unless
/// `current_setting('app.time_lock_bypass', true) = 'on'` — set
/// transaction-locally ONLY by the invoicing service (Phase 4), always
/// with an audit row (time_entry.unlocked / .locked).
/// SQL (hand-written, 2T migration):
///   CREATE UNIQUE INDEX time_entry_one_running ON time_entry
///     (tenant_id, member_id) WHERE stopped_at IS NULL AND deleted_at IS
///     NULL;                                     — one running timer per member
///   CHECK ((stopped_at IS NULL) = (duration_seconds IS NULL));
///   CHECK (stopped_at IS NULL OR stopped_at >= started_at);
///   CHECK (duration_seconds IS NULL OR duration_seconds =
///     EXTRACT(EPOCH FROM (stopped_at - started_at))::int);
///   CHECK (billable OR bill_rate IS NULL);
///   CHECK (work_item_id IS NOT NULL OR description IS NOT NULL) —
///     project-level entries require a note (preference
///     time.allowEntriesWithoutItem gates the UI; the CHECK is the floor);
///   CHECK ((client_id IS NULL) = (project_id IS NULL)) — ADDED
///     2026-08-20 (D2): ad-hoc "instant task" entries carry neither;
///   CHECK (work_item_id IS NULL OR project_id IS NOT NULL) — ADDED
///     2026-08-20 (D2);
///   CHECK (project_id IS NOT NULL OR NOT billable) — ADDED 2026-08-20
///     (D2): ad-hoc is forced non-billable (no rate context without a
///     project); attaching a project later re-runs resolution and
///     unlocks billable — categorize-later is the flow, not a failure;
///   CHECK (service_id IS NULL OR project_id IS NOT NULL) — ADDED
///     2026-08-20 (D4): an agreement implies client work;
///   TRIGGER time_entry_lock_guard BEFORE UPDATE OR DELETE: OLD.locked_
///     reason IS NOT NULL AND coalesce(current_setting('app.time_lock_
///     bypass', true), '') <> 'on' ⇒ RAISE;
///   TRIGGER time_entry_scope_guard BEFORE INSERT OR UPDATE (AMENDED
///     2026-08-20 — NULL-tolerant): validates ONLY when project_id IS
///     NOT NULL — work_item (if set) belongs to project; project
///     belongs to client; service (if set) belongs to the same client
///     AND (service.project_id IS NULL OR = project_id); all same
///     tenant;
///   no EXCLUDE constraint for overlaps — overlap policy is a TENANT
///     TOGGLE (time.allowOverlap — AMENDED 2026-08-20: default TRUE,
///     allow + flag; Toggl and Clockify both allow overlaps and refuse
///     to block, since manual/duration edits make them inevitable —
///     blocking is the documented failure mode. Overlapping rows get a
///     computed warn badge + a Team-view filter; timer-created overlaps
///     stay impossible via the one-running index. The app check under
///     pg_advisory_xact_lock(hashtext(tenant_id || member_id)) enforces
///     blocking only for tenants that switch the toggle off; a
///     constraint cannot be per-tenant. btree_gist EXCLUDE verified/
///     decided in the 1b Neon spike; if used later it is a tenant-level
///     opt-in via a partial predicate, still not global.)
///   Partial index (tenant_id, project_id, member_id) WHERE invoice_line_id
///     IS NULL AND billable AND deleted_at IS NULL — the uninvoiced queue.
/// Timer policy (timer.ts): start another ⇒ auto-stop the running one in
/// the same tx and return both (undo toast); nudge at time.nudgeHours (8,
/// in-app), auto-stop at time.autoStopHours (12) → needsReview — cron
/// */15 AND applied lazily on GET /api/timer/current and list reads (so
/// it is correct before Vercel Pro crons exist). Server-authoritative
/// timestamps. Offline event queue = v1.5 (clientEventId reserved).
/// scope=tenant (clientId/projectId denormalised for scoping + rollups, NOT for portal)  rls=A (principalScoped — no visibility column)  ret=R1 when invoiced / HR class otherwise (§5)  enc=none (cost never on the row)
/// audit: timer.started | timer.stopped | timer.auto_stopped | time_entry.created (manual) | time_entry.edited_by_other | time_entry.deleted | time_entry.locked | time_entry.unlocked | time_entry.repriced | time.exported
model TimeEntry {
  id               String           @id @default(uuid(7))
  tenantId         String
  clientId         String?                        // denormalised from project — scoping + client rollups; NULL = ad-hoc (AMENDED 2026-08-20, D2 — pair-null with projectId)
  projectId        String?                        // → Project (tenantId, id); NULL = ad-hoc "instant task"
  serviceId        String?                        // ADDED 2026-08-20 (D4) → Service (tenantId, id) — the chosen agreement
  workTypeId       String?                        // ADDED 2026-08-20 (D5) → WorkType (tenantId, id) — analytics, never rate-bearing
  workItemId       String?                        // → WorkItem (tenantId, id); NULL = project-level (note required)
  memberId         String                         // → Member (tenantId, id); pseudonymised on erasure (R1)
  description      String?
  startedAt        DateTime         @db.Timestamptz(6)
  stoppedAt        DateTime?        @db.Timestamptz(6)  // NULL = running
  durationSeconds  Int?                           // CHECK-tied to stoppedAt; raw, never rounded
  timezone         String           @db.VarChar(64)     // IANA at write time (Member.timezone → tenant)
  localDate        DateTime         @db.Date       // start date in `timezone`; week grids, rate resolution
  entryMode        TimeEntryMode
  source           TimeEntrySource  @default(TIMER)
  billable         Boolean                        // seeded from Project.defaultBillable
  // Rate snapshot (resolved at WRITE — rates.ts):
  billRate         Decimal?         @db.Decimal(12, 2)  // plaintext snapshot; NULL when non-billable
  currency         String?          @db.Char(3)         // the bill card's, at write — NOT the project's (slice 141)
  rateSource       RateSource       @default(NONE)
  billRateCardId   String?                        // → RateCard (tenantId, id), kind BILL
  costRateCardId   String?                        // → RateCard (tenantId, id), kind COST — id ONLY, never the amount
  // Locks & invoicing bridge (Phase 4 sets these; columns land in 2T):
  lockedReason     TimeLockReason?
  lockedAt         DateTime?        @db.Timestamptz(6)
  invoiceLineId    String?                        // Phase 4 → InvoiceLine (tenantId, id); ⇒ R1
  retainerPeriodId String?                        // Phase 4 → RetainerPeriod
  billedExternallyAt DateTime?      @db.Timestamptz(6)
  writtenOffAt     DateTime?        @db.Timestamptz(6)
  // Review flags:
  needsReview      Boolean          @default(false)
  reviewReason     TimeReviewReason?
  // Offline queue (v1.5; reserved, NULL in 2T):
  clientEventId    String?
  clientStartedAt  DateTime?        @db.Timestamptz(6)
  skewMs           Int?
  createdByMemberId String?                       // who wrote it (≠ memberId when a manager edits: time_entry.edited_by_other)
  deletedAt        DateTime?        @db.Timestamptz(6)  // soft delete; excluded from the running index
  createdAt        DateTime         @default(now()) @db.Timestamptz(6)
  updatedAt        DateTime         @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@unique([tenantId, memberId, clientEventId])   // offline idempotency (NULLs distinct)
  @@index([tenantId, memberId, startedAt(sort: Desc)])  // My Time
  @@index([tenantId, projectId, startedAt])       // project time tab, summary recompute
  @@index([tenantId, workItemId])                 // Σ spent on a card
  @@index([tenantId, serviceId])                  // ADDED 2026-08-20 — per-agreement rollups + consumption strip
  @@index([tenantId, workTypeId])                 // ADDED 2026-08-20 — per-type rollups
  @@index([tenantId, localDate, memberId])        // week grid, team view
  @@index([tenantId, costRateCardId])             // cost aggregation GROUP BY
  @@index([tenantId, billRateCardId])             // reprice scope
  @@index([tenantId, invoiceLineId])              // Phase 4
}

enum RateKind {
  BILL   // what the client pays — the founder's "cost per hour for the project"
  COST   // internal cost (salary-derived) — encrypted, finance-only
}

enum RateScope {
  TENANT
  MEMBER
  PROJECT
  PROJECT_MEMBER
  SERVICE          // ADDED 2026-08-20 (D4) — the agreement's own BILL rate; serviceId only
  // SERVICE_MEMBER reserved (v1.5) — per-member rates within an agreement; ALTER TYPE ADD VALUE later is cheap
}

/// RateCard — IMMUTABLE ROWS: a change = end the old row (set
/// effectiveTo) + insert a new one, so a card id is a stable snapshot
/// that TimeEntry rows can point at forever. amount (BILL) is plaintext;
/// amountCiphertext (COST) is v2-encrypted with AAD
/// `tenantId:rate_card:<id>:amount` (§4) and Prisma `omit`ted globally —
/// decrypted only in rates.ts behind rate:view_cost ✦ + recent MFA, a
/// handful of cards per aggregation, audited once per session
/// (rate_card.cost_revealed). No task-scoped rates (§11).
/// SQL: CHECK ((kind = 'BILL') = (amount IS NOT NULL) AND (kind = 'COST')
///   = (amount_ciphertext IS NOT NULL)); CHECK scope ↔ member_id/
///   project_id/service_id nullness (TENANT: all NULL; MEMBER: member
///   only; PROJECT: project only; PROJECT_MEMBER: member + project;
///   SERVICE: service only — AMENDED 2026-08-20, D4); CHECK (kind <>
///   'COST' OR scope IN ('MEMBER','TENANT')) — COST stays salary-
///   derived, never per agreement; TRIGGER rate_card_immutable BEFORE
///   UPDATE: only effective_to may change, and only from NULL to a date
///   >= effective_from, or to an EARLIER date than it has (slice 158,
///   migration 20261229150000: it was "once", so a wrong amount for days
///   that are over stood for good; a rate loses days and never gains any);
///   no-overlap per (tenant, kind, scope, member,
///   project, service — dimension AMENDED 2026-08-20): EXCLUDE USING
///   gist (… daterange(effective_from, effective_to) WITH &&) IF
///   btree_gist verified on Neon in the 1b spike, ELSE app check under
///   advisory lock (decided fallback written into the 2T migration).
///   Rate-change UI wording is pinned (2026-08-20, industry-converged):
///   "applies from <date>; past entries unchanged; use Reprice to
///   correct history." (Slice 158: the form offers that correction as a
///   tick, to whoever holds `time:reprice` as well; and a new card takes
///   over, unasked, from whichever covers its first day, one with an end
///   too, and lasts until the next one begins; an end that one had is not
///   taken over, and the form and its answer say so. `lockRates`, an advisory
///   lock per tenant, lets one change of its rates happen at a time.)
///   effective_to is EXCLUSIVE; people are asked for and shown the LAST DAY
///   it applies, one day less (slice 158: the day typed was stored, so the
///   hours of the "last day" had no rate). One whose effective_to is its
///   effective_from applies to no day: replaced from its first day, or
///   taken back. A card added for the time BEFORE another of its dimension
///   is inserted with that one's effective_from as its end: with only open
///   cards, a workspace whose first rate began today could never price an
///   hour logged before it.
/// scope=tenant  rls=A (principalScoped)  ret=R2 / R1 when referenced by an invoiced entry / COST 24 mo after close (§5)  enc=amountCiphertext (COST)
/// audit: rate_card.created | rate_card.closed | rate_card.cost_revealed
model RateCard {
  id               String    @id @default(uuid(7))
  tenantId         String
  kind             RateKind
  scope            RateScope
  memberId         String?                        // MEMBER / PROJECT_MEMBER
  projectId        String?                        // PROJECT / PROJECT_MEMBER
  serviceId        String?                        // ADDED 2026-08-20 (D4) — SERVICE scope → Service (tenantId, id)
  amount           Decimal?  @db.Decimal(12, 2)   // BILL only, plaintext
  amountCiphertext String?                        // COST only — v2 ENCRYPTED, AAD-bound, omit()ted
  currency         String    @db.Char(3)
  effectiveFrom    DateTime  @db.Date
  effectiveTo      DateTime? @db.Date             // NULL = open; the ONLY mutable column
  createdByMemberId String?
  createdAt        DateTime  @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, kind, scope, projectId, memberId, effectiveFrom])  // resolution lookup
  @@index([tenantId, serviceId, kind])            // ADDED 2026-08-20 — agreement-rate lookup
  @@index([tenantId, memberId, kind])
}

enum BudgetKind {
  HOURS
  MONEY
}

enum BillingModel {
  T_AND_M
  FIXED_FEE
  RETAINER
  NON_BILLABLE
}

enum BudgetPeriod {
  NONE
  WEEKLY
  MONTHLY
  QUARTERLY
  YEARLY
}

enum BudgetStatus {
  ACTIVE
  ARCHIVED
}

/// ProjectBudget — hours-or-money budget with once-per-threshold alerts.
/// One ACTIVE per project (partial unique). Retainer/hour-bank LEDGER is
/// Phase 4 (RetainerPlan/Period/HourBankTransaction); billingModel =
/// RETAINER here is intent + a cap, not a ledger.
/// SQL: CREATE UNIQUE INDEX project_budget_one_active ON project_budget
///   (tenant_id, project_id) WHERE status = 'ACTIVE';
///   CHECK (period = 'NONE' OR period_anchor IS NOT NULL);
///   CHECK (thresholds <@ ARRAY[1..200]) — percentages, sorted by app.
/// scope=tenant (clientId/projectId denormalised)  rls=A (principalScoped — budget figures never reach the portal directly; ProjectTimeSummary carries budgetSeconds/budgetAmount, and since slice 154 what the budget is for, how many of the hours it counts, whether the billable ones alone, and its first day, when hoursSharingMode allows)  ret=R2  enc=none
/// audit: budget.created | budget.changed | budget.alert_sent
model ProjectBudget {
  id                 String       @id @default(uuid(7))
  tenantId           String
  clientId           String
  projectId          String
  kind               BudgetKind
  billingModel       BillingModel @default(T_AND_M)
  amount             Decimal      @db.Decimal(12, 2)   // hours (as decimal hours) or money
  currency           String?      @db.Char(3)          // MONEY: always set (CHECK), the project's unless another is chosen; hours priced in another are left out and said (slice 141)
  period             BudgetPeriod @default(NONE)
  periodAnchor       DateTime?    @db.Date
  includeNonBillable Boolean      @default(false)
  thresholds         Int[]        @default([80, 100])
  notifyMemberIds    String[]     @default([])
  status             BudgetStatus @default(ACTIVE)
  createdByMemberId  String?
  createdAt          DateTime     @default(now()) @db.Timestamptz(6)
  updatedAt          DateTime     @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, projectId, status])
}

/// BudgetAlert — once per (budget, period, threshold). The unique IS the
/// dedupe: the hourly budget cron INSERTs and a conflict means "already
/// sent". periodKey = "ALL" for period NONE, else ISO period label.
/// scope=tenant  rls=A (principalScoped)  ret=HR-adjacent (deleted with the budget)  enc=none
model BudgetAlert {
  id        String   @id @default(uuid(7))
  tenantId  String
  budgetId  String                                 // → ProjectBudget (tenantId, id)
  periodKey String                                 // "ALL" | "2026-W34" | "2026-08" | …
  threshold Int
  sentAt    DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, budgetId, periodKey, threshold])
}

/// ProjectTimeSummary — THE ONLY PORTAL TIME SURFACE. A PHYSICAL class-B
/// table (a SQL view was rejected: under FORCE RLS a view over class-A
/// time_entry returns 0 rows to a contact — §11). One row per (project,
/// month). NO MEMBER ID COLUMN BY CONSTRUCTION — per-member breakdown can
/// never reach a contact-selectable row.
/// Maintenance: RECOMPUTED (not delta-upserted) for the touched (project,
/// periodMonth) IN THE SAME TRANSACTION as every time_entry write
/// (insert/update/delete/reprice/lock), i.e. `INSERT … SELECT SUM(…)
/// FROM time_entry WHERE tenant_id=$1 AND project_id=$2 AND localDate in
/// month ON CONFLICT (tenant_id, project_id, period_month) DO UPDATE`;
/// nightly self-heal job recomputes every (project, month) touched in
/// the last 35 days; property test `summary == SUM(time_entry)` after
/// random writes. Recompute-not-delta because a delta drifts on every
/// edge (edit that moves an entry across months, delete of a running
/// entry, reprice) and a full month of one project is a few hundred rows.
/// visibility DERIVED: CLIENT_VISIBLE iff Project.hoursSharingMode ≠
/// NONE (trigger on project.hours_sharing_mode fans out like
/// portal_enabled); billableAmount populated only when mode =
/// BILLABLE_AMOUNT; budget columns copied from the ACTIVE budget when the
/// mode allows — and FAIL-CLOSED AT THE DATABASE (review 2026-08-21):
/// the per-row stamp nulls budget_amount unless BILLABLE_AMOUNT and
/// budget_seconds when NONE (and, slice 141, keeps currency the project's
/// unless BILLABLE_AMOUNT); the hours-sharing fan-out re-derives every
/// shared column (same answers as recomputeProjectMonth) the moment the
/// mode changes; a budget insert/archive/amount/currency change restamps
/// the budget columns (project_budget_summary_fanout). Portal
/// reads it under the contact principal via RLS — no system-principal
/// bypass in any portal read path.
/// WHAT THE BUDGET IS FOR (slice 154, 2026-12-28; migration
/// `20261229090000_client_budget_period`): 20 h a MONTH stood beside every
/// hour ever logged, and read as 240 h of 20 h. The row now says what the
/// budget is for (`budget_period`) and how many of ITS month's hours an
/// HOURS budget counts (`budget_counted_seconds`: the billable ones, or all
/// of them when the budget says so, none before its first day) — and the two
/// rules themselves (`budget_billable_only`, `budget_from`), so that the
/// client's page says why the count is less than the hours beside it instead
/// of guessing it from two sums that happen to be equal. The seven
/// budget columns are ONE answer, `project_shared_budget(tenant, project,
/// month)`, which all three writers of the row ask: `recomputeProjectMonth`,
/// the hours-sharing fan-out and the budget fan-out (which also runs when
/// only the period, the first day or the non-billable tick changes).
/// Invoker's rights: a contact gets seven NULLs from it. The stamp takes all
/// of it off a row whose budget is not shared.
/// ALL THREE TAKE THE MONTH'S ROWS FIRST, in a statement of their own. An
/// UPDATE that waited for a row reads the row again and not what it computes
/// from: an hour saved while the budget was being changed was left out of the
/// count, and of two people's hours saved in the same moment one was left out
/// of the month, until its next write. A month with no row yet has none to
/// take, so every write to a budget ends by making or taking the CURRENT
/// month's, the one the client's page reads the budget off (`takeThisMonth`,
/// `src/modules/time/budgets.ts`); the first hour of any OTHER month, saved in
/// that very moment, is counted by the budget as it was until that month's next
/// write or the budget's own, and of a month AHEAD it is that row the client
/// reads until then. `portal.dbtest.ts` holds each of them while the other waits.
/// "The moment the mode changes" covers the rows the fan-out can see:
/// the stamp (`project_time_summary_stamp_visibility`) reads the mode
/// with a plain SELECT — the shape slice 74 (2026-09-28) closed for
/// `portal_enabled` — so a NEW month's row inserted while a change to
/// NONE is in flight keeps CLIENT_VISIBLE until that month's next
/// recompute. Recorded, not fixed (slice 74's design review, option B):
/// `readPortalHours` re-reads the mode and shows nothing for NONE; see
/// `setHoursSharingMode`'s docblock.
/// scope=client  rls=B (projectScoped: client_id, visibility, portal_enabled)  ret=R2  enc=none
model ProjectTimeSummary {
  id                 String     @id @default(uuid(7))
  tenantId           String
  clientId           String
  projectId          String
  periodMonth        DateTime   @db.Date            // first day of month
  billableSeconds    Int        @default(0)
  nonBillableSeconds Int        @default(0)
  billableAmount     Decimal?   @db.Decimal(12, 2)  // only when hoursSharingMode = BILLABLE_AMOUNT
  budgetSeconds      Int?                            // from the ACTIVE HOURS budget, when shared
  budgetAmount       Decimal?   @db.Decimal(12, 2)  // from the ACTIVE MONEY budget, when shared
  budgetCurrency     String?    @db.Char(3)         // ADDED slice 141 — what budgetAmount is in; NULL with it
  budgetPeriod       BudgetPeriod?                   // ADDED slice 154 — what the shared budget is for; NULL when none is shared
  budgetCountedSeconds Int?                          // ADDED slice 154 — of this month's hours, those the shared HOURS budget counts
  budgetBillableOnly   Boolean?                      // ADDED slice 154 — whether it counts billable time alone
  budgetFrom           DateTime?  @db.Date           // ADDED slice 154 — its first day: nothing before it is counted
  currency           String?    @db.Char(3)         // what billableAmount is in: the currency the month's hours were PRICED in; the project's when nothing is priced; NULL with several (slice 141)
  visibility         Visibility @default(INTERNAL)  // derived from Project.hoursSharingMode
  portalEnabled      Boolean    @default(false)     // ADDED 2026-08-20 (doc fix) — trigger-derived like every projectScoped row; the rls=B annotation below always required it
  computedAt         DateTime   @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, projectId, periodMonth])
  @@index([tenantId, clientId, visibility])
}

/// ── Landed 2026-09-27 (Phase 3 slice 71 — the hours & retainer widget;
/// `readPortalHours`, src/modules/time/portal.ts) ──────────────────────
/// The portal reads this table as written: under the contact principal,
/// through the three-term gate, every month row of one project, summed
/// in the service for "to date" and read per month for the table; the
/// budget columns are projected as FIGURES ("Budget 40 h", "Budget
/// 50 000 kr"), never as a meter, because the row carries the amount
/// and not the budget's period or its includeNonBillable rule, and
/// project_budget is class A — the retainer meter waits for the
/// retainer columns sketched below (Phase 4). *(Since slice 154 the row has
/// both: the page says "Budget a month" and "12 h used this month", the
/// months of the budget's CURRENT period added up, which is what the agency's
/// own burn counts (`portal.dbtest.ts` holds the two together). A WEEKLY
/// budget has no such sum, since no month answers for a week, nor has a money
/// one: the amounts stand beside it.)* The project's
/// hoursSharingMode is read off the project row (gated by client + the
/// portal switch) to tell a BILLABLE_AMOUNT month with no billable time
/// (a NULL sum; since slice 141 a zero, and NULL is a month priced in
/// several currencies) from HOURS mode. Published TimeReport rows (D3, below)
/// are read in the same transaction under their four-term gate and
/// drawn beside the widget, lines and all. No new column, no migration.
/// One write joined it after review: createBudget upserts the current
/// month's summary row (recomputeProjectMonth) so a budget set before
/// the first entry has a row to carry it to the portal; the projection
/// lists only months with time, so that zero row is never a table row.
///
/// ── AS BUILT — slice 141 (founder decision C116 (b); migration
/// `20261225180000_hours_in_their_own_currency`): AN AMOUNT IS NEVER SHOWN
/// WITHOUT THE CURRENCY ITS HOURS WERE PRICED IN ───────────────────────
/// An hour keeps its rate's currency (`time_entry.currency`), and that need
/// not be the project's: a project billed in EUR with no rate of its own
/// falls under the workspace's in SEK. Every total used to leave the hour's
/// currency out and print the project's, so 900 kronor stood as 900 euros,
/// on this table's rows too. The rules since:
///  - NOTHING IS CONVERTED, and two currencies are NEVER added together. The
///    rate tiers (`rates.ts`) and the invoices are untouched: an invoice
///    line always took the hours of its own currency.
///  - `src/modules/time/amounts.ts` is the one fold: `amountsOf` gives one
///    amount PER currency, which is what staff see (Time and Money tabs,
///    `/time/team`, the CSV: a row for each further currency, its hours
///    left empty so that they add up once). `oneAmount` is for a
///    place with room for one figure: the amount when there is one currency,
///    a zero in the project's when nothing is priced, NO figure with several.
///  - WHAT A CLIENT READS HAS ROOM FOR ONE. The month's `billable_amount` and
///    `currency` are one answer, `project_billed_amount()`'s, asked by
///    `recomputeProjectMonth`, by the sharing fan-out and by the hours an
///    update freezes. Several currencies: both NULL, the hours stay, and the
///    page says why there is no amount. `readPortalHours`' "to date" adds
///    months only when they are in one currency. A time report with amounts
///    over several is refused (`REPORT_MIXED_CURRENCY`).
///  - A TIME REPORT MADE BEFORE THIS SLICE (`snapshot.version` 1; 2 since) says
///    the project's currency beside whatever its hours added up to. It is
///    frozen, and its hours may have been repriced, moved or deleted since, so
///    nothing can tell a right one from a wrong one: with amounts, none of them
///    is published or brought back (`REPORT_AMOUNTS_OUTDATED`: generate a new
///    one). One that IS published keeps what it says, because a published
///    report never changes: unpublish it and publish a new one. So does an
///    update published before this slice, the hours frozen in it included. No
///    such report or update exists: the dev database held none when this
///    shipped, and production was not live.
///  - The function runs with its CALLER'S rights: a contact, who reads no
///    `time_entry`, gets a zero from it. EXECUTE is for both of the app's
///    roles, because the platform's changes projects too and the fan-out runs
///    as whoever does.
///  - A MONEY BUDGET counts the hours priced in its own currency and says how
///    many billable hours it left out (`otherCurrencySeconds`): in words on the
///    Time tab and on a published update's staff card, as "≥" before the
///    percent on the Money tab and on `/reports`. On a client's row it keeps
///    its own currency (`budget_currency`).
///  - COST AND MARGIN are worked out only when hours and cost rates are all in
///    one currency (`currencyMismatch`).
///  - Changing `Project.billingCurrency` relabels nothing that is priced: only
///    a zero follows it. An update published before this slice has one
///    currency for its whole block and is still read that way.
///  - WHERE NO AMOUNT MAY BE SEEN, NEITHER MAY WHAT IT IS IN: a reader without
///    `rate:view_bill` gets no currency with a report or an update's hours, and
///    the stamp keeps a row that shares hours alone in the project's.
/// StaffNotice — the information the tenant gives its staff before time
/// tracking starts (Art. 13 GDPR; MBL 19 §; NY/CT/DE notice statutes by
/// jurisdictionTags). Versioned & immutable; sv/en draft text ships in
/// the seed so 2T is demoable; purposes are billing / planning /
/// profitability — explicitly NOT performance evaluation. Timers refuse
/// to start until the member has acknowledged the current version.
/// scope=tenant  rls=A (principalScoped)  ret=R2 (versions never deleted)  enc=none
/// audit: staff_notice.published
model StaffNotice {
  id                String   @id @default(uuid(7))
  tenantId          String
  version           Int
  locale            String                          // "sv" | "en" | … one row per locale per version
  title             String
  body              String                          // markdown
  purposes          String[]                        // ["billing","planning","profitability"]
  jurisdictionTags  String[]                        // ["SE","US-NY",…]
  publishedAt       DateTime? @db.Timestamptz(6)
  publishedByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, version, locale])
  @@unique([tenantId, id])
}

/// StaffNoticeAcknowledgment — one per (member, notice version). Evidence
/// of the information duty — pseudonymised, not deleted, on erasure (§5).
/// scope=tenant  rls=A (principalScoped)  ret=R2 (membership + 24 mo)  enc=none
/// audit: staff_notice.acknowledged
model StaffNoticeAcknowledgment {
  id             String   @id @default(uuid(7))
  tenantId       String
  memberId       String
  noticeId       String                              // → StaffNotice (tenantId, id)
  noticeVersion  Int
  locale         String                              // which rendering was shown
  acknowledgedAt DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, memberId, noticeId, noticeVersion])
  @@index([tenantId, memberId])
}

// ─── ADDED 2026-08-20 — D1 attendance layer, D3 published reports, ───
// ─── D5 work types (founder session; industry sweep in session log) ───

/// Shift — self-reported attendance: clock-in/out with breaks. A
/// second, deliberate layer next to TimeEntry (the Clockify/Clockodo/
/// Personio convention): the shift answers "when did I work", entries
/// answer "what on"; the personal day view reconciles shift − breaks −
/// tracked = unallocated (a view no comparator ships without activity
/// monitoring — differentiator). NO live presence: team surfaces
/// aggregate CLOSED rows only for members other than the viewer; no
/// open/active flag is ever selected for another member (never-list,
/// SECURITY §9.7). Timers never REQUIRE a shift; the staff-notice gate
/// covers clockIn exactly as timer start. CCOO (C-55/18) readiness:
/// with the monthly working-time statement export this is the
/// "objective, reliable, accessible" daily record; retention =
/// working-time/HR class (ATL §11 journal: its year + 2 following;
/// Denmark's 5-y 2024 law is the Nordic benchmark — SECURITY §9.7).
/// SQL (hand-written, 2T migration):
///   CREATE UNIQUE INDEX shift_one_open ON shift (tenant_id, member_id)
///     WHERE stopped_at IS NULL AND deleted_at IS NULL; — one open shift
///   CHECK (stopped_at IS NULL OR stopped_at >= started_at);
///   CHECK ((stopped_at IS NULL) = (worked_seconds IS NULL));
///   CHECK (worked_seconds IS NULL OR (worked_seconds >= 0 AND
///     worked_seconds <= EXTRACT(EPOCH FROM (stopped_at -
///     started_at))::int)); — exact equality vs Σ breaks is service-
///     maintained + property-tested (cross-row, not CHECK-able);
///   TRIGGER shift_shrink_guard BEFORE UPDATE OF started_at, stopped_at:
///     RAISE if any shift_break would fall outside the new span.
/// Policy (shifts.ts, under pg_advisory_xact_lock(hashtext(tenant_id ||
/// member_id)) — the same lock timer.ts takes): startBreak requires an
/// open shift and auto-stops a running TimeEntry in the same tx (undo
/// toast — the pinned start-another pattern); startTimer auto-closes an
/// open break (working ⇒ not on break); clockOut closes the open break,
/// recomputes workedSeconds, closes the shift, and auto-stops a running
/// timer (undo offered). Auto-stop at time.shiftAutoStopHours (pref,
/// default 14): deterministic stopped_at = started_at + cap (or the end
/// of a finished break that lies past it — slice 145: the bounds trigger
/// refused such a close, and the settle that runs before every page then
/// failed every page) ⇒ idempotent under lazy + cron double-run; closes
/// the open break at the same bound; needsReview + AUTO_STOPPED. A settle
/// that fails is logged and never thrown at a page. Auto-closed shifts are
/// VISIBLY PROVISIONAL until their member says when they stopped, or that
/// the time is right: on any later day, from the banner on /time.
/// PUT RIGHT BY HAND (slice 145; shift-edits.ts, the rules for the times
/// pure in shift-times.ts and run by the dialog too): a member changes the
/// day, the start, the end and the breaks of their OWN shift, adds a finished one
/// nobody clocked (past the staff notice, as clocking in) and deletes a
/// finished one (soft), however old; another's finished one needs
/// time:edit_any / time:delete_any, and another's OPEN one is answered as
/// if it were not there. An open shift's start and finished breaks can be
/// changed; only clocking out ends it. Times are clock times in the
/// shift's own zone, at most 24 hours apart and never in the future; what was
/// typed gives way to a recorded time of the same minute (its seconds are
/// kept). needsReview goes when the end is said, or the shift is said to be
/// right as it stands — not when a break is put in. A span that moves may not
/// cover another of the member's shifts by a minute or more — the SERVICE's
/// rule, under the same advisory lock: no constraint holds it; correcting
/// somebody else's looks at their finished ones only (SECURITY.md §9.7.2).
/// Each change keeps the times before and after in the audit trail. Statutory-break WARN flag
/// (computed, never stored, NEVER auto-inserted — auto-deduction
/// fabricates records; Clockodo's warn-at-entry is the model): a closed
/// span > 5 h without a recorded break gets a rast badge (ATL). v1
/// break stance, stated in the staff notice: a recorded break = rast
/// (unpaid); paus is working time and simply is not clocked.
/// Member.hoursPerDay is the v1 display expectation only — a dated
/// MemberWorkSchedule is the designated structure when the cumulative
/// overtime account lands (deliberately deferred, §11).
/// Permissions: reuses time:track / time:view_team / time:edit_any /
/// time:delete_any — zero new codes for shifts.
/// scope=tenant  rls=A (principalScoped — never portal-reachable)  ret=working-time/HR class (§5)  enc=none
/// audit: shift.started | shift.stopped | shift.auto_stopped | shift.created | shift.updated | shift.edited_by_other | shift.deleted | shift.break_started | shift.break_stopped
model Shift {
  id                String            @id @default(uuid(7))
  tenantId          String
  memberId          String                          // → Member (tenantId, id)
  startedAt         DateTime          @db.Timestamptz(6)
  stoppedAt         DateTime?         @db.Timestamptz(6)  // NULL = open
  workedSeconds     Int?                            // service-maintained = span − Σ breaks
  timezone          String            @db.VarChar(64)     // IANA at write (Member.timezone → tenant)
  localDate         DateTime          @db.Date       // start date in `timezone`
  note              String?
  needsReview       Boolean           @default(false)
  reviewReason      TimeReviewReason?                // AUTO_STOPPED fits; enum shared with TimeEntry
  createdByMemberId String?                          // ≠ memberId ⇒ shift.edited_by_other
  deletedAt         DateTime?         @db.Timestamptz(6)  // soft delete; excluded from the open index
  createdAt         DateTime          @default(now()) @db.Timestamptz(6)
  updatedAt         DateTime          @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])                          // composite-FK target (ShiftBreak)
  @@index([tenantId, memberId, startedAt(sort: Desc)])
  @@index([tenantId, localDate, memberId])          // day grids, team totals, statement export
}

/// ShiftBreak — a typed break ROW inside a shift (rows, not pause-
/// events: the Clockify/Personio/Factorial convention, and what the
/// rast check and an authority-facing export need). Hard delete;
/// after-the-fact corrections by another member ride
/// shift.edited_by_other metadata. One open break per shift + one open
/// shift per member ⇒ transitively one open break per member.
/// SQL: CREATE UNIQUE INDEX shift_break_one_open ON shift_break
///     (tenant_id, shift_id) WHERE stopped_at IS NULL;
///   CHECK (stopped_at IS NULL OR stopped_at >= started_at);
///   CHECK ((stopped_at IS NULL) = (duration_seconds IS NULL));
///   CHECK (duration_seconds IS NULL OR duration_seconds =
///     EXTRACT(EPOCH FROM (stopped_at - started_at))::int);
///   TRIGGER shift_break_bounds_guard BEFORE INSERT OR UPDATE: parent
///     shift exists; started_at >= shift.started_at; when the shift is
///     closed the break lies fully inside it. (Triggers, not app-only:
///     bounds are absolute invariants with multiple writer paths —
///     self-service, time:edit_any, future import.)
/// scope=tenant  rls=A (principalScoped)  ret=follows Shift  enc=none
model ShiftBreak {
  id                String    @id @default(uuid(7))
  tenantId          String
  shiftId           String                          // → Shift (tenantId, id) ON DELETE CASCADE
  memberId          String                          // denormalised — break totals per member/day without a join
  startedAt         DateTime  @db.Timestamptz(6)
  stoppedAt         DateTime? @db.Timestamptz(6)    // NULL = open
  durationSeconds   Int?                            // CHECK-tied, as on TimeEntry
  note              String?
  createdByMemberId String?
  createdAt         DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt         DateTime  @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, shiftId])
  @@index([tenantId, memberId, startedAt])
}

enum TimeReportStatus {
  DRAFT
  PUBLISHED
  ARCHIVED
}

enum TimeReportGroupBy {
  DAY
  WORK_ITEM
  EPIC
  SERVICE    // by agreement — "maintenance hours this month"
}

/// TimeReport — an EXPLICITLY published, IMMUTABLE client time report
/// ("not all the reports — the ones the user wants"; founder decision
/// 2026-08-20). Industry ships live share links whose data silently
/// changes after edits (Toggl/Clockify) or says "export a PDF yourself"
/// (Harvest); a hosted frozen snapshot is deliberately better and
/// mirrors ProjectUpdate's publish model (§6.16). Coexists with the
/// live monthly ProjectTimeSummary widget (hoursSharingMode): widget =
/// ambient transparency, report = statement of record.
/// SNAPSHOT IS CLIENT-SAFE BY CONSTRUCTION: the generator's SQL never
/// selects/groups member_id (no member key can exist — same rule as
/// ProjectTimeSummary), and lines carry an entity's NAME only when that
/// entity (work item / service) is CLIENT_VISIBLE — INTERNAL ones fold
/// into one generic "Other work" line AT GENERATION TIME. That makes a
/// snapshot safe on the day it is generated, not the day it is published:
/// since Phase 3 slice 72, publish and republish re-check every task and
/// epic line against the task's visibility NOW (named rows and their
/// ancestors locked FOR SHARE; a soft-deleted task counts only while the
/// tasks above it are shared — the generator applies the same rule) and
/// refuse REPORT_NAMES_PRIVATE_TASK; the frozen snapshot is never edited.
/// SERVICE lines are not re-checked (named, with no id) — a recorded
/// residual. Fixture test: an INTERNAL task title / agreement name never
/// appears in any snapshot.
/// Generation runs under the acting member (RLS live): requires
/// time_report:manage + time:view_team (+ rate:view_bill when
/// includeAmounts); internal readers without rate:view_bill get amount
/// keys stripped by the service. Per-project in v1 (cross-project
/// analysis stays in /time/team + CSV).
/// SQL: CHECK (period_end >= period_start);
///   CHECK ((status = 'DRAFT') = (published_at IS NULL));
///   CHECK (visibility = 'INTERNAL' OR status = 'PUBLISHED');
///   portal_gate is FOUR-term: client_id = app.client_id AND visibility
///     = 'CLIENT_VISIBLE' AND portal_enabled AND status = 'PUBLISHED';
///   TRIGGER time_report_immutable BEFORE UPDATE: once published_at is
///     set, only status (PUBLISHED → ARCHIVED), visibility, updated_at
///     may change, else RAISE;
///   TRIGGER time_report_no_delete_published BEFORE DELETE: RAISE when
///     published_at IS NOT NULL (drafts hard-delete; published are
///     archive-only) — unless the TRANSACTION-LOCAL GUC
///     app.time_maintenance = 'on' (2026-08-20 follow-up migration:
///     tenant offboarding / retention deletion / test teardown only —
///     mirrors app.audit_maintenance; never set by a tenant-plane
///     service).
/// Publish = status → PUBLISHED + visibility → CLIENT_VISIBLE in ONE
/// audited tx; unpublish = visibility → INTERNAL (status stays
/// PUBLISHED; republish allowed). Portal capability: portal.hours.view
/// (CONTACT_PRIMARY) — the portal page section lands Phase 3; the gate
/// is proven by contact-principal dbtests in 2T.
/// scope=client  rls=B (projectScoped: client_id, visibility, portal_enabled)  ret=R2 (R1-adjacent once invoice-referenced, Phase 4)  enc=none
/// audit: time_report.created | time_report.updated | time_report.published | time_report.unpublished | time_report.archived | time_report.deleted
model TimeReport {
  id                  String            @id @default(uuid(7))
  tenantId            String
  clientId            String
  projectId           String
  title               String
  periodStart         DateTime          @db.Date
  periodEnd           DateTime          @db.Date
  groupBy             TimeReportGroupBy @default(DAY)
  includeAmounts      Boolean           @default(false)
  includeNonBillable  Boolean           @default(false)
  snapshot            Json                            // lines + totals; NEVER a member key; INTERNAL names folded
  totalSeconds        Int               @default(0)
  billableSeconds     Int               @default(0)
  billableAmount      Decimal?          @db.Decimal(12, 2)  // only when includeAmounts
  currency            String?           @db.Char(3)         // what its hours are priced in; the project's when nothing is, or without amounts; several are refused (slice 141)
  status              TimeReportStatus  @default(DRAFT)
  visibility          Visibility        @default(INTERNAL)  // publish flips to CLIENT_VISIBLE; app-written
  portalEnabled       Boolean           @default(false)     // trigger-derived, never app-written
  generatedAt         DateTime          @default(now()) @db.Timestamptz(6)
  publishedAt         DateTime?         @db.Timestamptz(6)
  publishedByMemberId String?
  createdByMemberId   String?
  createdAt           DateTime          @default(now()) @db.Timestamptz(6)
  updatedAt           DateTime          @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, projectId, periodStart])
  @@index([tenantId, clientId, visibility])
}

/// WorkType — tenant-editable time category ("where does the time
/// go"): a LOOKUP TABLE, not an enum — a fixed enum would bake one
/// tenant's vocabulary into the schema (§12) — and NOT rate-bearing:
/// rate-carrying type lists are a substitute for a missing engagement
/// layer and degenerate (Harvest's documented "Jane Programming"
/// workaround); differentiated pricing per kind of work = a second
/// agreement (D4, §6.6). defaultBillable (nullable) seeds
/// TimeEntry.billable — order: explicit choice → workType.
/// defaultBillable → project.defaultBillable. Seeded per tenant at
/// provisioning, localized by Tenant.defaultLocale: Client development
/// · Internal product development (false) · Consultancy · Meeting ·
/// Learning (false) · Marketing (false) — editable/extendable per
/// tenant. Internal product work itself uses the SELF-CLIENT
/// CONVENTION (a Client row for the tenant itself, portal never
/// enabled) — Project.clientId stays NOT NULL; nullable clientId was
/// considered and rejected (client_id is load-bearing in every RLS
/// gate and scope axis). Archived types stay on history, disappear
/// from pickers. Never portal-reachable in v1.
/// SQL: CREATE UNIQUE INDEX work_type_name_live ON work_type
///   (tenant_id, name) WHERE archived_at IS NULL; — names unique among
///   live rows, reusable after archive.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
/// audit: work_type.created | work_type.updated | work_type.archived
model WorkType {
  id                String    @id @default(uuid(7))
  tenantId          String
  name              String
  sortOrder         Int       @default(0)
  defaultBillable   Boolean?                        // NULL = inherit project.defaultBillable
  archivedAt        DateTime? @db.Timestamptz(6)
  createdByMemberId String?
  createdAt         DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt         DateTime  @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, archivedAt, sortOrder])       // picker: live rows in order
}

// ─── Phase 4 (invoicing bridge) — shapes fixed now, tables land then ───

enum RoundingMode {
  UP
  NEAREST
  DOWN
}

/// RoundingRule [Phase 4] — referenced by Project.roundingRuleId; applied
/// ONLY at invoice-line creation (raw + rounded stored on the line's
/// metadata). Never mutates stored seconds. incrementMinutes ∈ {1, 6, 10,
/// 15, 30, 60} (CHECK).
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
model RoundingRule {
  id                    String       @id @default(uuid(7))
  tenantId              String
  name                  String
  incrementMinutes      Int
  mode                  RoundingMode @default(NEAREST)
  minimumBillableMinutes Int         @default(0)
  createdAt             DateTime     @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, name])
  @@unique([tenantId, id])
}

/// InvoiceLineTimeEntry [Phase 4] — IMMUTABLE history of which entries
/// fed which line (survives release on credit note: the entry's
/// invoiceLineId is cleared under app.time_lock_bypass, this row stays).
/// rawSeconds/roundedSeconds/rate frozen at line creation.
/// scope=tenant (clientId denormalised)  rls=A (principalScoped)  ret=R1  enc=none
model InvoiceLineTimeEntry {
  tenantId       String
  invoiceLineId  String
  timeEntryId    String
  rawSeconds     Int
  roundedSeconds Int
  billRate       Decimal  @db.Decimal(12, 2)
  currency       String   @db.Char(3)
  createdAt      DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, invoiceLineId, timeEntryId])
  @@index([tenantId, timeEntryId])
}

/// Retainer* [Phase 4, SKETCH — build only if a tenant has a retainer
/// client by then]: RetainerPlan(projectId, includedHoursPerPeriod,
/// interval, carryOverPolicy {NONE, CAPPED, UNLIMITED}, carryOverCap,
/// overagePolicy {BILL_AT_RATE, ALERT_ONLY, BLOCK}, deficitPolicy);
/// RetainerPeriod(planId, periodStart/End, state {SCHEDULED, OPEN, CLOSED,
/// SETTLED}, EXCLUDE on daterange); HourBankTransaction(periodId, kind
/// {CREDIT, DEBIT, CARRY_IN, CARRY_OUT, EXPIRE, ADJUST}, seconds, note) —
/// append-only; consumption derived from entries via retainerPeriodId.
/// Portal retainer widget reads a summary column set on ProjectTimeSummary
/// (retainerIncludedSeconds/UsedSeconds), added then.
```

**Rate resolution (`rates.ts`) — at WRITE, never at read.** *(Amended 2026-08-20: SERVICE tier + `serviceId` joins the re-resolution list.)* Runs on entry create and on any change of `memberId`, `projectId`, `serviceId`, `billable`, `localDate` *(true of an edit since slice 158: until then `updateEntry` looked it up at every one, so a note put right gave an old hour the rate of today's cards; each half when what it depends on changes, the cost being the member's and the day's alone; an hour that has none is looked up at any edit, unless it is billed or marked; and its day is the one it was worked on for as long as its start is the same, whatever zone the member is in now)*: candidates = cards with `effectiveFrom ≤ localDate < coalesce(effectiveTo, 'infinity')`; **BILL** = first non-empty tier in `SERVICE(serviceId)` *(only when the entry carries an agreement — an explicit pick outranks ambient defaults; Productive/Accelo container semantics)* `→ PROJECT_MEMBER(projectId, memberId) → PROJECT(projectId) → MEMBER(memberId) → TENANT`; **COST** = `MEMBER → TENANT` (never per agreement). Store `billRate` (plaintext snapshot), `currency`, `rateSource`, `billRateCardId`, `costRateCardId` (id only). `billable = false ⇒ billRate NULL, rateSource NONE`. A later card change never touches existing entries (snapshot stability test). Bill amounts in SQL: `SUM(duration_seconds)/3600 × bill_rate`; **cost aggregation** = `SUM(duration_seconds) GROUP BY cost_rate_card_id` → decrypt the handful of cards in app behind `rate:view_cost` ✦ + `requireRecentMfa()` → multiply; cost columns never in CSV by default, never in `AuditEvent.metadata`, never portal-reachable.

**Reprice** = audited command `(rateCardId, FROM_DATE | ALL_UNBILLED)` in one tx: re-resolves and updates only entries that (a) currently point at that card *or are of its dimension and days (slice 158)*, (b) are unlocked, (c) fall in scope; recomputes every touched `ProjectTimeSummary` (project, month); `time_entry.repriced` with counts. *(2026-08-20)* Locked entries are **skipped and counted** in the audit metadata — the contract exists before Phase 4's locks do (and nothing sets one: C75 (a)). ***(Slice 158, 2026-12-29.)*** One function does it, `giveToLogged` (`rates.ts`), for the command and for the tick on the form of a new card. An entry is written only when its rate becomes, or stops being, THIS card: a new rate for everyone moves no hour from one rate of its project's to another. Only the card's own half is written: a corrected cost changes no price, and a price no cost. Never the PRICE of one on an invoice line (a draft's too), billed elsewhere or written off, nor a rate set by hand (`MANUAL`); the COST of such an hour is put right, for no invoice shows it. (c) is `scopeWhere`: a rate for everyone changes only the hours of clients and projects the member reaches, and those of none. Each page of hours is read, locked by id (`FOR UPDATE`, the order of every other writer of several) and read again before it is written. It reads page by page, without the old limit of 5 000, and counts what it changed, no longer what it looked at; the answer also says how many it left because they are on an invoice or a draft (`onInvoice`).

**Who sees money.** Employee: own hours. Manager: hours + bill rates + budgets (`time:view_team`, `rate:view_bill`, `budget:view`). Administrator: bill rates, theirs to change (`rate:view_bill` since slice 159, C121 (b); `rate:manage_bill`). CEO/finance: cost + margin (`rate:view_cost` ✦, `rate:manage_cost` ✦; preference `finance.costRates.enabled`). UI labels: "Rate / Value" vs "Internal cost / Margin".

### 6.16 Progress updates — ProjectUpdate, internal snapshot, Client Timeline *(added 2026-08-16 — plan §3.5; lands Phase 3 as the portal centrepiece; rides on entitlement `work`; schedules/templates Phase 5)*

The pattern (Asana/Linear): an **immutable status post** with a **human-chosen** health signal and **machine-filled** metrics, on a cadence enforced by reminders; the client sees one page — "how is it going, what's next, what do you need from me, what did I get" — never a board.

```prisma
// ───────────────────────────────────────────────────────────────────
// 6.16 PROGRESS UPDATES (Phase 3; schedules Phase 5) — module `work`
// (project_update:* permissions live under `work`)
// ───────────────────────────────────────────────────────────────────

/// Human-chosen. NEVER computed from data (a computed health is either
/// wrong or ignored; the machine numbers sit next to it instead).
enum ProjectHealth {
  ON_TRACK
  AT_RISK
  OFF_TRACK
  ON_HOLD
  COMPLETE
}

enum ProjectUpdateStatus {
  DRAFT
  PUBLISHED
  ARCHIVED   // archive-only; never deleted once published
}

/// ProjectUpdate — one status post. seq from counters.next("project_
/// update:<projectId>"). body Json = { sections: [{ key SUMMARY | DONE |
/// NEXT | BLOCKERS | DECISIONS_NEEDED | CUSTOM, title?, body Tiptap }] }.
/// portalSnapshot Json = PORTAL-SAFE metrics frozen at publish: { tasks:
/// {done, total, doneInPeriod}, milestones: {done, total, hitInPeriod[]},
/// versions: {shippedInPeriod[]}, requests: {open, closedInPeriod},
/// hours: {inPeriod, toDate, budget}? — ONLY when Project.
/// hoursSharingMode ≠ NONE, and amounts only for BILLABLE_AMOUNT,
/// computedAt }. Anything per-member or cost-related lives on
/// ProjectUpdateInternalSnapshot (class A) so it never sits on a row a
/// contact can select. A forbidden-keys test walks portalSnapshot.
/// Immutability: TRIGGER project_update_immutable BEFORE UPDATE: when
/// OLD.published_at IS NOT NULL only status (PUBLISHED→ARCHIVED),
/// visibility, editNote, pdfDocumentId may change (15-min grace window
/// after publish is APP-level: the service re-issues as a new seq if
/// content must change after that — "edited" is a new post with
/// editNote). Internal remarks = INTERNAL Comments on the update.
/// sharedAt (slice 152, 20261228121000) is when it was last made
/// CLIENT_VISIBLE, by publishing it for the client or later; NULL while it
/// is INTERNAL, and on every row from before it. The trigger
/// `project_update_shown_to_client_stamp` keeps it. That one fires after
/// `project_update_immutable`, which compares this column like any other:
/// nobody writes it by hand on a published row. To a client an update is
/// new from this moment, or from its publishing where there is none
/// (`cameAt`, `src/modules/work/portal.ts`).
/// portal_gate: only PUBLISHED rows are visible to contacts — the policy
/// adds `status = 'PUBLISHED'` to the three-term gate.
/// scope=client  rls=B (projectScoped; + status = PUBLISHED)  ret=R2  enc=none
/// audit: project_update.published | project_update.archived | project_update.visibility_changed
model ProjectUpdate {
  id                  String              @id @default(uuid(7))
  tenantId            String
  clientId            String
  projectId           String
  seq                 Int                                 // counters.next("project_update:<projectId>")
  health              ProjectHealth                       // human-chosen
  title               String?
  periodStart         DateTime?           @db.Date
  periodEnd           DateTime?           @db.Date
  body                Json                                // sections
  bodyText            String?                             // extracted (search feed, email digest)
  portalSnapshot      Json?                               // portal-safe metrics, frozen at publish
  changesSinceLast    Json?                               // pull-in panel source (ids), staff-only rendering
  status              ProjectUpdateStatus @default(DRAFT)
  visibility          Visibility          @default(INTERNAL)  // publish flow asks; portal-enabled projects default CLIENT_VISIBLE in the composer
  sharedAt            DateTime?           @db.Timestamptz(6)  // slice 152: when it was last shown to the client (trigger)
  authorMemberId      String
  publishedAt         DateTime?           @db.Timestamptz(6)
  publishedByMemberId String?
  editNote            String?
  pdfDocumentId       String?                             // → Document rendering, generated post-publish — NOT kind REPORT since slice 115 (a client report file now; §6.8's enum note): a new kind when built
  createdAt           DateTime            @default(now()) @db.Timestamptz(6)
  updatedAt           DateTime            @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, projectId, seq])
  @@unique([tenantId, id])
  @@index([tenantId, projectId, status, publishedAt(sort: Desc)])
  @@index([tenantId, clientId, visibility, publishedAt(sort: Desc)])  // portal + timeline
}

/// ProjectUpdateInternalSnapshot — 1:1 with ProjectUpdate, CLASS A: the
/// per-member hours, cost, margin and budget-burn figures the composer
/// shows staff. Frozen at publish alongside portalSnapshot. Cost figures
/// present only when the publisher held rate:view_cost at publish time
/// (else NULL — never back-filled).
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none (cost figures are aggregates; the card amounts stay encrypted at their source)
model ProjectUpdateInternalSnapshot {
  updateId   String   @id                                 // → ProjectUpdate (tenantId, id)
  tenantId   String
  byMember   Json?                                        // [{memberId, seconds, billableSeconds}]
  cost       Json?                                        // {toDate, inPeriod, margin} — NULL unless rate:view_cost
  budget     Json?                                        // {kind, amount, usedPct, projected}
  computedAt DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, updateId])
}

/// ProjectUpdateSchedule [Phase 5] — cadence enforcement: nextDueAt,
/// ownerMemberId, autoDraft (pre-fill from changesSinceLast), reminders
/// at +1/+2 working days, "update missing" badge. One per project.
/// ProjectUpdateTemplate [Phase 5] — sections + metricsIncluded defaults
/// per tenant. Shapes:
///   ProjectUpdateSchedule(id, tenantId, projectId @unique, cadence
///     UpdateCadence, weekday Int?, hour Int, timezone, ownerMemberId,
///     autoDraft Boolean, nextDueAt, lastPublishedAt) — class A
///   ProjectUpdateTemplate(id, tenantId, name, sections Json,
///     metricsIncluded Json, isDefault) — class A
```

**Landed 2026-09-25 (Phase 3 slice 67 — migration `20260925200000_project_update`, `src/modules/work/updates.ts`, `update-metrics.ts`, `update-snapshot.ts`, `update-body.ts`).** The block above is built as written, with these readings where it left room:

- **`seq` is allocated at PUBLISH**, not at draft: `seq Int?`, `CHECK ((status = 'DRAFT') = (seq IS NULL))`, and the `(tenantId, projectId, seq)` unique treats NULLs as distinct. The counter never runs backwards — a retracted post's number is spent.
- **A draft is INTERNAL by CHECK** (`project_update_visible_only_published`: `visibility = 'INTERNAL' OR status = 'PUBLISHED'`), so the audience is chosen in the publish dialog, never stored as intent on a row nobody has published; **archiving sets INTERNAL** for the same reason. The portal gate is the four-term form (`+ status = 'PUBLISHED'`, `time_report`'s shape).
- **The fifteen-minute grace window is a RETRACTION, enforced twice.** The trigger's one exception to immutability: a PUBLISHED row may go back to DRAFT within fifteen minutes of `published_at`, provided it gives up `seq`, `published_at`, `published_by_member_id`, both snapshots and its audience (`visibility = 'INTERNAL'`); the service (`retractUpdate`, `project_update:publish`) applies the same clock and deletes the class-A twin. After the window the only text that changes is `editNote` — the annotation under an immutable post (`annotateUpdate`, audited `project_update.annotated`, client-readable when the post is). The "re-issue as a new seq" reading is therefore simply "publish a new post".
- **`body.metrics.include`** — the composer's "metrics card with include toggles" — rides in `body` (`{ sections, metrics: { include: { tasks, milestones, versions, requests, hours } } }`) rather than a column; a group left out is absent from `portalSnapshot`, never present-and-empty. The snapshot's allow-list is `PORTAL_SNAPSHOT_KEYS` (`update-snapshot.ts`), pinned by `update-metrics.test.ts`, and `updates.dbtest.ts` walks a real one for the fixture's sentinels (an INTERNAL task's title, an INTERNAL milestone's name, the member's display name and id).
- **The internal snapshot is read in parts — and so is the portal snapshot's hours block, on BOTH planes** (the slice's security review). `getUpdate` hands back `byMember` only with `time:view_team`, `budget` only with `budget:view` (amount only with `rate:view_bill`), `cost` only with `rate:view_cost` ✦ and a recent factor — the codes that gate each figure's live source (AUTHZ.md §3.1 amended); and `redactHoursFor` (`update-snapshot.ts`) applies the same three codes to the frozen `hours` block a member reads off `getUpdate` and previews in `readComposerContext`, so a frozen post never widens what the Time tab, the budget card or the Money page would show them live. On the portal, `listPortalUpdates` asks `portal.hours.view` — `CONTACT_PRIMARY` only, riding on `time` (AUTHZ.md §8) — without throwing and projects the post WITHOUT the block when it is refused: a collaborator reads the words and the task counts, never the hours or the money. The row itself stays complete: it is what the agency shared with the client company. At publish, cost is computed only when the publisher can reveal it (`revealCostRates`, the audited ✦ act, outside the publishing transaction — `projectMoney`'s shape); a stale factor freezes no cost and never turns a publish into a step-up.
- **Publish is a compare-and-set on the draft — in the WRITE.** The first transaction reads the draft (`updatedAt` included) and decides what this publisher may freeze; the third freezes with an `updateMany` bound to `status = 'DRAFT' AND updatedAt = <as read>`, and a zero-row write is `UPDATE_CHANGED` — a draft another member saved in between is never published with a window, toggles or a body the publisher did not see. (The slice's code review asked for the check; the review of the fix noticed a check a dozen round trips before an unconditional write is not one, so the condition moved into the write.)
- **The reader's figure codes are resolved on all four gates** (`accessibleCodes`, one call), not the permission alone: the Time tab, the budget card and the Money page go through `requireAccess`, so a tenant that switched `time` off finds the frozen figures gone from a post as well — on both planes, since the portal's `portal.hours.view` verdict already includes the module.
- **Drafting is audited once** (`project_update.drafted`; discarding, `project_update.draft_discarded`); a draft's EDITS are routine — AGENTS.md's carve-out, extended.
- **"In period" is one rule in one place** (`metricsWindowFor`): the author's dates as whole local days in the tenant's zone, end day inclusive; else from the previous published post (the day after its period, or its publishing instant) to now; else from the project's creation. The composer's metrics card, its pull-in panel and the freeze at publish all use it.
- **Requests count `open` (TRIAGE) and `acceptedInPeriod` (`acceptedAt`, C31)** — not "closed", because a decline carries no timestamp of its own and the snapshot states only what a column records.
- **Task counts are the client's list's counts**: CLIENT_VISIBLE, live, not a request, not cancelled — a number that disagreed with the list under it would be a number the client could not trust.
- **`pdfDocumentId` is reserved and unwritten** (the post-publish PDF is a later slice); **no search feed yet** (`bodyText` is extracted; the `search_index` trigger and the palette's entity type land with a search slice); **no notification kind yet** (a client digest is Phase 5; nothing is emitted on publish).
- **Deleting a published row needs the transaction-local `app.work_maintenance` GUC** (`app.time_maintenance`'s shape) — set by test teardown and the e2e harness's `removeTenant`, never by a tenant-plane service.

**Landed 2026-10-08 (Phase 5 slice 102 — `ProjectUpdateSchedule` as the project's own columns plus a dedupe table; migration `20261008120000_project_update_schedule`, `src/modules/work/update-schedule.ts`, `update-reminders.ts`, `src/jobs/update-reminders.ts`; founder decision C70).** The draft's one-row-per-project table was NOT built: the cadence already lived on `project` (`update_cadence`), and splitting one setting across two tables buys nothing. Instead:

- **`project.update_weekday`** (smallint, 1 = Monday … 5 = Friday, default 5, CHECK) — the day an update is due (C70 (b)); **`project.update_schedule_since`** (timestamptz, NULL exactly when the cadence is NONE — CHECK) — when the schedule last (re)started. **Only the trigger `project_update_schedule_stamp` writes it** (a direct write is put back): on INSERT with a cadence, on a change of cadence or day, on the move INTO `ACTIVE`, and on the portal switching on — and it is `project`'s first BEFORE trigger, which assigns only that column (the portal switch's premise — no BEFORE trigger writes `portal_enabled` — is pinned by meaning in `src/db/isolation.dbtest.ts`). The draft's `ownerMemberId` is the project's existing `leadMemberId` (C70 (a)); `hour` and `timezone` are the workspace's (`ui.timezone`, reminders between 09:00 and 17:00); `nextDueAt` and `lastPublishedAt` are DERIVED at read time, never stored, so nothing can drift; `autoDraft` became the composer's pre-fill (below).
- **The due rule** (pure, `update-schedule.ts`): a schedule only while the project is ACTIVE and unarchived; the counting post is the newest PUBLISHED one — while the client portal is on, the newest CLIENT_VISIBLE one (C70 (g)); the next due day is the first chosen weekday (MONTHLY: the first chosen weekday of a month, C70 (c)) on or after max(last post's day + 4 / 11 / 20 days, the schedule's day + 1), all in the workspace's zone. Anchored to the last post so a late update never counts twice.
- **`ProjectUpdateReminderSent`** (class A — `tenant_isolation` + `portal_deny`; PK `(tenant_id, project_id, due_on, step)`, step 0–2 CHECK; composite FK to the project ON DELETE CASCADE; SELECT, INSERT, DELETE only): one row per reminder sent, inserted ON CONFLICT DO NOTHING in the transaction that writes the inbox rows (`project_update.due`) and the audit row (`project_update.reminder_sent`). `due_on` is the ROUND's day: a missed update is reminded on its due day and the next two working days, then again from each later scheduled day (C70 (e)). Swept 60 days after its day.
- **Receivers** (C70 (a), (f); C117): the lead if ACTIVE, holding `project:view`, `project_update:view` and `project_update:publish`, and in scope; otherwise the project's assigned members who pass the same checks; otherwise the client's, and at the last the owners (§6.18, item 15). Whoever makes a project leads it until somebody changes that, so on most projects it is its maker who is reminded, alone. Asked in the sending transaction. While the workspace's work module is closed, nobody is reminded. Only SENDING workspaces (`DIGEST_SENDING_TENANT_STATUSES` — not suspended, offboarding or closed) are reminded: in discovery, and again in the tenant's own transaction. `params` = `{ projectKey, step, late }` — `late` once the round's day is past the due day or the step is past 0, which picks the mail's wording.
- **Every new update opens with "What got done" pre-filled** (C70 (d), `newUpdateBody` in `update-body.ts`) — the client-visible finished tasks (by title, never their number; the newest 20) and reached milestones in sections the client's portal draws (C47's switches), and every shipped version since the last post; nothing is stored until the person saves. The publish dialog warns, when the audience is the client, if a whole line of the post (its title included) is the name of a PRIVATE task or milestone of the project as it stands now (`privateWorkNamed`, asked of the server as the dialog opens; advisory). `ProjectUpdateTemplate` (per-tenant default sections) is NOT built — **built by slice 105, the next note.**

**Landed 2026-10-08 (Phase 5 slice 105 — `ProjectUpdateTemplate`, the workspace's progress-update LAYOUTS; migration `20261008200000_update_layouts_quiet_hours`, `src/modules/work/update-layout.ts` (pure), `update-templates.ts`; founder decision C73 (c), (d), (g)).** Built as the draft above has it, with these readings:

- **`project_update_template`** (class A — `tenant_isolation` + `portal_deny`): `name` (trimmed, 1–80, CHECK; UNIQUE per tenant on `lower(name)` — an expression index, `label_tenant_wide_name_key`'s precedent), `sections` jsonb (the ordered headings, `[{ "key": "SUMMARY" } | { "key": "CUSTOM", "title": "…" }]`; CHECK: an array of 1–8, written with `CASE` because Postgres does not promise to short-circuit `jsonb_typeof … AND jsonb_array_length`), `metrics_included` jsonb (CHECK: an object — the five `UPDATE_METRIC_GROUPS` as booleans), `is_default` (at most one per tenant — partial UNIQUE). The rules the CHECKs cannot say live in `parseLayoutSections` / `parseLayoutMetrics`, applied on write AND read (a stored value this build would not write reads as Fortleva standard): each fixed key at most once, **DONE always** (C73 (g): "What got done" fills it), at most three CUSTOM headings with titles distinct whatever their case and free of tabs and line breaks (an update's own CUSTOM rule), eight in all. **No layout is Fortleva standard**: the five headings in the composer's old order, every number — a workspace that never opens the page sees no change.
- **`project.update_template_id`** — the project's pick; NULL = the workspace's default, else standard. Composite FK `(tenant_id, update_template_id)` → the layout **ON DELETE RESTRICT** (`default_service_id`'s precedent: Prisma cannot say `SET NULL (column)` on a composite key whose tenant column is required), so `deleteUpdateTemplate` locks the layout row, points ALL its projects (archived ones too — the key sees them) back at the default, then deletes; a project picking it meanwhile waits on the lock and is refused (`LAYOUT_BUSY`, mapped from the key's name). An FK check bypasses RLS, so the key alone refuses another tenant's layout. INTERNAL-ONLY: `PROJECT_FIELDS` / `PROJECT_INTERNAL_FIELDS`, pinned in `PORTAL_NEVER_SELECTED`; changed through `updateProject` (`project:edit`, audited `project.updated` with the field's name). The project page reads the layouts' names under `project:view` (`getProjectByKey`'s `updateLayouts`), so whoever may pick one can see them (the design review's M2: the Settings list is `settings:view`, which an Employee does not hold).
- **Edited under `settings:edit`** (owners and admins by default — no new permission code, no seed owed), listed under `settings:view`; a workspace act with no scope, as work types are. Audited `project_update_template.created` / `.updated` (field names) / `.deleted` (`projectsReset`, `wasDefault`) / `.default_changed` (`from`, `to`; null = standard). The default swap locks every layout row of the tenant first; the name pre-check is the common case and the UNIQUE the race's belt (`LAYOUT_NAME_TAKEN`).
- **A layout is COPIED, never linked.** The composer lays a draft out under its project's layout (`resolveUpdateLayout`, read in `readComposerContext`'s gated transaction): the layout's headings in its order, then any heading the draft holds that the layout does not, in the draft's order (`layoutFrame`) — so a draft never loses text when its layout changes, and editing or deleting a layout changes no draft and no post. Empty headings are still never stored. A new update's numbers start as the layout ticks them (`newUpdateBody`'s third argument). `normalizeUpdateBody` now refuses two CUSTOM sections with the same title whatever their case (the composer matches headings by title).

**Client Timeline (Phase 3) — derived, not stored.** `UNION ALL` over: PUBLISHED + CLIENT_VISIBLE `ProjectUpdate` (health chip, title, seq); `Milestone` completions and due dates (CLIENT_VISIBLE rows); `ProjectVersion` ships and approval decisions (SHIPPED rows; *since slice 152 a version put to the client before its launch as well, `version_asked`, dated by the ask*); CLIENT_VISIBLE `Document(kind IN (DELIVERABLE, REPORT))` new versions and approval decisions. Read under the contact principal (every branch is a class-B table, so RLS applies per branch). **Never** `AuditEvent`, never `WorkItemActivity` beyond the portal-safe list, never comments. Materialise into a table only if measured slow (unlikely at agency scale: a few hundred rows per project).

*Landed 2026-09-26 (Phase 3 slice 68 — `listPortalTimeline`, `src/modules/work/portal.ts`; the header's `readPortalProjectSummary`, `src/projects/portal.ts`).* Three branches as written — updates, milestone completions and dues, version ships — as four sequential Prisma reads merged in the service rather than a SQL `UNION ALL`, so each `select` is an allow-list the structural tripwire can read; newest first, a future due date above everything past, cut at 100 after the merge. The two branches over `FileVersion` and over approval decisions are NOT here yet and the reason is this section's own: `FileVersion` is class A (§1.4 — "the portal never queries the file layer"), so a version event needs the files slice's brokered read; and no approval decision has a writer until the sign-off slice. Cancelled milestones are excluded from the rail and from the header's count (the snapshot's rule above); a milestone's status is not projected at all — the header names the one phase in progress.

*Landed 2026-09-27 (Phase 3 slice 69 — the portal files-and-services slice).* The fourth branch, **`document_version`**: one entry per version of a CLIENT_VISIBLE `Document(kind DELIVERABLE | REPORT)` on the project, dated by the version's `createdAt`. It is the one branch read in two steps, and the split is this section's own rule made concrete: the DOCUMENT rows are the fifth sequential read inside `listPortalTimeline`'s contact-principal transaction, so `portal_gate` decides them; their VERSIONS are read after that transaction has closed by `readPortalFileVersions` (`src/documents/portal-writes.ts`), the file layer's broker, as `system` — bounded by exactly those ids and by the gate's terms restated on the joined document row, and selecting a number, a date, a size and a type and never the uploader. Only COMMITTED objects count. The approval-decision branch is still the sign-off slice's. `Document.kind` is now writable by a member (`commitUpload`'s `kind`, GENERAL or DELIVERABLE — REPORT and EXPORT stay generated kinds), which is what makes both this branch and §6.8's "Files & deliverables" grouping reachable from a screen; the portal projections exempt `kind` on `Document` and `Service` (and `description` on `Service`) from the never-selected list, by model, pinned in `src/authz/portal-projections.test.ts`.

**Landed 2026-10-18 (slice 135 — SCHEDULED progress updates; migration `20261103090000_project_update_schedule`, `src/modules/work/updates.ts` (`scheduleUpdate`, `unscheduleUpdate`, the shared `preparePublish` / `freezePublish`), `scheduled-updates.ts`, `src/jobs/scheduled-updates.ts`; founder decision C112; design `docs/research/2026-10-18-slice-135-scheduled-updates-design.md`).**

- **Three columns on `project_update`**, all or none (`project_update_schedule_whole`), on a DRAFT only (`project_update_schedule_draft_only`): `scheduled_for` (timestamptz — a whole hour in the scheduler's zone, `localHourInstant`), `scheduled_by_member_id` (text, attribution, no FK — it becomes `published_by_member_id`), `scheduled_visibility` (the dialog's audience; `visibility` stays INTERNAL on a draft, `project_update_visible_only_published`). A partial index on `scheduled_for WHERE scheduled_for IS NOT NULL` (migration only — Prisma has no predicate syntax) serves the job's cross-tenant discovery. No new table, grant, RLS class or policy: a scheduled post is a DRAFT, which `portal_gate` already hides.
- **Locked while scheduled** (C112 (a)): the trigger `project_update_schedule_lock` refuses any change to health, title, period, body or body text while `OLD.scheduled_for` is set and the row stays a draft (`UPDATE_SCHEDULED`) — the belt under the services' own refusals (edit, discard, Publish now), closing the edit-read-before-the-schedule race. No delete guard (it would refuse the project's cascade); discard refuses in the service and deletes only `WHERE scheduled_for IS NULL`.
- **Publishing clears the schedule in the same statement** (the member's Publish publishes only an unscheduled draft; the job's write is bound to the `scheduled_for` it read), so no member id lingers on a portal-readable row. The job's publish audits `project_update.published` as SYSTEM with `scheduled: true`; `published_by_member_id` names the scheduler. Cost is never frozen by the job (`rate:view_cost` ✦).
- **A refusal clears the schedule** — the scheduler not ACTIVE, without `project_update:publish` on all four gates or the project out of scope; the project archived; the post empty; a post for the CLIENT naming, as a whole line, work that is private now (`private_named` — the publish dialog's `privateWorkNamed` check asked again, `privateNamesIn`); more than 24 h late (`UPDATE_SCHEDULE_LATE_MS`) — audited `project_update.schedule_failed` (SYSTEM; the reason, the hour, `scheduledBy`) and told to the scheduler while active (`project_update.schedule_failed`, inbox only, reason REQUESTER) and, when they can no longer send it themselves — they have left, or may not publish there any more — to the nearest people who can (§6.18, item 15; C117). An error leaves it for the next run; a workspace whose work module is closed is skipped, its posts waiting.
- **Versions**: the composer's save returns the row's `updatedAt` from the write, and Publish and Schedule bind to it (`expectedUpdatedAt`), so a save by somebody else in between is UPDATE_CHANGED rather than published or scheduled unseen. Unschedule that clears nothing re-reads: a post the job published a moment ago is UPDATE_NOT_DRAFT, never "Unscheduled".
- **The schedule's reminders and badge go quiet** while a post that would count once out (C70 (g)'s rule: with the portal on, a CLIENT_VISIBLE one) is scheduled to go out before the NEXT round's day — counted from the current round's own day, its reminder slot (`nextRoundDayOf`: +7 days weekly, +14 fortnightly, the chosen weekday of the next month monthly; never from the first missed due day, which stays put while nothing is posted); one scheduled for a later round silences nothing — `update-reminders.ts`. Quieted means no reminder, no due or late badge, and before the due day no "next update due" line. A post for the CLIENT that names private work cannot be scheduled at all (`UPDATE_NAMES_PRIVATE`; the dialog holds Schedule) — it would only be refused at go-out.

### 6.17 Vault & assets — TenantKey, credentials, share links, asset registry, expirations *(added 2026-08-16 — decision 12 (vault is a product module; the continuity box stays pointer-only), decision 13 (MFA to reveal); plan §3.4; `TenantKey` lands Phase 1b, the rest Phase 3V; entitlement `vault`)*

The pattern (Hudu/IT Glue): credentials live **next to** the client/project/asset, typed, masked by default; reveal is an explicit audited act with step-up; expiring/view-once share links; an asset registry with a unified expirations feed. **Server-side envelope encryption, not E2EE** (P8): E2EE was tried by Infisical/IT Glue and dropped or became a support burden; it breaks search-by-name, share links, server-side TOTP, portal submission and export, and strands a 3-person agency that loses a passphrase. The operator can technically decrypt — stated in the DPA/ROPA (SECURITY.md §6). Mitigations are procedural and **tested before any UI ships**.

Pinned facts (plan §3.4): `TenantKey` per tenant; v2 ciphertext with AAD `tenantId:model:rowId:field`; `CredentialItem` (class B metadata) + `CredentialSecret` (class A ciphertext); `credential:reveal` seeded CMA ✦ (decision 13); share-link token `<tenantId>.<random>`, resolved via `withTenant(tenantId, {type:'system'})` — never `withPlatform` from a portal/tenant route — email-OTP or authenticated contact, `maxViews` 1, TTL ≤ 7 d.

**Built — Phase 3V slice 1, 2026-10-01** (migration `20261001120000_vault_core`; `src/modules/vault`). What the code says where it differs from the block below:
- **`CredentialItem`, `CredentialSecret`, `CredentialVersion` exist** (and `ClientAsset` since slice 87, below); **the rest of this section does not yet.** `assetId` is NOT a column yet — deferred past `ClientAsset` (slice 87's note below). ~~`submittedByContactId` arrives with portal submission, each with its FK~~ `submittedByContactId` landed with portal submission (slice 96, below) as ATTRIBUTION WITH NO FK — the house convention for a contact's writing — beside `submittedName`. `CredentialAccessGrant` is a later slice (`ExpirationReminderSent` landed with slice 89 and `CredentialShareLink` with slice 90, both below).
- **The database refuses more than §6.17 listed:** `credential_item_internal_only` (`visibility = 'INTERNAL'` — CP4: no portal-persistent credentials; the slice that builds `vault.allowPortalCredentials` drops it by name); the three ciphertext columns must match the v2 shape (`^v2\.[^.]+\.[^.]+\.<iv 16>\.<ct>\.<tag 22>$`); `url` is `http(s)://` or NULL; length and list-size bounds; and `credential_item_client_match` (a trigger) refuses a project of another client.
- **Payloads are versioned JSON:** the secret is `{v:1, fields:{<key>: <value>}}` with keys from `SECRET_FIELDS` per type (`src/modules/vault/fields.ts`); the TOTP seed is `{v:1, secret, algorithm, digits, period}` (SHA1/256/512, 6 or 8 digits, 30 or 60 s — an `otpauth://totp` URI or a bare base32 seed). A version row keeps the secret only, never the seed.
- **The reveal budget's authority is the audit trail, not a counter table:** the member's own `credential.revealed | copied | totp_generated` rows of the last hour, counted under a per-member advisory lock (`src/modules/vault/budget.ts`), with Upstash (`vault.reveal`, 150 / h) as the cheap filter in front — fail-closed by construction, and no "reveal budget fallback" table exists.
- **Tenant keys are not minted at provisioning:** lazily on a tenant's first v2 encrypt, as before, and back-filled for every tenant without one by `prisma/seed.ts` when the release asks (`TENANT_KEY_BACKFILL=1`, RUNBOOK; `src/crypto/tenant-key-backfill.ts`; ran on the dev database 2026-10-01: 2 tenants).
- **Scope (C49):** a credential with no client is in scope only for tenant-wide scope; a client-level one (`projectId` NULL) for DIRECT client assignment; a project-anchored one on the project axis (`src/modules/vault/scope.ts`).

**Built — Phase 3V slice 87, 2026-10-03: `ClientAsset`** (migration `20261003120000_client_asset`, reviewed twice before it was applied; `src/modules/vault/assets.ts`, `asset-fields.ts`; the client's **Assets** tab). Where the code differs from the block below:
- **`AssetStatus` is `ACTIVE | RETIRED` only** — what a person set. "Expiring" and "expired" are computed from `expiresAt` where they are shown (the tab's cue, slice 88's feed), so they cannot go stale between job runs; no nightly writer exists. Retired keeps the record and takes it off the renewals. **Delete is a hard delete** (R2: an asset has no secret to purge). No `archivedAt`, `lastCheckedAt`, `checkStatus` (the last two come with `AssetCheck`), and no `(tenantId, type, expiresAt)` index — the feed filters by date and status, not type.
- **`fields` is `Json NOT NULL DEFAULT '{}'`**, per type in `ASSET_FIELDS` (`asset-fields.ts`): DOMAIN and DNS_ZONE `nameservers` (list), HOSTING `plan`, `server`, SSL_CERT `domains` (list), EMAIL `plan`, `mailboxes` (count), CMS_APP `platform`, `version`, THIRD_PARTY_SERVICE `plan`, LICENSE `seats` (count), CUSTOM none. Lists ≤ 20 items of ≤ 253 chars, text ≤ 200, counts 0–1 000 000, the object ≤ 8 KiB of UTF-8 in the service (the database's `client_asset_fields_object` sits at 16 KiB, never the tighter side). A type change keeps only the new type's facts. **No field is a place for a secret** — a licence's seats, never its key, which is a `SOFTWARE_LICENSE` credential.
- **The database refuses:** CLIENT_VISIBLE (`client_asset_internal_only` — no portal surface shows assets; the slice that builds one drops it by name), a project of another client (`client_asset_client_match`, token `ASSET_CLIENT_MISMATCH`), a cost without its currency or the reverse (`client_asset_cost_currency`), a negative cost, a non-ISO currency, a url that is not http(s) **or carries anything before an `@` in its authority** (`client_asset_url_http` — `normalizeUrl` refuses the same pattern first, for credentials too), over-long text, more than twenty tags.
- **A renewal date is a DAY:** the service keeps its UTC day at midnight (`normalizeExpiryDay`) and refuses a year outside 2000–2199. Callers send UTC midnight or an ISO date — an action parses its date input with `strictDateField` (`src/lib/server-actions.ts`), which REFUSES a value that is not a real `YYYY-MM-DD`: read as blank, it would clear the date; a local midnight east of UTC is the previous UTC day.
- **Scope** is the vault's anchor rule (`scope.ts`, now named `assertAnchorInScope` / `anchorScopeWhere`): a project's asset on the project axis, a client-level one for DIRECT assignment only. An asset always has a client — no "agency's own" asset (C49's credentials have one; `DROP NOT NULL` later is cheap if the founder wants one).
- **Not behind the vault's door** (C52 (a) guards logins): `asset:view` CMAE, `asset:manage` CMA, `asset:delete` CM, none ✦, module `vault` (catalogue 105 → 108, TEMPLATE_VERSION 9).
- **The expirations feed (slice 88, 2026-10-03)** is a read, not a table: `src/modules/vault/expirations.ts` (`expirationsFeed` for `/expirations`, `expirationsGlance` for Home) — `client_asset` ACTIVE with `expires_at` before the window's end (lapsed included), `service` not ENDED by `renews_at` FROM TODAY ON (nothing moves a running agreement's renewal date on, so a passed one would never clear) and by `ends_at` passed or coming (with `service:view`), and `credential_item` live with `expires_at` as a COUNT per `client_id` (with `credential:view`, never under impersonation; founder decision C54 — never named, and the read does not enter the vault's door; the agency's own on two checks, C49). One scope filter for all three (`anchorScopeWhere`); 90 days for the page, 30 for the card; each source capped at 200, and the merged list cut to the first day any source was cut on (`cutAt`, `expirations-merge.ts`) — complete for every day before it, partial on it. `ExpirationReminderSent` and the reminder job are slice 89 (next note).
- **The renewal reminders (slice 89, 2026-10-03)** — migration `20261003180000_expiration_reminder_sent` (reviewed twice before it was applied); `src/modules/vault/reminders.ts` (`sendExpirationReminders`, the per-tenant body), `reminder-bands.ts` (pure), `reminder-subjects.ts` (the inbox's naming), `src/jobs/expiration-reminders.ts` (cross-tenant discovery; invoked by `POST /api/jobs/run` until cron exists). Where the code differs from the block below: **`dueOn` (`@db.Date`, the UTC day reminded about) is IN THE PRIMARY KEY** — `(tenantId, subjectType, subjectId, dueOn, offsetDays)` — so a changed date re-arms by itself with no writer of the subject clearing anything; **logins are deduplicated per LOGIN** (`subjectType = 'CredentialItem'`) although announced as a count per client (C56), so a login entering a band after its neighbours is still told once; CHECKs pin `subject_type` to the three subjects and `offset_days` to 60/30/14/7/1; a tenant FK (RESTRICT) and an index on `(tenant_id, due_on)`; granted SELECT, INSERT, DELETE — never UPDATE. **Retention is the job's own sweep**: a row goes once its day is before the tenant's yesterday (a passed date sends nothing), and discovery opens every tenant holding such a row even with nothing due, so a deleted subject's rows go within about two months — not "with the subject" (no FK can reach a polymorphic subject). Because the day is in the key, correcting a date WITHIN one band (the 10th → the 11th, both 14 days out) sends that band again — the price of re-arming without a writer clearing rows. What is sent: an ACTIVE asset's `expires_at`, a not-ENDED agreement's `ends_at` only (C55 — never `renews_at`), a live login's `expires_at`; ONE band per run — the smallest the date has entered, never the larger ones after the fact; nothing once the date has passed. Receivers (C53): a project's row → that project's assignees and lead, a client-level row → its directly assigned members, each kept only if, checked as themselves, they hold `asset:view` (an agreement: `service:view`, which is core — an ending is reminded with the vault module off too) on all four gates AND reach the row by the anchor rule; and — by founder decision C57, amending C53's "when nobody is left" — the ACTIVE owners ALWAYS, under the same check, one row each however a member qualifies; each receiver's mail links to a page they may open, so a subject fans out once per closed `link` token in `params` — `asset` (the asset's line; `client:view`), `agreements` (the Agreements tab; direct assignment + `client:view`), `renewals` (`asset:view`), `inbox`; logins (C56) → every ACTIVE member with `credential:view` on all four gates, told how many of the group THEY reach (our own to tenant-wide scope only, C49); a login nobody reaches is not recorded; archived logins are reminded, as the feed lists them; the mail opens `/vault` filtered to the client (or to our own), which `credential:view` opens. The inbox (`reminderSubjects`) names the client only while the reader still reaches one of its live logins that COULD have been in that reminder (its UTC expiry day within the band counted from `from`, the tenant's day the job decided on, which a login reminder's params carry), and draws at most that many. The job runs on every `POST /api/jobs/run` today; when Vercel Cron lands it is its own DAILY entry — while a reminder nobody can hear is pending, each run re-resolves the members' access. Nobody can hear → nothing sent and nothing recorded. One transaction per reminder: re-read the row, insert the dedupe row (`ON CONFLICT DO NOTHING`), `notify.emit` (kinds `expiration.asset_due` / `expiration.agreement_ending` / `expiration.logins_expiring`, INSTANT at PARTICIPATING, params = ids, the band, a closed `link` token and — logins — the count and the `from` day, never a login's id or name), `expiration.reminder_sent`. The same migration tightened `client_asset_url_http` and `credential_item_url_http` to refuse a user/password after extra slashes, a backslash, or a tab/LF/CR between them (`^[A-Za-z]+:[/\\\t\n\r]*[^/?#]*@`), identical to `normalizeUrl`'s `USERINFO`.
- **A signed contract's end (Phase 4 slice 112c2, 2026-10-11; founder decisions C86 (c), (e))** — migration `20261015090000_contract_reminders` (DDL only, reviewed before it was applied): `expiration_reminder_sent_subject_type` widened by name with `'Contract'`, the fourth subject. A `contract` with `status = 'SIGNED'` and an `ends_on` — written and signed, or signed elsewhere and put in — is reminded at 60/30/14/7/1 days like an agreement (kind `expiration.contract_ending`, entity `Contract`, params `{ clientId, contractId, days, link: "contract" }`), to its client's DIRECTLY assigned members and the active owners, each held, as themselves, to `contract:view` on all four gates and the client in direct scope — the contract page's own rule, so the one link, `/contracts/<id>`, always opens. The feed gains a fourth source, `contractEnds` (with `contract:view`): SIGNED, `ends_on` from 30 days BEFORE today up to the window's end — an ended contract stays on Renewals for 30 days, then drops off, nothing to clear (C86 (e)) — the Home card reads from today on, so ended contracts never push its five rows off; held to direct client scope; linked to its page. The inbox names it (`reminderSubjects`) by its title and client under the reader's `contract:view` and direct scope at read time. The vault's engine reads `contract`'s metadata directly, as it reads `service` — never its body.
- **An agreement's renewal date moves on (Phase 4 slice 113, 2026-10-12; founder decision C88)** — migration `20261017090000_agreement_renewal_day` (DDL only): `service.renewal_day smallint NULL` (CHECK 1–31), the ANCHOR day — NULL means "the day of `renews_at`", so no backfill. A daily job (`src/jobs/agreement-renewals.ts` → `moveRenewalDatesOn` in `src/services/renewals.ts`, run by `POST /api/jobs/run`) moves a RUNNING (`ACTIVE`) RECURRING agreement's renewal date once its UTC day is BEFORE the tenant's today — the day after it is reached, so Renewals still says "renews today" — to the first renewal after today in whole intervals, landing on the anchor or that month's last day (`renewal-dates.ts`, pure: the 31st renews on 28 February and on 31 March again), and stores the anchor; audited `service.renewed` `{ clientId, from, to, steps }` as SYSTEM, one transaction per agreement with the row locked and re-read. Paused, ended and one-time agreements stay, and so does one whose END comes before its next renewal (its date stays passed and Renewals shows the end). A person setting `renews_at` resets `renewal_day` to NULL. So the expirations feed's "nothing moves a running agreement's renewal date on" (the slice-88 note above) no longer holds: a passed renewal now reappears as the next one. Agreements became editable read-first on the client's Agreements tab in the same slice (`updateService` now applies the kind's rules on every edit and holds every date to 2000–2199; `setAgreementRunning` pauses and runs again, never an ended one — `AGREEMENT_ENDED`). `renewal_day` is internal: on the portal tripwire's lists (`service` is class B). Slice 113b adds `invoice_renewals` and `invoiced_through` and drafts each renewal's invoice from this date.
- **Renewals that draft an invoice (Phase 4 slice 113b, 2026-10-12; founder decision C88)** — migration `20261018090000_renewal_invoices` (DDL only; reviewed before apply, its high fixed: an unset GUC read NULL and `NOT NULL` refused nothing): `service.invoice_renewals boolean NOT NULL DEFAULT true` ("Invoice each renewal", ON for every agreement — C88 (e)) and `service.invoiced_through date` (the last day drafted — written by the job; a member's "Run again" clears one from before yesterday, so paused time is never billed); *slice 158,* migration `20261229160000_agreement_invoice_from` (DDL only): `service.invoice_from date NULL`, the first renewal day there was as the date was written: the date itself while it was still to come, that very day included (the workspace's today, or the member's own while theirs is the day before), or else the first renewal from that day on. The period that begins on it is drafted however late the job comes: one written in the evening had begun by the job's next run, and was passed over without a word. Written with the date, with the switch, by "Run again" and as the date moves on; NULL for an agreement from before the column, until one of those or the next writes it. Where the date stays because the end comes first, the job that moves the dates lets go of a last period that began with nothing owed (invoicing off, no price, an archived client), up to 62 days after the end: it moves `invoice_from` on to the renewal after it, and clears an `invoiced_through` from before yesterday, but not one that reaches the end (audited `service.updated`, as SYSTEM). An end moved on after it had passed leaves no gap: what the agreement renewed for since is drafted at once; `invoice.origin` (`invoice_origin`: MEMBER | RENEWAL, DEFAULT MEMBER) with `created_by_member_id` NULLable (CHECK `invoice_origin_maker`: a renewal draft is made by nobody; `invoice_origin_kind`: never a credit note); `invoice_line.service_id` + `service_period_start` / `service_period_end` (a SNAPSHOT id, NO FK — an issued invoice's lines are its record for good; CHECK all-or-none) and the EXCLUDE `invoice_line_no_day_twice` (no day of one agreement on two lines while they exist); `notification_reason_known` widened by `INVOICE_ACCESS`. `invoice_guard` and `invoice_line_guard` are REPLACED word for word plus ONE system path, open only under `app.renewal_drafting` (set by `src/modules/invoicing/renewals.ts` alone — `renewal-census.test.ts`): a SYSTEM insert of a RENEWAL draft for an ACTIVE client carrying nothing but its terms and period (an allow-list over `to_jsonb(NEW)`), a SYSTEM update of a renewal draft's period only, NO SYSTEM delete, and SYSTEM lines only onto a renewal draft, naming a running agreement of the client with renewal invoices on, in its currency, quantity 1, at no more than its price, no unit, the text exactly "<name>, <start> – <end>", its period's end the agreement's `invoiced_through` as written in the same transaction (xmin). A person never makes a renewal draft, never names an agreement on a line, never changes an origin or a renewal line's agreement and period. The job (`draftRenewalInvoices`, run per tenant by `src/jobs/agreement-renewals.ts` BEFORE the dates move; a date then moves unless one of ITS started periods is still owed a draft — `agreementHoldsDate`, per agreement, never per workspace): the invoicing module open; for each agreement owed (`renewal-plan.ts`, pure: from 14 days before, the COMING period, never one already started unless drafted without a gap or begun on `invoice_from` — and then every later continuous period up to the window, at most 24 a run — the remainder after an interval or date change, an end inside the period prorated by days, half away from zero; an agreement without a currency of its own is not drafted) one transaction per client and currency (at most 20 agreements each, lock waits bounded) under an advisory lock, each agreement locked and re-derived, `invoiced_through` written first, the line, the draft's period widened; `invoice.created` (origin RENEWAL) and `invoice.renewal_drafted` per line, as SYSTEM; ONE inbox notice per draft (`invoice.renewal_drafted`, COALESCED, no mail or push, dedupe per draft while unread) to the members holding `invoice:view` + `invoice:issue` who reach the client directly (CLIENT_MEMBER if assigned to it, else INVOICE_ACCESS). `origin`, `invoiceRenewals`, `invoicedThrough` and `invoiceFrom` are on the portal tripwire's lists (`origin` with a `Contract` exemption).
- **"Remind before it ends" (Phase 4 slice 112c3, 2026-10-11; founder decision C87 (a))** — migration `20261016090000_contract_reminders_stop` (DDL only, reviewed before it was applied): `contract.reminders_stopped_at timestamptz NULL` — when a SIGNED contract's end reminders were turned off (a contract renewed, or that won't be); NULL = reminding. CHECK `contract_reminders_stop_signed` (SIGNED only); `contract_guard` gains an act of its own — the column and nothing else, by a member holding `contract:edit`, on a SIGNED contract, a stop stamped now, a resume NULL; never at INSERT, never by the system. The reminder plan, the send's re-read, the job's discovery and Renewals (page and Home card) read only rows where it is NULL; turning it back on re-arms the bands still to come (a sent band's dedupe row stands). Audit `contract.reminders_changed` `{ clientId, on }`. Never in a portal projection (`portal-projections.test.ts`).
- **Share links (slice 90, 2026-10-04)** — migration `20261004120000_credential_share_link` (reviewed twice before it was applied); `src/modules/vault/share-token.ts` (pure: the token, the code, `shareLinkStatus`), `share-links.ts` (the member's half: make, list, revoke), `share-open.ts` (the visitor's half: preview, mail a code, open), the page `/portal/share/[token]` and the vault row's "Share…" dialog. Where the code differs from the block below: **ONE secret field per link** (`field`, a closed set restated by a CHECK), not `fields[]`; `includeUsername` kept, **`includeTotpCode` dropped** (TOTP-in-link is not v1, Phase 3V's own line); **view-once is fixed** — `viewedAt`, no `maxViews` / `viewCount`; **every link asks for a mailed code** — no `requireEmailVerification` and no `recipientContactId`: founder decision C52 (k) made a client's own door "password + an emailed code", so a portal session (a password) opens no link either; `recipientEmail` is NOT NULL, lowercase, and never shown or asked on the page — the code goes to it when the visitor presses "Email me a code". **`secretVersion`** pins the secret's version when shared: a replaced secret ends the link (`changed`). The code: `codeHash` = HMAC-SHA256(`<id>:<code>`) under `shareCodeKey` (src/config, from BETTER_AUTH_SECRET — a plain hash of six digits reverses in a second, so a dump plus a forwarded link would open it), `codeExpiresAt` (10 minutes from its send), `codeSentAt`, `codesSent` ≤ 5, `codeAttempts` ≤ 5 — every check counts and the fifth wrong one ends the link, the brute-force bound: five guesses per link, ever. `revokedByMemberId` added. **The lifetime is ≤ 168 HOURS** (not "7 days": an interval in days follows the session's time zone across a DST change), measured from a `createdAt` the guard holds to within five minutes of the statement. **The guard trigger** (`credential_share_link_guard`, BEFORE INSERT OR UPDATE): a member makes a link and revokes one, as themselves (`app.principal_id`); only the SYSTEM principal sends, checks and opens; a new link has spent nothing; what a link IS never changes; counters and the send time only go forward; a send, view or revoke is stamped within five minutes of its statement; `viewedAt` / `revokedAt` one-way and never both. Granted SELECT, INSERT, UPDATE — **no DELETE**: a link goes with its login (FK cascade); ~~**the 12-month retention sweep (R2) is not built**, and its migration adds the DELETE it needs~~ **the sweep is built — slice 99, below, whose migration adds the DELETE and a guard on it**; the lasting evidence is the audit trail (`credential.shared | share_code_sent | share_code_refused | share_viewed | share_revoked`, target the link, metadata the credential and field — never the token, code or address). The export leaves `tokenHash` and `codeHash` out. Resolution: `withTenant(<the token's tenant>, {type:'system'})`, never `withPlatform` (`src/portal/share-route-boundary.test.ts` walks every portal route's import graph); a link is also dead while the vault module is closed (gates 1–3, `moduleOpenUnderSystem`) or `vault.allowExternalShareLinks` is off. `credential:share` ✦ (C M A) AND `credential:reveal` ✦ make a link, with a factor no older than a minute (the share form carries the member's authenticator code — "always step up"). No `(tenantId, expiresAt)` index beyond the block's `(expiresAt)`; `(tenantId, credentialId, createdAt)` serves the list. **After the slice's reviews:** switching `vault.allowExternalShareLinks` OFF stamps `vault.shareLinksStoppedAt` (the database's wall clock, read after an advisory lock that link creation takes SHARED — so no link is born while the switch goes off and escapes the stamp; a preference only the service writes) and every link made before it, still in date then, is `stopped` FOR GOOD — switching links on again revives none (the security review's medium; the vault MODULE switched off, by the tenant or the plan, stays a pause); each link counts as one of its maker's reveals for the hour (`credential.shared` in `budget.ts`'s count, refused and recorded like a reveal); at most six code mails an hour reach one recipient address across every link (`vault.share_code_to`); the list puts every open link first (a cut by date alone let newer links bury a live one); a secret replaced while a link is being opened is a dead link, not an error.
- **Logins shown to a client (slice 91, 2026-10-05; founder decisions C52 (d) and (k), C59)** — migration `20261005120000_portal_credentials` (reviewed twice before it was applied); `src/modules/vault/visibility.ts` (show / hide), `portal.ts` (the contact's list, under their own principal), `portal-writes.ts` (the portal's vault broker: the door and one look at a time, as SYSTEM after `authorizePortal`), `client-door.ts` (its raw SQL), `/portal/logins`, `/settings/vault`. **`credential_item_internal_only` is dropped**; `portal_gate` stays the two-term form, and a RESTRICTIVE SELECT policy `portal_vault_switch` gives a CONTACT principal no row unless `vault.allowPortalCredentials` is the JSON literal `true` (read by the SECURITY DEFINER `vault_portal_credentials_on()`, EXECUTE for `app_runtime` only, fail-closed), the contact is CONTACT_PRIMARY (C59 (a); their own `contact` row under their own RLS) and the login is neither binned nor archived — it binds contact-principal reads only; the portal's SYSTEM-side broker restates, in its own transaction, the switch, the `portal` and `vault` modules, the contact still an ACTIVE, invited CONTACT_PRIMARY of the client, and for a look the login still that client's, CLIENT_VISIBLE and live. **`contact_vault_unlock`** (class A, new): one row per time a contact opens their logins — made after their portal password was checked, with the first mailed code as a keyed HMAC bound to the row (slice 90's machinery, `shareCodeKey`), ≤ 5 codes and ≤ 5 checks per row, opened by one counted check of a live code for `vault.stepUpMinutes` (C59 (c): the staff window, ≤ 15 minutes from the statement), bound to the `contact_session` id (no FK); a guard trigger lets only the SYSTEM principal write it, stamps everything now, counts every send and check, opens once and never extends; granted SELECT, INSERT, UPDATE; it goes with its contact (FK cascade); the export leaves `codeHash` out. Showing a login is `credential:change_visibility` ✦ (C A) with a factor no older than a minute (the dialog carries the authenticator code), the switch on (taken SHARED under `portalCredentialsSwitchLockKey`), and a client to show it to (C49's own logins never); hiding asks the vault's window only. Switching the preference OFF un-marks every shown login in the same transaction, under that lock taken EXCLUSIVELY — for good (C59 (b)), one `credential.visibility_changed` row each with `cause: "switch_off"`; the vault MODULE switched off stays a pause. A look (`credential.revealed | copied`, actor the CONTACT) is one field, on the contact's own `vault.revealBudgetPerHour`; the door's password checks (≤ 10 an hour and ≤ 20 a day, counted BEFORE each check — and the portal answers Better Auth's own `/verify-password` and `/change-password` only to the server, `src/auth/closed-endpoints.ts`) and code mails (≤ 10 an hour) are Postgres counts of the contact's own `portal.logins_*` rows. Deleting a shown login puts it back to INTERNAL. A reload at the code step returns to it (`readPortalLoginsDoor` reports a door WAITING for its code). No one-time codes for clients (C59 (d)), no View-as twin.
- **The sealed layer, staff side (slice 92, 2026-10-05; founder decisions C52 (e), C60)** — migration `20261005180000_credential_seal` (DDL only; reviewed twice before it was applied); `src/modules/vault/seal.ts` (`sealLogin`, `unsealLogin`). **`credential_item.sealed_at`** (NULL = not sealed; who sealed it is the audit trail's, `credential.sealed`). Anyone who may EDIT a login seals it (`credential:edit`, plus `credential:change_visibility` when it is shown to the client, since the seal hides it — C60 (c)); staff still edit, replace or remove its secret as on any login (C60 (d)); only an OWNER unseals one or deletes a sealed one (`credential:unseal` C ✦ — the vault's window, no fresh code; catalogue 110 → 111, TEMPLATE_VERSION 12). Staff use a sealed login exactly as before. **The database refuses:** a seal on the agency's own login (`credential_item_sealed_needs_client`), a sealed login shown to the client (`credential_item_sealed_is_internal` — so slice 91's whole client path refuses it unchanged, and slice 93's seven open days must be a brokered SYSTEM read or drop this CHECK by name), a seal in the bin (`credential_item_sealed_is_live` — the delete clears it, so a future restore brings a login back unsealed unless it re-seals), and a share link to a sealed login (`credential_share_link_not_sealed`, BEFORE INSERT, which takes the login `FOR SHARE` and fails closed, so it holds for any writer). **Sealing** hides a shown login (`credential.visibility_changed`, `cause: "sealed"`) and revokes every open share link as the sealer (`credential.share_revoked`, `cause: "sealed"`, stamped, as the seal itself is, by a `clock_timestamp()` read after the row lock — sealing and deleting lock the login `FOR UPDATE` before deciding, `lockedState`) in its own transaction; `createShareLink`'s existing `FOR SHARE` on the login orders a link against a seal; the share page refuses a sealed login's link besides. Deleting a sealed login records `credential.deleted` with `sealed: true`. Errors: `LOGIN_SEALED` (show, share). **Not here — slice 93:** the client's ask, the owners' answer, the 7 + 2-day wait and the seven open days (C52 (f)–(j)).
- **The client's ask and the wait (slice 93, 2026-10-05; founder decisions C52 (f)–(j), C61)** — migration `20261005220000_sealed_open_request` (DDL only; reviewed twice before it was applied); **`SealedOpenRequest`** (class A, `portal_deny`; ret = with the client, FK cascade): one row per ask — the client, the asking contact (attribution), the reason (1–1000 characters), `waitDays` (the agency's `vault.sealedWaitDays`, 7–60, default 7, FROZEN on the ask), `askedAt`; then, one-way, `confirmedAt`/by (a contact), `approvedAt`/by or `deniedAt`/by (a member) with `denyReason` (shown to the client), `withdrawnAt`/by (a contact); the scheduled opening `opensAt` (the approval itself, or the confirmation + 48 hours) and `openUntil` (+ 7 days), cleared by a denial or a withdrawal; and the mail bookkeeping (`remindersSent`, `lastRemindedAt`, `openedNoticeAt`). **No status column:** the state — waiting, confirmable, opening, open, closed, denied, withdrawn, lapsed — is DERIVED at read time from the stamps by the one ask-and-wait machine (`src/lib/ask-and-wait.ts`, C52 (j): the continuity box reuses it), so the daily job (`src/jobs/sealed-requests.ts` → `sendSealedAskMail`) only mails and a missed run never delays or extends an opening. **The database holds every rule** (`sealed_open_request_guard` + CHECKs): only SYSTEM asks, confirms, withdraws and keeps the bookkeeping; only an ACTIVE member holding `credential:unseal` through a role approves or denies, as themselves; the asker, confirmer and withdrawer an active, invited MAIN contact of the client; something sealed to ask for; the wait equal to the agency's setting; one live ask per client and none within 30 days of a denial (under a per-client advisory lock every ask and act takes, before the row's lock); a confirmation only after the wait and within 30 days of it, through a client door opened after the wait and open now; an answer, a confirmation or a withdrawal only before it opens (judged on `clock_timestamp()` after the locks); stamps never in the future and at most five minutes old; what was asked never changes. Every interval in HOURS (DST-proof); `sealed-rules.test.ts` pins the figures to the migration. **The opened layer is a BROKERED SYSTEM read** (`sealed-portal-writes.ts`, on `BROKERED_READS`), so `credential_item_sealed_is_internal` stands: a contact's own transaction still reads no sealed login. A look takes the open ask `FOR SHARE`, so a denial at that instant is waited out and wins. **What an ask opens is the logins sealed when it was DECIDED** (`COALESCE(approved_at, confirmed_at)`): a login sealed while it is open stays shut — sealing only ever locks more (both slice-93 reviews' medium). Mail: template keys (`src/notify/sealed-mail-keys.ts`) straight into the outbox — security notices, sent whatever the reader's email level. **An ask whose stamps lie in the past is reachable by no writer** — so the silent path's positive half (a confirmation after the wait, the opening 48 hours later, the job's notices, the lapse) is tested in CI only (slice 93b, `sealed-time.dbtest.ts`): CI's throwaway database's owner is a superuser, which plants such an ask with `session_replication_role = replica` — each setup statement in a transaction of its own, ordinary triggers and foreign-key checks off for it, CHECKs on — and the real services then run through the real guard. The guard and this table are unchanged by it. It runs only in CI (or with `DBTEST_ALLOW_REPLICA=1`) and only on a superuser owner: on the dev database it skips without connecting, and in CI it fails rather than skip.
- **Offboarding flags (slice 94, 2026-10-06)** — no migration: `credential_item.needs_rotation` and its `(tenantId, needsRotation)` index were in the vault core. `suspendMember` (`src/members/admin.ts`, `member:remove`) calls `flagLoginsKnownBy` (`src/modules/vault/offboarding.ts`) in its own transaction, after the tenant row's lock: it takes the departing member's reveal key (`holdRevealsOf`), reads THEIR audit rows of the last 90 days on the database's clock — `credential.revealed | copied | created`, `credential.shared` (the login from `metadata.credentialId`, since the target is the link), and `credential.updated` with `secretChanged` or a seed set — and flags each login not already flagged, binned and archived included, writing one `credential.rotation_flagged` per login (actor the remover; metadata the departed `memberId`, `cause: "member_removed"`). Not counted: `credential.totp_generated` (the seed never leaves), a contact's acts. Not narrowed by a later rotation (per login, not per field). The flag clears only when NO old secret value survives a change (`replaceCredentialSecret`; founder decision C62 (b), slice 94b — every field the login carries afterwards is new; on a login with no fields, a replaced seed): a change of one field of two still stamps `lastRotatedAt` (the schedule's rotation) but keeps the mark. The removal also cancels every share link the member made that is still open (`revokeShareLinksMadeBy`, C62 (a)), as the remover, after the flags — login rows before link rows, a seal's order. `lockRevealBudget` re-reads the member's `ACTIVE` standing after the lock, and `createCredential` / `replaceCredentialSecret` take the same key and re-read (`lockSecretWrite`, before the login's row lock), so a reveal, share or typed secret racing the removal is refused once it has the key. Reads: `vaultIndex().changeSoon` (live, in scope) and `listAllCredentials(ctx, { changeSoon: true })` — `/vault?client=change-soon`. The only caller of `flagLoginsKnownBy` and `revokeShareLinksMadeBy` is pinned (`vault-boundary.test.ts`). *(Slice 95: `credential.exported` counts too — one row per login in an export, founder decision C63 (d).)*
- **The plaintext export (slice 95, 2026-10-06, founder decision C63)** — no migration, no new table. `exportCredentials` (`src/modules/vault/export.ts`): the door (`credential:view`), `credential:export` ✦ AND `credential:reveal` ✦, a factor no older than `EXPORT_STEP_UP_MINUTES` (1), then the member's reveal key (`lockRevealBudget` — the offboarding race), then the live logins (`deleted_at IS NULL`; archived and sealed included) under the scope asked for (`all` | `client` | `agency`, the agency's own for a tenant-wide scope only, C49) AND `anchorScopeWhere`, our own first, at most `EXPORT_MAX` (5 000) — `NOTHING_TO_EXPORT` / `EXPORT_TOO_LARGE` otherwise; every secret and seed read in ONE statement (`readSecretsForExport`, `secret-store.ts` — its only caller pinned) and decrypted under each row's own AAD; the file built by the pure `export-csv.ts` (Bitwarden's CSV import layout; its header documents the mapping); ONE `credential.exported` per login (target the login; metadata `{ exportId, scope, clientId?, seed? }` — `seed: true` when the login's authenticator seed left in the file — never a value); and the security notice to every ACTIVE holder of `credential:export` through a role, the exporter included, straight into `email_outbox` (template key `vault.exported`, idempotency `vault_export:<exportId>:MEMBER:<memberId>`, suppressed addresses left out; no notification row — a security notice, whatever the email level, as the sealed asks' mails). The transaction budget is 15 s. **C63 (e):** `replaceCredentialSecret` keeps `needs_rotation` on a login that keeps its seed when `seedTakenByLeaver` finds a `credential.exported` row with `seed: true` by a member no longer `ACTIVE` (or gone), newer than the login's last `credential.updated` with `totpChanged` — asked only of a marked login that would otherwise clear; such a save records `heldBySeed: true` on its `credential.updated`, and a LATER seed change on that login clears the mark (`fieldsClearedSinceMarked`) when a held save is newer than its last `credential.rotation_flagged` and no `member.suspended` is as new as it. `flagLoginsKnownBy` now locks every candidate login `FOR NO KEY UPDATE` in id order, already-marked ones included, before it flags (a change clearing a mark holds that row while it asks `seedTakenByLeaver`), and `suspendMember` records `member.suspended` AFTER the flags, so its row postdates every save the removal waited on; the portal switch-off's sweep of shown logins locks them in the same id order first. Audit rows are stamped at INSERT (measured: Prisma's `@default(now())`, not the column's transaction-start default), so an export's rows postdate the secrets it read. The reveal budget is NOT spent (`credential.exported` is not in `REVEAL_ACTIONS`). The file is returned to the action and never stored. `listVaultExports` reads the history from those audit rows (grouped by `exportId`, the last 90 days, at most 20) for a holder of the code whose scope is the whole tenant (`scoped` for any other holder, null for a non-holder) — `audit_event` has no index on its action, so it scans the window through `(tenant_id, created_at)`, which is why it is a page of its own (`/vault/exports`) and not read on every `/vault`.
- **Portal submission (slice 96, 2026-10-06; founder decision C64)** — migration `20261006180000_credential_submission` (DDL only; reviewed by a fresh agent BEFORE it was applied — one high, taken: the snapshot below — its delta re-reviewed, then applied by a script that does what `migrate deploy` does, because Windows Smart App Control now blocks Prisma's schema engine on the founder's machine); `src/modules/vault/submission-portal-writes.ts` (the broker: `submitPortalCredential`, and the brokered reads `portalCanSendLogins` / `readPortalSubmissions`), `submission.ts` (the row), `submission-receivers.ts`, `submission-subjects.ts` (the inbox), `/portal/send-login`. Two columns on `credential_item`: **`submittedByContactId`** — the contact who handed it over, attribution, no FK (`deleteContact` counts it and refuses; `src/clients/attribution-columns.test.ts` now pins that EVERY `*ContactId` column tagged "attribution, no FK" is counted there — slice 93's three sealed-ask columns had been missed) — and **`submittedName`**, the name AS SENT, which never changes: the client's own list shows it, never `name`, which the team may rename (a member-written name must never reach a client). Indexed `(tenantId, submittedByContactId)`. **The database holds, for any writer** (`credential_item_submission_guard`): only SYSTEM sets the sender; a submitted login is born as sent (`submitted_name = name`, no member author or editor, `created_at` within five minutes of the statement), INTERNAL, unsealed, seedless and live, by an ACTIVE invited contact of its own client whose row it locks `FOR SHARE` (so ending the contact's access waits for it, and `deleteContact` — which now takes the row `FOR UPDATE` before it reads the status and counts — always sees it); the sender, the snapshot and a submitted login's client never change. CHECKs: the sender needs a client; one author (`created_by_member_id` NULL); the snapshot exactly with the sender; length bounds. The secret row's `updatedByMemberId` is NULL for a hand-over. Receivers (C64 (c)): that project's people (assignees and lead) or the client's directly assigned members, AND the owners always, each held to `credential:view` and the anchor rule; one `credential.submitted` notification per client while unread, entity the CLIENT. ~~**For the future purge of binned logins (R2, 30 days — not built):** it must keep, or otherwise account for, logins a contact handed over — purging one would take it off the client's own list (telling them the agency deleted it) and out of `deleteContact`'s count.~~ **Built as slice 99 (C67 (a)): such a login is kept as a tombstone — the note below.**
- **Search (slice 97, 2026-10-07; founder decision C65)** — migration `20261007120000_search_feed_credential` (one function, one feed, one trigger, a backfill of the live logins; reviewed by a fresh agent before it was applied, then applied by the checksum-proving script, C65 (b)). A login's NAME, USERNAME, WEB ADDRESS and TAGS reach `search_index` — never its notes, never a secret — always INTERNAL there, whatever the login's own visibility; §6.19's slice-97 note has the row's shape and why. Searching it is behind the vault's door and its anchor rule (AUTHZ §4's slice-97 note; `src/modules/vault/search.ts`); a hit opens `/vault`'s view of the login's client (`/vault?client=<clientId>`, or `?client=agency` for our own), at its row (`#credential-<id>`) — a view that needs only the door, never `client:view` or `project:view` (the reviews: a custom role with `credential:view` alone would have got a 404 on the client's or project's tab). The migration's header gives the index text's bound as ~7.3 K characters; the code review's worst case is ~7.8 K (each address and username appears twice) — still about 130 times inside `tsvector`'s cap.
- **The agency asks a client for a login (slice 98, 2026-10-07; founder decision C66, C64 (a)'s later slice)** — migration `20261007180000_credential_ask` (DDL only; a design review before code and a fresh review of the migration BEFORE it was applied). **`CredentialAsk`** (`credential_ask`, class A — the contact reads it only through the portal's brokered reads): one row per ask — the client, an optional project (where the login will land: the client, or a project of it whose portal is on), **the ONE contact asked** (`contactId`, an FK with ON DELETE CASCADE: an unanswered or cancelled ask goes with its contact), the kind expected, **`name` and `note` — written by a member and SHOWN TO THAT CONTACT**, who asked (`requestedByMemberId`, attribution); then exactly one ending: **sent** (`sentAt`, `sentCredentialId` — the login it became; no FK, a partial UNIQUE so one login answers one ask), **declined** (`declinedAt`, `declinedByContactId` — attribution, so `deleteContact` counts it: the client's note is their writing — and `declineNote`, ≤ 500, the client's words to the team), or **cancelled** by a member (`cancelledAt`, `cancelledByMemberId`). Nothing expires. **The database holds, for any writer** (`credential_ask_guard`): a MEMBER inserts as themselves (ACTIVE, holding `credential:create` through a role, read as `effectivePermissions` reads it), naming an ACTIVE invited contact of that client (row read `FOR SHARE`) and a project of the same client; a member's only UPDATE is a cancellation as themselves; SYSTEM (the portal's broker) records a send — naming a live login of this client, on the ask's own project, handed over by the asked contact just now — or a decline by the asked contact while they have access; nothing that was asked ever changes and an ask ends once (`CREDENTIAL_ASK_ENDED`); app-stamped times within five minutes of the statement either way. Granted SELECT, INSERT, UPDATE — no DELETE (FK cascades from the client, project or contact). Services: `src/modules/vault/asks.ts` (the team: `askForLogin` — the door, `credential:create`, the anchor rule via `resolveNewAnchor`, the switch and the portal module (`LOGIN_ASKS_OFF`), the person (`LOGIN_ASK_CONTACT`), at most 20 OPEN asks to one person and 30 made in a rolling day (`LOGIN_ASK_LIMIT`, under a per-contact advisory lock), one outbox mail to the contact (`portal.login_asked`, ARC-09: the ask's id only) — at most one per person per 12 hours (`ASK_MAIL_EVERY_HOURS`; later asks wait in their portal, and the member is told which: sent, recent, or none to a suppressed address); an archived client takes no ask, not even on a live project of it; `cancelLoginAsk` (offered wherever `credential:create` is held, even where nothing can be asked now — an ask stuck on a switched-off project must stay cancellable); `listLoginAsks`, open first then 30 days of history, each `stuck` when the client could not answer it now; `loginAskTargets`), `submission-portal-writes.ts` (the client: `listPortalLoginAsks` / `countPortalLoginAsks` / `readPortalLoginAsk`, brokered reads bounded by tenant, client AND contact; `submitPortalCredential` with `askId` — the anchor is the ASK's, the ask locked `FOR UPDATE` after the contact's row and before the login's; `declinePortalLoginAsk`), `ask-rows.ts`, `ask-lock.ts`, `ask-subjects.ts` (the inbox), `submission-receivers.ts`' `askReceivers` (a hand-over's receivers plus the member who asked). The portal HOME shows only a COUNT of the contact's open asks — never their names: it is rendered by View-as under a member session that never passed the vault's door (the design review's medium).
- **The vault clean-up (slice 99, 2026-10-07; founder decision C67)** — migrations `20261007220000_vault_retention` and `20261007230000_vault_retention_links` (both DDL only; a design review before the first was written, a fresh review of each BEFORE it was applied; the second corrects the first FORWARD after C67 (f) was asked — the first was already applied to the dev database; applied with `prisma migrate deploy`, ledger checksums = the files). **The bin (R2):** after 30 days the daily job (`src/jobs/vault-retention.ts` → `src/modules/vault/retention.ts`, SYSTEM, the database's clock, batches of 100 with `FOR UPDATE SKIP LOCKED`) erases a binned login's secret and versions. Its ROW is DELETED (old links with it, FK cascade) unless it must be kept — then `credential_item.purged_at` is set and it stays as a **tombstone**: a login a contact SENT, for good, named as sent (`submittedName` — the team's rename goes), so the client's own list stays true (C67 (a)); a login nobody sent, under its own name, only while one of its share links' records is within its 12 months (C67 (f)) — released (deleted) by the job once none is. A tombstone carries its id, tenant, client, type, name, `createdAt`, `deletedAt`, creator and sender; everything else is emptied (`credential_item_purged_shape` says exactly what), and its secret and versions are erased by `eraseSecretsOf` (the store's one non-cascade deleter, bounded in SQL to purged logins). One `credential.purged` audit row per login erased (`kept: "sent"` or `"links"` for a tombstone); a release is not audited. **The database holds:** `credential_item_purge_guard` (a tombstone never changes again; only SYSTEM makes one, of a login binned ≥ 30 days, stamped within five minutes, its id, client, date, type, bin date and creator unchanged, and — nobody sent it — its name); `credential_item_born_live` (no INSERT writes a tombstone, for any principal — once a tombstone needed no sender, the CHECK alone no longer barred one); `credential_item_delete_guard` (under `withTenant` only SYSTEM deletes a login: one binned ≥ 30 days that nobody sent, a tombstone of one included, with NO share link still within its 12 months — a member's delete stays the soft one; a platform or owner connection, the principal GUC unset, is not judged: teardowns and a tenant's offboarding); two hand-written PARTIAL indexes, `credential_item_bin_idx` `(tenant_id, deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL` and `credential_item_kept_for_links_idx` `(tenant_id, purged_at) WHERE purged_at IS NOT NULL AND submitted_by_contact_id IS NULL`. **The share links' records:** `app_runtime` gains DELETE on `credential_share_link`; `credential_share_link_delete_guard` lets a row go with its login (inside the FK's cascade — `pg_trigger_depth() > 1` and the login gone, which the item's guard allows only once its links are old), or by SYSTEM once 12 months past its expiry — never sooner, tombstone or not; a platform or owner connection is not judged. The sweep is NOT audited (the link's own audit trail is its evidence). Bulk writers of `credential_item` are listed by name in `vault-boundary.test.ts`, each with why it never touches a tombstone (`flagLoginsKnownBy` gained `purgedAt: null` — the guard would otherwise abort a member's removal). **`POST /api/jobs/run` runs this job, so it now DELETES data across every tenant of the database it points at.**
- **Deferred:** `CredentialItem.assetId` ("the login for this hosting") and a Document link to an asset. When either lands, its FK must be `ON DELETE SET NULL (asset_id)` (a composite SET NULL would null `tenant_id` too) or `deleteAsset` must clear the links — a plain RESTRICT would make deleting a linked asset an unmapped 23001. `search_index` rows for assets are still not fed — the credential search feed shipped alone (slice 97); assets would need their own feed and their own reader gate (`asset:view` and the anchor rule).

```prisma
// ───────────────────────────────────────────────────────────────────
// 6.17 VAULT & ASSETS (TenantKey: Phase 1b; rest: Phase 3V) — module `vault`
// Folder: src/modules/vault/{items,reveal,share,assets,expirations,
// portal,actions}.ts; crypto in src/crypto/field-encryption.ts (core).
// ───────────────────────────────────────────────────────────────────

enum TenantKeyStatus {
  ACTIVE     // the key new ciphertext is written under (exactly one per tenant)
  ROTATING   // still decrypts; re-encryption job in flight
  RETIRED    // decrypt-only; never deleted while ciphertext references it
}

/// TenantKey — per-tenant data-encryption key (DEK), WRAPPED by the env
/// root keyring (`rootKeyId` names which root key wrapped it — the KMS
/// seam of SECURITY.md §6; no KMS at v1, stated deviation). The v2
/// ciphertext format `v2.<rootKeyId>.<tenantKeyId>.<iv>.<ct>.<tag>`
/// names this row; AAD `tenantId:model:rowId:field` binds every
/// ciphertext to its row. Created at tenant provisioning (Phase 1b),
/// back-filled for existing tenants before 3V. Rotation = new ACTIVE
/// row + old → ROTATING → RETIRED after the re-encrypt job; audited.
/// Cross-tenant by construction: a DEK from tenant A cannot decrypt
/// tenant B's rows even if the ciphertext were copied (AAD + key).
/// scope=tenant  rls=A (principalScoped; readable only by the crypto service path)  ret=never deleted while referenced (§5)  enc=wrappedDek is itself wrapped by the root key
/// audit: tenant_key.created | tenant_key.rotated
model TenantKey {
  id         String          @id @default(uuid(7))
  tenantId   String
  keyId      String                                     // short id embedded in the ciphertext (<tenantKeyId>)
  rootKeyId  String                                     // which env root key wrapped this DEK (<rootKeyId>)
  wrappedDek String                                     // AES-256-GCM-wrapped DEK, base64
  status     TenantKeyStatus @default(ACTIVE)
  createdAt  DateTime        @default(now()) @db.Timestamptz(6)
  retiredAt  DateTime?       @db.Timestamptz(6)

  @@unique([tenantId, keyId])
  @@index([tenantId, status])
}

enum CredentialType {
  LOGIN
  SECURE_NOTE
  API_KEY
  SSH_KEY
  DATABASE
  SERVER
  WIFI
  SOFTWARE_LICENSE
  OTHER
}

/// CredentialItem — METADATA ONLY (class B). Name, username, url, tags,
/// non-secret notes, which secret fields exist (keys only), whether a
/// TOTP seed exists, expiry/rotation, visibility. The secret is NOT here
/// (CredentialSecret, class A) — a contact principal can list a
/// CLIENT_VISIBLE item's metadata but can never SELECT its ciphertext.
/// The split IS the design; Prisma `omit` on the secret table is belt two.
/// Portal: persistent CLIENT_VISIBLE credentials are behind preference
/// vault.allowPortalCredentials (default OFF); a contact SUBMITTING a
/// credential (portal form, brokered write under the system principal,
/// forced clientId, visibility INTERNAL — always, C64, slice 96) is v1
/// (vault.allowContactSubmission, default on). Never in comments/email.
/// Offboarding: removing a member flags items they revealed in the last
/// 90 d as needsRotation (credential.rotation_flagged) — built slice 94,
/// which also counts copied, shared and typed secrets (§6.17's notes).
/// Search: name/username/url/tags only feed search_index (§6.19) — never
/// notes containing anything secret-shaped, never the secret.
/// SQL: CHECK (visibility <> 'CLIENT_VISIBLE' OR client_id IS NOT NULL);
///   CHECK (project_id IS NULL OR client_id IS NOT NULL).
/// scope=client (clientId nullable ⇒ tenant-internal, e.g. the agency's own logins)  rls=B (clientScoped; a projectId is a filter, not a portal gate — credentials never inherit portal_enabled because they are never a project surface in the portal)  ret=R2 (soft-delete 30 d then purge incl. secret + versions)  enc=none here (see CredentialSecret)
/// audit: credential.created | credential.updated | credential.deleted | credential.visibility_changed | credential.rotation_flagged | credential.exported
model CredentialItem {
  id              String         @id @default(uuid(7))
  tenantId        String
  clientId        String?                                // NULL = tenant-internal
  projectId       String?                                // filter/anchor only
  assetId         String?                                // → ClientAsset (tenantId, id) — "the login for this hosting"
  type            CredentialType
  name            String
  username        String?                                // non-secret by contract; put it in the blob if it must be secret
  url             String?
  tags            String[]       @default([])
  notes           String?                                // NON-SECRET notes; secret-shaped strings are refused by a heuristic + shown a warning
  secretFieldKeys String[]       @default([])             // e.g. ["password"] | ["apiKey","apiSecret"] — keys only
  hasTotp         Boolean        @default(false)
  expiresAt       DateTime?      @db.Timestamptz(6)      // feeds the Expirations feed
  rotateEveryDays Int?
  lastRotatedAt   DateTime?      @db.Timestamptz(6)
  needsRotation   Boolean        @default(false)         // offboarding / compromise flag
  compromisedAt   DateTime?      @db.Timestamptz(6)
  visibility      Visibility     @default(INTERNAL)
  sealedAt        DateTime?      @db.Timestamptz(6)      // slice 92: sealed for its client (C52 (e)); CHECKs: has a client, INTERNAL, not binned
  createdByMemberId String?
  updatedByMemberId String?
  submittedByContactId String?                           // attribution for portal submissions (brokered) — no FK (slice 96)
  submittedName   String?                                // the name AS SENT, frozen (slice 96) — the client's own list shows this
  archivedAt      DateTime?      @db.Timestamptz(6)
  deletedAt       DateTime?      @db.Timestamptz(6)
  createdAt       DateTime       @default(now()) @db.Timestamptz(6)
  updatedAt       DateTime       @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, clientId, visibility])
  @@index([tenantId, projectId])
  @@index([tenantId, assetId])
  @@index([tenantId, expiresAt])
  @@index([tenantId, needsRotation])
}

/// CredentialSecret — 1:1 with CredentialItem, CLASS A. The ciphertext.
/// secretCiphertext = v2-encrypted JSON of the type-specific fields
/// (AAD `tenantId:credential_secret:<credentialId>:secret`);
/// totpSecretCiphertext = the TOTP seed (AAD `…:totp_secret`); codes are
/// generated server-side and the seed is never returned. Prisma `omit`
/// on both columns globally; only reveal.ts selects them.
/// Reveal path: POST /api/vault/[id]/reveal|copy|totp →
/// requireAccess(credential:reveal ✦) → requireRecentMfa(vault.
/// stepUpMinutes = 10) → reveal budget (Upstash; in-Postgres counter
/// fallback, FAIL-CLOSED; vault.revealBudgetPerHour = 30) → decrypt ONE
/// field → record('credential.revealed' | 'copied' | 'totp_generated')
/// in the same tx → return. Reveal and Copy are separate calls.
/// portal_deny: a contact principal gets 0 rows here even when the item
/// is CLIENT_VISIBLE; a portal reveal (only when allowPortalCredentials)
/// runs under the system principal in vault/portal.ts after
/// authorizePortal() re-checks the item's visibility + client, and audits.
/// scope=tenant  rls=A (principalScoped)  ret=deleted with the item  enc=secretCiphertext,totpSecretCiphertext
/// audit: credential.revealed | credential.copied | credential.totp_generated
model CredentialSecret {
  credentialId         String   @id                        // → CredentialItem (tenantId, id)
  tenantId             String
  secretCiphertext     String                              // v2 ENCRYPTED JSON {password | apiKey, apiSecret | privateKey, passphrase | …}
  totpSecretCiphertext String?                             // v2 ENCRYPTED TOTP seed
  version              Int      @default(1)                // bumps on every secret change; CredentialVersion keeps the old one
  updatedByMemberId    String?
  updatedAt            DateTime @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, credentialId])
}

/// CredentialVersion — last N (default 10) previous ciphertexts for
/// "what was the old password". Same crypto, keyed on the version row.
/// scope=tenant  rls=A (principalScoped)  ret=deleted with the item  enc=secretCiphertext
model CredentialVersion {
  id               String   @id @default(uuid(7))
  tenantId         String
  credentialId     String
  version          Int
  secretCiphertext String                                  // v2 ENCRYPTED, AAD `tenantId:credential_version:<id>:secret`
  changedByMemberId String?
  createdAt        DateTime @default(now()) @db.Timestamptz(6)

  @@unique([tenantId, credentialId, version])
}

/// CredentialAccessGrant — OPTIONAL overlay: when any grant exists for an
/// item, access is restricted to grantees (checked in the service, not
/// RLS — RLS stays tenant + client + visibility). Default: none ⇒
/// permission + client scoping decide.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
model CredentialAccessGrant {
  tenantId     String
  credentialId String
  memberId     String
  grantedById  String?
  createdAt    DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, credentialId, memberId])
  @@index([tenantId, memberId])
}

/// CredentialShareLink — expiring, view-once share of ONE item.
/// Token = `<tenantId>.<random>`; ONLY the hash of the random part is
/// stored. Resolution: the route parses tenantId from the token, enters
/// `withTenant(tenantId, {type:'system'})` (NEVER withPlatform from a
/// portal/tenant route — ESLint import-boundary rule), looks up by hash,
/// then REQUIRES recipient = authenticated Contact of that client OR a
/// mandatory email OTP (requireEmailVerification default true), then
/// consumes the view ATOMICALLY: `UPDATE … SET view_count = view_count +
/// 1 WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND
/// view_count < max_views RETURNING *` + record('credential.share_viewed')
/// in the same tx (concurrency test: exactly one success). maxViews
/// default 1; TTL ≤ vault.shareLinkMaxTtlHours (168 = 7 d, hard cap);
/// preference vault.allowExternalShareLinks can disable the feature.
/// Passcode-only links, TOTP-in-link, browser extension: NOT in v1.
/// scope=tenant  rls=A (principalScoped)  ret=12 mo after expiry (evidence, hash only)  enc=none (hash at rest)
/// audit: credential.shared | credential.share_revoked | credential.share_viewed
model CredentialShareLink {
  id                       String    @id @default(uuid(7))
  tenantId                 String
  credentialId             String                          // → CredentialItem (tenantId, id)
  tokenHash                String    @unique                // sha256 of the random part
  recipientEmail           String?                         // lowercase; OTP target
  recipientContactId       String?                         // when shared to an authenticated contact
  requireEmailVerification Boolean   @default(true)
  includeUsername          Boolean   @default(true)
  includeTotpCode          Boolean   @default(false)       // one current code at view time, never the seed
  fields                   String[]  @default([])          // subset of secretFieldKeys to reveal
  expiresAt                DateTime  @db.Timestamptz(6)    // <= created + 7 d (CHECK via trigger against the preference cap)
  maxViews                 Int       @default(1)
  viewCount                Int       @default(0)
  lastViewedAt             DateTime? @db.Timestamptz(6)
  revokedAt                DateTime? @db.Timestamptz(6)
  createdByMemberId        String
  createdAt                DateTime  @default(now()) @db.Timestamptz(6)

  @@index([tenantId, credentialId])
  @@index([expiresAt])                                     // sweep (SYSTEM)
}

enum AssetType {
  DOMAIN
  HOSTING
  DNS_ZONE
  SSL_CERT
  EMAIL
  CMS_APP
  THIRD_PARTY_SERVICE
  LICENSE
  CUSTOM
}

enum AssetStatus {
  ACTIVE
  EXPIRING     // derived hint set by the nightly job (expiresAt within 30 d)
  EXPIRED
  RETIRED
}

/// ClientAsset — the asset registry: domains, hosting, DNS zones, SSL,
/// mailboxes, CMS/apps, third-party services, licences. `fields Json` is
/// zod-validated per type (registrar, nameservers, plan, cert issuer,
/// seats…). Feeds the Expirations feed; the continuity box auto-fills
/// its "systems & assets" section from these NON-SECRET rows at seal
/// time (the box stays pointer-only). RDAP/TLS auto-checks (AssetCheck)
/// are LATER.
/// scope=client  rls=B (clientScoped; projectId is a filter)  ret=R2  enc=none
/// audit: asset.created | asset.updated | asset.deleted
model ClientAsset {
  id            String      @id @default(uuid(7))
  tenantId      String
  clientId      String
  projectId     String?
  type          AssetType
  name          String
  provider      String?                                    // "Loopia", "Cloudflare", "Hetzner"…
  url           String?
  identifier    String?                                    // domain name, account id, cert serial…
  status        AssetStatus @default(ACTIVE)
  expiresAt     DateTime?   @db.Timestamptz(6)
  autoRenew     Boolean?
  renewalCost   Decimal?    @db.Decimal(12, 2)
  currency      String?     @db.Char(3)
  fields        Json?                                      // per-type, zod-validated
  notes         String?
  tags          String[]    @default([])
  visibility    Visibility  @default(INTERNAL)
  lastCheckedAt DateTime?   @db.Timestamptz(6)             // AssetCheck (later)
  checkStatus   String?                                    // AssetCheck (later)
  createdByMemberId String?
  archivedAt    DateTime?   @db.Timestamptz(6)
  createdAt     DateTime    @default(now()) @db.Timestamptz(6)
  updatedAt     DateTime    @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, id])
  @@index([tenantId, clientId, visibility])
  @@index([tenantId, projectId])
  @@index([tenantId, type, expiresAt])
  @@index([tenantId, expiresAt])                           // expirations feed
}

/// ExpirationReminderSent — dedupe for the Expirations feed reminders
/// (60/30/14/7/1 d before). *(BUILT slice 89 with `dueOn` in the key, a
/// tenant FK and a sweep for retention — the note above; this block is the
/// original spec.)* The feed itself is a computed UNION over
/// ClientAsset.expiresAt, CredentialItem.expiresAt, Service.renewsAt/
/// endsAt (later Contract.expiresAt) — no table. The unique IS the
/// dedupe (INSERT … ON CONFLICT DO NOTHING ⇒ already sent).
/// scope=tenant  rls=A (principalScoped)  ret=deleted with the subject  enc=none
/// audit: expiration.reminder_sent
model ExpirationReminderSent {
  tenantId    String
  subjectType String                                       // "ClientAsset" | "CredentialItem" | "Service" | "Contract"
  subjectId   String
  offsetDays  Int                                          // 60 | 30 | 14 | 7 | 1
  sentAt      DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, subjectType, subjectId, offsetDays])
}

/// AssetCheck [LATER — not 3V]: (tenantId, assetId, kind {RDAP, TLS,
/// DNS}, checkedAt, result Json, diffFromPrevious Json?) — nightly under
/// the system principal; processor rows for RDAP/TLS endpoints go into
/// SECURITY.md §9.2 when built.
```

**Reveal budget fallback.** Upstash EU is the primary limiter; when absent the in-Postgres counter (`tenant_id, member_id, hour_bucket`) is used and the endpoint **fails closed** if neither works — the vault is the one place the "no-op limiter" fallback of Phase 1b does not apply.

### 6.18 Notifications & email — Notification, Subscription, preferences, outbox, suppression *(added 2026-08-16 — plan §3.5; CORE infrastructure, never entitlement-gated (channels toggled by preference); lands Phase 2W with `notify.emit()`; digests/push/email-in Phase 5)*

**Amended 2026-09-06 (the `/inbox` + preferences slice — four things settled by building it):**

1. **A TEMPLATE KEY IS NOT A NOTIFICATION KIND.** `EmailOutbox.kind` was always documented as a *template key*, but the worker resolved it through `isNotificationKind()` and marked anything else DEAD. Mail exists that no fan-out produces — the 2T weekly self-reminder (D6), addressed to one person who asked for it, with no actor, no entity and no inbox row — so `src/notify/templates.ts` now owns the template registry (`EmailTemplateKey` = every `NotificationKind` **plus** the extras) and `isEmailTemplate()` is what the outbox checks. A kind still may not carry email behaviour without being INSTANT; a template may exist without a kind.
2. **`emailLevel` is a LADDER, honoured per kind.** Each emailing kind declares `email.atLevel` — the weakest level that still receives it (`comment.mentioned` → MENTIONS, `work_item.assigned` → PARTICIPATING) — and `emailAllowed(level, kind)` compares ranks `NONE < MENTIONS < PARTICIPATING < ALL`. `atLevel: "NONE"` is **not expressible in the type**: a level of NONE means no mail ever, and a kind that could override it would make the member's setting a suggestion. A receiver with no preference row gets the schema default PARTICIPATING, so an unwritten row and a written default are the same answer. **The in-app row is never gated** — an assignment you cannot see is work you never find out about.
3. **`perKind` is the extension point, and the weekly reminder uses it.** The 2T D6 opt-in lives at `perKind["time.weekly_reminder"].email === true` — no column, no migration. It is OPT-IN: absent, `{}`, `false` and any truthy-but-not-`true` value all mean off. Writes MERGE into whatever `perKind` holds, so a setting a newer deploy wrote is never dropped by an older one.
4. **`Notification.id` must be UUIDv7** (`notify.emit` calls `newId()`, not `randomUUID()`), because `/inbox` pages on it. `created_at` is `timestamptz(6)` defaulted to `now()` — transaction start, to the microsecond — and Prisma hands it back as a millisecond `Date`, so a cursor built from one skips every row stamped inside that millisecond. Rows emitted in one transaction share the stamp exactly, so a batch straddling a page boundary vanished. The id is the only total order that round-trips.
5. **A kind's `audience` names who RECEIVES, not who CAUSED it** *(added 2026-09-21, Phase 3 slice 6a)*. `work_item.request_received` is the first kind where the two differ: a CONTACT submits the request and MEMBERS are told. It is therefore a MEMBER kind and must NOT carry `clientVisibleOnly` — that flag is required on every CONTACT-audience kind and claims the fan-out runs from a client-visible fact for a client's benefit, which is the opposite of what this one does. It is the **third INSTANT kind**, after assignment and mention: a request is the only thing a client can put on an agency's board, and an agency that learns about it in Friday's digest has a client who was ignored all week. It mails at PARTICIPATING and never at MENTIONS, because it names nobody. Receivers were the project's `MemberProject` members plus its lead, and a project with neither told nobody; ~~recorded as owed~~ closed by slice 142 (item 15 below). The notification carries **no actor**: `emit` only knows how to name a member.

**Amended 2026-10-07 (Phase 5 slice 100 — the team's summary email and the workspace's reply address; founder decision C68 (b)–(i); no migration):**

6. **THE MEMBER SUMMARY IS BUILT** (`src/notify/digest.ts` — the pure rules; `src/jobs/digests.ts` — the hourly job). `NotificationPreference.digestCadence` / `digestHour` / `digestWeekday` are now READ (and offered on `/settings/notifications`); the schema defaults are the decision — every day at 08:00 in the member's own zone (`pref.timezone` → `Member.timezone` → the workspace's `ui.timezone`). **It counts EVERYTHING that arrived since the member's last summary and is still unread — what they were already mailed about at once included** (C68 (h): an overview; the email level decides only what is mailed the moment it happens; `emailLevel = NONE` still means no mail at all). It says HOW MANY per kind and links — no client, project, task or workspace name (C68 (e), ARC-09); every kind has an exhaustive line (`SUMMARY_LINES`). **Timing:** one outbox row per member per period (`digest:member:<id>:<YYYY-MM-DD>` daily, `…:<YYYY>-W<ww>` weekly), and ONLY in the three hours after its time (`DIGEST_CATCH_UP_HOURS`; `periodDueNow` also looks at the period three hours back, so a 23:00 summary is due until 02:00 and a Sunday-evening weekly one past the ISO week's end) — a summary is conditional on there being news, so a missed morning must never become an afternoon mail (slice 100's design review). **What it counts:** the member's own rows, unread, unarchived, not snoozed past now, created from the member's LAST summary row's `createdAt` while that is within two periods (a missed morning or an hour moved later keeps the chain; `digestSince`), else from a minute before the previous period's time (a first summary, or after summaries were off a while: one period, never months) up to ONE MINUTE before the moment it is made (`DIGEST_SETTLE_MS`: a row stamped just before the read and committed just after it is the next summary's), the row's own `createdAt` and `sendAfter` being that instant (`digestSince`); at most 500. The row carries the ids and, in `params`, only the summary's time (`dueAt`); **the outbox re-counts the linked rows still unread at SEND** (bodies at send time), under the row's own receiver, and marks the row SKIPPED when none is left — or when the member is no longer ACTIVE, the workspace no longer sending, their email level or summary set to none since, or it is more than FOUR hours past the summary's time — its three catch-up hours and one of grace for the next hourly drain, `DIGEST_SEND_GRACE_HOURS` (the code review's lows: no summary to someone who opted out after it was made, none hours late after a retrying transport). **A summary DROPPED that way is tagged (`lastError` `digest:late` / `digest:unwanted`) and is NOT a link in the chain** — the next counts from the summary before it (one skipped because all of it had been read still chains: it lost nothing). The weekly previous time is the summary's local date minus seven days on the wall clock (a 168-hour subtraction landed in the same ISO week at a clock-change week's edge). *Recorded residual:* the only drain today is `POST /api/jobs/run`'s, 50 rows a kick; more than ~150 summaries sharing one local hour would overflow past their four hours and be dropped — their rows then reach the next summary only while the chain's two-period reach holds. Settle the drain's frequency with Vercel Cron and Amazon SES, before summaries go to real inboxes. **A summary stamps NO `emailedAt`**: that column still means "the mail about THIS one notification went"; summaries chain by time instead. Workspaces SUSPENDED, OFFBOARDING or CLOSED get none. Counting runs under the tenant's SYSTEM principal — equivalent to the receiver's here, because it reads nothing but per-kind counts of the receiver's OWN rows (the inbox shows the same rows); the CLIENT summary (the next slice) stays under the portal role. **RFC 8058 one-click unsubscribe is NOT in this slice:** a member has `/settings/notifications`, linked from every summary's footer; the one-click header lands with the client summary, whose readers have no settings page (`unsubscribeTokenHash` still unused).
7. **THE 2T WEEKLY TIME REMINDER NO LONGER READS `digestWeekday` / `digestHour`** — those are the summary's now; the reminder is always Monday 08:00 in the member's zone (nothing had ever written those columns). Both it and the summary now take the hour on the WALL CLOCK of the day (`localHourInstant`, src/lib/duration.ts): "local midnight + N hours" put 08:00 at 07:00 or 09:00 on Europe's clock-change Sundays.
8. **THE WORKSPACE'S REPLY ADDRESS** (C68 (c), (f), (i); `src/notify/reply-address.ts`, read half `reply-address-resolve.ts`). Two `TenantPreference` rows, no new table: `mail.replyTo` = `{ email, confirmedAt, requestedByMemberId }` and `mail.replyToPending` = `{ email, tokenHash, requestedAt, expiresAt (+7 d), requestedByMemberId }` — never in `TenantPreferences`' typed view nor the preference writer's patch schema, so nothing writes `mail.replyTo` but a confirmation. `settings:edit` asks, **with a fresh second factor** (C68 (k), `requireRecentMfa` in the ✦ window; 5 mails / workspace / day, then 3 / recipient / day, both spent before the platform-wide suppression lookup so a different answer for a suppressed address costs a request; `allowStrict`); a confirmation mail that cannot be sent removes its pending row and audits `reply_address.request_cancelled` `{reason: "mail_failed"}`; the link `/reply-address/<tenantId>.<32 random bytes>` (sha256 at rest) is mailed straight to the transport after commit — never the outbox, whose params live 90 days; the public page changes nothing on GET and confirms on a press, under the tenant's SYSTEM principal with the pending row locked (`lockTimeoutMs`), only while the member who asked is still ACTIVE with `settings:edit`; on confirmation every ACTIVE OWNER is mailed a security notice (`workspace.reply_address_changed`, whatever their level). **A workspace's mail carries `Reply-To`** = the confirmed address, else its earliest-made active owner's: every outbox mail (resolved once per workspace per drain) and the member invitation (its acceptance checks the signed-in user's own address, so a quoted link opens nothing). **Not carried:** mail that carries a client's LIVE link or code (C68 (j) — the portal password reset, the portal invitation, the codes that open a client's logins, a share link's code: a reply quoting it would put it in the agency's mailbox; the four send sites never resolve one, pinned by `reply-address-resolve.test.ts`); the security notices to a workspace's own members (`MAIL_WITHOUT_REPLY_TO`: the reply-address notice, the export notice, the door alarm's owners' mail, the sealed asks' notices — a reply there would reach the address an admin may have set); mail about a person's Fortleva ACCOUNT (a member-plane `User` is global — password reset, address confirmation, authenticator replaced, an owner's two-factor reset / sign-out); the confirmation mail itself; platform mail.

**Amended 2026-10-07 (late night — Phase 5 slice 101, the clients' weekly summary; founder decision C69 (a)–(d); no migration):**

9. **THE CLIENTS' WEEKLY SUMMARY IS BUILT** (`src/notify/client-digest.ts` — the pure rules and copy; `src/portal/weekly-summary.ts` — what it counts; `src/jobs/client-digests.ts` — the hourly job; the outbox's `digest.contact` branch). **Who:** every contact with portal access — `portalStatus = ACTIVE` and invited, `authorizePortal`'s own admission (C69 (b)) — at a client the agency has NOT archived (archiving leaves portal access as it was, and a finished relationship must not be told "1 thing waiting for your sign-off" every Monday for ever), whose address is not suppressed, who has not stopped their own, in a workspace still sending whose switch `mail.clientSummary` (a `TenantPreference`, default TRUE, C69 (d)) is on. **When:** Monday 08:00 in the WORKSPACE's zone (`ui.timezone`), only in the three hours after it (`periodDueNow`); one outbox row per person per ISO week (`digest:contact:<contactId>:<YYYY-Www>`); "new" chains from the person's last summary exactly as the team's does (`digestSince`, dropped rows excluded), else one week back. **What:** NEW in `[since, until)` — updates published (`listPortalUpdates`, the Updates switch followed, with a new `publishedSince` narrowing), tasks the agency replied on and the client has not answered (`listPortalAgencyReplies`), files that came to them (`listPortalDocuments`'s `cameAt`: the later of the day it was shared and its newest version's day; *until slice 152 only the version's day, so a file shared long after its upload was never new*), and, *since slice 152*, their company's requests that were answered and those that are done (`listPortalTasks` with `requestsAnsweredWithin`, and with `doneWithin` and `requestsOnly`); WAITING now, however old — versions and deliverables waiting for THIS person's sign-off (empty for a helper), tasks given to them and not ticked (`isWaitingOnYou`, moved to `@/modules/work` so the job and the portal share it; whatever the Tasks switch says, C47b), logins the agency asked them for (`countPortalLoginAsks`). It goes when anything is new OR anything waits (C69 (c) — unlike the team's), never when neither; it says HOW MANY and links — no project, task or file name (C68 (e)); the agency's own name stands in it since slice 151 (C119 (a)). **AS THE PERSON:** every count is the portal's OWN projection, called with a principal from `synthesiseContactPrincipal` (a caller, not a third builder — `portal-view-as.test.ts`'s set stays two), so each runs under the contact principal where `portal_gate` decides; an `AuthzError` counts zero, any other error fails that person's row (never a mail of zeros). The job counts only to decide there is something to say; the row carries TIMES only (`params = { dueAt, since, until }`) and the **outbox counts again at send** through the same function (the design review's medium: an hour or more can pass), after re-checking the person (active, invited, client not archived, the address it was made for), their own stop, the workspace's status and switch, and lateness (`dueAt` + 4 h) — a drop is tagged `digest:unwanted` / `digest:late` and is not a chain link; nothing left to say is SKIPPED untagged. The mail carries the workspace's reply address (C68 (c)). **The stop link (RFC 8058):** `<tenantId>.<contactId>.<HMAC-SHA256>` under `clientSummaryLinkKey` (`src/notify/client-mail-token.ts`; item 19 says what else it carries since slice 152) — stateless, so every old mail's link keeps working; the mail's `List-Unsubscribe` header points at `/api/client-summary/unsubscribe/<token>` (POST `List-Unsubscribe=One-Click` stops; GET redirects to the page) and its body at `/portal/unsubscribe/<token>` (changes nothing on GET; Stop with the link alone, **Start again only for the person signed in to their own portal** — the summary carries the agency's reply address, so a quoted link can reach the agency's mailbox, and C69 says nobody at the agency may start it for them). The setting is the person's own `NotificationPreference` row (`receiverType CONTACT`, `digestCadence = NONE` = stopped; no row = on), written under the tenant's SYSTEM principal behind a per-person advisory lock, idempotent, audited `contact.summary_stopped|started` (actor SYSTEM, target the Contact, metadata `{ via: one_click | page }`); deleting a contact deletes it. **Not used, and why:** `notification_preference.unsubscribe_token_hash` (a stored random token cannot be put into next week's mail again, and minting one each week would kill the link in every older mail); `EmailSuppression` with reason `UNSUBSCRIBED` (it blocks EVERY mail to the address — the portal's password reset, an invitation, a login asked of them — not only this summary). **Capacity:** `POST /api/jobs/run` now drains until a pass claims less than its batch — at most ten passes of 50 inside a minute — because every client person of a zone is due in the same Monday hour; past 500 a kick, the rest waits for the next kick and is dropped four hours after its time. **Cost:** about ten short transactions per person per count, in sequence — at enqueue (repeated in each catch-up run for a person with nothing to say) and again at send; batching per (client, profile) is the lever when it is wanted. **Owed:** the SES transport must DKIM-sign `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058 §4); ~~the portal has no profile menu yet, so a person who stopped it starts it again only from an old mail's link (signed in)~~ *(slice 152: `/portal/emails`, item 19)*.

**Amended 2026-10-08 (Phase 5 slice 103, real email sending; founder decision C71 (a), (d)–(f); no migration):**

10. **`EmailSuppression` HAS ITS WRITER, AND EVERY SEND READS IT.** Amazon SES reports a **Permanent** bounce or a **complaint** (a spam report — `complaintFeedbackType` absent, `abuse`, `fraud` or `other`; never `not-spam`, `auth-failure` or `virus`) to an SNS topic; `POST /api/mail-feedback` (`src/mailer/feedback-handler.ts`) accepts a message only when AWS signed it (version 2), it came from OUR topic, it is fresh (≤ 3 h by its signed timestamp), and the mail it describes was sent by OUR account (`mail.sendingAccountId`); what is blocked is the mail's ONE recipient (`mail.destination`; a mail with any other number of recipients is refused — Fortleva sends one), never the address the report names (a bounce's address is the remote server's `Final-Recipient`, which a forger writes: the security review's HIGH, then the fix-pass review's refinement), a bounce only when a reported recipient FAILED (action `failed`, status 5.x.x) and of subtype `General`, `NoEmail` or `OnAccountSuppressionList` (never SES's global `Suppressed` list); and `recordMailFeedback` (`src/jobs/mail-feedback.ts`, under `withPlatform` — `app_runtime` still holds SELECT alone) inserts `HARD_BOUNCE` / `COMPLAINT` with `source = 'ses-sns'`, **the first reason standing** (`skipDuplicates`). Transient and undetermined bounces block nothing. **`send()` asks the list before EVERY message** (`isAddressSuppressed`, the sixth narrow entry point of `@/db`) — direct sends included: a blocked address gets no password reset, sign-in code or invitation from any workspace (C71 (e)); the outbox marks a row blocked between its claim and its send `SUPPRESSED`. **Only support lifts a block**, through the audited `scripts/lift-mail-block.ts` (`liftMailBlock`, `src/jobs/lift-mail-block.ts` — no product code may import it, pinned; C71 (f), RUNBOOK §8). A page that wants to know asks through its own transaction (`undeliverableAmong`, `src/notify/undeliverable.ts`) for the note "Emails to this address aren't being delivered" (C71 (d), UI.md). **`UNSUBSCRIBED` must never be written here**: the enum value predates this slice and nothing writes it; since every row stops ALL mail, an unsubscribe from one stream (the clients' weekly summary, RFC 8058) is a PREFERENCE (`NotificationPreference`), never a suppression — writing one here would silently stop that person's password resets. **Retention and erasure**: a row is kept while the block stands — indefinitely, under the platform's legitimate interest in the shared sending reputation (an address that bounced or complained must not be mailed again by any workspace); it holds the address and nothing else about the person, it belongs to no tenant, so it is in no tenant's export and is NOT removed by a contact's, member's or tenant's erasure (the address may belong to someone else's people too) — support lifts it on the person's own request. `EmailOutbox.sesMessageId` / `configSet` stay unwritten (recorded: nothing reads them yet).

**Amended 2026-10-08 (Phase 5 slice 104, inbox polish; founder decision C72 (c), (d), (f); migration `20261008160000_notification_reason`, DDL only):**

11. **`Notification.reason` — WHY IT REACHED THEM.** A nullable TEXT column held to a closed set by `notification_reason_known`: `MENTIONED` (slice 125, first — the most specific) · `ASSIGNEE` · `REQUESTER` · `PROJECT_LEAD` · `PROJECT_MEMBER` · `CLIENT_MEMBER` · `BUDGET_WATCHER` · `VAULT_ACCESS` · `INVOICE_ACCESS` · `REPORT_ACCESS` · `OWNER`, and only on a MEMBER row (a contact row carries none). NULL on every row written before the column existed — the inbox draws no tag for it. Written once by `notify.emit`, whose `receivers` is now a REQUIRED `Map<memberId, reason>`, so every call site decided (`src/notify/reasons.ts`: when someone qualifies twice the more specific wins — the order above). The runtime role's column-level UPDATE grant (`read_at, archived_at, snoozed_till`) does not include it, so a reason cannot be changed after the fact by anyone the app runs as. A new reason is a migration that widens the CHECK (MENTIONED: 20261029090000); `inbox-polish.dbtest.ts` fails if the code's list and the CHECK drift. The day groups (C72 (c)) are NOT stored: the page decides them from `created_at` in the member's zone and the workspace's week start (`src/notify/inbox-groups.ts`), clamped so they never go back up the list.
12. **R4's notification rule is BUILT** — the daily `notification-retention` job (`src/jobs/notification-retention.ts`): a row more than 90 days old — counted from the later of `created_at` and `snoozed_till` — or beyond its receiver's newest 500 (by id) is archived, and marked read, by the tenant's SYSTEM principal through the same column grant a member's archive uses (no audit row, as a member's own archive writes none); a row snoozed into the future is never archived. An archived row is DELETED 12 months after `archived_at`, also by the tenant's SYSTEM principal — and the DATABASE holds that line (migration `20261008180000_notification_retention_delete`, the vault's pattern): `app_runtime` gains DELETE on `notification`, `retention_delete` (RESTRICTIVE) lets only SYSTEM delete and only a row whose `archived_at` is more than 12 months old on the database's clock (a receiver may write its own `archived_at` through the column grant, so it could backdate only its OWN row into a delete; the app writes only the present), and `portal_delete_deny` shuts contacts out, so the contact census does not change. A member has no delete verb and the database agrees. **A refused delete is silent** (0 rows under RLS, no longer "permission denied"): R4's "contact-receiver rows deleted with the contact", when it is built, must run as SYSTEM or through the platform door, or it will delete nothing without saying so. Neither half writes an audit row (a member's own archive writes none; the vault's share-link records go unaudited the same way); counts are returned and logged. *(The first cut deleted through `withPlatform`, which TENANCY §12 forbids for tenant rows and which wrote a "delete" audit row into every active tenant's log on every run — found by the slice's code and security reviews.)* A member who restores a row older than 90 days sees it filed again by the next run (recorded, C72 (f)).
13. **QUIET HOURS ARE BUILT** (Phase 5 slice 105, founder decision C73 (e), (f), (h); migration `20261008200000_update_layouts_quiet_hours`). `NotificationPreference.quietHoursFrom` / `quietHoursTo` (whole local hours, `from` inclusive, `to` exclusive — 19 → 7 spans midnight) have their first writer and readers; NEW `quietWeekends` adds all of Saturday and Sunday (allowed without hours). The CHECK `notification_preference_quiet_hours`: both NULL ("off") or both 0–23 and DIFFERENT. Read on the member's own wall clock — the summary's three fallbacks, now one helper (`src/notify/zone.ts`): the preference's `timezone`, the member's, the workspace's (`workspaceTimezoneOf` from a raw `ui.timezone` row, the reading `materializePreferences` makes — the design review's HIGH: the platform drain had no tenant-filtered way to it). The rule is pure (`src/notify/quiet-hours.ts`: `isQuietAt`, `quietRelease` — the first instant after which is not quiet, found among local midnights and `to` hours, DST-safe). **Only WORK email waits**: a catalog kind with an `email` block, to a MEMBER (`isWorkMail`, `src/notify/work-mail.ts`) — exactly what `notify.emit` enqueues; security notices, codes, resets, invitations, the summaries and the weekly self-reminder go under their own template keys and are never held. Three places ask: **`notify.emit`** times a mail that would leave inside them for their end (`send_after`) and marks it **`EmailOutbox.quietHeld`** (new); **the drain**, inside its claim, per work row — still WANTED (the member ACTIVE, the workspace in `DIGEST_SENDING_TENANT_STATUSES`, the member's address still the one the row was made for — the security review's nit — and the email level at SEND letting the kind through — a level turned down since is honoured; the design review's M5), QUIET NOW (back to QUEUED until the end, `held` in the drain's counts), SEEN while held (every notification behind a held row read, archived or snoozed for later → SKIPPED, C73 (e), (h): "already opened" means seen in the INBOX — opening the task elsewhere marks nothing read), and a held `project_update.due` OVERTAKEN (a NEWER reminder for the same project has reached the same member since, or a post that counts — `lastCountingPostAt`'s rule — was published after it: the design review's M4; never "the workspace's day changed", which would drop every reminder of a member whose quiet hours end after the workspace's midnight — the code review's L4) → SKIPPED, `lastError` naming which (`WORK_MAIL_SKIPPED`); **saving the setting** (`updateOwnPreferences`) re-times the member's own QUEUED held rows to the new end, or now. The inbox is never gated. Recorded, not built: a change of zone on `/account` or of the workspace's does not re-time what waits (L11); re-timing to "now" can send a held assignment a moment inside its two-minute wait.
14. **PHONE AND BROWSER NOTIFICATIONS ARE BUILT** (Phase 5 slice 106, founder decision C74 (a)–(k); migration `20261008220000_web_push`; ARC-25 Stage B). `PushSubscription` (above; class A + RESTRICTIVE `own_device`: a member reads and writes only their own rows, the tenant's SYSTEM principal all of them, nobody else any — not a colleague, not an owner, not `platform_admin`; an impersonating operator, who would run as the member's own principal, is refused by the application before turning a device on, re-linking or removing one — it may see the labels and dates, as the page does) and two columns. **`NotificationPreference.pushLevel`** — the phone's OWN level on the email ladder (C74 (b)), PARTICIPATING by default. **`Notification.pushedAt` — the push ledger**: the drain claims a notification by stamping it (`UPDATE … SET pushed_at … FOR UPDATE SKIP LOCKED`), whatever it then decides, so a push is AT MOST ONCE; what a pass claimed and never started sending is handed back where the stamp is still that claim's. Only the SYSTEM principal may set or clear it (`notification_pushed_at_guard`, BEFORE INSERT OR UPDATE OF; a connection with no principal — the platform/owner role — is not judged); the column-level UPDATE grant is what lets the drain do it under RLS. A partial index `notification_push_due (tenant_id, created_at) WHERE class = 'INSTANT' AND receiver_type = 'MEMBER'` serves the claim — deliberately NOT on `pushed_at`: a predicate naming it would make every claim and release a non-HOT update across all of `notification`'s indexes, and rows whose receiver has no device are never stamped anyway. **What may push**: every kind that may email (`isWorkMail`), plus the owners' logins alarm (C74 (i)); at once — no two-minute wait (C74 (h)); for FIFTEEN MINUTES, then never (`PUSH_WINDOW_MINUTES`). **Who gets it**: the receiver's devices made under this server's key whose sign-in is alive (C74 (d)) — on a browser where two members' rows look alive, only the most recently linked. **Whether**: `pushVerdict` (`src/push/verdict.ts`) — the member ACTIVE, the workspace sending, the phone level, NOT quiet when the notification was made NOR now (C74 (c): dropped, never sent later), not already seen in the inbox; the push service may hold it only until the window ends or the member's quiet time begins, that bound rounded DOWN to five minutes so the TTL the vendor sees does not spell out the member's schedule (`pushTtlSeconds`). **What it says**: the inbox's own kind line in the member's language, title "Fortleva", tap → `/inbox/open/<id>` (C74 (a)), encrypted end to end for the device (RFC 8291) — every payload PADDED to one constant size (512 bytes), so its length does not tell the vendor which kind of event it is — and signed with our VAPID key (RFC 8292). **The answer** (`classifyPushStatus`): delivered resets the refusal count; 404/410 deletes the row; other 4xx and 3xx count, three in a row delete; 401/403/406/429/5xx/timeouts are the vendor's or our own trouble and count for nothing (the design review's M3; the first cut counted 401/403/406 and both code reviews caught it). *(Slice 146, migration `20261226210000_push_signature_refused`, one column:)* a no to our own SIGNATURE (401/403) is noted on the device, `refused_at`, until its service takes a push for it again or its member turns it on anew. The timers' sweep reads it from the devices, whoever met it, and tells whoever runs Fortleva which SERVICE refuses us (`servicesRefusingUs`, `src/jobs/push-sweep.ts`): one that said no within three hours and has taken none of our pushes since, for whichever device. The count is never written from a snapshot: all-transient leaves it alone, refusals INCREMENT, a delivery sets it to the refusals after it. **A new sign-in on a browser ends a DIFFERENT person's session the browser still carried** (C74 (l), `src/auth/replaced-session.ts`) — so a shared browser stops showing the previous person's notifications at once. **Who sends**: a KICK after the request that made the notification (`after()`, only its own ids, at most two at once per process, nothing outside a request) and the jobs route's sweep (the backstop, then housekeeping: a member no longer ACTIVE, or dormant 90 days → deleted). No audit row for the drain's work, nor for a device re-linked to a new sign-in (C74 (k)); `push_device.added` / `push_device.removed` record the member's own turn-on and removal.

**Amended 2026-12-26 (slice 142; founder decision C117; migration `20261226090000_notification_snooze_holds_no_key`, DDL only):**

15. **SOMEBODY AT THE AGENCY ALWAYS HEARS** (`src/notify/who-hears.ts`, `whoHears`). Who is told of a client's request, their comment, "I've done my part", an answer to a sign-off, a budget's threshold, an update that is due, and a scheduled one that could not go out and that whoever scheduled it can no longer send (beside them, while they are ACTIVE). Step by step, and only the first step that has somebody: (0) whoever the event names, each name a step of its own — the task's assignee; a budget's own list, then its project's lead alone; the lead an update is due from, alone too (C70 (a)); (1) the project's LEAD, together with everyone assigned to the project or, when nobody has been put on it, everyone assigned to its client; (2) the ACTIVE owners. A step counts only the people who can OPEN what they are told about (`membersWhoCan`, `src/authz/authorize.ts`: ACTIVE, every code its page asks, the project or the client in reach), so somebody who has left, or lost the right, hands over to the next step instead of ending the search. Whether the module is open is the same for everyone and never decides WHO: with Work closed nobody is reminded of an update, with Time closed no budget is checked (nothing is spent: one still past its threshold when Time is back is said then), and a client's answer about a file is told even while Files are switched off, as a row that opens nothing. The reasons are the ones above: the client's people read `CLIENT_MEMBER`, the owners `OWNER`. Every announcer runs it as SYSTEM, in the transaction that writes the notification. Whoever makes a project LEADS it (`insertProject`), so step 1 has a name from the first day. NOT this rule: a login a client hands over (`submission-receivers.ts`) and the renewal reminders, which tell the owners ALWAYS (C57, C64), and a contract's answer, which goes to whoever sent it, else the owners (C85 (f)).
16. **OPENING A NOTIFICATION MARKS IT READ** — its link on `/inbox` and on Home's card (`inbox/notification-link.tsx`), as a tapped push has since slice 106 (`inbox/open/[id]`), and as the link in the notification's own mail has since slice 153 (`src/notify/open-path.ts`): it used to lead past the notification, which then stood unread and swallowed the next one about the same thing. The mail's link also names the page it is about, for a colleague it is forwarded to, who has no such notification. A mail about several, or about none, leads to the page it is about. The mark goes out beside the navigation and never holds it up. A row still PARKED by a snooze is left as it is (`markOpened`): it comes back when it said it would. **And it silences nothing meanwhile**: `notification_dedupe_unread`, which folds a repeat into the row that stands unread, holds only a row that carries no snooze, so more news of the same thing gets a row of its own, with its mail and its push — whoever caused it, a client or a colleague. One that has come back keeps its `snoozed_till`, so it holds no key either: each snooze leaves room for one row more about the same thing, and the summary mail counts them as one (`src/jobs/outbox.ts`). A row that carries no snooze is not made unread again, nor a snoozed one woken early, beside another unread one about the same thing that carries none either: the member is told so (`NOTIFICATION_SAME_UNREAD`).

**Amended 2026-12-26 (slice 146; founder decision C117; its one migration is item 14's):**

17. **HOW LONG A MAIL IS TRIED, AND WHO HEARS THAT IT WAS GIVEN UP** (`TRIES`, `src/jobs/outbox.ts`; `src/notify/given-up.ts`). A mail REFUSED for its one address (`isRecipientRefusal`) is tried eight times, about two hours. Everything else that fails (the mail service, the network, our own code) is tried for THREE DAYS: after 1, 2, 4, 8, 16 and 32 minutes, then every hour, 78 tries. One that was sent and NEVER ANSWERED may have arrived, so such a try counts for ten. Three failures in a row say that the service is down and end the pass; the mails it had not come to count as tried in vain with them, and come before the three the next time, in the order they stood in (`failUntried`). A colleague's mail that a failed try delayed is asked like one their quiet hours held (item 13): already seen in the inbox, it is SKIPPED. What is given up becomes `DEAD`, and after the pass the workspace's ACTIVE owners get one line in the inbox, `mail.given_up` (COALESCED, reason `OWNER`; no mail and no push; one while unread). A notice that could not be written then is written by the hourly run (`src/jobs/given-up-notices.ts`), to each owner who has not been told since the last mail was given up: one with a notice that still stood in their inbox then has been. **Settings → Workspace lists those mails** for thirty days, to a holder of `settings:edit` who reaches every client: to whom, what about (the subject such a mail has, `mailSubject`; never what it said), when it was written, and the address it goes to now where that is another one. **"Send again"** asks of each what the worker asks (item 18) and says what came of it: back in the queue at the address its person has NOW, with `attempts = 1`; SKIPPED and off the list, when its person no longer has access, when it says what is over, or when it asks for a signature under a contract that names an address its signer no longer has, which has to be sent again itself (`NOT_SENT`); still in the list, when a client's person cannot sign in just now, themselves or because the portal is closed, or when nothing we send arrives at that address. Audited `email.sent_again` with how many went, and how many left the list for each of those three reasons, and no name. The two summaries and the weekly reminder to log one's time come again, and the next one says what still stands; what a client's mail of the same day (item 19) had to tell, Monday's summary says, and to whoever gets none the portal does. Given up, those four are told to nobody and stand in no list. Mail sent straight from a click (an invitation, a password reset, an issued invoice) was never in this queue.
18. **A MAIL IS ASKED ABOUT ONCE MORE BEFORE IT GOES** (`mailsNow`, `src/notify/late-mail.ts`; no lock, no write). In three days somebody leaves, an address changes, a contract is signed. So of every mail but a colleague's work mail (item 13), the summaries (items 6 and 9), a client's mail of the same day (item 19) and a published report's (`src/notify/report-mail.ts`), which have questions of their own, the worker asks, just before it is sent: does its person still have access (a colleague ACTIVE; a client's person ACTIVE, at a client that is not archived, in a workspace that is running and whose portal is open), and it goes to the address they have NOW; and, of the four kinds that are true only for a while, is it still so? The module that wrote it answers: the contract waits for a signature that its signer can give (`contractsStillOut`), some login is still asked of that person (`stillAskedForALogin`; by the person, for one mail stands for all the asks of half a day), the sealed logins are where the mail has them (`sealedMailsStillTrue`); and the reminder to log one's time is still wanted, in the week it was written in. "Was this you?" reaches a client's person whose access is PAUSED, or whose portal is closed, too, and says that it is. **A portal that is closed to everybody is waited for** (`closed`: the module is off, or the workspace has stopped), for nothing sends a contract's mail twice: such a mail is asked about again every hour, no try is counted, and after three days it is given up like any other (one of that age that somebody sends again is given up at the first asking if the portal is closed still). Of several asks or reminders to one person about one thing only the newest goes. What may not go is SKIPPED with the reason in `last_error`; a question that fails is a failed try. *(Slice 152:)* all the questions of a pass, these and the two mails to clients that are counted as they go, take at most HALF of the time it has, and the first of them is always asked: when they took all of it, the batch went back unsent and the next pass began with the same questions, so that no mail left for any workspace. What a pass hands back for want of time (`released`) counts towards a full batch, and the kick goes on with it while it has time. Deleting a client's person deletes the mails to them.

**Amended 2026-12-28 (slice 152; founder decision C119 (c); migration `20261228121000_news_to_clients`):**

19. **A CLIENT HEARS THE SAME DAY, IN ONE MAIL** (`portal.news`; `src/notify/client-news.ts`: when one goes and what it says; `src/jobs/client-news.ts`: who is owed one; `src/portal/day-news.ts`: what it counts). The agency answers, asks, shares. Half an hour after it has stopped, or two hours after it began however busy it still is, each person at the client gets ONE mail about all of it, so that five answers in a row are one mail. It goes from 07:00 and before 21:00 on the workspace's clock; on a Monday from 11:00 for whoever gets the week's summary (item 9) and has not had it that morning, because until then it may still be made, and would tell them the same (one that was held over from the night before waits for 11:00 all the same, and what comes meanwhile goes with the next). **What it tells, and tells once:** a reply on a task, something to approve, a task handed to them; a request of their company's answered or finished, an update, a file. It says how many of each and links; no task, project or file is named (ARC-09). What has a mail of its own is not in it: a contract, an invoice, a report, a login asked for. **Two halves.** The JOB looks at what was put to the workspace's clients in the last 24 hours and decides only THAT a mail is due. It may look wider than a mail tells, never narrower: an act it missed would be a mail that never goes. What the team wrote for itself first and showed the client later was put to them when it was shown. The OUTBOX counts, just before it sends, AS THE PERSON, through the portal's own projections (`countClientNews`; item 9's rule), and only what still stands: a question taken back, a reply they have answered and a file made private again are not told of, a file they are asked about is told of as that and not once more as a file, and with nothing left the mail is SKIPPED. The HOUR is asked again there: one that waited for the mail service, or for somebody to come by, goes back into the queue for the morning (`nextNewsHour`) instead of out at night, or on a Monday before the summary; and one that a Monday summary has overtaken is SKIPPED with `news:told_by_summary` once that summary has gone. Until then the summary may still be dropped for being late, having told nobody anything, so the mail is put back for ten minutes at a time. Its row carries two moments, `since` and `until`, and no word of what it is about. **New counts from** when their last such mail was made, whatever became of it (from where it BEGAN, when it was dropped because they were not to get it just then: it has told nobody), from their last Monday summary that was not dropped, or from the day they came in, whichever is latest. What is older than 24 hours is the summary's, except after such a mail that was closed in the last day: the next one goes on from there, however long ago that was, so that the days between are told of too. One on its way at a time per person, and none made while their Monday summary is; one run at a time per workspace (`lockClientNews`). It is not dropped for being late, as a summary is: what still stands when it is counted is worth saying. **Who:** item 9's people, less those who stopped it. **When each thing happened** the database keeps, by triggers: `Document.sharedAt`, `WorkItem.contactAskedAt` and `requestAnsweredAt`, and `sharedAt` on a comment or an update that was shown later than it was written; a file's versions, approvals and everything else have days of their own. **A portal that is switched on** tells at once of what was put into it in the last day, for those are the moments it goes by; what is older waits for the client's own visit, and what waits for an answer for Monday's summary. **The stop** is item 9's, for each of the two mails by itself, in the same row: `emailLevel = NONE` is no mail of the same day, `digestCadence = NONE` no summary; audited `contact.news_stopped|started`. The signed link says which mail it came with, and the mailbox's own button stops that one; the page it opens shows both. **`/portal/emails`**, at the foot of every page of the portal, is the same choice for whoever is signed in, and the way back for somebody who stopped both. Starting again is still only ever the person's own act. The workspace's switch is `mail.clientNews`, on by default. **Asked** by the light kick every five minutes, before it drains the mail, and by the hourly run as the first of its jobs, so that what it makes leaves with that very drain. It goes from workspace to workspace for half a minute at most, in an order drawn anew each time (`eachWorkspace`), so that it is never the same one that is left over; one that fails keeps nobody else waiting. **Cost:** a dozen indexed reads per workspace and kick, while somebody at a client has access; eight of the portal's reads for each mail that goes.

Supersedes the v0.1 §11 row "Notification/inbox model — v2". One seam: **`notify.emit(tx, {kind, receivers, entity, actor, params})`** called inside the same `withTenant` transaction as the write; it inserts `Notification` rows (fan-out honouring visibility and subscription level) and, for INSTANT kinds, `EmailOutbox` rows. A **static kind catalog** (TS module) fixes per kind: `audience {MEMBER, CONTACT}`, `class`, template, coalescing key; **every CONTACT-audience kind is `clientVisibleOnly`** and its fan-out runs from a CLIENT_VISIBLE fact — CI-tested. In 2W the only INSTANT email kinds are *assignment* (debounced 2 min, cancelled if read) and *mention*. The worker drains the outbox under `withPlatform({type:'system', job:'outbox'})` with `FOR UPDATE SKIP LOCKED` (Vercel Cron `*/2` on Pro + `after()` kick + manual `POST /api/jobs/run` for dev) through the existing `mailer` (dev outbox until SES production). One `job.run` audit event per run.

```prisma
// ───────────────────────────────────────────────────────────────────
// 6.18 NOTIFICATIONS & EMAIL (Phase 2W; Phase 5 additions) — CORE
// Folder: src/notify/{emit,catalog,fanout,outbox,digest}.ts (flat, core)
// ───────────────────────────────────────────────────────────────────

enum ReceiverType {
  MEMBER
  CONTACT
}

enum NotificationClass {
  INSTANT      // in-app + email now (assignment, mention, approval requested…)
  COALESCED    // in-app now, email folded into the next digest / per-item coalesce
  DIGEST_ONLY  // in-app only, digest mention
}

/// Notification — one row per receiver per event. params Json carries
/// IDS ONLY (entity ids, actor id) — the UI/email renders from live rows
/// under the RECEIVER's principal, so a notification can never leak a
/// fact the receiver cannot read now (a later visibility flip hides it).
/// dedupeKey collapses repeats (unique per receiver while unread, not
/// archived and carrying no snooze — item 16 above).
/// CONTACT rows: clientId REQUIRED; readable + updatable (readAt,
/// archivedAt ONLY — column-level GRANT + WITH CHECK) by the contact
/// under `receiver_type = 'CONTACT' AND receiver_id = app.principal_id AND
/// client_id = app.client_id` — this is the Notification entry in the
/// contact-writable census (§2.3). Member rows: portal_deny.
/// SQL: CHECK (receiver_type <> 'CONTACT' OR client_id IS NOT NULL);
///   partial index (tenant_id, receiver_type, receiver_id) WHERE read_at
///   IS NULL AND archived_at IS NULL — the unread badge; auto-archive at
///   500 per receiver / 90 d (§5).
/// scope=tenant (special principal-bound portal policy)  rls=B-special (see §2.3 table)  ret=R4 extended (§5)  enc=none
/// audit: notification.preference_changed (preferences only — deliveries themselves are not audit events)
model Notification {
  id           String            @id @default(uuid(7))
  tenantId     String
  receiverType ReceiverType
  receiverId   String                                     // Member.id | Contact.id (bound to app.principal_id for contacts)
  clientId     String?                                    // REQUIRED for CONTACT receivers (CHECK)
  projectId    String?
  kind         String                                     // catalog code, e.g. "work_item.assigned"
  class        NotificationClass @default(COALESCED)
  entityType   String                                     // "WorkItem" | "Comment" | "ProjectUpdate" | "Document" | …
  entityId     String
  actorType    ActorType?
  actorId      String?
  params       Json?                                      // ids only, zod-validated per kind
  dedupeKey    String?
  readAt       DateTime?         @db.Timestamptz(6)
  archivedAt   DateTime?         @db.Timestamptz(6)
  snoozedTill  DateTime?         @db.Timestamptz(6)
  emailedAt    DateTime?         @db.Timestamptz(6)       // set by the outbox worker
  pushedAt     DateTime?         @db.Timestamptz(6)       // slice 106: the push drain dealt with it (item 14); SYSTEM only
  createdAt    DateTime          @default(now()) @db.Timestamptz(6)

  @@index([tenantId, receiverType, receiverId, createdAt(sort: Desc)])
  @@index([tenantId, receiverType, receiverId, dedupeKey])
  @@index([tenantId, entityType, entityId])
}

/// Shared with WorkItemSubscriber (§6.14).
enum SubscriptionLevel {
  WATCH        // everything on the entity
  PARTICIPATE  // default when you touch it: assigned, commented, mentioned
  MUTED
}

/// Subscription — explicit per-entity subscription for entities other
/// than WorkItem (Project, ProjectUpdate, Document, Client…). Members
/// only in v1 (contacts are notified by capability + visibility rules,
/// not subscriptions).
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
model Subscription {
  tenantId   String
  memberId   String
  entityType String
  entityId   String
  level      SubscriptionLevel @default(PARTICIPATE)
  reason     String?                                      // "assigned" | "commented" | "manual"
  createdAt  DateTime @default(now()) @db.Timestamptz(6)

  @@id([tenantId, memberId, entityType, entityId])
  @@index([tenantId, entityType, entityId])
}

enum EmailLevel {
  ALL
  PARTICIPATING
  MENTIONS
  NONE
}

enum DigestCadence {
  NONE
  DAILY
  WEEKLY
}

/// NotificationPreference — per member (and, Phase 5, per contact for
/// the weekly client digest — a contact row is written by the system
/// principal on invite; contacts do not edit it in v1). Digest defaults:
/// member DAILY; client WEEKLY Monday 08:00 tenant TZ (skipped when
/// empty; RFC 8058 one-click unsubscribe). Quiet hours in `timezone`.
/// scope=tenant  rls=A (principalScoped)  ret=R2  enc=none
/// audit: notification.preference_changed
model NotificationPreference {
  id             String        @id @default(uuid(7))
  tenantId       String
  receiverType   ReceiverType  @default(MEMBER)
  receiverId     String
  emailLevel     EmailLevel    @default(PARTICIPATING)
  inAppLevel     EmailLevel    @default(ALL)
  digestCadence  DigestCadence @default(DAILY)
  digestHour     Int           @default(8)
  digestWeekday  Int?                                     // 1 = Monday (WEEKLY)
  quietHoursFrom Int?                                     // 0-23 local
  quietHoursTo   Int?
  quietWeekends  Boolean       @default(false)            // slice 105: all of Sat + Sun (item 13)
  pushLevel      EmailLevel    @default(PARTICIPATING)    // slice 106: the PHONE's own level (item 14)
  timezone       String?
  perKind        Json?                                    // { "<kind>": {email: bool, inApp: bool} }
  unsubscribeTokenHash String?                            // RFC 8058 one-click (digests)
  updatedAt      DateTime      @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, receiverType, receiverId])
}

enum EmailOutboxStatus {
  QUEUED
  SENDING     // lockedAt set; SKIP LOCKED worker owns it
  SENT
  FAILED      // tried in vain, tried again later (item 17)
  DEAD        // given up; the workspace's owners are told, and can send it again (item 17)
  SUPPRESSED  // recipient on EmailSuppression
  SKIPPED     // debounce cancelled it (e.g. assignment read within 2 min)
}

/// EmailOutbox — the Postgres outbox (ARC-21). idempotencyKey unique =
/// the whole exactly-once story (`<kind>:<notificationId>` or
/// `digest:<receiver>:<periodKey>`). params = template inputs (ids +
/// pre-rendered locale strings), nulled at 90 d; metadata kept 12 mo
/// (§5). Worker: `SELECT … WHERE status IN ('QUEUED','FAILED') AND
/// send_after <= now() ORDER BY send_after FOR UPDATE SKIP LOCKED LIMIT
/// 50` under withPlatform system; sends via mailer; SES messageId
/// stored; bounce/complaint SNS webhook (fra1) writes EmailSuppression.
/// scope=tenant  rls=A (principalScoped; worker runs cross-tenant under the platform system principal)  ret=R4 extended (§5)  enc=none
model EmailOutbox {
  id             String            @id @default(uuid(7))
  tenantId       String
  idempotencyKey String            @unique
  receiverType   ReceiverType
  receiverId     String
  toEmail        String                                   // lowercase snapshot at enqueue
  kind           String                                   // template key
  locale         String
  params         Json?                                    // nulled at 90 d
  notificationIds String[]         @default([])
  configSet      String?                                  // SES configuration set
  sendAfter      DateTime          @default(now()) @db.Timestamptz(6)  // debounce / digest scheduling / quiet hours
  quietHeld      Boolean           @default(false)    // slice 105: held by the receiver's quiet hours (item 13)
  status         EmailOutboxStatus @default(QUEUED)
  attempts       Int               @default(0)
  lastError      String?
  lockedAt       DateTime?         @db.Timestamptz(6)
  sentAt         DateTime?         @db.Timestamptz(6)
  sesMessageId   String?
  messageIdHeader String?                                 // for threading / reply-by-email (Phase 5)
  createdAt      DateTime          @default(now()) @db.Timestamptz(6)
  updatedAt      DateTime          @updatedAt @db.Timestamptz(6)

  @@index([status, sendAfter])                            // worker pick (cross-tenant, SYSTEM)
  @@index([tenantId, receiverType, receiverId, createdAt(sort: Desc)])
}

enum SuppressionReason {
  HARD_BOUNCE
  COMPLAINT
  UNSUBSCRIBED   // RFC 8058 / preference NONE
  MANUAL
}

/// EmailSuppression — GLOBAL (platform-owned): an address that bounced
/// or complained is never mailed again from any tenant (SES account
/// reputation is shared). Checked at enqueue and at send.
/// scope=platform  rls=P  ret=while suppressed  enc=none
model EmailSuppression {
  email     String            @id                          // lowercase
  reason    SuppressionReason
  source    String?                                        // "ses-sns" | "manual" | "unsubscribe"
  createdAt DateTime          @default(now()) @db.Timestamptz(6)
}

/// PushSubscription [Phase 5 slice 106 — BUILT; founder decision C74; item 14]
/// One browser (or installed app) that gets ONE member's phone and browser
/// notifications. What happened, never a name (src/push/payload.ts).
/// LIVE ONLY WHILE ITS SIGN-IN IS: sessionId has no FK; the drain sends only
/// while that session exists, is unexpired, is the member's own user's on the
/// member plane and is not impersonated. vapidKey = fingerprint of OUR key the
/// browser subscribed with — a server sends only to its own key's rows.
/// keysCiphertext = v2-encrypted {p256dh, auth} (§4). Deleted: by the member,
/// gone (404/410), 3 refusals, member not ACTIVE, dormant 90 days (§5).
/// scope=tenant  rls=A + RESTRICTIVE own_device  ret=SECURITY §10  enc=keysCiphertext
model PushSubscription {
  id             String    @id @default(uuid(7))
  tenantId       String
  memberId       String                                  // FK (tenantId, memberId) → Member ON DELETE CASCADE
  endpoint       String                                  // canonical href of one of the four push services (CHECK https + printable ASCII, ≤ 1024 bytes)
  keysCiphertext String                                  // v2 ENCRYPTED {p256dh, auth}
  vapidKey       String                                  // fingerprint of our VAPID public key at subscribe time
  label          String                                  // "Chrome · Android" — the browser's own claim (CHECK 1–80)
  sessionId      String                                  // the member-plane session it is live under (no FK)
  boundAt        DateTime  @db.Timestamptz(6)            // turned on, or last re-linked to a sign-in
  failCount      Int       @default(0)                   // consecutive refusals (CHECK ≥ 0)
  lastSentAt     DateTime? @db.Timestamptz(6)
  refusedAt      DateTime? @db.Timestamptz(6)            // its service last refused OUR signature; null once it takes a push for this device, or the device is turned on anew (slice 146)
  createdAt      DateTime  @default(now()) @db.Timestamptz(6)
  updatedAt      DateTime  @updatedAt @db.Timestamptz(6)

  @@unique([tenantId, memberId, endpoint])
}

/// InboundEmail [LATER — behind entitlement work.email_intake]: (id,
/// tenantId?, messageId @unique, fromEmail, toAddress (reply token /
/// intake address), subject, textBody, htmlBody?, rawFileObjectId?,
/// matchedEntityType/Id?, status {RECEIVED, MATCHED, CREATED, REJECTED,
/// SPAM}, receivedAt) — SES receiving in eu-central-1 (verify at build
/// time); raw MIME 30 d.
```

**Fan-out rules (tested):** an INTERNAL comment never notifies a contact; a CLIENT_VISIBLE change never emails another client's contacts; a digest built for a contact runs the same allow-listed projections under the contact principal and therefore cannot contain INTERNAL rows; suppression honoured at enqueue and send; assignment debounce cancels (`SKIPPED`) if read within 2 min.

### 6.19 Search — `search_index` *(added 2026-08-16 — plan §3.5; CORE; lands Phase 2W; hand-written DDL, thin Prisma read mapping)*

> *2026-10-13 (Phase 6 slice 115):* a client REPORT document is NEVER indexed — `search_feed_document()` treats a `kind = 'REPORT'` row as deleted (migration 20261022090000). The rule lives in that trigger function alone: any future backfill or rebuild of the index FROM `document` must skip `kind = 'REPORT'` too (the slice's security review's NIT-4).

Postgres FTS in one narrow, trigger-fed table under the same tenant + `portal_gate` policies as everything else. **Per-row `lang regconfig`** derived from `Tenant.defaultLocale` (later per-project/document language) — configs `fortleva_sv` (unaccent + `swedish_stem`) and `fortleva_en` (unaccent + `english_stem`), never Swedish-only (PLAN.md's "no two-language assumption" rule; nothing Naxdor-specific in schema). **No GIN/trgm indexes at v1**: under FORCE RLS a non-leakproof operator (`@@`, `%`) never becomes an index qual, so a GIN would be dead weight; the planner slices on `(tenant_id, project_id | client_id, updated_at)` btrees and filters — fine at agency scale, measured before any change. Modelling rule enforced by review: **no member-only free-text column on any entity that can be CLIENT_VISIBLE** (internal notes are their own INTERNAL rows), so the feed never has to redact inside a row.

```sql
-- 2W migration (hand-written; Prisma sees a read-only model `SearchIndex` mapped to this table)
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE TEXT SEARCH CONFIGURATION fortleva_sv ( COPY = swedish );
ALTER TEXT SEARCH CONFIGURATION fortleva_sv
  ALTER MAPPING FOR hword, hword_part, word WITH unaccent, swedish_stem;
CREATE TEXT SEARCH CONFIGURATION fortleva_en ( COPY = english );
ALTER TEXT SEARCH CONFIGURATION fortleva_en
  ALTER MAPPING FOR hword, hword_part, word WITH unaccent, english_stem;
-- (1b Neon spike decides whether unaccent-in-config or an IMMUTABLE
--  f_unaccent() wrapper is used inside the generated column; either
--  keeps to_tsvector(regconfig, text) IMMUTABLE, which a STORED
--  generated column requires. Result written into this migration.)

CREATE TABLE search_index (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL,
  entity_type        text NOT NULL,          -- 'WORK_ITEM' | 'COMMENT' | 'PROJECT_UPDATE' | 'DOCUMENT' | 'PROJECT' | 'CLIENT' | 'CONTACT' | 'CREDENTIAL_ITEM' | 'CLIENT_ASSET'
  entity_id          uuid NOT NULL,
  client_id          uuid,                   -- NULL = tenant-internal
  project_id         uuid,
  visibility         visibility NOT NULL DEFAULT 'INTERNAL',
  portal_enabled     boolean NOT NULL DEFAULT false,   -- projectScoped fan-out (§2.3) when project_id IS NOT NULL
  title              text NOT NULL,
  subtitle           text,                   -- e.g. 'ACME-12 · Acme site'
  body_text          text,                   -- <= 100k chars (trigger truncates)
  meta_text          text,                   -- tags, username, url, provider… (never a secret)
  lang               regconfig NOT NULL,     -- 'fortleva_sv' | 'fortleva_en' | … per row
  search             tsvector GENERATED ALWAYS AS (
                       setweight(to_tsvector(lang, coalesce(title, '')), 'A') ||
                       setweight(to_tsvector(lang, coalesce(subtitle, '') || ' ' || coalesce(meta_text, '')), 'B') ||
                       setweight(to_tsvector(lang, coalesce(body_text, '')), 'C')
                     ) STORED,
  state_category     state_category,         -- WORK_ITEM rows: for result chips + filters
  assignee_member_id uuid,                   -- WORK_ITEM rows: staff filter; STRIPPED from portal projections
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT search_index_client_visible_needs_client
    CHECK (visibility <> 'CLIENT_VISIBLE' OR client_id IS NOT NULL),
  CONSTRAINT search_index_entity_unique UNIQUE (tenant_id, entity_type, entity_id)
);
CREATE INDEX search_index_tenant_updated   ON search_index (tenant_id, updated_at DESC);
CREATE INDEX search_index_project_updated  ON search_index (tenant_id, project_id, updated_at DESC);
CREATE INDEX search_index_client_vis       ON search_index (tenant_id, client_id, visibility, updated_at DESC);
-- NO GIN on `search` at v1 (non-leakproof under FORCE RLS). Revisit only with a measurement.

ALTER TABLE search_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_index FORCE ROW LEVEL SECURITY;
-- tenant_isolation + portal_gate exactly per TENANCY.md §7.2 (three-term form when project_id IS NOT NULL,
-- two-term form otherwise — expressed as
--   client_id = app.client_id AND visibility = 'CLIENT_VISIBLE' AND (project_id IS NULL OR portal_enabled)).
GRANT SELECT, INSERT, UPDATE, DELETE ON search_index TO app_runtime;   -- writes come only from triggers/services in the same tx
```

**Feed.** `AFTER INSERT OR UPDATE OR DELETE` triggers on `work_item`, `comment`, `project_update`, `document`, `project`, `client`, `contact`, `credential_item` (name/username/url/tags only), `client_asset` upsert/delete their row **in the same transaction**. *(Corrected 2026-09-28, slice 74 review: the feeds that EXIST are `search_feed_work_item`, `search_feed_comment`, `search_feed_document`, `search_feed_project`, `search_feed_client` and `search_feed_contact`. `project_update` has no feed — a progress update is not indexed — and `credential_item` / `client_asset` are Phase 3V tables that do not exist yet. The index rows' `portal_enabled` is re-set directly by the portal fan-out's `search_index` leg and, since slice 74, by the switch's reconcile.)* *(2026-10-07, slice 97, migration `20261007120000_search_feed_credential`, founder decision C65: **`search_feed_credential_item` EXISTS** — on INSERT, DELETE and `UPDATE OF name, username, url, tags, client_id, project_id, deleted_at` — NOT `updated_at`, so a flag, a show, a seal or a new secret re-feeds nothing (and the multi-row ones lock no index row: the pre-apply review's deadlock note); a binned or deleted login leaves the index. Its row is `title` = the name, `subtitle` NULL (the reader resolves the login's place — project key or client name — from the live rows), `body_text` NULL, and `meta_text` = `search_credential_meta(username, url, tags)`: the username and web address as written — the address WITHOUT its query string or fragment, everywhere (a reset link's token is not a search word) — the tags (clipped to 1100 characters — the database bounds how many tags, not how long), the address's host itself and at most its last three parent domains of two labels or more, none for a host longer than 253 (and the same for an email username's domain, so a long one is found whole), and both cut into words — measured first: the default parser keeps `https://www.acme.se/…` and `anna@acme.se` WHOLE, so "acme.se", "acme" and "anna" would have matched nothing. NEVER the notes, NEVER a secret. Bounded to about 7.3 K characters (≤ ~29 KB in bytes) whoever writes the row — the database's own CHECKs on the username and address, the clip on the tags, the host limits — the pre-apply review's MEDIUM: unbounded, a 2 KB address of one-letter labels (which a client can hand over through the portal) made ~1 MB of lexemes, past `tsvector`'s cap, and the feed THREW, failing the write. **Its `visibility` is `'INTERNAL'` ALWAYS**, even for a login shown to the client: the portal has no search, and the index's two-term gate would otherwise admit a contact a login's name that `credential_item`'s own `portal_vault_switch` holds to much more. `portal_enabled` is written false by the feed but is NOT the safety: the portal switch's fan-out and reconcile re-derive it on every index row of a project, a project's logins included, so it reads true under a switched-on project until the feed next writes the row (the next switch's reconcile then counts it corrected — never an alarm: under OFF both write false). The feed has NO contact early return (the document feed has one): a contact cannot write `credential_item`, and if a policy ever let them insert or edit one, the feed's refused upsert fails theirs closed (a contact's delete branch would be filtered silently, leaving a stale row for the hydrate to drop). Backfilled once with each login's own `updated_at`. Who may READ these rows is AUTHZ §4's slice-97 note: the vault's door and its anchor rule, in SQL and again on the live row.)* *(2026-09-12, 20260912120000: `work_item`'s trigger fires on `UPDATE OF` the columns the function READS — client/project, visibility, portal_enabled, title, number, description_text, state_category, assignee_member_id, `deleted_at` (the eviction) and `state_id`, which is in the list only because `state_category` is derived by a BEFORE trigger and an `UPDATE OF` list is matched against the columns the STATEMENT sets. Before it, every write re-fed the row: a drag across the board writes `rank` alone and was re-tokenising the whole description. The other feeds are UNCHANGED and still fire on every update — and `search_feed_comment` re-tokenises the WHOLE body each time (`search_feed_project` its scope summary), including the portal fan-out's `UPDATE comment SET portal_enabled` over every comment of a project. Their column lists are a later slice, and want doing before comments carry real volume.)* (visibility, client_id, project_id, portal_enabled copied from the source row — the index row can never be more visible than its source). `lang` = the tenant's config at write; a tenant locale change **restamps every row's `lang` in the same transaction** *(2026-09-07 — `src/search/rebuild.ts`; the STORED tsvector recomputes with it)* and audits `search.index_rebuilt {reason: 'locale_changed', from, to, rows}` when any row changed. There is **no forced full re-feed**: the feed triggers are the only projection path, and a row fed concurrently with the change can keep the old config, which is why the reader matches on each row's `lang` and probes every config the tenant holds. Query = `search @@ websearch_to_tsquery(lang, $q)` ranked by `ts_rank_cd`, per-type capped `UNION`, then hydrated by id under the caller's principal (so a stale index row cannot leak a since-hidden fact — the hydrate under RLS is the second belt).

**The query since slice 154 (2026-12-28; `src/search/query.ts`, `words.ts`, `shape.ts`).** Three things changed, none of them in the schema.

1. **Part of a word.** Beside the whole words, every typed word may be found in what a row is CALLED: `title`, `subtitle` and `meta_text`, written without accents, in small letters and with an underscore as a space (`logo_v2.png` has a word "v2" in it; to Postgres `_` is a letter). Three letters or more count anywhere in a word, one or two only where a word begins; a text with a quote, a `-word` or an "or" BETWEEN two words is asked by whole words alone, and the signs are looked for in what was typed, before the accents go ("Ör" is not "or"). Nobody's word: `http`, `https` and `www`, a dash by itself ("Acme - Webb", which `websearch_to_tsquery` reads as "without webb"), and "and"/"och" beside another word, which a name may write as a sign. A COMMENT is text and not a name: whole words only, and it stands below everything that is called so. A query of nothing but stop words is answered by longer words that begin with it ("vid" finds Vidar), or is still "too vague".
2. **The order is by how a thing is called so**: its name begins with what was typed (4), every typed word begins a word of its name (3), or of its number, key, client or address (2), it is in there somewhere or in another form (1), only its text has it (0); then the kinds in the order of `SEARCH_ENTITY_TYPES`, then `ts_rank_cd` and recency inside a kind. Five of a kind, fifty while one kind is asked for alone (`?kind=`), and the answer says which kinds there is **more** of.
3. **Four kinds are not in the index and are read from their own tables, in the same statement**: INVOICE (its number, "invoice faktura" or "credit note kreditfaktura", its client, the buyer's reference; a draft by its client), CONTRACT (its title, its client), AGREEMENT (`service`: name, client, project key; by a DIRECT assignment to the client, a project's too, because the tab it stands on is drawn for no one else) and ASSET (`client_asset`: name, address, provider, tags, client). Whoever adds a kind: `SEARCH_ENTITY_TYPES`, `CODES_BY_TYPE`, a branch with the scope of its own list page, and its address in `liveRows`.

The label under a hit comes from the LIVE rows. The index's own `subtitle` counts only for finding, so a project's new key is written into its tasks' rows in the transaction that changes it (`relabelTasks`, `src/search/rebuild.ts`): after a change they had been found by the old key alone. A task being edited in the very moment its project gets a new key can keep the old one in its row until its next edit. A FILE names its client or its project only to a member who may open that page (`client:view`, `project:view`); to the others it is a file at `/files`, as that list itself draws it.

A member is answered 120 searches a minute (`search.query`, counted by each copy of the server for itself: what a script could use up are that copy's connections). One more is `too-many`, which both surfaces say; it is never drawn as "nothing matched".

**Tests.** Forbidden-columns grep on `search/portal.ts` *(corrected 2026-09-28: no such file exists, because there is no portal search — the one reader, `src/search/query.ts`, is member-only (`SearchCtx.actor: MemberActor`), and the portal capability list names no search capability; the grep is owed by whichever slice gives contacts search)*; **lexeme probe** (`work.dbtest.ts`) — an INTERNAL body word never matches under a contact principal; portal_gate + `portal_enabled=false` ⇒ 0 rows; posture test (projectScoped rows carry all three columns).

**Prisma mapping.** `model SearchIndex` with `@@map("search_index")`, `@@ignore`d for migrations (Prisma does not manage generated columns or `regconfig`); the app reads via `$queryRaw` in `src/search/` only. `/// scope=client (nullable)  rls=B (projectScoped when project_id set, else clientScoped)  ret=R2 (derived; rebuildable)  enc=none`.

---

## 7. Index strategy

Rules (in order of authority):

1. **Every tenant-scoped access path gets a composite index with `tenantId` leading** — the schema above never indexes a scoped column without `tenantId` in front (§5: composite indexes starting with `tenantId`). Single-column indexes on scoped tables exist only for cross-tenant SYSTEM sweeps (`resealDueAt`, `expiresAt`, `[state, vetoDeadlineAt]`) which legitimately run without tenant context under a privileged role.
2. **UUIDv7 PKs** keep inserts append-mostly in the PK b-tree; no per-tenant PK hotspots, no fragmentation tax from random v4.
3. **RLS policy columns are always indexed** — `tenantId` everywhere; `(tenantId, clientId, visibility)` on class-B tables the portal lists directly (`Document`); `(tenantId, clientId, …)` composites elsewhere cover the portal policy's `clientId` predicate as their second column. Policies use the InitPlan `(select current_setting(...))` form so the planner can use these indexes (per-row re-evaluation is the documented 1000× trap).
4. **Uniques double as indexes** — every `@@unique([tenantId, …])` is also the primary lookup path (e.g. `Invoice(tenantId, seriesId, number)`, ~~`Issue(tenantId, number)`~~ `WorkItem(tenantId, projectId, number)` *(amended 2026-08-16)*).
5. **Postgres does not auto-index FK columns** — junction second-columns get explicit composites (`RolePermission(tenantId, permissionId)`, `MemberClient(tenantId, clientId)`, `MemberRole(tenantId, roleId)`) because the authorization seam queries both directions.
6. **`AuditEvent`** gets exactly four indexes (activity feed, target history, actor history, request correlation) and no more — it is the highest-insert-rate table; every extra index is a write tax. No partitioning at this scale (§3).
7. **GIN** only where array/JSONB containment is actually queried (`Document.tags`). `entitlements`, `metadata`, `metrics` JSONB are read by row, never containment-searched — no GIN on them.

*(added 2026-08-16 — work-management plan)*

8. **No GIN/trgm on `search_index.search` at v1** (§6.19): under FORCE RLS a non-leakproof operator (`@@`, `%`, and for that matter array `@>`) cannot become an index qual, so the index would not be used for a tenant-scoped query anyway. The planner slices on the leading-`tenantId` btrees and filters. The existing `Document.tags` GIN stays but is subject to the same caveat — measure before relying on it. Revisit only with a measurement on real data.
9. **Hot paths of the new modules — every one is `tenantId`-leading and mirrors a real screen or policy predicate:**
   - Board column: `WorkItem(tenantId, projectId, stateId, rank)`; backlog + rollups: `(tenantId, projectId, stateCategory, rank)`; `/home`: `(tenantId, assigneeMemberId, stateCategory, targetDate)`; tree/rollups: `(tenantId, parentId)`, `(tenantId, rootId)`, `(tenantId, milestoneId)`; portal list + gate: `(tenantId, clientId, visibility, stateCategory)`; triage lane: `(tenantId, projectId, triageStatus)`.
   - Threads: `Comment(tenantId, subjectType, subjectId, createdAt)`; history: `WorkItemActivity(tenantId, workItemId, createdAt)`.
   - Time: `TimeEntry(tenantId, memberId, startedAt DESC)` (My Time), `(tenantId, projectId, startedAt)` (project tab + summary recompute), `(tenantId, workItemId)` (Σ on cards), `(tenantId, localDate, memberId)` (week grid), `(tenantId, costRateCardId)` / `(tenantId, billRateCardId)` (cost aggregation, reprice), the **partial one-running unique** `(tenantId, memberId) WHERE stopped_at IS NULL AND deleted_at IS NULL` (doubles as the `GET /timer/current` lookup), the partial uninvoiced index `(tenantId, projectId, memberId) WHERE invoice_line_id IS NULL AND billable AND deleted_at IS NULL`.
   - Rates: `RateCard(tenantId, kind, scope, projectId, memberId, effectiveFrom)` — the resolution lookup in one index.
   - Portal time: `ProjectTimeSummary(tenantId, projectId, periodMonth)` (unique) + `(tenantId, clientId, visibility)`.
   - Updates & timeline: `ProjectUpdate(tenantId, projectId, status, publishedAt DESC)`, `(tenantId, clientId, visibility, publishedAt DESC)`.
   - Vault: `CredentialItem(tenantId, clientId, visibility)`, `(tenantId, expiresAt)`, `(tenantId, needsRotation)`; `ClientAsset(tenantId, expiresAt)`, `(tenantId, type, expiresAt)`; `CredentialShareLink.tokenHash` (unique) + `(expiresAt)` sweep.
   - Notifications: partial unread `Notification(tenantId, receiverType, receiverId) WHERE read_at IS NULL AND archived_at IS NULL` (badge), `(tenantId, receiverType, receiverId, createdAt DESC)` (inbox), `(tenantId, receiverType, receiverId, dedupeKey)`; outbox pick `EmailOutbox(status, sendAfter)` — deliberately **not** tenant-leading: the worker is a cross-tenant SYSTEM sweep like `resealDueAt` (rule 1's carve-out).
   - Search: `search_index(tenantId, updatedAt DESC)`, `(tenantId, projectId, updatedAt DESC)`, `(tenantId, clientId, visibility, updatedAt DESC)` — and nothing on the tsvector.
10. **`portal_enabled` is never indexed alone** — it is the third term of a policy whose first two terms are already covered by `(tenantId, clientId, visibility)` composites; a boolean with two values buys nothing as a leading column.

## 8. Tenant-scoped compound uniques (the invariants)

| Model | Unique | Meaning |
|---|---|---|
| `Tenant` | `slug` (global) | v2 subdomain reservation, day 1 |
| `User` | `email` (global) | one member identity per email |
| `Contact` | `email` (global, **v1 only** — Pushback P2) + `(tenantId, email)` (permanent) | portal login key; person-per-tenant |
| `Member` | `(tenantId, userId)` | one membership per user per tenant |
| `Role` | `(tenantId, name)` | no duplicate role names within a tenant |
| `RolePermission` | `(tenantId, roleId, permissionId)` PK | grant is a set |
| `MemberRole` | `(tenantId, memberId, roleId)` PK | assignment is a set |
| `MemberClient` / `MemberProject` | `(tenantId, memberId, clientId/projectId)` PK | assignment is a set |
| `Permission` | `code` (global) | immutable catalog (`resource:verb`) |
| `StripeWebhookEvent` | `eventId` (global) | webhook idempotency — the constraint *is* the guarantee (§6.2) |
| `ProjectVersion` | `(tenantId, projectId, version)` | version labels unique per project |
| `InvoiceSeries` | `(tenantId, code, fiscalYearLabel)` | one counter per series per fiscal year |
| `Invoice` | `(tenantId, seriesId, number)` | the gap-free series integrity backstop (drafts: number NULL, distinct in PG) |
| `InvoiceLine` | `(tenantId, invoiceId, position)` | stable line ordering |
| `FileObject` | `r2Key` (global) | one row per blob |
| `FileVersion` | `(tenantId, documentId, versionNumber)` | monotonic versions |
| ~~`Issue`~~ | ~~`(tenantId, number)`~~ | ~~friendly per-tenant numbering~~ **superseded 2026-08-16 → `WorkItem(tenantId, projectId, number)`** |
| `ContinuityBox` | `(tenantId, clientId)` | **one box per client** (§8) |
| `TenantPreference` | `(tenantId, key)` | one value per key |
| `TenantCounter` | `(tenantId, key)` PK | one counter per key |
| `IntegrationConnection` | `(tenantId, provider)` | one connection per provider |
| Parents (`Client`, `Project`, `Member`, `Role`, `Service`, `Contract`, `Invoice`, ~~`Issue`~~, `ProjectVersion`, `Document`, `FileObject`, `InvoiceSeries`, `ContinuityBox`, and — added 2026-08-16 — `Milestone`, `WorkflowState`, `WorkItem`, `Comment`, `Label`, `TimeEntry`, `RateCard`, `ProjectBudget`, `StaffNotice`, `RoundingRule`, `ProjectUpdate`, `CredentialItem`, `ClientAsset`) | `(tenantId, id)` | composite-FK targets — the anti-cross-tenant-`connect` constraint (§2.3) |

*(rows below added 2026-08-16 — work-management plan; partial uniques are hand-written SQL, listed here because they ARE invariants)*

| Model | Unique | Meaning |
|---|---|---|
| `Project` | `(tenantId, key)` | the human prefix (`ACME`) is unique per tenant |
| `WorkItem` | `(tenantId, projectId, number)` | human key `ACME-12`; monotonic per project via `counters.next()` |
| `WorkItem` | `(tenantId, projectId, rank)` | **one position per item** — the single order behind backlog and board; collisions retried with jitter |
| `WorkflowState` | `(tenantId, projectId, name)`, `(tenantId, projectId, seedKey)`, `(tenantId, projectId, rank)` | one column position; one of each seeded default. *Amended 2026-09-01: "no duplicate state names" is now narrower than it reads — seeded states store NULL and Postgres treats NULLs as distinct, so the name unique constrains only rows a tenant has explicitly named. The seedKey unique is what stops two of the same default, and what makes the lazy seed's `skipDuplicates` race-safe now that names no longer collide. The gap it leaves — a RENAMED state colliding with another state's untouched seed LABEL — is unreachable today and is pinned as the state editor's job in §6.14.* |
| `Milestone` | `(tenantId, projectId, rank)` | one position per milestone |
| `Label` | `(tenantId, projectId, name)` | no duplicate label names (tenant-wide when projectId NULL — app also checks) |
| `WorkflowPreset`, `ProjectTemplate`, `RoundingRule` | `(tenantId, name)` | named tenant assets |
| `WorkItemLabel`, `WorkItemCollaborator`, `WorkItemSubscriber`, `CredentialAccessGrant`, `Subscription` | composite PKs | membership is a set |
| `Mention` | `(tenantId, commentId, mentionedMemberId, mentionedContactId)` | one mention row per person per comment |
| `TimeEntry` | **partial** `(tenantId, memberId) WHERE stopped_at IS NULL AND deleted_at IS NULL` | **one running timer per member — enforced by the DB, not the app** (two concurrent starts ⇒ exactly one running row) |
| `TimeEntry` | `(tenantId, memberId, clientEventId)` | offline-queue idempotency (v1.5; NULLs distinct) |
| `RateCard` | no-overlap per `(tenantId, kind, scope, memberId, projectId)` on `daterange(effectiveFrom, effectiveTo)` | EXCLUDE (btree_gist, if the 1b spike verifies it on Neon) else app check under advisory lock — decided fallback |
| `ProjectBudget` | **partial** `(tenantId, projectId) WHERE status = 'ACTIVE'` | one active budget per project |
| `BudgetAlert` | `(tenantId, budgetId, periodKey, threshold)` | once per threshold per period — the unique is the dedupe |
| `ProjectTimeSummary` | `(tenantId, projectId, periodMonth)` | one summary row per project-month; recompute target |
| `StaffNotice` / `StaffNoticeAcknowledgment` | `(tenantId, version, locale)` / `(tenantId, memberId, noticeId, noticeVersion)` | one text per version+locale; one ack per member per version |
| `InvoiceLineTimeEntry` | `(tenantId, invoiceLineId, timeEntryId)` PK | immutable bridge history |
| `ProjectUpdate` | `(tenantId, projectId, seq)` | monotonic per project via `counters.next()` |
| `ProjectUpdateInternalSnapshot` | `(tenantId, updateId)` | 1:1 |
| `TenantKey` | `(tenantId, keyId)` | the `<tenantKeyId>` in every v2 ciphertext resolves to one row |
| `CredentialSecret` | `(tenantId, credentialId)` | 1:1 with the item |
| `CredentialVersion` | `(tenantId, credentialId, version)` | monotonic history |
| `CredentialShareLink` | `tokenHash` (global) | one link per token; the atomic view-once UPDATE keys on it |
| `ExpirationReminderSent` | `(tenantId, subjectType, subjectId, dueOn, offsetDays)` PK *(slice 89: `dueOn` added — a changed date re-arms)* | reminder dedupe; `INSERT … ON CONFLICT DO NOTHING` ⇒ already sent |
| `NotificationPreference` | `(tenantId, receiverType, receiverId)` | one preference row per principal |
| `EmailOutbox` | `idempotencyKey` (global) | exactly-once **enqueue** — the constraint is the guarantee (same pattern as `StripeWebhookEvent`); **delivery is at-least-once**: the drain sends outside the database transaction and finalises per row, and a `SENDING` lease older than 10 min is reclaimed (review 2026-08-21) |
| `EmailSuppression` | `email` PK (global) | one suppression per address, across all tenants |
| `PushSubscription` | `(tenantId, memberId, endpoint)` | one row per member per browser — NOT per endpoint (slice 106): a shared computer's browser may hold two members' rows, and only the one whose sign-in is alive (the most recently linked, if both look alive) gets pushes |
| `search_index` | `(tenantId, entityType, entityId)` | one index row per source row — the trigger upsert target |

## 9. Gap-free invoice number allocation (spec)

Numbers exist only on issued invoices; issuance is one transaction (physical snake_case names per §1.3):

```sql
BEGIN;  -- withTenant() transaction; app.tenant_id already set

-- 1. Lock + increment the series counter (row lock serializes
--    concurrent issuance per series; NOT a SEQUENCE — sequences are
--    non-transactional and leak numbers on rollback):
UPDATE invoice_series
   SET last_number = last_number + 1
 WHERE id = $seriesId AND tenant_id = $tenantId
RETURNING last_number;            -- => the allocated number, e.g. 104

-- 2. Freeze the invoice in the same transaction:
UPDATE invoice
   SET status = 'ISSUED', number = 104,
       display_number = 'A-104', issue_date = CURRENT_DATE,
       issued_at = now(), issued_by_member_id = $memberId,
       seller_snapshot = $frozenSeller, buyer_snapshot = $frozenBuyer, …
 WHERE id = $invoiceId AND tenant_id = $tenantId
   AND status = 'DRAFT';          -- conditional: issuance is not repeatable

-- 3. audit.record('invoice.issued', …)  -- same transaction (§3)

COMMIT;  -- any failure rolls back counter, invoice AND audit row → no gap
```

Properties: **atomic** (counter and status move together or not at all), **concurrency-safe** (the `UPDATE` takes a row lock on the series; the second issuer waits and gets 105), **gap-free** (rollback returns the counter; there is no burned number), **draft-safe** (drafts have no number — deleting a draft can never create a gap; issued invoices are undeletable — corrections via `CREDIT_NOTE` only). The `@@unique([tenantId, seriesId, number])` constraint is the backstop if any code path misbehaves. This matches Skatteverket's unbroken-series expectation (guidance, not statute — designing to the stricter reading costs nothing).

**As built (Phase 4 slice 108, migration 20261009200000) — the DATABASE allocates, not the application.** The application's one statement is the `UPDATE invoice SET status = 'ISSUED', series_id = …, issue_date, due_date, totals, locale, [fx]` of step 2 *without* a number or snapshots; `invoice_guard` (BEFORE UPDATE) checks everything an invoice must carry, writes the three snapshots from the live tenant and client rows, and — as its LAST step, so a refusal never holds the series — runs step 1 itself (`UPDATE invoice_series SET next_number = next_number + 1 … RETURNING next_number - 1`) and writes `number` and `display_number` into the row it is issuing; the application reads them back with `RETURNING`. The column is `next_number` (starting at the workspace's first number), not `last_number`. `invoice_series_guard` accepts a +1 only from inside another trigger and refuses every other change once `next_number` has moved; the issuer locks its invoice first (`FOR UPDATE`), the guard then the series — no path takes them the other way round; the issue transaction bounds its lock wait (`lockTimeoutMs`, `INVOICE_ISSUE_BUSY`). Measured by `issue.dbtest.ts`: six concurrent issues take six consecutive numbers; a refused issue takes none.

**Non-legal counters — `counters.next()` *(added 2026-08-16 — Phase 1b helper; used by 2W for `WorkItem.number` and Phase 3 for `ProjectUpdate.seq`)*.** Everything that is *not* an invoice number goes through `TenantCounter` with ONE helper, so there is exactly one way to allocate a human-facing number:

```sql
-- counters.next(tx, key) — inside the creating withTenant() transaction; app.tenant_id already set
INSERT INTO tenant_counter (tenant_id, key, value)
     VALUES ($tenantId, $key, 1)                       -- e.g. key = 'work_item:<projectId>'
ON CONFLICT (tenant_id, key)
  DO UPDATE SET value = tenant_counter.value + 1
RETURNING value;                                      -- ⇒ WorkItem.number / ProjectUpdate.seq
```

Properties: **upsert-safe** (first allocation creates the counter row — no seed step per project), **serialised per key** (the row lock orders concurrent creators; 100 concurrent creates ⇒ 1…100 with no duplicates — property test in 2W), **gaps allowed** (a rolled-back create burns a number; nothing legal rides on these numbers — §6.2 `TenantCounter`), **key-namespaced per project** so numbering is per project (`ACME-12`, `BETA-12` coexist; CP1 may revisit). Backed by `@@unique([tenantId, projectId, number])`.

## 10. Polymorphic attachment: the chosen pattern

**Chosen: hard columns for authorization + soft pointer for anchoring.** `Document` carries real, composite-FK-constrained `tenantId`/`clientId` (+ indexed `projectId`) — everything authorization and RLS ever read — plus an unconstrained `(attachedToType, attachedToId)` pair that only says *where the file is displayed*. App code validates the anchor at write time (target exists, belongs to same tenant and, where applicable, same client); a periodic sweep flags dangling anchors (cosmetic, not a security event).

Rejected alternatives:

- **Exclusive arc** (one nullable FK per attachable entity + CHECK that exactly one is set): referentially perfect, but eight nullable FK columns today and a migration + CHECK rewrite every time an entity becomes attachable. The churn cost lands on the highest-traffic table in the product.
- **Typed join tables** (`DocumentOnIssue`, `DocumentOnProject`, …): same churn, plus N tables and N query branches for one listing surface.
- **Pure polymorphism** (`entityType`/`entityId` used for authorization): the classic mistake — scoping decisions would traverse an unconstrained pointer. Explicitly not what this design does.

The decisive argument: **the security-relevant dimensions of a file are tenant, client, and visibility — never "what it is pinned to."** A document attached to a ~~Issue~~ WorkItem *(amended 2026-08-16)* is client-visible because its own row says `(clientId=X, visibility=CLIENT_VISIBLE)`, not because the issue is. That keeps the §5 invariant enforceable at the data layer with real constraints, while the anchor stays flexible enough that "attachable to any entity" (§6) never needs another migration.

**Restated 2026-08-16 (work-management plan §3.2 "Inheritance") — the rule stands and is now enforced in the DB, not only in the app.** Attachments, comments and child work items carry their **own** `visibility` column, **defaulted from the parent at creation** (an attachment on a CLIENT_VISIBLE task starts CLIENT_VISIBLE; on an INTERNAL task, INTERNAL — the composer shows the two-token badge either way). *(Two corrections, owed by PLAN §0's panel decisions of 2026-09-12 and made in slice 73: a COMMENT defaults to INTERNAL whatever its task is — founder decision (2), "Internal note" — and is client-visible only as a deliberate "Reply to client"; and a child WORK ITEM may be LOWERED at creation by the Subtasks add row's switch — decision (8) — never raised above its parent.)* Two guards, both triggers with tests: **child ≤ parent** — a `WorkItem(parent)`, `Comment(subject)` or `Document` anchored to `WORK_ITEM | COMMENT | PROJECT_UPDATE` cannot be CLIENT_VISIBLE unless its parent is (§6.14 `work_item_parent_guard`, `comment_subject_guard`, and the Document anchor check on write); and **downgrade refusal** — flipping a parent to INTERNAL is *refused* while any child (item, comment, attached document) is CLIENT_VISIBLE (`work_item_visibility_downgrade_guard` and its siblings on `project_update`/`document`); the UI offers a bulk "make private with N children" action that flips children first, deepest first, in one transaction, audited (`work_item.bulk_edited` + one `*.visibility_changed` per privileged flip). **BUILT 2026-09-28 (Phase 3 slice 72, `src/modules/work/visibility.ts`):** the closure is every CLIENT_VISIBLE live descendant (depth ≤ 2, ARCHIVED included — the trigger counts them; soft-deleted ones neither block nor move), every CLIENT_VISIBLE comment on them — the client's own included (founder decision C37: a contact's comments on a task FOLLOW THEIR TASK; a re-share raises them back — not a contact's comments on an attached FILE, which the cascade lowers with the file and nothing raises yet, PLAN §0's slice-72 residual) — every CLIENT_VISIBLE attached document, and every comment on those documents and their versions; no cap (every write is set-based); the tasks are locked before anything is read, which freezes the set; the whole of it runs under `work_item:change_visibility` (AUTHZ.md), the documents module's switch and code deliberately not asked. A pending sign-off on a document is hidden with it, never withdrawn. The selection bar also SHARES in bulk (C35), parent first, refusing a selected task whose parent stays private. `Project.portalEnabled` sits above all of this as the project-level gate (§2.3): turning it off hides everything without touching per-item decisions; turning it back on restores exactly what was shared. `AttachableType` gained `WORK_ITEM, COMMENT, PROJECT_UPDATE, CREDENTIAL, ASSET` (§6.8); a `CREDENTIAL` anchor never carries a secret — the secret lives only in `CredentialSecret`.

## 11. Deliberate omissions — and why

| Omission | Verdict | Why |
|---|---|---|
| **Stripe Connect** | absent by design | Platform bills tenants directly; `Tenant.stripeCustomerId` is the only Stripe artifact. Pay-now (v1) settles on the **tenant's own rails**: `Invoice.paymentLinkUrl` (tenant-provided link) or, at v1.5, the tenant's own Stripe key via `IntegrationConnection(STRIPE_TENANT)` — money never flows through the platform, so no Connect onboarding, no payout liability. If tenants ever charge clients *through us*, Connect is a v2+ integration surface; nothing here needs re-modeling ([account types can't be converted](https://docs.stripe.com/connect/accounts) — good reason not to guess now). |
| **Forms / intake builder** | v2 | Decision #7: the ~~Issue queue~~ portal REQUEST intake (`WorkItem.kind = REQUEST`, §6.14 — *amended 2026-08-16*) *is* v1 intake. A form is a nicer skin on ~~`Issue.type=REQUIREMENT`~~ a REQUEST item. |
| **Proposals / quotes** | v2 | `Service` + `Contract` cover the v1 job; quote-accept composes with the SES flow later. |
| **Recurring billing engine** | v2 | `Service.renewsAt` powers reminders; auto-generating invoices adds proration/dunning surface with no v1 payer. |
| **Messaging / chat** | v2 | ~~`IssueComment`~~ the polymorphic `Comment` (§6.14, *amended 2026-08-16*) is the seam; full chat is a quarter of work (competitor research). |
| ~~**Time tracking**~~ / scheduling / email marketing | ~~skip~~ **Time tracking: SUPERSEDED 2026-08-16 by decision 11 → §6.15 (Phase 2T)**; scheduling / email marketing: still skip | ~~Freelancer-lane table stakes, not this ICP; integrate, don't build (research 10.8).~~ Reversed by the founder for time tracking (per-task timer → rate snapshot → budget → rollups → invoice line, with a hard never-list — see the last row of the added table below and P9). Scheduling and email marketing remain out of scope. |
| **Peppol / e-invoice transmission** | v2/v3 | EN 16931 alignment is in the model now; transmission is an adapter. Never Svefaktura (withdrawn 2021). |
| **Fortnox/Bokio push** | v2 | `IntegrationConnection(FORTNOX)` placeholder; marketplace review + end-customer license make it a project, not a field. |
| **GSC/GA4 sync** | v2 | `PerformanceReportKind` reserves the kinds; v1 ships uploads + CrUX (API-key only). |
| ~~**Notification/inbox model**~~ | ~~v2~~ **superseded 2026-08-16 → §6.18 (Phase 2W); see the row at the end of this table** | ~~v1 notifies via transactional email; deliveries that matter are audit events. A `Notification` table earns its place with in-app inbox (Phase 5).~~ |
| **Custom domains / subdomain routing tables** | v2 | Decision #8: single app domain v1. `Tenant.slug` is reserved; hostname→tenantId resolution is a stubbed seam, a `TenantDomain` table arrives with the feature. |
| **Per-tenant DEK** ~~/ KMS envelope~~ | ~~v2~~ **per-tenant DEK: SUPERSEDED 2026-08-16 by decision 12 → `TenantKey` + v2 format in Phase 1b (§4, §6.17)**; KMS root custody: still later | ~~The `v1.<keyId>.` ciphertext prefix is the seam; env-var key is proportionate at v1 (SECURITY.md).~~ The v2 `rootKeyId` segment is now the KMS seam; the DEK is wrapped by the env root keyring until then (SECURITY.md §6.1). |
| **API tokens / public API / webhooks** | v2 | `api_token.*` audit actions reserved in the catalog; no table until the surface exists. |
| ~~**SIE export / verifikationer / bookkeeping**~~ | ~~skip~~ **BUILT as an import file, 2026-10-10 (slice 111, founder decision C82)** | The line drawn by decision #3 still holds: we are a försystem issuing invoices; the tenant's accounting tool is the bookkeeping source of truth. *Overridden for one thing only — an SIE 4I IMPORT file (vouchers the tenant's program books) with a list beside it — by the founder's choice (C82 (a)); the recommendation that led to it did not cite this line (recorded there). The tenant's duty to describe its system (BFL 5 kap. 11 §) exists however its invoices reach the books; what the export adds is written on its page (which accounts, which rates) and recorded per file (who made it, when, which events — §6.7's slice-111 note, R1). Fortleva still keeps no ledger, no balances, no SIE export of anything but its own invoices' vouchers.* |
| ~~**Kanban/Gantt tables**~~ | ~~v2 (views)~~ **Kanban: SUPERSEDED 2026-08-16 → §6.14 (Phase 2W)**; Gantt: still no tables | ~~Board = view over `Issue`; timeline = `Milestone` + `ProjectVersion`. No new storage.~~ The board is now a view over `WorkItem` grouped by `WorkflowState` with one `rank` per item — that IS new storage (`WorkflowState`, `WorkItem.rank`), deliberately. Gantt with dependency auto-scheduling stays out (later module, if ever); the portal timeline stays `Milestone` + `ProjectVersion` + `ProjectUpdate` (§6.16 derived UNION). |
| **Tenant-customizable portal roles** | v2 if demanded | See Pushback P1. |
| **AI features** | none | Room left via JSONB metadata; no schema commitment (market trend noted, not chased). |
| **Notification/inbox model** *(row above, superseded 2026-08-16)* | → §6.18, Phase 2W | The `Notification` table earns its place with the assignment/mention seam that 2W needs; the v0.1 "v1 notifies via transactional email" line is replaced by the outbox. |

*(rows below added 2026-08-16 — work-management plan §6 "what NOT to build"; each is a decision, not an oversight)*

| Omission | Verdict | Why |
|---|---|---|
| **`ProjectTimeSummary` as a SQL view** | rejected | Under FORCE RLS a view over class-A `time_entry` returns **0 rows to a contact** (the view's underlying tables are policy-checked as the caller); a `SECURITY DEFINER` view or system-principal read in a portal path would violate "portal reads never under a system principal". Hence a physical class-B table recomputed in the entry transaction (§6.15). |
| **`SavedView` / `Favorite`** | v1.5 — **`SavedView` BUILT in slice 136** (C113: a member's OWN named filters of the Tasks page or a backlog, §6.14's note); `Favorite` and shared views still not | One universal `<WorkItemView>` with URL state (`nuqs`) covers Home/backlog/board/portal list; a table arrives when someone asks to name a view — the founder did, 2026-10-19. |
| **`Reaction`** | v1.5 | Comments + mentions first; emoji rows are cheap to add later, and are a leak vector to test in the portal. |
| **`WorkItemLink` {RELATED, BLOCKS, DUPLICATE_OF}** | v1.5 | `duplicateOfId` on the item covers triage; a general link table (acyclic BLOCKS) waits for a real dependency need. Internal-only when it lands. |
| **WIP limits enforcement / definition of done** | v1.5 | Columns reserved on `WorkflowState`; soft warnings only in v1. |
| **Sprints (`Sprint`, taskboard, capacity, burndown, `SprintSnapshot`)** | later module (entitlement-gated) | The ICP runs client projects, not sprints; ADO's sprints-by-default is exactly the surface reviewers call overkill. `WorkItem.sprintId` is NOT reserved — a nullable column later is additive. |
| **`WorkItemPlacement` (independent sprint/board order)** | not in v1 | One `rank` per item keeps backlog and board consistent (ADO "maintain backlog order"); a placement table appears only if independent sprint order is ever required. |
| **`ChecklistItem` table** | never | Checklists are Tiptap taskList nodes in the description with denormalised counters + "convert to subtask" (Planner's checklist-as-subtask abuse avoided by making the conversion one action). |
| **`RollupCache`** | not before a tenant needs it | Flat `GROUP BY root_id / milestone_id` on denormalised columns is a plain index scan at depth ≤ 2. |
| **E2EE / passphrase vault** | rejected (P8) | Breaks search-by-name, share links, server TOTP, portal submission, export; strands small agencies on a lost passphrase; Infisical dropped it, IT Glue's is a support burden. Server-side envelope + AAD + audit + step-up + budget instead; operator-can-decrypt stated in the DPA. |
| **Passcode-only share links, TOTP-in-link, browser extension, emergency-access state machine, uptime monitoring** | not in v1 | Share links require an authenticated contact or email OTP; the continuity box is the emergency path. |
| **Task-scoped rate cards** | skip | Four tiers (PROJECT_MEMBER > PROJECT > MEMBER > TENANT) cover agency pricing; a per-task rate is a spreadsheet, not a product. |
| **Multi-assignee** | skip | Single assignee xor contact + `WorkItemCollaborator`. Accountability is one name; every tool that added multi-assignee regretted the rollup semantics. |
| **4+ hierarchy levels / "Feature" level / custom typed properties (v1) / process templates, area & iteration paths, WIQL, delivery plans, dashboard builders, per-team board settings, silent 183-day archive** | never (ADO's configuration surface) | We copy ADO's data model, not its configuration surface. `CHECK depth <= 2` is the fence. |
| **Timesheet submit/approve workflow, utilisation reports** | later, if a tenant asks | `TimeLockReason.APPROVED` is reserved; no approval tables. |
| **FX inside time reports** | skip | An hour's amount stays in the currency it was priced in, and two are never added together (§6.15, slice 141); an exchange rate exists only on invoices (Phase 4). |
| **Offline timer queue, SSE realtime, WebSockets/sync engine** | v1.5 / never | `clientEventId` columns reserved; freshness = poll + focus refresh (ARC-18). *(2026-08-20, decision 15)* The PWA shell (ARC-25) is installable, not offline — it caches no tenant-scoped response; the offline queue stays v1.5 behind its own security pass. |
| **External search engines, pgvector, GIN under FORCE RLS** | never / measure first | §6.19. |
| **Public/no-login project links, magic links, client push** | never in v1 | Portal is invite-only; credential share links are the one hardened exception. |
| **The never-list (decision 11): idle detection, screenshots, app/URL/keystroke capture, presence/"who is working now" broadcast, per-minute activity heatmaps, leaderboards, geolocation, peer-visible timelines** (of hours — C111, 2026-10-18: the Activity page's work events with clock times are not one) | **NEVER** | Any of these turns tidsredovisning into övervakning (DPIA-mandatory, MBL 11 §, US notice statutes) and breaks the product's promise to staff. Enforced by absence of columns (§6.15) and by PLAN.md's skip-list; a PR adding such a column fails review by rule, not by taste. |

*(rows below added 2026-08-20 — founder time-tracking session; each is a decision, not an oversight)*

| Omission | Verdict | Why |
|---|---|---|
| **A parallel `Agreement` entity** | rejected | The founder's "contracts/agreements" ARE `Service` rows (§6.6 amendment): one place per concept — a second commercial object would duplicate kind/renewal semantics and double the Phase-3 portal projection surface. UI label "Agreement"/"Avtal" is i18n only; Phase 4's signed `Contract` stays the legal document. |
| **Agreements as separate projects** | rejected | Conflates the delivery workspace (board, tasks) with the commercial engagement — exactly the documented workaround cost in tools without an engagement layer (Harvest/Toggl clone projects per rate). |
| **Nullable `Project.clientId` for internal projects** | rejected | `client_id` is load-bearing in every RLS gate and scope axis. Internal product work uses the self-client convention (a `Client` row for the tenant itself, portal never enabled) — standard agency practice, zero schema surgery. |
| **Rate-bearing `WorkType`** | rejected | A rate-carrying type list is a substitute for a missing engagement layer and degenerates (Harvest's documented "Jane Programming" workaround). Types carry `defaultBillable` only; differentiated pricing per kind of work = a second agreement (D4). |
| **Auto-inserted statutory breaks** | **NEVER** | Auto-deduction fabricates records (Personio's API cannot distinguish auto from employee-entered breaks; US auto-deduct suits; German BAG guidance requires deductions match reality). Warn flags on self-reported data deliver the compliance value without fabrication. |
| **Live "who is on shift" / presence widget** | **NEVER** (never-list) | Every attendance competitor ships one; this product's IMY-aligned posture is closed rows + aggregates only. The absence is a worker-friendly selling point, not a gap. |
| **Cumulative overtime account (Stundenkonto)** | later | Expected eventually (Clockodo/Personio/Kimai all carry one) but gated on absences, holiday calendars and a dated `MemberWorkSchedule`; v1 ships per-day + period delta vs `Member.hoursPerDay` (display expectation only). |
| **Blocking overlapping entries by default** | rejected 2026-08-20 (amends the 2026-08-16 default) | Toggl and Clockify allow overlaps and refuse to block — manual/duration edits make them inevitable; blocking is the documented failure mode. Default = allow + computed warn badge; strict blocking stays the tenant opt-in (`time.allowOverlap` off). |
| **Live public time-report links** | never | Toggl/Clockify-style anonymous URLs both leak (unauthenticated) and silently change after edits. Client visibility goes through the portal principal; the statement of record is the immutable `TimeReport` (§6.15 D3). |

## 12. Pushback & flagged tensions (§12: disagree in the doc)

**P1 — Portal contact "roles" are a hardcoded enum, not the Role machinery.** Brief §3 lists "portal-side Contact roles" among the cloneable templates. I spec'd `ContactPortalProfile { CONTACT_PRIMARY, CONTACT_COLLABORATOR }` (the fixed profiles of `AUTHZ.md` §8, `CONTACT_FINANCE` reserved v2) instead: contacts are a different principal with a hardcoded capability set (§3's own "physically separate paths" requirement, decision #6, research architecture rule). Putting contacts into tenant-customizable RBAC would reopen the exact ambiguity the separation exists to kill, for a customization no competitor's customers demonstrably use. If a tenant ever needs per-contact granularity beyond two levels, that is a v2 enum extension (`CONTACT_FINANCE`) or a portal-capability matrix — still never the member Role tables.

**P2 — `Contact.email` is globally unique in v1.** A consequence of decision #8 (single app domain): portal login is email-keyed with no Host to disambiguate, and the Better Auth portal instance expects a unique login identifier. Cost: the same person cannot be a portal contact of two different tenants with one email in v1 (rare at tens of tenants; workaround: plus-addressing). This is deliberately the cheap direction of travel — *relaxing* to the permanent `(tenantId, email)` unique when subdomain login lands is a constraint drop; the reverse would be a data migration. Flagged for `OPEN_QUESTIONS.md` (can wait).

**P3 — `Tenant.databaseUrl` weakens the "DB dump reveals nothing" posture for itself.** The plan requires the column from day 1 (physical-isolation escape hatch). Storing a live connection string — even AES-GCM-encrypted with an env-held key — means a DB dump *plus* the app environment yields tenant-DB credentials. Recommendation: keep the column but store a **cell name** resolved via environment/secret store at runtime (`databaseUrl` stays null forever); the column exists because migrating it in later is harder than ignoring it now. Spec'd as decided; noted here.

**P4 — "Sequential per tenant" (brief §6) is really "unbroken per series per fiscal year".** Swedish law wants a löpnummer within one or more series, unbroken through the fiscal year (Skatteverket 2023 guidance); a tenant may legitimately run several series. `InvoiceSeries` models the law; a tenant with one series gets exactly the brief's behavior. Not a disagreement — a refinement the brief's §10.2 research clause anticipated.

**P5 — "MFA available everywhere" (§9) is staged.** Member/platform MFA (TOTP + passkeys, mandatory for owner-equivalent and platform roles) is v1. **Contact MFA is v2**: the portal is invite-only, rate-limited, and read-mostly in v1, and the second Better Auth instance makes adding `ContactTwoFactor` additive. The brief's word "everywhere" is not fully honored in v1 — deliberate, visible here, revisit if a tenant's client demands it (likely alongside BankID, which is itself a stronger factor).

**P6 — `Client.internalNotes` (and `Project.repoUrl`/`hostingNotes`) rely on projection, not RLS.** RLS is row-level; these are internal-only *columns* on portal-visible rows. The portal read model uses explicit `select` allowlists (never `SELECT *`/default Prisma selects on class-B models in portal code — lintable), with optional column-level `REVOKE` under a dedicated portal DB role as a second belt (TENANCY.md). Field-in-row was chosen over a separate always-INTERNAL `ClientNote` table to keep §6's "internal private notes" a one-field feature; if notes grow authorship/history, promote to a Document with `visibility=INTERNAL`.

**P7 — "Open exactly once" is spec'd as open-once-then-window.** Decision #2 settled this against a literal burn-on-read (which demonstrably strands clients on failed transfers — Google and Apple both do open-then-window). The schema encodes it: the `SEALED→OPENED` transition is the exactly-once event (conditional update, audited); `downloadWindowEndsAt` bounds re-downloads of the same blob at 7 days (the R2 presign maximum). Marketing language follows the decision: "opened exactly once, downloadable for 7 days, fully logged."

*(P8–P10 added 2026-08-16 — work-management plan §10)*

**P8 — The vault is a liability the founder is choosing, and the operator can decrypt.** Copilot/Moxie/SuiteDash ship no vault; Hudu/IT Glue do and it is their support burden. Server-side envelope encryption (`TenantKey` per tenant, v2 ciphertext with AAD, §4/§6.17) means that **a platform operator with the root keyring and database access can technically decrypt every tenant's credentials** — this is stated plainly in the DPA/ROPA (SECURITY.md §6), not hidden behind "encrypted at rest". E2EE would remove that risk but breaks search, share links, server TOTP, portal submission and export, and strands a 3-person agency on a lost passphrase (Infisical dropped it; IT Glue's Vault is a support burden). The mitigations are therefore procedural and *tested before any UI ships*: class-A ciphertext table, `omit`, step-up MFA (`credential:reveal` seeded CMA ✦ — decision 13), reveal budget fail-closed, one field per reveal, audit in the same tx, AAD binding (row/tenant swap fails), share links view-once + OTP, offboarding rotation flags, DB-dump-contains-no-plaintext test. The continuity box stays pointer-only precisely so the box never becomes a second vault. Spec'd as decided; the liability is named here.

**P9 — Time tracking is a legal object in Sweden; the schema takes a side.** Decision 11 reverses v0.1's skip. A self-started/stopped timer with manager-visible totals is ordinary *tidsredovisning* (permitted, contract-necessary; consent is not a valid basis in employment). Anything captured without the employee's act is *övervakning*: DPIA-mandatory, an MBL 11 § "viktigare förändring" for kollektivavtal-bound employers, and notice-statute territory in NY/CT/DE. The data model therefore (a) has **no columns** for idle/activity/URL/screenshot/location/device — the never-list is enforced by absence, and a PR adding such a column fails review by rule; (b) keeps cost rates encrypted on the card and never on the entry row (salary-grade data); (c) gates the first timer on `StaffNoticeAcknowledgment` with purposes = billing/planning/profitability, explicitly not performance evaluation; (d) splits retention: invoiced entries R1 (BFL 7 y, member pseudonymised), un-invoiced HR class (tenant-configurable, 2 y SE / 3 y US), audit IP/UA pseudonymised at 90 d; (e) shows every member their own hours only, managers hours + bill rates, CEO/finance cost + margin. Naxdor itself needs the staff notice — and an MBL 13 § check if any union member — before its own staff use timers (OPEN_QUESTIONS.md lawyer list). Not a disagreement with the founder; a boundary drawn so the feature survives contact with a lawyer.

**P10 — `WorkflowState` is class A, so the portal reads `stateCategory` only; assignee names are not in the portal in v1.** Tenant-named states ("Väntar på kund", "QA — Anna") are internal vocabulary and a leak vector; the portal shows fixed i18n category labels (Planned / In progress / Done) from the denormalised `WorkItem.stateCategory` (kept in sync by service + trigger). Cost of the denormalisation: one more column to keep honest (tested). Likewise, `assigneeMemberId` never reaches a portal projection and no `assigneeDisplayName` is denormalised for contacts in v1 — the plan considered a service-written display name and chose to drop names from the portal instead (fewer moving parts, no stale-name bug). If a tenant wants "who is on this" in the portal, that is a CP3 revisit with an explicit denormalised, service-maintained column — never a join to `Member`. Labels and links are internal-only in v1 for the same reason. Search inherits both rules (§6.19).

---

*End of DATA_MODEL.md. Schema version **0.3 (2026-08-20)** — v0.2 plus the founder time-tracking extensions (§6.15 D1–D6: `Shift`/`ShiftBreak`, ad-hoc entries, `TimeReport`, Service-as-agreement `SERVICE` rate tier, `WorkType`, researched refinements incl. the overlap-default amendment; §6.6 Service agreement amendment; `Project.defaultServiceId`; `ProjectTimeSummary.portalEnabled` doc fix). v0.2 (2026-08-16) was v0.1 (2026-08-03) plus the work-management amendments (§6.14–§6.19, §2.3 `portal_enabled` refinement, crypto v2, decisions 11–13). Every change to entity names or key structure after Phase 1 begins requires updating this file first; the other docs reference these names.*
