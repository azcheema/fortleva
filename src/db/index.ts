/**
 * The ONLY public surface of the data layer (TENANCY.md §3, one-seam
 * rule). The base Prisma client is module-private; ESLint blocks
 * importing src/db/client or src/generated/prisma anywhere else.
 */
export { withTenant, withPlatform } from "./with-tenant";
// The product's tuned transaction budget and lock-wait bound, for the auth
// layer's own short transactions on the raw client (`src/auth/mail-budget.ts`)
// — which must not quietly keep Prisma's untuned 5 s default, or an unscaled
// lock wait, across the Neon link.
export { lockTimeoutSetting, txOptions } from "./with-tenant";
export type { TenantDb, PlatformActor } from "./with-tenant";
export { withUser } from "./with-user";
// The platform-plane audit writer. A FOURTH narrow entry point beside
// withTenant/withPlatform/withUser, and deliberately narrow: it is the
// only path that can write an audit row with tenant_id NULL without also
// writing withPlatform's self-describing invocation row. Only
// src/auth/platform-audit-hooks.ts and the jobs (the hourly run's own row,
// src/jobs/job-alarm.ts) may import it (pinned by
// src/db/import-boundary.test.ts).
export { recordPlatformEvent } from "./platform-audit";
// The PORTAL IDENTITY seam. A FIFTH narrow entry point: the only way
// the portal auth plane can see a `contact` row before any tenant is
// known. It does not bypass RLS — it names one row to policies that
// admit one row — but it is the one place where an unauthenticated
// request reaches a tenant-scoped table, so it gets the same treatment
// as recordPlatformEvent: exactly one permitted importer
// (src/auth/portal.ts), pinned by src/db/import-boundary.test.ts.
export { portalAuthClient, PortalIdentityRefused } from "./portal-identity";
export type { UserDb } from "./with-user";
export type { Principal, TenantContext } from "./context";
export { currentTenantId, currentPrincipal } from "./context";
export {
  MODEL_CLASSES,
  RLS_CLASSES,
  PORTAL_GATE_VARIANTS,
  PORTAL_ENABLED_FANOUT_TARGETS,
  classOf,
  allClassifiedModels,
  tableNameOf,
} from "./model-registry";
export type { ModelClass, RlsClass } from "./model-registry";
export { lockCounter, nextCounter, nextCounters } from "./counters";
// The SUPPRESSION LOOKUP (Phase 5 slice 103, founder decision C71 (e)). A
// SIXTH narrow entry point: one read of the GLOBAL `email_suppression` table
// on the runtime client, outside any seam, so that every `send()` — the
// password reset, the sign-in code, the invitation, sent from a request with
// no tenant, user or platform principal to open one for — skips a blocked
// address. Read-only, one primary key, one bit; `app_runtime` holds SELECT
// alone on the table. Exactly one permitted importer (src/mailer/index.ts),
// pinned by src/db/import-boundary.test.ts — a page asks through its own
// transaction instead (src/notify/undeliverable.ts). TENANCY.md §3 records the
// carve-out.
export { isAddressSuppressed } from "./email-suppression";
// The DATABASE'S PULSE (slice 146). A SEVENTH narrow entry point: whether the
// database answers, when the hourly run last finished and whether mail goes
// out, for `/api/health`, which nobody signed in asks. It reads as the platform,
// on a client of its own whose questions end by themselves, and without
// `withPlatform`'s row about itself, because it is asked all day long; what
// comes out is a time and a yes or no. Exactly one permitted
// importer (src/app/api/health/route.ts), pinned by
// src/db/import-boundary.test.ts.
export { readVitals } from "./health";
export type { Vitals } from "./health";
