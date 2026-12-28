# TENANCY.md — Tenant Model, Isolation Strategy, Enforcement

**Doc status:** Phase 0 specification, for founder review. Covers brief §5 (both isolation boundaries), with §7 (platform access) and §9 (EU residency) where they touch the database. No application code — the SQL below is policy sketch, the TypeScript below is interface sketch.

**Related docs:** ARCHITECTURE.md (stack, tenant-resolution seam), AUTHZ.md (permission model, assignment scoping), DATA_MODEL.md (full schema; physical column names), SECURITY.md (threat model, DPA/CLOUD Act notes, break-glass), CONTINUITY_BOX.md (box crypto — explicitly *not* an RLS problem).

**Naming convention:** entities use the canonical names (Tenant, Client, Contact, …). SQL sketches use snake_case physical names (`project`, `tenant_id`) — **not illustrative**: DATA_MODEL.md §1.3 fixes the physical mapping as `@@map`/`@map` snake_case for every model and field, precisely so the policies, `REVOKE`s and triggers below resolve as written without quoting.

**Enum values are canonical, not illustrative** either: every literal in the SQL below (`'CLIENT_VISIBLE'`, `'TENANT'`, …) is the exact Prisma enum value from DATA_MODEL.md §1.3, which is the naming authority. A policy compiled against a lowercase spelling matches zero rows and fails silently open-looking (the portal shows nothing) — so these strings are copied, never paraphrased.

---

## 1. Tenant model

One codebase, one Postgres database (Neon, Frankfurt — §9, §9.1 below), one schema. Every tenant-owned row carries a `tenantId` column, `NOT NULL`, indexed first. Scale target is tens of tenants with tens of clients each (§1); we optimize for **correctness, isolation, and low operating cost**, not hypothetical scale.

There are **two isolation boundaries, not one** (§5):

- **B1 — tenant ↔ tenant.** A Member or Contact of tenant A must never read or write tenant B's rows. Enforced by four layers (§3).
- **B2 — client ↔ client inside a tenant, plus the visibility dimension.** A Contact of client C1 must never see C2's data, and must never see anything marked `internal` — even within their own client. The brief is right that B2 is the one people forget, and that leaking an internal file to a client is the worst bug this product can have. Enforced at the data layer (§7), not the UI.

### 1.1 Table ownership classes

| Class | Entities | `tenantId` | Enforcement template |
|---|---|---|---|
| **Tenant root** | Tenant (entitlements JSON lives here) | its own `id` | self-policy (`id = app.tenant_id`) for runtime; writes to plan/entitlements only via platform plane |
| **Tenant-owned** | Member, Role, RolePermission, MemberRole, MemberClient, MemberProject, Client, Contact, Project, ProjectVersion, Milestone, Service, Contract, ContractSignature, InvoiceSeries, Invoice, InvoiceLine, Document, FileObject, FileVersion, ~~Issue, IssueComment~~ *(superseded 2026-08-16 — see amendment below)*, PerformanceReport, ContinuityBox, ContinuityOpenRequest, TenantPreference | required, `NOT NULL` | tenant policy + a portal RESTRICTIVE policy (§6, §7) |
| **Client-scoped subset** | the tenant-owned tables that also carry `clientId` (Contact, Project, Contract, Invoice, InvoiceLine, Document*, ~~Issue~~, ContinuityBox, ContinuityOpenRequest, PerformanceReport, and project children by denormalization — exact set fixed in DATA_MODEL.md) | required | adds composite FK `(tenantId, clientId)` (§8) and portal gate (§7.2) |
| **Global (plane-shared)** | User (member auth identity), Contact-credential/session tables, Permission (catalog), FeatureFlag, StripeWebhookEvent (platform webhook idempotency ledger) | none | role grants only; accessed by the auth layer pre-tenant-context; **never** portal- or tenant-readable directly |
| **Mixed** | AuditEvent (`tenantId` nullable; `NULL` = platform-plane event) | nullable | INSERT-only for runtime; tenant reads filtered by `tenantId` + `visibility='TENANT'`; append-only enforced by grants + trigger (SECURITY.md) |

\* `Document.clientId` is **nullable** — a tenant-internal document has no client. Under the portal gate (§7.2) a `NULL clientId` can never equal a contact's `app.client_id`, so unattached documents are invisible to contacts by construction. Fail-closed.

Rules that keep this table honest:

- **Junction tables carry `tenantId` too** (RolePermission, MemberRole, MemberClient, MemberProject), denormalized, with composite FKs to their parents — so RLS and constraints apply uniformly and no join is needed to police them.
- **Portal-readable rows denormalize `clientId`** (e.g. ProjectVersion, Milestone carry it even though their parent already does) so the portal RLS gate is a column comparison, never a per-row subquery. Safe because a Project never moves between Clients (invariant, DATA_MODEL.md). *(Amended 2026-10-09, Phase 4 slice 109:)* InvoiceLine carries its invoice's `clientId` too, but it stays **class A** — never contact-readable; the client's copy of an invoice's lines is its PDF. `Invoice` itself became class B with a status-structural gate (the contact's own client, issued and SENT) and a RESTRICTIVE main-contacts-only belt (`portal_invoice_primary`); its sends' records (`InvoiceDelivery`) and the agency's payment notes (`InvoicePaymentNote`) are class A.
- A new model without `tenantId` **fails CI** unless explicitly allowlisted as global (§11).

**Amended 2026-08-16 (work-management plan, decisions 11–13).** The tenant-owned set grows by the Work / Time / Vault / notification / search tables (WorkItem, WorkflowState, WorkflowPreset, WorkItemActivity, WorkItemCollaborator, Label, Comment, Mention, ProjectUpdate, ProjectUpdateInternalSnapshot, TimeEntry, RateCard, ProjectBudget, BudgetAlert, ProjectTimeSummary, StaffNotice(+Acknowledgment), TenantKey, CredentialItem, CredentialSecret, CredentialVersion, CredentialShareLink, ClientAsset, Notification, Subscription, NotificationPreference, EmailOutbox, EmailSuppression, `search_index`, TenantCounter — DATA_MODEL.md §6.14–§6.19). ~~Issue, IssueComment~~ are **superseded** by `WorkItem(kind=REQUEST)` and the polymorphic `Comment`. The model registry (`src/db/model-registry.ts`) now classifies every tenant-owned model into one of three **subclasses**, each with its own posture test (§7.2, §11):

| Subclass | Meaning | Required columns / policy |
|---|---|---|
| `principalScoped` | class A — never portal-reachable (staff, junctions, TimeEntry, RateCard, WorkflowState, CredentialSecret, ProjectUpdateInternalSnapshot, …) | `portal_deny`; **no `visibility` column** (a class-A table carrying one is a posture failure — it invites a future "just gate it" shortcut) |
| `clientScoped` | class B, client-scoped without a project (Document w/o `projectId`, ClientAsset, CredentialItem, Contact-facing structural rows) | `client_id`, `visibility`, policy named `portal_gate` in the `(client_id, visibility)` form |
| `projectScoped` | class B with a `projectId` (WorkItem, WorkItemActivity, Comment, ProjectUpdate, Document with `projectId`, Milestone, ProjectVersion, Service, ProjectTimeSummary, `search_index` rows with `projectId`, *and since 2026-10-14, slice 118, `WebsiteSpeedWeek` — its `visibility` derived by trigger from `Project.portalShowSpeed`, the hours-sharing shape*) — plus `Project`'s **own** row, which is structural: its gate is `client_id = app.client_id AND portal_enabled` with no `visibility` term (DATA_MODEL.md §2.3), the one exception the posture test allows | `client_id`, `visibility`, **`portal_enabled`**, policy named `portal_gate` in the three-term form (§7.2) |

`Notification` is registered as the one named **special** case (DATA_MODEL.md §2.3 "(special)" row): principalScoped *shape* (no `visibility` column) plus a per-receiver contact policy (`receiver_type = 'CONTACT' AND receiver_id = app.principal_id AND client_id = app.client_id`, read + `read_at`/`archived_at` UPDATE only — §7.2 census) instead of a bare `portal_deny`; the posture test asserts exactly that policy and no other exception.

---

## 2. Isolation strategy — decision and comparison

**Decision (v1): shared database, shared schema, `tenantId` on every tenant-owned row, enforced by a layered stack (§3), with a physical-isolation escape hatch built into the schema from day 1 (§10).** This validates the brief's recommended approach (§5) — with one material adjustment to *how* the Prisma layer enforces it (§4).

| | **Shared schema + tenantId (chosen)** | Schema-per-tenant | Project-per-tenant (Neon) |
|---|---|---|---|
| Prisma support | First-class | **Effectively unsupported** — [`multiSchema` is static](https://www.prisma.io/docs/orm/prisma-schema/data-model/multi-schema) (schema names hard-coded per model); dynamic schema selection is an open feature request ([#24928](https://github.com/prisma/prisma/issues/24928)) | Works (one client per project) but needs per-tenant URLs + client pools |
| Migrations | One `prisma migrate deploy` | Hand-rolled per-schema scripting, ×N fan-out | ×N fan-out across projects |
| Platform-plane queries (§7: health, billing, usage) | Plain SQL across tenants | Cross-schema unions, painful | **No cross-tenant SQL at all** — fan-out or ETL |
| Isolation strength | Logical (4 layers, §3) | Logical (search_path mistakes replace WHERE mistakes; RLS still needed for B2) | Physical — strongest |
| Cost at tens of tenants | One Neon project, ~$5–20/mo | Same DB cost, high ops cost | Dollar-modest ([scale-to-zero](https://neon.com/docs/guides/multitenancy) makes idle tenants ≈$0; ~30 active tenants ≈ $190/mo worst case at [current pricing](https://neon.com/pricing)) but operationally expensive |
| Verdict | **v1** | **Rejected** — worst of both worlds with Prisma | **Rejected as default; kept as the escape hatch** (§10). Neon officially promotes it, so it remains credible when a single tenant demands physical isolation |

Also evaluated: **ZenStack** (access policies declared on the Prisma schema — a genuinely good fit for the visibility model on paper, but its v3 rewrite was still beta as of late 2025; adopt only via a deliberate spike later — **v2-watch, not v1**), and policy engines for isolation (**skip** — see AUTHZ.md; isolation is a data-layer property here, not a policy-engine problem).

**What changes if a tenant later demands physical isolation** (brief §5 asks directly): nothing in the application, because the per-tenant client factory and `Tenant.databaseUrl` seam exist from day 1 — see §10 for the extraction runbook.

---

## 3. Enforcement stack — four layers plus structure

No single mechanism is trusted. Each layer independently catches the failure of the one above it:

1. **`withTenant()` unit-of-work (§4)** — *primary.* Correct tenant context by construction: one transaction, GUCs set first, all work inside.
2. **Prisma `$extends` where-injection (§5)** — *second belt.* Catches the developer who forgets a filter on the 95% path; has known holes, each closed elsewhere.
3. **Postgres RLS (§6)** — *defense in depth.* The database filters rows itself; catches raw SQL, nested writes, and bugs in layers 1–2.
4. **CI adversarial isolation suite (§11)** — catches regressions in all of the above, on every PR.

Plus **structural enforcement** that is not a "layer" but schema fact: composite FKs and tenant-scoped uniques (§8) make many cross-tenant writes a constraint violation regardless of code.

**The one-seam rule:** no code path reaches the database except through `withTenant()` (or `withPlatform()`, §12). The base Prisma client is module-private to `src/db`, with `src/auth` as the one sanctioned direct consumer (§6.3 — AUTH-class tables are touched only by the auth service path; carve-out ratified by the founder 2026-08-31, aligning this sentence with AGENTS.md and the code). Two belts pin it: an ESLint `no-restricted-imports` rule, and `src/db/raw-client-boundary.test.ts`, which reads the files themselves — so neither a file-level disable comment nor a dynamic `import()` hides from both. This is the same "the interface is the insurance" principle AUTHZ.md applies to `authorize()`. *(Amended 2026-10-08, Phase 5 slice 103 — a narrow carve-out, recorded so it is a decision and not a drift: `isAddressSuppressed` (`src/db/email-suppression.ts`) reads ONE row of the GLOBAL `email_suppression` table on the runtime client outside any seam, so that `send()` can skip a blocked address for mail sent straight from a request — a password reset, an invitation — where there is no tenant, user or platform principal to open a seam for, and `withPlatform` would audit every mail. Read-only, one primary key, one bit; `app_runtime` holds SELECT alone on the table and its `portal_deny` admits a principal-less read. It is held to `recordPlatformEvent`'s standard — exactly one permitted importer, `src/mailer/index.ts`, pinned by `src/db/import-boundary.test.ts` — and a page that wants the same answer asks it through its own `withTenant` transaction, `src/notify/undeliverable.ts`. Its one-bit cross-tenant disclosure is in SECURITY.md §9.2's Amazon SES row.)* *(Amended 2026-12-26, slice 146 — a second carve-out of the same kind: `readVitals` (`src/db/health.ts`) answers `/api/health`, which a service outside asks all day long. It asks both roles whether they answer, then reads two things on the platform client WITHOUT `withPlatform`'s row about itself, which would bury that log: when the hourly run last wrote itself down, and whether mail goes out. Read-only; a time and a yes or no come out, never a workspace's data. Exactly one permitted importer, `src/app/api/health/route.ts`, pinned by the same test.)*

---

## 4. Layer 1 — the `withTenant(tenantId, principal, fn)` unit-of-work (v1)

### 4.1 Design

```ts
// Interface sketch (spec artifact, not implementation)
withTenant<T>(
  tenantId: string,               // from the tenant-resolution seam (session), never from request params
  principal: Principal,           // { type: 'member'|'contact'|'platform_admin'|'system', id, clientId? }
  fn: (tx: TenantDb) => Promise<T>,
  opts?: { timeoutMs?: number }
): Promise<T>
```

Behavior, in order:

1. Open **one interactive transaction** on the pooled runtime connection (role `app_runtime`, §9.2).
2. First statement, single round trip, parameterized:
   `SELECT set_config('app.tenant_id', $1, true), set_config('app.principal', $2, true), set_config('app.client_id', $3, true);`
   (`app.client_id` set only for `contact` principals; `tenantId` validated as a UUID before binding.)
   **Amended 2026-08-16 (work-management plan, Phase 1b):** the same statement also sets **`app.principal_id`** — `set_config('app.principal_id', $4, true)` — the id of the member or contact (NULL/unset for `system` and `platform_admin`). It is transaction-local like the others (§4.2) and exists so RESTRICTIVE policies can pin a row to *this* principal, not just to its client: `Comment.author_contact_id = app.principal_id` on contact INSERT, `Notification.receiver_id = app.principal_id` on contact rows (§7.2). Fail-closed like `app.tenant_id`: unset ⇒ `NULL` ⇒ no match.
3. Run `fn(tx)` — every query in the request's unit of work executes on `tx`, inside the same transaction, under the same GUCs.
4. Commit or roll back. Either way the GUCs die with the transaction.

`tenantId` comes from the session/tenant-resolution seam (single app domain in v1 per settled decision #8, with the hostname→tenantId lookup stubbed in the resolver — ARCHITECTURE.md); the principal comes from the session. Neither is ever derived from client-supplied identifiers.

### 4.2 Why the third argument `true` is critical

`set_config(name, value, is_local)` with `is_local = true` scopes the setting to the **current transaction**; with `false` it is **session-scoped** — it lives on the underlying server connection until that connection closes.

Neon's pooled endpoint (the `-pooler` connection string) is [PgBouncer in transaction mode](https://neon.com/docs/connect/connection-pooling): a server connection is assigned to a client **for exactly one transaction**, then returned to the pool. Two consequences:

- **`is_local = false` leaks tenant identity.** The session-scoped GUC survives COMMIT on the server connection, and the next borrower — a different request, a different tenant — inherits `app.tenant_id`. RLS then happily serves them the previous tenant's rows. This is the classic multi-tenant RLS failure, and it passes every single-request test.
- **Setting the GUC outside a transaction is meaningless.** Consecutive statements without a transaction may land on *different* server connections, so a separate `SET` followed by a query enforces nothing.

Transaction-local GUCs align the context's lifetime exactly with the pooler's pinning unit. This is a code-review rule ("the third argument is always `true`") *and* a CI regression test (§11: after a committed `withTenant`, a fresh no-GUC transaction on the same pool must see zero rows). Note also that transaction mode does not support session-level `SET`, `LISTEN/NOTIFY`, or SQL-level `PREPARE` — no design here may rely on session state, ever.

### 4.3 Why Prisma's official per-query RLS extension was rejected

Prisma's own [row-level-security client-extension example](https://github.com/prisma/prisma-client-extensions/tree/main/row-level-security) — the top search result and the pattern most LLMs will suggest — wraps **every individual query** in a batch transaction: `$transaction([$executeRaw set_config(...), query])`. Rejected as the primary mechanism because:

- Its own README states it is **"not intended to be used in production"**.
- It documents that explicit `$transaction()` calls **"may not work as intended"** — every query already opens its own batch transaction, so multi-statement units of work cannot be made atomic *with* tenant context. This product has hard transactional invariants — gap-free invoice numbering (DATA_MODEL.md), last-owner and escalation guards (AUTHZ.md), audit rows written in the same transaction as the mutation (SECURITY.md) — that are unbuildable on a per-query-transaction pattern.
- Per-query transaction overhead on every read.
- It does not close the nested-write hole anyway (§5).

`withTenant()` inverts the shape: **one transaction per request unit-of-work**, not per query. Multi-statement invariants come back for free, and the GUC round trip is paid once per request instead of once per query.

Practical notes: Prisma interactive-transaction defaults (`maxWait`/`timeout` ≈ 5 s) are kept deliberately low; long-running jobs chunk their work into multiple `withTenant` units rather than raising timeouts globally.

---

## 5. Layer 2 — the thin `$extends` where-injection extension (v1)

A minimal query-hook extension on `$allModels.$allOperations` that (a) injects `where: { tenantId }` into finds, updates, deletes, counts, aggregates, and groupBys, and (b) stamps `tenantId` into create data. Its job is the brief's "a developer cannot forget the filter — because they never write it" (§5) on the common path. It is **belt two, not the mechanism**, because it has known escape hatches ([prisma discussion #19917](https://github.com/prisma/prisma/discussions/19917)):

| Escape hatch | Why it escapes the extension | How it is closed |
|---|---|---|
| **Nested writes / `connect` / `connectOrCreate`** | The query hook fires only for the **top-level** operation; nested args can reference another tenant's rows by id | **Composite FKs** `(tenantId, clientId) → Client(tenantId, id)` etc. (§8) make the cross-tenant reference a constraint violation; RLS `WITH CHECK` (§6) rejects it too |
| **`findUnique` on a globally-unique field** | Unique selectors can't accept an injected extra `where` | Business uniques are **tenant-scoped compound uniques** (`@@unique([tenantId, …])`, §8.2) so the selector must include `tenantId`; the extension rewrites bare-id `findUnique` → `findFirst` + `tenantId`; RLS filters regardless |
| **`$queryRaw` / `$executeRaw`** | The hook can intercept raw ops but **cannot safely rewrite SQL** | Raw queries are only reachable *inside* `withTenant` (the `tx` client), so the GUC is set and **RLS filters the SQL itself**; lint confines raw usage to the data layer |
| **Explicit `$transaction` on the base client** | Bypasses the wrapper's semantics entirely | The base client is **never exported** (module-private + ESLint `no-restricted-imports`); the only exported entry points are `withTenant`/`withPlatform` |

`prisma-extension-nested-operations` (a community package that rewrites nested operations) was evaluated and rejected — it adds a dependency and complexity to partially solve what composite FKs + RLS already close deterministically.

---

## 6. Layer 3 — Row-Level Security, done correctly on Neon (v1)

RLS is defense in depth (§5): even a hand-written raw query, an ORM bug, or a layer-1 mistake is filtered by the database itself. Three Neon-specific traps must be engineered around, or RLS silently enforces nothing.

### 6.1 The Neon BYPASSRLS trap

Roles created through the Neon Console, API, or CLI are members of `neon_superuser`, which has **BYPASSRLS** ([Neon: manage roles](https://neon.com/docs/manage/roles)) — for such roles, RLS policies are ignored *silently*. Every test passes; nothing is enforced. Additionally, **table owners bypass RLS by default** in Postgres — so the migration role reads everything unless forced not to.

Mandatory setup, kept in versioned Prisma migration SQL (policies drifting outside migrations is a real failure mode):

1. Create the runtime role **via SQL**, not the console: `CREATE ROLE app_runtime LOGIN PASSWORD ...;` (no `neon_superuser` membership, no BYPASSRLS).
2. On **every** tenant-owned table: `ALTER TABLE … ENABLE ROW LEVEL SECURITY; ALTER TABLE … FORCE ROW LEVEL SECURITY;` — `FORCE` subjects even the table owner to policies.
3. **Verify, in migration smoke test and CI** (§11): `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('app_runtime','app_platform');` — expect `rolbypassrls = false` for `app_runtime`; and check `pg_class.relrowsecurity AND relforcerowsecurity` for every tenant-owned table.

### 6.2 Tenant policy template

Applied mechanically to every tenant-owned table (Tenant root uses `id` instead of `tenant_id`):

```sql
ALTER TABLE project ENABLE ROW LEVEL SECURITY;
ALTER TABLE project FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON project
  AS PERMISSIVE FOR ALL TO app_runtime
  USING      (tenant_id = (SELECT current_setting('app.tenant_id', true)::uuid))
  WITH CHECK (tenant_id = (SELECT current_setting('app.tenant_id', true)::uuid));
```

Two load-bearing details:

- **InitPlan wrapping.** `(SELECT current_setting(...))` forces Postgres to evaluate the setting **once per statement** (an InitPlan) instead of once per row. Naked `current_setting()` in a policy is re-evaluated per row — the [documented trap](https://github.com/orgs/supabase/discussions/14576) that turns 5 ms queries into 5 s on 100k rows. Verified with `EXPLAIN (ANALYZE, BUFFERS)` on hot paths; benchmarks put correctly-indexed RLS overhead at ~2–6%, which we accept.
- **Fail-closed NULL.** The second argument `true` is `missing_ok`: an **unset** GUC yields `NULL`, `tenant_id = NULL` evaluates to `NULL`, the row is not visible, and `WITH CHECK` rejects writes. No context ⇒ **zero rows**, never all rows. (A malformed non-empty value fails the `::uuid` cast loudly — also acceptable: fail closed, noisily.)

### 6.3 Coverage

- **All tenant-owned tables** get the template — see Pushback below.
- **AuditEvent:** `app_runtime` gets INSERT + SELECT only (UPDATE/DELETE revoked and trigger-blocked — SECURITY.md); the SELECT policy adds `visibility = 'TENANT'` so tenant members read exactly their own tenant-visible trail; platform events (`tenant_id IS NULL`) are invisible to runtime.
- **Global tables** (User, contact-credential/session tables, Permission, FeatureFlag) are *not* under the tenant template — auth flows run before tenant context exists and would break. They are protected by role grants, are reachable only from the auth/data layer, and carry a `portal_deny` restrictive policy where applicable (§7.2).
- **The one tenant-scoped table an auth flow must read is `contact`, and it gets a NAMED narrow admission rather than an exemption** *(added 2026-09-20, Phase 3 slice 1; migration `20260920210000_phase3_contact_identity`)*. The portal Better Auth instance maps its `user` model onto `Contact`, which is class B — so the sentence above collides with it: at sign-in there is no `app.tenant_id`, the isolation predicate is NULL, and the lookup returns nothing. The fix is the **`withUser()` shape** (§"my tenants", migration `20260808200000`), not a blanket `allow_runtime` and not `app_platform`: `contact_auth_lookup` admits the single row named by a transaction-local `app.auth_contact_email` **or** `app.auth_contact_id`, both set only by `src/db/portal-identity.ts` from a value the request already carried. Unset ⇒ `''`/NULL ⇒ no row, so deny-default holds. Three properties are load-bearing and each is pinned by `src/db/portal-identity.dbtest.ts`:
  - it is **SELECT-only**. There is no INSERT policy, which makes *invite-only* a property of the database rather than of `disableSignUp` alone; and no UPDATE policy, because a tenant-less write to `contact` cannot work anyway — the table feeds `search_index`, whose own RLS wants a tenant, so such a write dies on `42501`. Auth-path writes are therefore **brokered** through `withTenant(tenantId, {type:'system'})` in the tenancy the lookup just proved, like every other contact-caused write (AUTHZ.md §8);
  - the brokered write carries `app.auth_contact_id` into that transaction so the `contact_auth_path_immutable` trigger stays live: **tenancy, client, `portalProfile` and `portalStatus` cannot be changed by anything the auth plane caused.** They decide what a login can reach and belong to the tenant path under `client:manage_contacts`;
  - the RESTRICTIVE `portal_gate` on `contact` is untouched and still applies — it passes on the auth path only because `app.principal` is unset there, never because a contact is trusted.

> **Pushback (brief §5).** The brief scopes RLS to "the sensitive tables." This spec applies it to **every tenant-owned table** via the mechanical template above. Per-table sensitivity triage is itself the leak vector — the table someone judged "not sensitive" (a junction table, a comment table) is exactly where the forgotten filter ships, and B2 makes almost every table sensitive to *someone*. Blanket application costs ~2–6% and one migration template; the CI posture check (§11) then makes "table exists without RLS" a build failure instead of a judgment call. The decided approach (RLS as defense-in-depth) is unchanged — only its coverage is widened.

RLS caveats we do not paper over: RLS filters rows, it does not stop query execution or replace app-layer authorization and rate limiting ([PlanetScale's critique](https://planetscale.com/blog/rls-sounds-great-until-it-isnt) is fair); and the continuity box's "open exactly once" is an application-level state machine plus cryptography (CONTINUITY_BOX.md) — RLS must not create false confidence there.

### 6.4 RLS performance edges that shape the schema *(added 2026-08-16 — work-management plan)*

Blanket FORCE RLS has two planner consequences that are cheap to design around now and expensive to discover with tenant data in place. They are schema rules, not tuning notes:

- **Non-leakproof quals never become index quals.** Under RLS the planner only pushes *leakproof* operators below the policy filter; `@@` (tsvector), `%`/`ILIKE` (pg_trgm), `@>` on arrays are **not** leakproof, so a GIN/trgm index on a FORCE-RLS table is effectively never chosen — the plan slices on the btree `(tenant_id, …)` policy columns, then filters. **Rule:** no GIN/trgm indexes on tenant-owned tables in v1; full-text lives in a **narrow, trigger-fed `search_index`** table (`entityType, entityId, clientId?, projectId?, visibility, portal_enabled, title/subtitle/bodyText ≤ 100k, lang regconfig, search tsvector GENERATED … STORED`, per-row `lang` = `fortleva_sv` / `fortleva_en` from `Tenant.defaultLocale`) with only btree indexes `(tenant_id, updated_at)`, `(tenant_id, project_id, updated_at)`, `(tenant_id, client_id, visibility, updated_at)` — the tenant/project slice is small enough that a sequential `@@` over it is fine at target scale. The existing `document (tenant_id, tags)` GIN index is in this class and is not relied upon. Escape hatch (documented, not built): a `SECURITY DEFINER` search function that pre-slices by tenant under its own checks — only if a measured tenant needs it.
- **Recursive CTEs re-evaluate policies per scan.** A `WITH RECURSIVE` over `work_item` pays the policy predicate on every iteration; a project-wide progress query written that way degrades with hierarchy size and *also* re-runs the portal gate per level. **Rule:** rollups (progress %, Σ estimate, hours, budget burn) are **flat `GROUP BY` over denormalised columns** — `project_id`, `client_id`, `root_id` (top-level ancestor, maintained by trigger), `milestone_id`, `state_category`. Bounded recursion (depth ≤ 2 by CHECK) is allowed in exactly one place: the subtree pane of a single item. `ProjectTimeSummary` exists as a **physical class-B table** for the same family of reasons — a SQL view over class-A `time_entry` returns zero rows to a contact under FORCE RLS (DATA_MODEL.md).
- Corollaries already stated elsewhere but load-bearing here: InitPlan-wrapped `current_setting` (§6.2), `tenant_id`-leading indexes (§8.3), and no policy that joins or subselects another RLS table (§7.2 amendment).

---

## 7. The second boundary — client ↔ client scoping and visibility (v1)

### 7.1 The visibility dimension

Every file, note, and field-bearing surface carries `visibility: INTERNAL | CLIENT_VISIBLE` (the `Visibility` enum, DATA_MODEL.md §1.3), **default `INTERNAL`** (§5). Defaulting internal means *forgetting the flag fails safe* — the worst bug (internal → client) requires an explicit act, which is permission-gated (`document:change_visibility`, AUTHZ.md §3.2) and audited (`document.visibility_changed`, SECURITY.md). *(Slice 73: a work item can also be BORN shared — a top-level task only with `work_item:change_visibility` (C38), a subtask by inheriting from a shared parent, as it always could — and both are recorded on `work_item.created`, whose metadata carries the stored visibility.)*

Column placement rule (DATA_MODEL.md enumerates): **any row a portal query can render either carries `(clientId, visibility)` itself or is unreachable by portal queries.** Content tables (Document, ProjectVersion, Milestone, ~~IssueComment~~ Comment, WorkItem, ProjectUpdate, ProjectTimeSummary, CredentialItem, ClientAsset, `search_index` — *list amended 2026-08-16*) carry `visibility`; structural client rows (Contact, ~~Issue~~, ContinuityBox, Invoice, Contract) are gated by client match plus **status** where lifecycle applies (an Invoice is portal-visible only once issued/sent; a Contract only once sent — status gates live in queries *and* in the portal capability layer, AUTHZ.md). FileObject/FileVersion are never queried by contacts directly: portal downloads exist only as short-lived signed URLs issued *after* a data-layer check of the owning Document's visibility (SECURITY.md).

### 7.2 The portal gate — RESTRICTIVE policies

Postgres **permissive** policies OR together — adding a permissive "portal" policy would *widen* access. The portal gate is therefore `AS RESTRICTIVE` (ANDed), keyed on the `app.principal` / `app.client_id` GUCs set by `withTenant` (§4.1). Two templates:

**Default-deny for contacts — on every tenant-owned table:**

```sql
CREATE POLICY portal_deny ON member_role
  AS RESTRICTIVE FOR ALL TO app_runtime
  USING ((SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact');
```

**Portal-visible tables replace `portal_deny` with the gate** (shown with the visibility variant; structural tables use the client-match-only variant):

```sql
CREATE POLICY portal_gate ON document
  AS RESTRICTIVE FOR ALL TO app_runtime
  USING (
    (SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact'
    OR (
      client_id = (SELECT current_setting('app.client_id', true)::uuid)
      AND visibility = 'CLIENT_VISIBLE'
    )
  )
  WITH CHECK (
    (SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact'
    OR client_id = (SELECT current_setting('app.client_id', true)::uuid)
  );
```

Properties: a `contact` principal sees only `CLIENT_VISIBLE` rows of **their own client**; `INTERNAL` rows of their own client are invisible; other clients' rows are invisible; rows with `NULL client_id` are invisible; contact writes cannot target another client. Member principals are untouched by the gate (first disjunct), and their client-level scoping happens in the app layer (§7.3).

**Amended 2026-08-16 (work-management plan) — the project gate: `portal_enabled` denormalised onto every project-scoped class-B table.** `Project.portalEnabled Boolean @default(false)` is the per-project master switch. It must bind at the **data layer** — a projection-only gate means one `authorizePortal()` bug leaks a `CLIENT_VISIBLE` item of a not-yet-enabled project. Mechanism (decided): every **projectScoped** table (WorkItem, WorkItemActivity, Comment, ProjectUpdate, Document with `projectId`, Milestone, ProjectVersion, Service, ProjectTimeSummary, `search_index` rows with `projectId`; *WebsiteSpeedWeek since slice 118, 2026-10-14 — the twelfth leg of the fan-out and of the reconcile, migration `20261023090000`*) carries `portal_enabled boolean NOT NULL DEFAULT false`, stamped from the project on INSERT (BEFORE INSERT trigger) and kept in sync by **`AFTER UPDATE OF portal_enabled ON project`** which fans out `UPDATE <child> SET portal_enabled = NEW.portal_enabled WHERE tenant_id = NEW.tenant_id AND project_id = NEW.id` to every registered child **in the same transaction** (fan-out is bounded per project; ~~the trigger body is generated from the registry~~ *corrected 2026-09-28, slice 74: the trigger body is HAND-WRITTEN in each migration that re-creates it — latest `20260928180000` — and `isolation.dbtest.ts` pins it against the registry's `PORTAL_ENABLED_FANOUT_TARGETS`, one `UPDATE <table>` per target,* so a new projectScoped table cannot be forgotten). *"Kept in sync" did not cover a row written by a transaction still open while the fan-out ran until slice 74 — see "the switch gate" below.* The gate for these tables becomes:

```sql
CREATE POLICY portal_gate ON work_item
  AS RESTRICTIVE FOR ALL TO app_runtime
  USING (
    (SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact'
    OR (
      client_id = (SELECT current_setting('app.client_id', true)::uuid)
      AND visibility = 'CLIENT_VISIBLE'
      AND portal_enabled
    )
  )
  WITH CHECK (
    (SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact'
    OR (
      client_id = (SELECT current_setting('app.client_id', true)::uuid)
      AND visibility = 'CLIENT_VISIBLE'
      AND portal_enabled
    )
  );
```

**Client-scoped tables without a project** (Document with `NULL projectId`, ClientAsset, CredentialItem) keep the two-term `(client_id, visibility)` form above — there is no project switch to honour. *(Phase 3V slice 91, 2026-10-05: `credential_item` adds ONE RESTRICTIVE SELECT policy beside it, `portal_vault_switch` — a contact reads no row unless the tenant's `vault.allowPortalCredentials` is on (a SECURITY DEFINER boolean read of `tenant_preference`, which a contact cannot read), the contact is CONTACT_PRIMARY, and the login is neither binned nor archived. It binds contact-principal reads only; the portal's SYSTEM-principal broker restates the switch, the modules, the contact's own standing and the login's terms itself.)* Class-A tables keep `portal_deny` and carry **no `visibility` column** at all (`TimeEntry`, `RateCard`, `WorkflowState`, `CredentialSecret`, `ProjectUpdateInternalSnapshot`, …); the portal reads their projections through class-B rows (`WorkItem.stateCategory`, `ProjectTimeSummary`, `CredentialItem`) — never the tables.

*Amended 2026-09-27 (Phase 3 slice 69) — the one exception, and its shape.* `FileVersion` and `FileObject` have no class-B projection to read through: a file's newest version number and size live nowhere but on them. So the portal files slice reads them through a **brokered read** — `readPortalFileVersions` in `src/documents/portal-writes.ts`, under a `system` principal, bounded by the ids a contact-principal read of `document` returned under `portal_gate` AND by the gate's terms restated on the joined `document` row. It is a read the census does not have to know about (nothing is written) and the tripwire does (`BROKERED_READS` in `src/portal/brokered-writes.test.ts`; both tiers of `portal-projections.test.ts` scan the file). SECURITY.md §5.1 rule 2 carries the full argument. The rule above stands for every other class-A table.

*Why not a subquery / join to `project` inside the RESTRICTIVE policy* (`AND EXISTS (SELECT 1 FROM project p WHERE p.id = project_id AND p.portal_enabled)`)? Rejected. Under FORCE RLS the subselect re-evaluates **`project`'s own policies per row** for the *contact* principal — so `project` would itself have to be `CLIENT_VISIBLE` to that contact, and any later change to `project`'s gate silently changes every child's gate. The two failure modes are exactly the worst-bug class: **fail-open** (a permissive path on `project` widens children) or **silent-empty** (the portal shows nothing and nobody notices until a client calls). A pure column comparison has neither; it costs one boolean per row and one trigger, and it is testable by grepping `pg_policies`. The rule generalises: **no policy on any tenant-owned table joins or subselects another RLS-governed table.** *(Slice 74, 2026-09-28: `authorizePortal`'s by-id probes now add a `project: { portalEnabled: true }` relation term — a subselect in the QUERY, not in a policy. Under the contact principal `project`'s own `portal_gate` answers it, which is exactly the coupling described above; it is acceptable there because it is a belt ANDed onto the column comparison, never the gate, and its failure mode is silent-empty, never fail-open.)*

*Registry and posture test* (`src/db/model-registry.ts`, `isolation.dbtest.ts` — §1.1 subclasses, §11): every `projectScoped` model must have columns `client_id`, `visibility`, `portal_enabled` **and** a policy named `portal_gate` in `pg_policies` whose `qual` contains `portal_enabled`; every `clientScoped` model: `client_id`, `visibility`, `portal_gate`; every `principalScoped` model: a policy named `portal_deny` and **no `visibility` column**. A model in none of the three subclasses fails the build (extends the existing "no `tenantId`" census). Behavioural test in the same suite: seed a portal-enabled project with `CLIENT_VISIBLE` rows in every projectScoped table, flip `portalEnabled=false` as a member, then read every one of those tables as the contact ⇒ **0 rows across all tables**; flip back ⇒ the rows return. Portal UI is Phase 3, but the columns, triggers, policies and this test land with the tables (Phase 2 / 2W) so the gate is exercised by data-layer tests long before a portal exists. *(That test seeds its rows before the flip; a row written DURING the flip is the switch gate's case, next.)*

*Amended 2026-09-28 (Phase 3 slice 74, OPEN_QUESTIONS C40) — the switch gate.* The stamp read the project with a plain, lock-free SELECT, and a child INSERT's foreign-key FOR KEY SHARE does not conflict with the switch's FOR NO KEY UPDATE on the project, so a row written by a transaction still open when a DISABLE's fan-out took its snapshot kept `portal_enabled = true` (and its `search_index` copy) after the portal was off. A lock the stamp WAITS on was rejected: ~25 write paths lock a row of the project before their first stamped insert, and each would close a wait-for cycle with the switch. Migration `20260928180000` instead gives every project a transaction-scoped advisory **gate** in the two-int4 space (a separate space from every one-bigint key in the product), made from the 64-bit `hashtextextended` of the project id:
- **The switch** (`setPortalEnabled` → `portal_switch_begin`) takes it EXCLUSIVE, blocking under its `lockTimeoutMs`, before it has written or row-locked anything and before it reads the switch it decides on — so the writers it waits for, which hold the gate shared, can never be waiting on a row it holds. *What the SQL checks is narrower than "first lock":* it refuses a transaction that already has a transaction id (it has written or row-locked something); it cannot see an advisory lock taken earlier, so every ordering against the product's other advisory keys (the request broker's gate → budget key → rank queue) is kept by the code, not by the database.
- **Every stamp** TRIES it shared and never waits on it. Taken: it reads the switch and holds the gate to commit, so a switch waits for this write and fans out over a snapshot that contains it. Refused (a switch holds it or is queued for it): the row is written FALSE — fail closed — the write registers on a second, try-only "in doubt" key, and a commit-time heal is armed. Because a stamp never waits on the gate, **the gate adds no wait and no cycle for any writer except the request broker**, which waits on it deliberately (bounded; `REQUEST_BUSY` when the attempts are spent). The fan-out's row locks block and deadlock exactly as before — `src/modules/work/rank-lock.ts` keeps that ledger. And a queued switch cannot be starved, because new stamps fail their try rather than queue behind it.
- **The heal** (`<table>_portal_heal`, a deferred constraint trigger on each of the ten tables) runs at the writer's own commit: it tries the gate shared and, if the switch is done, re-derives the row — only toward TRUE, only while holding the gate, only after reading the switch. It returns at once under a contact principal, and that return is **load-bearing, not a no-op** (the census does permit contact UPDATEs, of the approval columns, since slice 70): a contact may not write `portal_enabled` or `project_id` on any of these tables (`portal_no_update`; on `project_version` and `document`, `portal_contact_columns_only` admits only the approval columns), so the heal's UPDATE would be REFUSED at commit and take the contact's whole write with it.
- **The reconcile** (`portal_switch_reconcile`), which `setPortalEnabled` runs **once per call** — in its `finally`, after the last attempt, whenever any attempt asked for the gate — in transactions of its own, as the SYSTEM principal (it decides nothing): unless the switch ended OFF (every row in doubt is then already false) it first waits — polling the in-doubt key in short transactions, never queueing, for about a second scaled by the link factor — for the in-doubt writers to end; then, whatever the outcome, it runs up to three passes, each its own transaction and each retried on a lock timeout or deadlock, that take the gate shared, read the switch, and re-derive every row of the project (the ten tables and `search_index`) that disagrees, over `FOR NO KEY UPDATE SKIP LOCKED`: it never waits on a SOURCE row a writer holds, and a pass is repeated only while rows were skipped. (Its feeds' `search_index` upserts can still wait, on another reconcile's search leg or on the locale restamp — `rank-lock.ts` lists both.) **The alarm:** whenever a pass reads the switch OFF and CORRECTS rows, `project.portal_stamp_alarm` (actor SYSTEM, ids and counts) is recorded in that pass's own transaction, so the correction and its record commit together; and once more after the last pass if rows of an OFF project are still disagreeing, held by writers. So it is written whenever a reconcile pass reads the project OFF and finds rows disagreeing — not only after a switch that left the portal off (a later member's OFF can be what the pass reads). The gate exists to make that impossible.
- **The fan-out** tries the gate exclusive before its legs and refuses the flip (55P03, retryable) when its transaction cannot take it — a re-acquire for `setPortalEnabled`, which already holds it — so the database enforces the gate for every path, including a raw flip.
- **The client-request broker** (`createPortalRequest` → `portal_gate_enter_shared`) is the one writer that WAITS: it enters the gate shared first, so its "is the portal on" re-read cannot be overtaken before its INSERT commits, and a client's request is never born invisible to its sender.

Safety — a switched-off project never leaves a `true` row a contact can read — does not depend on the reconcile running: it rests on the stamp's try, the fan-out's legs, and the rule that the heal and the reconcile write only while holding the gate shared and only after reading the switch, so neither can write a stale `true` after a DISABLE. Its three premises are each pinned in `isolation.dbtest.ts`: READ COMMITTED (also enforced — the fan-out, the switch's entry and the reconcile refuse any other level, and the stamp fails closed under one), a VOLATILE stamp (`provolatile`), and the fan-out as the only way a committed switch changes (no BEFORE UPDATE trigger on `project` writes `portal_enabled` — the test asserts that `project`'s non-internal triggers are exactly its three AFTER triggers). What is left is fail-closed only: rows left FALSE — hidden from the client — until the project is next switched. The migration header keeps the one complete list: (a) an in-doubt writer still running past the reconcile's drain deadline whose heal also ran while a switch held the gate; (b) an in-doubt registration that coincided with a drain poll's instant (unlogged); (c) rows still held by another writer after the reconcile's passes (logged, "gave up"); (d) a reconcile that errored (logged); (e) the process dying after the switch committed (NOT logged). The invariant is enforced for rows written since that migration, which is DDL only and repaired nothing; for rows the old race could have left behind, a read-only count on 2026-09-28 across all eleven tables of the dev database — the only database holding the naxdor tenant's data — found 0 rows whose `portal_enabled` disagreed with their project, in either direction. `hoursSharingMode`'s stamp on `project_time_summary` has the same plain-read shape and was recorded, not fixed (`setHoursSharingMode`'s docblock).

**The contact-writable set, enumerated exactly** (asserted in CI, §11 — a model entering this set is a deliberate, reviewed change):

**Amended 2026-08-16 (work-management plan).** ~~`Issue` and `IssueComment` rows~~ — **superseded**: `Issue` is absorbed into `WorkItem(kind=REQUEST)` and `IssueComment` into the polymorphic `Comment`. Request creation is *not* a contact-principal INSERT any more (see the brokered-write rule below); the census is now exactly:

| Table | What a contact may write | Note |
|---|---|---|
| ~~`Issue`~~ | ~~INSERT (own client), reporter-authored fields~~ | superseded 2026-08-16 — REQUEST creation is a brokered write into `WorkItem` |
| ~~`IssueComment`~~ | ~~INSERT (own client)~~ | superseded 2026-08-16 by `Comment` (next row) |
| `Comment` *(added 2026-08-16)* | **INSERT only**, on a subject the contact can already see | `WITH CHECK (visibility = 'CLIENT_VISIBLE' AND client_id = app.client_id AND author_contact_id = app.principal_id)` (the `portal_gate` on `comment` ANDs `portal_enabled` on top — *so since slice 74, 2026-09-28, a contact's INSERT while a portal switch is in flight is stamped FALSE, fail closed, and refused by that term; the heal cannot repair it, a contact may not UPDATE `comment`. ~~No contact comment writer ships yet; the slice that adds one must enter the project's gate shared first (`portal_gate_enter_shared`), as the request broker does~~ — **the writer shipped 2026-09-28 (Phase 3 slice 75): `createPortalComment` (`src/modules/work/portal-comment.ts`) enters the gate shared BEFORE any write or row lock, so the stamp's try is a re-acquire and a switch cannot move before the comment commits; then it share-locks the task and re-reads it by the portal list's rule, and inserts under this very `WITH CHECK`*); no UPDATE/DELETE (edit/delete of a contact comment is a member act) |
| `ProjectVersion` | UPDATE of the **approval columns only** (`approvalStatus`, `approvalDecidedAt`, `approvalByContactId`, `approvalNote`) | decision #7 sign-off; ~~the column allowlist is enforced in the service layer~~ **enforced in the database since 2026-09-27 (slice 70, migration `20260927120000`)**: `portal_no_update` dropped, `portal_approval_update` (the NEW row is a decision — APPROVED or CHANGES_REQUESTED — by `app.principal_id`, dated) + `portal_contact_columns_only('approval_status','approval_decided_at','approval_by_contact_id','approval_note','updated_at')` (a BEFORE UPDATE trigger whose ARGUMENTS the census test reads back — `updated_at` is listed because the ORM stamps it) + `portal_approval_decision` (the OLD row was PENDING — once per ask); the row is gated by `portal_gate` (client, SHIPPED, the portal switch; no archive term — the writer's). *(Slice 152, 2026-12-28, migration `20261228120000`: its second term reads `status = 'SHIPPED' OR approval_status <> 'NOT_REQUESTED'`, in USING and WITH CHECK alike, so that a client can be asked before the launch. A draft is theirs from the moment staff ask and not before, and is out of their sight again when the question is taken back, or when staff hide a draft that they sent back. What a contact may write is unchanged. A new column, `approval_url`, is staff's: it is not on the contact's list.)* |
| `Document` *(added 2026-08-16)* | UPDATE of the **approval columns only** (mirroring ProjectVersion: `approvalStatus`, `approvalDecidedAt`, `approvalByContactId`, `approvalNote`) on `kind = DELIVERABLE` | Phase 3 deliverable sign-off; the same three mechanisms since 2026-09-27, with `kind = 'DELIVERABLE' AND deleted_at IS NULL` in the policy's WITH CHECK; `approval_version_number` and `approval_requested_at` are STAFF's (the ask), never the contact's; still **no INSERT** — uploads stay brokered |
| `Notification` *(added 2026-08-16)* | UPDATE of `readAt` / `archivedAt` **only**, on rows where `receiver_type = 'CONTACT' AND receiver_id = app.principal_id AND client_id = app.client_id` | the row-pin uses `app.principal_id` (§4.1); the column allowlist is a column-level GRANT (`UPDATE (read_at, archived_at, snoozed_till)` — the third column is granted too, corrected 2026-09-20 by the census) plus a per-row policy — a contact can never mark another contact's row. *(Phase 5 slice 106: `pushed_at` is granted to the same role for the push drain, which runs as SYSTEM under RLS; the trigger `notification_pushed_at_guard` refuses any change to it by any other principal, a contact's included — measured in `src/push/push.dbtest.ts`. The census lists it, because it reads grants, not triggers.)* |
| `ContinuityOpenRequest` | INSERT + withdraw | `CONTACT_PRIMARY` profile only (AUTHZ.md §8, CONTINUITY_BOX.md §3.2) |

**ENFORCED IN THE SCHEMA SINCE 2026-09-20 — and until then the schema did not say this at all** *(Phase 3 slice 2; migrations `20260920230000` + `20260920233000`)*. The table above was a specification that the policies did not implement, measured rather than suspected: `tenant_isolation` is PERMISSIVE **FOR ALL** on every class-B table and `portal_gate`'s WITH CHECK only pinned the row to the contact's own client, so a contact principal could INSERT, UPDATE and DELETE rows of `client`, `contact`, `project`, `project_version`, `milestone`, `service`, `document`, `project_time_summary` and `time_report`, and could DELETE any CLIENT_VISIBLE `work_item` / `work_item_activity` (those two denied INSERT and UPDATE through `portal_gate`'s WITH CHECK, but a DELETE is decided by USING, and USING is the READ gate). The sharpest was `contact`: a **self-signup and a self-promotion to `CONTACT_PRIMARY`** at the data layer, against the invariant slice 1 had closed three separate ways on the AUTH path — none of which is in force inside an ordinary contact transaction. None of it was reachable, because no application code had ever handed a contact-principal transaction to a write; that is exactly the point, and why it was closed before the slices that start handing contacts real surfaces.

Three named RESTRICTIVE policies per class-B table now carry it — `portal_no_insert` / `portal_no_update` / `portal_no_delete` — named rather than folded into `portal_gate`'s qual so that opening one is a visible `DROP POLICY` in a migration and not a two-character edit inside a boolean. **`portal_no_update` is a `WITH CHECK` deny with no `USING`, and that is load-bearing:** Postgres applies the UPDATE policies to a row LOCK, so a RESTRICTIVE `FOR UPDATE … USING` deny also makes `SELECT … FOR SHARE` return nothing — which broke `comment_denorm_guard` and with it the one permitted contact write, reported as `COMMENT_SUBJECT_GONE`. Only the census test's POSITIVE CONTROL could see it; every structural assertion and every denial test passed harder than before. `portal_no_delete` stays a USING deny (DELETE has no WITH CHECK, and a row lock consults UPDATE policies only).

**The census is now a computed property of the database, at column granularity** (`src/portal/census.dbtest.ts`): over every table in `public`, for INSERT/UPDATE/DELETE, combining `pg_policies` with `has_table_privilege` **and** `has_column_privilege` — the latter because `notification`'s entry is a column GRANT, which `has_table_privilege` reports as absent. Measured result, pinned: `audit_event` INSERT (portal actions are audited; append-only, and `audit_portal_select_deny` means a contact cannot read back what it wrote) · `comment` INSERT · `notification` UPDATE of `read_at`, `archived_at` **and `snoozed_till`** (the third column is granted and the documents above name only two — a drift in the docs, not in the schema) — **and, since Phase 5 slice 106, `pushed_at`**, granted for the push drain's SYSTEM principal and refused to every other principal by the trigger `notification_pushed_at_guard` · `search_index` INSERT/UPDATE **pinned to `entity_type = 'COMMENT'`**, which is not a principal-sense entry at all but the feed trigger firing underneath the permitted comment INSERT. *(Migration `20260921000000`, after both fresh reviews: the first cut left `search_index` DELETE open and bound no `entity_type`, so a contact could have emptied or polluted the tenant's own staff search; and `audit_event` INSERT was unbound, so a contact could append a permanent audit row attributed to a MEMBER. Both closed; `comment` also gave up the last `USING`-shaped deny.)* Adding a write means dropping the named policy in a migration, extending the census constant, and shipping the behavioural test **in the same commit**. *(Done for the first time 2026-09-27, Phase 3 slice 70: the two approval doors. The census constant now reads `project_version` and `document` UPDATE as the five columns the `portal_contact_columns_only(...)` trigger names — COMPUTED from `pg_trigger`, not written by hand, because both tables' UPDATE grants are table-level and `has_column_privilege` alone would have said `"*"`. The writes run through `withCensusWrite` (`src/portal/authorize.ts`), the read seam's twin, and `src/portal/signoff.dbtest.ts` measures every refusal raw.)*

**The brokered-write rule, generalised** *(added 2026-08-16)*. **Every other contact-caused write** — creating a REQUEST (`WorkItem kind=REQUEST, source=PORTAL`, forced `CLIENT_VISIBLE`, TRIAGE-category state), completing an own-assigned task (`stateCategory` → DONE on `assigneeContactId = self` only), submitting a credential (3V), consuming a share link (3V), file uploads (below) — runs as: `authorizePortal()` under the contact principal (capability + row visible to that contact) **then** re-enter **`withTenant(tenantId, {type:'system'})`** to perform the write with every forced column stamped server-side. These functions live in **`src/modules/<key>/portal-writes.ts`** and nowhere else — *`portal.ts` until 2026-09-20, when the founder split the writes into their own file so that "this code runs as system" is a property of a filename; the forbidden-columns grep follows both names, and `src/portal/brokered-writes.test.ts` (2026-09-21, with the first such write) pins that every `withTenant` in one takes an inline `{type:'system'}` and that `authorizePortal` is called before it opens.* Two hard corollaries: (a) **`withPlatform` is never called from a portal or tenant route** — an ESLint import-boundary rule makes `withPlatform`/`getPlatformClient` importable only from `(platform)` route code and `jobs/` (§12); (b) **portal *reads* never run under a system principal** — every portal SELECT executes under the RLS-scoped contact principal so the gate, not the projection, is what limits the rows. "View as Contact" reuses the identical read functions (import-graph asserted). Test consequence: the census test must show that a contact-principal INSERT into `work_item` (any kind) is *rejected*, while the brokered path produces exactly one REQUEST row with the forced values. *(Both halves shipped 2026-09-21 with the intake: `src/modules/work/portal-writes.dbtest.ts` drives the rejection and the forced row side by side, and the census itself is UNCHANGED — no policy was dropped for this write.)*

**Contact file uploads do not widen this set — they are brokered** (decided; stated identically in DATA_MODEL.md §2.3 and SECURITY.md §5; built 2026-12-28, slice 153: with a request, with an answer on a task, or alone). A request attachment (~~issue~~ — on a `WorkItem(kind=REQUEST)`, Comment or ProjectUpdate) is not a contact-principal INSERT into the file layer: the server action runs `authorizePortal()` first, then re-enters `withTenant()` as the **`system` principal** to create the `Document` / `FileVersion` / `FileObject` rows (forced `clientId` = the contact's client, forced `CLIENT_VISIBLE` on the `Document`). `FileObject`/`FileVersion` therefore keep `portal_deny` with **no INSERT exception**, `Document` stays writable only by members and the system principal, and the `createdByContactId` / `uploadedByContactId` columns in DATA_MODEL.md are **attribution only** — who caused the upload, never who performed the write. The alternative (a narrow INSERT-only portal policy on the file layer) was rejected: it puts a write grant on the exact tables whose accidental exposure §1 calls the worst bug this product can have, to save one server-side principal switch.

This satisfies the brief's §2 rule structurally: between a portal Contact and another tenant's (or client's) data stand a separate route group, a separate session audience (decision #6), the principal GUC, and a database-enforced RESTRICTIVE policy — a role check is never the only thing.

### 7.3 Staff-side scoping stays in the app layer — deliberately

Member↔client and member↔project scoping (MemberClient, MemberProject; deny-by-default with `client:view_all` seeded on CEO/Manager/Admin templates — settled decision #5) is enforced by the authorization seam (`authorizedClientIds()` → Prisma `where`), **not** by RLS. Reasons: the rule is permission-dependent (`client:view_all` flips it), it changes shape with product needs, and it belongs beside the escalation guards in AUTHZ.md. RLS carries the *hard* boundaries (tenant, contact); assignment scoping is a product-correctness concern with its own deny-matrix tests. Consequence, stated honestly: a bug in the assignment filter can leak client A's data to an unassigned **member of the same tenant** — a real defect, but contained inside one tenant's staff, an order less severe than B1/B2 breaches. The CI suite still covers it (§11).

---

## 8. Structural discipline — FKs, uniques, indexes (v1)

### 8.1 Composite foreign keys

Every client-scoped table references its parent with the tenant id *in* the key:

```sql
ALTER TABLE project
  ADD CONSTRAINT project_client_fk
  FOREIGN KEY (tenant_id, client_id) REFERENCES client (tenant_id, id);
```

Parents carry a redundant `@@unique([tenantId, id])` as the FK target (cheap; PK on `id` remains). Same pattern one level down: `(tenant_id, project_id) → project(tenant_id, id)`, `(tenant_id, role_id) → role(tenant_id, id)`, etc. Effect: a nested write, `connect`, or hand-written INSERT that crosses tenants (or attaches a project to another tenant's client) violates a constraint **even if every code layer fails**. This is the specific closure for the extension's worst escape hatch (§5).

### 8.2 Tenant-scoped uniques

Every business uniqueness is compound with `tenantId`: `@@unique([tenantId, name])` on Role, `@@unique([tenantId, seriesId, number])` on Invoice, etc. Two effects: tenants can't collide, and `findUnique` callers are *forced* to supply `tenantId` (closing escape hatch (b) in §5). Globally-unique fields exist only on global tables (e.g. `User.email`).

### 8.3 Index rule

**Every secondary index on a tenant-owned table leads with `tenantId`** (§5): `@@index([tenantId, clientId])`, `@@index([tenantId, status, dueDate])`, … The RLS predicate then hits the same leading column, keeping policy evaluation index-supported (the other half of the ~2–6% overhead claim). Primary keys stay `id` (UUID; v7 preferred for insert locality — DATA_MODEL.md). Hot queries get `EXPLAIN (ANALYZE, BUFFERS)` spot checks for InitPlan presence and index use.

---

## 9. Database topology — region, roles, connections (v1)

### 9.1 Region: Neon Frankfurt, decided once

The Neon project is created in **AWS Frankfurt `aws-eu-central-1`** — the EU region. **London `aws-eu-west-2` is the UK, not the EU** (adequacy-decision territory ≠ EU residency; brief §9 makes EU non-negotiable), and Neon's Azure regions are deprecated for new projects. **Region is immutable per project** ([Neon regions](https://neon.com/docs/introduction/regions)) — moving later means a new project plus full migration, so this is a create-day decision (listed as *blocks Phase 1* in OPEN_QUESTIONS.md).

Jurisdiction honesty for SECURITY.md's DPA: Neon is a US-owned company (Databricks). Frankfurt satisfies GDPR data-*location*; it does not insulate from US jurisdiction (CLOUD Act). If a tenant contract ever demands EU-*controlled* processing, that is a vendor change, not a config change — disclosed in the sub-processor list now, and one more reason the physical-isolation seam (§10) allows a per-contract cell.

### 9.2 Separate roles, separate URLs

| Role | Created via | Attributes | Grants | Used by | Connection |
|---|---|---|---|---|---|
| `app_migrate` (owner) | Neon default | owner; **subject to FORCE RLS** on DML | DDL, owns objects | Prisma Migrate, seeds | `DIRECT_URL` (unpooled — [Prisma × Neon guidance](https://www.prisma.io/docs/orm/v6/overview/databases/neon)) |
| `app_runtime` | **SQL migration** (§6.1) | LOGIN, **no BYPASSRLS**, no DDL | SELECT/INSERT/UPDATE/DELETE on app tables; **INSERT+SELECT only on `audit_event`** (UPDATE/DELETE revoked) | `withTenant()` | `DATABASE_URL` (pooled, `-pooler`) |
| `app_platform` | SQL migration | LOGIN, **BYPASSRLS (deliberate, audited)** | read-mostly; writes on platform-owned surfaces (Tenant provisioning, entitlements) | `withPlatform()` (§12) | separate env var, loaded only by platform-plane code |

The runtime-restricted vs migrate-owner split is set up in **Phase 1** — Neon's default role is owner-level, and retrofitting connection roles across Migrate (needs elevation) and runtime (must not have it) later is fiddly and risky.

Pooling facts we rely on: the pooled endpoint is PgBouncer in transaction mode, up to 10,000 client connections, with roughly `0.9 × max_connections` concurrently active transactions (≈377 at 1 CU) — ample at target scale. The app runs on Vercel's Node runtime with standard Prisma over TCP. The **Neon serverless driver's HTTP mode is single-shot and cannot run interactive transactions** — it is *incompatible* with the `set_config`-in-transaction pattern and must not be used; WebSocket mode would be the only option if an edge runtime were ever adopted (it is not — ARCHITECTURE.md).

---

## 10. The physical-isolation escape hatch (schema seam **v1**, execution **v2**)

Day-1 provisions, deliberately cheap:

- `Tenant.databaseUrl` — nullable; when set, this tenant's data lives elsewhere. It is a credential: encrypted at rest by the field-encryption service (SECURITY.md).
- `Tenant.cell` — logical placement label, default `'cell-0'`.
- **Per-tenant client factory:** all data access already resolves its Prisma client through one factory keyed by the tenant's effective URL (default pooled client when `databaseUrl` is `NULL`, cached per URL). `withTenant` calls the factory; nothing else changes.

Extraction runbook (mechanical *because* every row carries `tenantId`):

1. Create a new Neon project (Frankfurt, or per-contract jurisdiction); apply the identical migration history.
2. Copy the tenant's slice: `pg_dump --where "tenant_id = …"` per table for small tenants, or PG15+ **logical replication with row-filtered publications** (`WHERE tenant_id = …`) for minimal downtime.
3. Copy required global rows: the Permission catalog, and the User rows of that tenant's members.
4. Verify per-table counts and checksums; optional dual-read soak.
5. Maintenance window: final delta, set `Tenant.databaseUrl`, invalidate the factory cache.
6. Soak, then delete the source slice. Every step emits platform AuditEvents.

Honest costs once any tenant is extracted: migrations fan out to N cells (CI applies to all), and platform-plane aggregates over extracted tenants go through per-cell connections (fan-out or ETL). That is precisely why this is an escape hatch for the tenant who *demands and pays for* physical isolation — not the default.

---

## 11. CI cross-tenant isolation suite (v1, Phase 1, every PR)

Non-negotiable (§5, §12): adversarial, generated from the schema so new tables cannot dodge it, run on real infrastructure.

- **Model census via Prisma DMMF.** Enumerate `Prisma.dmmf.datamodel.models`; classify each as tenant-owned / client-scoped / visibility-bearing / global. **An unclassified model (no `tenantId`, not explicitly allowlisted global) fails the build.** This converts "every tenant-owned row has tenantId" from convention into a checked invariant.
- **Seed** tenants A and B, with clients C1/C2 inside A, via a DMMF-driven factory graph.
- **Read isolation:** for every tenant-owned model, as B: `findMany` → zero A rows; lookups by A's ids → null; counts/aggregates see only B.
- **Write isolation:** as B: update/delete by A ids → zero affected; **nested `connect` from B's create to A's client/project → constraint or RLS error** (exercises §5's worst hatch and §8.1's closure).
- **Fail-closed:** raw query as `app_runtime` with **no GUC set** → zero rows; writes rejected.
- **GUC-leak regression:** after a committed `withTenant(A)`, a fresh no-GUC transaction on the same pool → zero rows (catches any `is_local=false` regression, §4.2).
- **Portal boundary (B2):** as a contact of C1: only `CLIENT_VISIBLE` C1 rows; `INTERNAL` C1 rows invisible; all C2 rows invisible; staff/junction tables invisible (`portal_deny`); writes outside the C1 slice rejected. Plus the member-assignment deny-matrix (AUTHZ.md) for §7.3.
- **Contact-writable census:** enumerate every model via DMMF and attempt an INSERT/UPDATE as a `contact` principal on each; the set that succeeds must equal **exactly** the §7.2 table (~~Issue, IssueComment, ContinuityOpenRequest, ProjectVersion approval columns~~ — **amended 2026-08-16:** `Comment` INSERT, `ProjectVersion` approval columns, `Document` approval columns, `Notification.readAt/archivedAt` on own contact rows, `ContinuityOpenRequest`). Any other success — notably `Document` INSERT, `FileVersion`, `FileObject`, `WorkItem` (any kind), `TimeEntry`, `CredentialSecret` — fails the build. The census file is updated **in the same commit** as any feature that touches it. The brokered paths are tested separately: `authorizePortal` → `system`-principal `withTenant` produces exactly one `Document` (CLIENT_VISIBLE, contact's client) + one `FileVersion` + one `FileObject` with the contact recorded in the attribution columns; likewise exactly one `WorkItem(kind=REQUEST, source=PORTAL, CLIENT_VISIBLE, TRIAGE)` for a request, and a state change only on an own-assigned item.
- **Posture assertions:** every tenant-owned table has `relrowsecurity AND relforcerowsecurity`; `app_runtime` has `rolbypassrls = false`; UPDATE/DELETE on `audit_event` denied. **Amended 2026-08-16 — registry subclasses (§1.1, §7.2):** every model is in exactly one of `principalScoped` / `clientScoped` / `projectScoped`; `projectScoped` ⇒ columns `client_id`, `visibility`, `portal_enabled` + policy `portal_gate` whose qual references `portal_enabled`; `clientScoped` ⇒ `client_id`, `visibility`, `portal_gate`; `principalScoped` ⇒ `portal_deny` and **no `visibility` column**; the `project` fan-out trigger lists every `projectScoped` table (~~generated from the registry, diffed in CI~~ *corrected 2026-09-28: hand-written in the migrations, and checked in CI against the registry by `isolation.dbtest.ts` — §7.2*). Behavioural: `portalEnabled=false` ⇒ **0 rows for a contact across every projectScoped table**.

**Cross-cutting tripwires** *(added 2026-08-16 — work-management plan; each ships in the same commit as the feature it guards, and every phase's definition of done includes them)*:

- **Portal forbidden-columns grep** on `src/modules/*/portal.ts` *(and `portal-writes.ts`, added 2026-09-20)*: no select/return of rates, cost, `internalNotes`, `repoUrl`, `hostingNotes`, non-billable seconds, per-member breakdowns, state *names*, labels, links, `assigneeMemberId`, `Contact.invitedById`, INTERNAL activity rows, ciphertext columns; the allow-list per projection is explicit and the grep fails on anything outside it. **Since 2026-09-21 the "explicit allow-list" half is checked STRUCTURALLY and not merely promised** (`src/authz/portal-projections.test.ts` parses the AST): a read with no `select`, an `include`, an `omit`, raw SQL, a `select` that is not an inline literal, or a relation selected as `true` — which returns every column of the related row while naming no forbidden one — each fails the build. Keys are resolved against `prisma/schema.prisma`, so a relation must carry a nested allow-list of its own. A name list cannot know about an internal column added next year; this can.
- **"No INTERNAL fact to a Contact" fixtures:** INTERNAL child of a CLIENT_VISIBLE parent, INTERNAL comment on a CLIENT_VISIBLE item, unpublished `ProjectUpdate`, hours widget when `hoursSharingMode=NONE`, per-member breakdown, state names, labels — each read as a contact ⇒ absent; "View as Contact" returns byte-identical JSON to a real contact session.
- **Search lexeme probe:** a word that occurs only in an INTERNAL body (or in an enabled project's INTERNAL row, or in a disabled project's CLIENT_VISIBLE row) never matches under a contact principal; the same word matches for a scoped member.
- **Kind-catalog audience test:** every notification kind with `audience` including CONTACT is `clientVisibleOnly`, and a fixture asserts an INTERNAL change never produces a CONTACT-receiver `Notification`/outbox row.
- **`withPlatform` import-boundary test:** `withPlatform`/`getPlatformClient` are unreachable (import graph) from `(tenant)`/`(portal)` route groups and from `src/modules/*/portal.ts`; only `(platform)` and `jobs/` may import them (§7.2 brokered-write rule, §12).
- **Contact-writable census** (above) and **registry posture test** (above) are part of the same tripwire set.

**Feature-critical property tests** *(added 2026-08-16)*, run alongside the suite (against the service container per push, and against real Neon when `neon-smoke.yml` is dispatched — amended 2026-09-01, see Infrastructure below): **rank uniqueness** — 20 concurrent moves *(50 until 2026-09-21)* in one project never violate `UNIQUE (tenant_id, project_id, rank)` and never lose an item; **one running timer** — two concurrent `timer.start` for the same member ⇒ exactly one row with `stopped_at IS NULL` (partial unique index), the other auto-stopped in the same tx; **`ProjectTimeSummary == SUM(time_entry)`** per (project, month) after any random sequence of entry create/edit/delete/reprice, and the summary table has no member column by construction; plus rate-snapshot stability, lock-trigger bypass being transaction-local, AAD binding, and share-link view-once atomicity (owned by SECURITY.md / DATA_MODEL.md but run here).
- **Infrastructure** *(amended 2026-09-01 — founder-approved; the previous text specified an **ephemeral Neon branch** per run and forbade a local database outright)*: each CI run brings its **own `postgres:18` service container** on the runner, migrates it **from empty**, seeds it, and runs the suite **as the real `app_runtime` role**. The original prohibition's *reason* stands and is now enforced rather than assumed: a local role is typically owner/superuser, so RLS false-passes ([Neon's own guidance](https://neon.com/guides/test-rls-on-neon-branches)) — therefore `isolation.dbtest.ts` asserts `current_user` is `app_runtime` (and `app_platform` on the platform seam), and a run that silently fell back to the container's superuser now **fails** instead of passing green. The roles themselves are the same ones production has, created by the `security_foundations` migration, not by a console. What a container cannot speak for is the **pooler** — §4.2's "no design here may rely on session state, ever" — so that is bought back deliberately by `.github/workflows/neon-smoke.yml`: a **manual** run of six chosen files against the real Neon, before a deploy, right after pushing any migration that carries DML, or after anything touching pooling, transactions or the db seam. **What is bought back is pooler SEMANTICS, not production's numbers:** the smoke job crosses the same ~100 ms link the container exists to remove, so it still sets `DB_TX_TIMEOUT_MS` and therefore runs with `maxWait` at 20 s rather than 5 s *(slice 149)*. **The real 5 s connection ceiling — the `maxWait` exhaustion class — is exercised by NOTHING in either pipeline.** Only a co-located runner would close that, and it is recorded as an open gap rather than papered over. The branch design was costed and rejected on 2026-09-01, not abandoned: GitHub bills the **sum** of job-minutes, so a private branch halves wall clock and saves no billable minutes, while the container removes the US↔EU latency that is the actual cost (PLAN §0). The container also removes every real-database credential from the automatic pipeline. This all still matches [AWS SaaS Lens REL_3](https://wa.aws.amazon.com/saas.question.REL_3.en.html) on continuously testing tenant boundaries.

---

## 12. Platform-plane access — sanctioned bypass, heavily audited (v1)

The platform plane (§7) legitimately needs cross-tenant access: provisioning, entitlement changes, billing sync, usage/health, support. Per the brief, **support access is not a backdoor** — so the bypass is narrow, credentialed, and audited:

- **Its own role and pool.** `app_platform` (BYPASSRLS, §9.2) is loaded **only** by platform route-group code (separate middleware and session per §2). Tenant and portal request paths never hold the credential — the bypass is unreachable from them by construction, not by discipline.
- **One entry point:** `withPlatform(platformActor, reason, fn, { readOnly = true, targetTenantId? })`. Read-only by default; every invocation writes an AuditEvent (`actorType: PLATFORM_ADMIN`, action, target, **mandatory reason**) in the same transaction. Events that touch a specific tenant are written with `visibility: 'TENANT'` — they appear in **that tenant's own audit log**, exactly as §7 requires.
- **Support access** to a tenant's data is an explicit, **time-boxed** grant recorded as auditable state, read-only unless escalated — full rules in SECURITY.md (tied to §7 and the DPA's lawful-basis documentation).
- **Impersonation does not use the bypass role.** "Act as member" runs through ordinary `withTenant()` *as that member*, with `impersonatorId` stamped on the session and every audit row — so RLS and all tenant policies remain fully active during impersonation, and the tenant sees both identities in their log.
- **System jobs** (retention cron, Stripe webhook → entitlements refresh) run as the `system` principal through the same `withPlatform` seam; ~~each write audited~~ — **amended 2026-08-16 (work-management plan):** with `*/2` outbox drains, `*/15` timer sweeps, hourly budget checks and nightly summary self-heal, one `platform.system_job` row *per invocation* is ~800 valueless audit rows a day that inflate the retention set. The rule is now: a system job audits **one summary `job.run` event per run** (catalogued action; metadata = job name, tenants touched, counts processed/failed, duration, outcome), written at the end of the run under `withPlatform`; **per-tenant effects are audited inside the re-entered `withTenant(tenantId, {type:'system'})`** with their own catalogued actions (`timer.auto_stopped`, `budget.alert_sent`, `expiration.reminder_sent`, `search.index_rebuilt`, …) so they land in *that tenant's* log exactly as before. `withPlatform` gains an option **`skipInvocationAudit`** that suppresses the per-invocation row; it is **reserved for `type:'system'` actors** — passing it with a `platform_admin` actor throws, so human platform access stays one-row-per-invocation with a mandatory reason. Jobs that touch a tenant's rows do so through `withTenant`, never through raw `app_platform` writes; the platform connection is used only to enumerate tenants / drain the outbox with `FOR UPDATE SKIP LOCKED`. *(2026-12-26, slice 146: the summary row exists, one for the whole hourly run and not one per job: `platform.jobs_finished`, naming the jobs that failed or found something and those whoever runs Fortleva was mailed about; `src/jobs/job-alarm.ts`, through `recordPlatformEvent`. Mail goes out every five minutes, everything else in that run. And ONE read on the platform's role leaves no row at all, `readVitals`, for `/api/health`: §3's seventh entry point says why.)*
- **Break-glass** (psql as owner against production) is an incident *procedure* — documented, logged, post-reviewed in SECURITY.md — never a routine tool. Prisma Studio or ad-hoc consoles are never pointed at production with owner credentials.

---

## 13. Scope summary

| Item | Scope |
|---|---|
| Shared schema + `tenantId`; `withTenant` UoW; where-injection extension; RLS (all tenant-owned tables, portal RESTRICTIVE gates); composite FKs + tenant-scoped uniques + tenantId-leading indexes; role split + separate URLs; CI isolation suite on a per-run Postgres container as `app_runtime` (+ manual real-Neon smoke); `Tenant.databaseUrl`/`cell` seam; `withPlatform` audited bypass | **v1** (Phase 1 foundations — §11 of the brief: never retrofit tenancy) |
| *(added 2026-08-16 — work-management plan)* `app.principal_id` GUC; registry subclasses `principalScoped` / `clientScoped` / `projectScoped` + posture test; denormalised `portal_enabled` + fan-out trigger + three-term `portal_gate` on every projectScoped table; revised contact-writable census + brokered-write rule; `job.run` summary audit + `skipInvocationAudit`; tripwire and property tests (§11); RLS performance rules (§6.4) | **v1** — Phase 1b (GUC, subclasses, `requireRecentMfa`), Phase 2/2W (columns, triggers, policies, tests as tables land), Phase 3 (portal UI over an already-tested gate) |
| Subdomain-per-tenant / custom-domain tenant resolution (hostname→tenantId lookup already stubbed in the resolver seam per settled decision #8) | **v2** |
| Physical extraction of a tenant to its own Neon project (runbook §10) | **v2**, on demand — seam ships in v1 |
| ZenStack policy layer | **v2-watch** (deliberate spike only; v3 was beta at research time) |
| Schema-per-tenant; policy-engine-enforced isolation; per-tenant databases as the default | **skip** |

**Open items routed to OPEN_QUESTIONS.md:** Neon project creation in Frankfurt (blocks Phase 1 — region immutable); confirmation that the audit-retention job runs via Vercel cron (pg_cron does not fire on scale-to-zero); DPA language for the Neon/CLOUD-Act nuance (§9.1).
