import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { E2ESeed } from "./seed-cli";

export type { E2ESeed };

/**
 * Throwaway-tenant fixture for the browser harness (test-worker side).
 *
 * DATA SAFETY — the rules this fixture exists to obey:
 *   • every row lives in a tenant the fixture provisioned itself, slug
 *     "e2e-" + a random suffix; no other tenant is ever touched, and
 *     "naxdor" is never so much as read;
 *   • teardown runs from global-teardown.ts on success AND on failure,
 *     and goes through `removeTenant`, which refuses any tenant that is
 *     neither "e2e-"-prefixed nor on seed-cli's explicit DBTEST_PREFIXES
 *     allow-list, and refuses ANY tenant holding a member whose email is
 *     outside "@test.invalid" — the guard that does the real work
 *     (widened 2026-09-02 so the vitest suite's orphans can be swept
 *     too; before that the browser harness cleaned up and the DB suite
 *     never did);
 *   • the owner password is generated per run, handed to the fixture
 *     worker in an env var, and never written to a file or printed.
 *
 * The database work itself happens in e2e/fixtures/seed-cli.ts under
 * tsx — same platform-client provisioning as src/members/dbtest-fixture.ts.
 */

const exec = promisify(execFile);

export const AUTH_DIR = join(process.cwd(), ".auth");
export const STORAGE_STATE = join(AUTH_DIR, "member.json");
/**
 * The CONTACT plane's storage state (Phase 3). A separate jar, not a
 * second cookie in the member one: the two planes are separate tables,
 * separate secrets and separate cookie names, and a walk that carried
 * both would be testing a browser state no real person has.
 */
export const CONTACT_STORAGE_STATE = join(AUTH_DIR, "contact.json");
const SEED_FILE = join(AUTH_DIR, "seed.json");

const TSX = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
const CLI = join(process.cwd(), "e2e", "fixtures", "seed-cli.ts");
const MARKER = "__E2E_RESULT__";

async function runCli<T>(args: string[], env: Record<string, string> = {}): Promise<T> {
  const { stdout } = await exec(process.execPath, [TSX, CLI, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    maxBuffer: 8 * 1024 * 1024,
  });
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith(MARKER));
  if (!line) throw new Error(`fixture worker produced no result:\n${stdout}`);
  return JSON.parse(line.slice(MARKER.length)) as T;
}

/**
 * Provision the throwaway tenant with an owner who can really sign in
 * (verified email + credential account), a client, a project, a
 * milestone, one CLIENT_VISIBLE and one INTERNAL document — and, since
 * Phase 3, a CONTACT_PRIMARY contact with a portal credential.
 * Both passwords are returned for the caller's memory only.
 */
export async function provisionE2ETenant(): Promise<{
  password: string;
  contactPassword: string;
  tenantSlug: string;
}> {
  const password = randomBytes(24).toString("base64url");
  const contactPassword = randomBytes(24).toString("base64url");
  const { tenantSlug } = await runCli<{ tenantSlug: string }>(["provision", SEED_FILE], {
    E2E_OWNER_PASSWORD: password,
    E2E_CONTACT_PASSWORD: contactPassword,
  });
  return { password, contactPassword, tenantSlug };
}

/** Idempotent: does nothing when the seed file is already gone. */
/** Remove throwaway tenants an interrupted run orphaned (older than
 * maxAgeMinutes). Prefix-guarded in the worker; never touches a real
 * tenant. Returns how many were removed. */
export async function sweepStaleE2ETenants(maxAgeMinutes = 60): Promise<number> {
  const { swept } = await runCli<{ swept: number }>(["sweep", String(maxAgeMinutes)]);
  return swept;
}

export async function teardownE2ETenant(): Promise<boolean> {
  const { removed } = await runCli<{ removed: boolean }>(["teardown", SEED_FILE]);
  return removed;
}

/** Read a document's stored visibility — the DB half of the assertions. */
export async function documentVisibility(documentId: string): Promise<string> {
  const { visibility } = await runCli<{ visibility: string }>(["visibility", documentId]);
  return visibility;
}

/**
 * Restore a seeded document to a known visibility. Specs call this
 * before they run so each starts from the fixture as provisioned,
 * whatever a previous (possibly failing) spec left behind.
 */
export async function setDocumentVisibility(
  documentId: string,
  value: "INTERNAL" | "CLIENT_VISIBLE",
): Promise<void> {
  await runCli(["set-visibility", documentId, value]);
}

/**
 * A CLIENT_VISIBLE comment under one of the fixture tenant's tasks, by
 * project id + number: the child that makes the `V` picker's downgrade
 * refuse and explain. Written raw — no comment UI exists yet.
 */
export async function addClientVisibleComment(projectId: string, number: number): Promise<string> {
  const { commentId } = await runCli<{ commentId: string }>([
    "client-visible-comment",
    projectId,
    String(number),
  ]);
  return commentId;
}

/** A task's stored visibility and its client-visible comment count (slice 72). */
export type ItemVisibilityRecord = { visibility: string; clientVisibleComments: number };

export async function readItemVisibility(projectId: string, number: number): Promise<ItemVisibilityRecord> {
  return runCli<ItemVisibilityRecord>(["item-visibility", projectId, String(number)]);
}

/** A comment written by the client's contact, at a chosen visibility (C37's fixture). */
export async function addContactComment(
  projectId: string,
  number: number,
  visibility: "INTERNAL" | "CLIENT_VISIBLE",
): Promise<string> {
  const { commentId } = await runCli<{ commentId: string }>(["contact-comment", projectId, String(number), visibility]);
  return commentId;
}

export type MilestoneRecord = {
  name: string;
  dueAt: string | null;
  visibility: string;
};

/**
 * The stored milestone — hazard H1's regression check. Editing one
 * field through an inline edit must leave the other two byte-identical.
 */
export async function readMilestone(milestoneId: string): Promise<MilestoneRecord> {
  return runCli<MilestoneRecord>(["milestone", milestoneId]);
}

/**
 * Make a project with more rows than the virtualisation threshold. Used
 * by exactly one spec, which drops it again — it is not part of the
 * standing fixture, so no other spec and no visual stop ever sees it.
 */
export async function createBigProject(
  tenantId: string,
  size = 250,
): Promise<{ projectId: string; key: string; size: number }> {
  return runCli(["big-project", tenantId, String(size)]);
}

export async function dropProject(projectId: string): Promise<void> {
  await runCli(["drop-project", projectId]);
}

/**
 * A portal request as the DATABASE holds it — the columns the portal
 * never renders, plus the actor on its audit row.
 *
 * The browser proves that a client can submit one; only this proves
 * what was written. The audit actor in particular can only be checked
 * through a REAL request: the contact principal comes from a cookie, so
 * a service-level test and a browser test could both be green while the
 * HTTP path attributed the row to SYSTEM.
 */
export type PortalRequestRecord = {
  id: string;
  number: number;
  title: string;
  descriptionText: string | null;
  visibility: string;
  portalEnabled: boolean;
  stateCategory: string;
  triageStatus: string | null;
  /** ISO text over the CLI's JSON; null until the agency accepts the request (C31). */
  acceptedAt: string | null;
  reportedByContactId: string | null;
  createdByMemberId: string | null;
  clientId: string;
  projectId: string;
  auditActorType: string | null;
  auditActorId: string | null;
};

export async function readPortalRequests(tenantId: string): Promise<PortalRequestRecord[]> {
  return runCli(["portal-requests", tenantId]);
}

/**
 * Hand the fixture back as provisioned — see the CLI's own note on why
 * this runs in `afterAll` and never in a `finally`, and why it is scoped
 * to the SUBMITTER rather than to a clock or to every request row of the
 * tenant.
 */
export async function clearPortalRequests(tenantId: string, contactEmail: string): Promise<number> {
  const { cleared } = await runCli<{ cleared: number }>([
    "clear-portal-requests",
    tenantId,
    contactEmail,
  ]);
  return cleared;
}

export type NotificationRecord = {
  id: string;
  kind: string;
  /** Whose it is: every person's rows are in the answer. */
  receiverId: string;
  reason: string | null;
  entityId: string;
  read: boolean;
  archived: boolean;
  snoozed: boolean;
};

/** The stored notification rows — inbox state is a fact in the
 * database, so the spec asserts on it rather than on a toast. */
export async function readNotifications(tenantId: string): Promise<NotificationRecord[]> {
  return runCli(["notifications", tenantId]);
}

/** Hand the standing fixture's notification back unread: the rail badge
 * is part of every screenshot the visual sweep takes. */
export async function resetNotifications(tenantId: string): Promise<number> {
  const { reset } = await runCli<{ reset: number }>(["reset-notifications", tenantId]);
  return reset;
}

/** Two more rows for one member — one now, one 40 days old (slice 104). */
export async function plantNotifications(tenantId: string, memberId: string): Promise<{ today: string; older: string }> {
  return runCli(["plant-notifications", tenantId, memberId]);
}

/** Delete what `plantNotifications` planted, and nothing else. */
export async function clearPlantedNotifications(tenantId: string): Promise<number> {
  const { cleared } = await runCli<{ cleared: number }>(["clear-planted-notifications", tenantId]);
  return cleared;
}

/**
 * Delete the throwaway tenant's asks to open sealed logins, and the
 * contact's counted password checks with them (3V slice 93b) — see
 * seed-cli's `resetSealedAsks`.
 */
export async function resetSealedAsks(tenantId: string): Promise<number> {
  const { reset } = await runCli<{ reset: number }>(["reset-sealed-asks", tenantId]);
  return reset;
}

/** Every decided sign-off of the standing fixture back to PENDING (the sign-off spec's teardown). */
export async function resetSignoffs(tenantId: string): Promise<number> {
  const { reset } = await runCli<{ reset: number }>(["reset-signoffs", tenantId]);
  return reset;
}

/** Every portal section of every seeded project shown again (the section-switch spec's teardown). */
export async function resetPortalSections(tenantId: string): Promise<number> {
  const { reset } = await runCli<{ reset: number }>(["reset-portal-sections", tenantId]);
  return reset;
}

/** One seeded project's update schedule back to none (slice 102 — the schedule spec's setup and teardown). */
export async function resetUpdateSchedule(tenantId: string, projectKey: string): Promise<number> {
  const { reset } = await runCli<{ reset: number }>(["reset-update-schedule", tenantId, projectKey]);
  return reset;
}

/** Remove every progress-update layout of the e2e workspace (slice 105). Returns how many. */
export async function resetUpdateLayouts(tenantId: string): Promise<number> {
  const { deleted } = await runCli<{ deleted: number }>(["reset-update-layouts", tenantId]);
  return deleted;
}

/**
 * Put the workspace's invoice details (company, payment, default terms) back
 * to none through the platform role — no authenticator code spent (Phase 4
 * slice 107; `seed-cli.ts`'s `resetInvoiceDetails` says why that matters).
 */
export async function resetInvoiceDetails(tenantId: string): Promise<void> {
  await runCli<{ reset: number }>(["reset-invoice-details", tenantId]);
}

/** The workspace's own name back, and no privacy page, no code spent (slice 151). */
export async function resetCompanyFace(tenantId: string, name: string): Promise<void> {
  await runCli<{ reset: number }>(["reset-company-face", tenantId, name]);
}

/** The workspace's Fortnox connection and connect attempts forgotten, and the fake's company file (slice 114). */
export async function forgetFortnox(tenantId: string): Promise<void> {
  await runCli<{ forgotten: number }>(["forget-fortnox", tenantId]);
}

/** The SECOND workspace ready for a night: its books reset, two invoices issued, connected to its fake Fortnox (slice 114b; `seed-cli.ts` says how). */
export async function readyFortnoxNightWorkspace(tenantId: string): Promise<{ ready: boolean; invoices: number }> {
  return runCli<{ ready: boolean; invoices: number }>(["fortnox-night-workspace", tenantId]);
}

/** The getting-started list back ON in that workspace (slice 121, `first-run.spec.ts`). */
export async function firstRunOn(tenantId: string): Promise<{ on: number }> {
  return runCli<{ on: number }>(["first-run-on", tenantId]);
}

/** A NEW empty project in the owner's SECOND workspace, for `import.spec.ts` (slice 121). */
export async function importWorkspace(tenantId: string): Promise<{ projectKey: string; projectName: string }> {
  return runCli<{ projectKey: string; projectName: string }>(["import-workspace", tenantId]);
}

/** A project to save as a template, in a throwaway workspace (slice 124, `templates.spec.ts`). */
export async function templateSource(tenantId: string): Promise<{ projectKey: string; projectName: string }> {
  return runCli<{ projectKey: string; projectName: string }>(["template-source", tenantId]);
}

/** `calendar.spec.ts`'s project (slice 128): two tasks due today and in two days, and a weekly repeat next tomorrow. */
export type CalendarWorkspace = {
  projectKey: string;
  today: string;
  first: { number: number; title: string };
  second: { number: number; title: string };
  weekly: { number: number; title: string; copyDue: string };
};

export async function calendarWorkspace(tenantId: string): Promise<CalendarWorkspace> {
  return runCli<CalendarWorkspace>(["calendar-workspace", tenantId]);
}

/** `tasks.spec.ts`'s two projects (slice 130): one dated with a milestone and three tasks, one undated with one. */
export type TasksWorkspace = {
  projectKey: string;
  projectName: string;
  otherKey: string;
  today: string;
  overdue: { number: number; title: string };
  mine: { number: number; title: string };
  later: { number: number; title: string };
  elsewhere: { number: number; title: string };
};

export async function tasksWorkspace(tenantId: string): Promise<TasksWorkspace> {
  return runCli<TasksWorkspace>(["tasks-workspace", tenantId]);
}

/** Two workspaces nobody has used yet, for the picture test's walk over empty pages (slice 150). */
export type EmptyWorkspaces = {
  /** Nobody but its owner in it. */
  empty: { tenantId: string; name: string };
  /** One client, one project they can see, one person there who can sign in. */
  begun: { tenantId: string; name: string; clientId: string; projectKey: string; contactEmail: string };
};

export async function emptyWorkspaces(userId: string, contactPassword: string): Promise<EmptyWorkspaces> {
  return runCli<EmptyWorkspaces>(["empty-workspaces", userId], { E2E_CONTACT_PASSWORD: contactPassword });
}

/** Throwaway workspaces a test made for itself, gone when it is done. */
export async function removeWorkspaces(tenantIds: readonly string[]): Promise<void> {
  await runCli(["remove-workspaces", ...tenantIds]);
}

/** `move-task.spec.ts`'s client (slice 131): two projects, a task with one subtask in the first. */
export type MoveWorkspace = { fromKey: string; toKey: string; toName: string; number: number; title: string };

export async function moveWorkspace(tenantId: string): Promise<MoveWorkspace> {
  return runCli<MoveWorkspace>(["move-workspace", tenantId]);
}

/** A task's repeat planted due — its next day yesterday in UTC (slice 127, `repeat.spec.ts`). */
export async function repeatDue(tenantId: string, projectKey: string, number: number): Promise<{ nextOn: string }> {
  return runCli<{ nextOn: string }>(["repeat-due", tenantId, projectKey, String(number)]);
}

/** The repeating-task copier for one throwaway workspace (slice 127) — never the jobs route. */
export async function runRepeats(tenantId: string): Promise<{ made: number; failed: number }> {
  return runCli<{ made: number; failed: number }>(["run-repeats", tenantId]);
}

/** Every project template of a throwaway workspace deleted (slice 124, `templates.spec.ts`'s afterAll). */
export async function clearTemplates(tenantId: string): Promise<{ removed: number }> {
  return runCli<{ removed: number }>(["clear-templates", tenantId]);
}

/** Every saved view of a throwaway workspace deleted (slice 136, `saved-views.spec.ts`'s afterAll). */
export async function clearSavedViews(tenantId: string): Promise<{ removed: number }> {
  return runCli<{ removed: number }>(["clear-saved-views", tenantId]);
}

/** The workspace's default stages put back to Fortleva's original set (slice 123, `stages.spec.ts`). */
export async function resetStagePreset(tenantId: string): Promise<{ removed: number }> {
  return runCli<{ removed: number }>(["reset-stage-preset", tenantId]);
}

/** One run of the nightly send for that workspace, against the fake Fortnox (slice 114b). */
export async function runFortnoxNight(tenantId: string): Promise<{ skipped: string | null; booked: number; files: number; stopped: string | null }> {
  return runCli<{ skipped: string | null; booked: number; files: number; stopped: string | null }>(["run-fortnox-night", tenantId]);
}

/** The night stopped (slice 114c): one more invoice, the night opened, the fake Fortnox with no financial year. */
export async function stopFortnoxWorkspace(tenantId: string): Promise<{ ready: boolean; invoice: string }> {
  return runCli<{ ready: boolean; invoice: string }>(["fortnox-stop-workspace", tenantId]);
}

/** The workspace's Fortnox connection disconnected as its owner (slice 114c), without a code. */
export async function disconnectFortnoxWorkspace(tenantId: string): Promise<{ disconnected: number }> {
  return runCli<{ disconnected: number }>(["fortnox-disconnect", tenantId]);
}

/** The workspace ready to issue — company details, a real encrypted Bankgiro, the client's address (slice 108; `seed-cli.ts` says how). */
export async function readyInvoicing(tenantId: string, clientId: string): Promise<void> {
  await runCli<{ ready: number }>(["ready-invoicing", tenantId, clientId]);
}

/** `count` billable hours of a member on a project, on one day five weeks back (slice 110). */
export async function plantHours(tenantId: string, projectId: string, memberId: string, count: number): Promise<{ ids: string[]; day: string }> {
  return runCli<{ ids: string[]; day: string }>(["plant-hours", tenantId, projectId, memberId, String(count)]);
}

/** A week from this Monday with the marks an hour's row can carry, for the walks over all pages (slice 158; `seed-cli.ts` says which). */
export async function plantMarkedWeek(seed: E2ESeed, monday: string): Promise<string[]> {
  return (await runCli<{ ids: string[] }>(["plant-marked-week", seed.tenantId, seed.projectId, seed.memberId, monday])).ids;
}

/** Take away the hours with these ids. */
export async function clearHours(tenantId: string, ids: readonly string[]): Promise<number> {
  return (await runCli<{ removed: number }>(["clear-hours", tenantId, ...ids])).removed;
}

/** Two shifts of a member's that the automatic close ended, three weeks back (slice 145). Returns that week's days, Monday first. */
export async function plantForgottenShifts(tenantId: string, memberId: string): Promise<string[]> {
  return (await runCli<{ days: string[] }>(["plant-forgotten-shifts", tenantId, memberId])).days;
}

/** Take away every shift of a member's on these days. */
export async function clearShifts(tenantId: string, memberId: string, days: readonly string[]): Promise<number> {
  return (await runCli<{ removed: number }>(["clear-shifts", tenantId, memberId, ...days])).removed;
}

/** Three emails that were given up: two to a member at an address they no longer have, which is returned, and one to a contact (slice 146). */
export async function plantUnsentMail(tenantId: string, memberId: string, contactEmail: string): Promise<string> {
  return (await runCli<{ former: string }>(["plant-unsent-mail", tenantId, memberId, contactEmail])).former;
}

/** Take away what `plantUnsentMail` planted, sent again or not. */
export async function clearUnsentMail(tenantId: string): Promise<number> {
  return (await runCli<{ removed: number }>(["clear-unsent-mail", tenantId])).removed;
}

/**
 * The fixture owner's SECOND workspace ready for a year end (slice 111b; CI
 * only — `seed-cli.ts`'s `yearEndWorkspace` says how): reset, two invoices
 * planted in the year that ended on `yearEnd`. `planted: false` where the
 * database's owner is no superuser — the caller skips.
 */
export async function readyYearEndWorkspace(tenantId: string): Promise<{ planted: boolean; yearEnd?: string }> {
  return runCli<{ planted: boolean; yearEnd?: string }>(["year-end-workspace", tenantId]);
}

/** The invoice-number series from `first`, made once (slice 108). Returns the next number. */
export async function setInvoiceSeries(tenantId: string, first: number): Promise<number> {
  const { nextNumber } = await runCli<{ nextNumber: number }>(["set-invoice-series", tenantId, String(first)]);
  return nextNumber;
}

/**
 * Age the vault member's second factor — past the vault window (C52), unless
 * told how many minutes: the next visit to the Vault tab finds THE DOOR.
 * Returns how many sessions were aged.
 */
export async function ageVaultFactor(tenantId: string, email: string, minutes = 20): Promise<number> {
  const { aged } = await runCli<{ aged: number }>(["age-vault-factor", tenantId, email, String(minutes)]);
  return aged;
}

/** A login the fixture contact handed over through the portal, as the database holds it (3V slice 96). */
export type PortalSubmissionRecord = {
  id: string;
  name: string;
  submittedName: string | null;
  submittedByContactId: string | null;
  type: string;
  visibility: string;
  clientId: string | null;
  projectId: string | null;
  url: string | null;
  createdByMemberId: string | null;
  auditActorType: string | null;
  auditActorId: string | null;
};

export async function readPortalSubmissions(tenantId: string, contactEmail: string): Promise<PortalSubmissionRecord[]> {
  return runCli(["portal-submissions", tenantId, contactEmail]);
}

/** Hand back what `portal-send-login.spec.ts` sent — from `afterAll`, never a `finally`. */
export async function clearPortalSubmissions(tenantId: string, contactEmail: string): Promise<number> {
  const { cleared } = await runCli<{ cleared: number }>(["clear-portal-submissions", tenantId, contactEmail]);
  return cleared;
}

/** A contract signed elsewhere, put in for `clientId` by `memberId` (slice 112c) — its id. */
export async function plantUploadedContract(tenantId: string, clientId: string, memberId: string, title: string): Promise<string> {
  const { id } = await runCli<{ id: string }>(["plant-uploaded-contract", tenantId, clientId, memberId, title]);
  return id;
}

/** A renewal draft for `clientId`, made by the tenant's own renewal run (slice 113b) — its id and its agreement's. */
export async function plantRenewalDraft(tenantId: string, clientId: string): Promise<{ invoiceId: string; serviceId: string }> {
  return runCli<{ invoiceId: string; serviceId: string }>(["plant-renewal-draft", tenantId, clientId]);
}

/** `renewal-invoices.spec.ts`'s clean-up: the renewal notices, the planted drafts and agreements (slice 113b). */
export async function clearRenewalDrafts(tenantId: string): Promise<number> {
  const { cleared } = await runCli<{ cleared: number }>(["clear-renewal-drafts", tenantId]);
  return cleared;
}

/** `contracts.spec.ts`'s portal half: the agency's contract notices and the contract mails (slice 112b2). */
export async function clearContractNotices(tenantId: string): Promise<number> {
  const { cleared } = await runCli<{ cleared: number }>(["clear-contract-notices", tenantId]);
  return cleared;
}

/** Hand back the asks `portal-login-ask.spec.ts` made of the fixture contact (3V slice 98) — from `afterAll`. */
export async function clearLoginAsks(tenantId: string, contactEmail: string): Promise<number> {
  const { cleared } = await runCli<{ cleared: number }>(["clear-login-asks", tenantId, contactEmail]);
  return cleared;
}

/**
 * The link in the fixture contact's weekly summary, both of their mails set back
 * on first (client-summary.spec's tests, Phase 5 slice 101).
 */
export async function clientSummaryLink(tenantId: string, contactEmail: string): Promise<string> {
  const { token } = await runCli<{ token: string }>(["client-summary-link", tenantId, contactEmail]);
  return token;
}

/**
 * Block one of the fixture tenant's own addresses on the reserved
 * `@e2e-undeliverable.invalid` domain, as an SES bounce would (slice 103), and
 * clear it again — the block and the tenant's member invitations to it —
 * `undeliverable.spec.ts`; the clearing belongs in `afterAll`.
 */
export async function suppressAddress(tenantId: string, email: string): Promise<void> {
  await runCli<{ suppressed: string }>(["suppress-address", tenantId, email]);
}
export async function clearUndeliverable(tenantId: string, email: string): Promise<void> {
  await runCli<{ invites: number; blocks: number }>(["clear-undeliverable", tenantId, email]);
}

/** Mark a live login of the fixture tenant "Change soon", by name (vault.spec's slice 94 test). */
export async function flagLogin(tenantId: string, name: string): Promise<number> {
  const { flagged } = await runCli<{ flagged: number }>(["flag-login", tenantId, name]);
  return flagged;
}

/** A member's next timer start is their first again: the staff notice shows (time.spec's task-timer test). */
export async function forgetStaffNotice(tenantId: string, email: string): Promise<number> {
  const { forgotten } = await runCli<{ forgotten: number }>(["forget-notice", tenantId, email]);
  return forgotten;
}

/**
 * THE RAW INVITATION TOKEN, READ OUT OF THE DEV OUTBOX — the one claim
 * no dbtest can make, which is why `portal-invite.spec.ts` exists: a
 * member presses Invite, and the link the contact receives is the link
 * that works.
 *
 * `inviteContact` mails it AFTER its transaction commits and stores only
 * a sha256, so this file is the only place the raw token has ever
 * existed. The app process writes it; the test worker reads it; they
 * share a working directory because Playwright's `webServer` inherits
 * the config's. **It needs `MAIL_DEV_OUTBOX=1` in `webServer.env`** —
 * `next start` runs as production, where `src/mailer` otherwise refuses
 * the dev transport and `send()` throws after the row is already
 * written.
 *
 * DEFENSIVELY: the file is never truncated, may not exist at all on a
 * fresh checkout, and the mailer's own write is wrapped in a silent
 * catch. Filtering on the address and taking the LAST line is what
 * makes it correct under a resend — re-inviting supersedes, so the last
 * token for an address is the only live one.
 */
export function readPortalInviteToken(email: string): string | null {
  return lastLinkTokenTo(email, /\/portal\/invite\/([A-Za-z0-9_-]+)/);
}

/**
 * The WHOLE last portal password-reset link mailed to `email` — origin and
 * all, exactly as the recipient would click it, so a spec opens the address
 * the mail actually carries rather than one it rebuilt from a path (a review
 * finding: the first version returned the token and the spec reassembled
 * the URL, which proved nothing about the origin `portalResetUrl` wrote).
 * It is the new-password screen's address, not Better Auth's callback. The
 * mail is sent after the response, so a caller polls this.
 */
export function readPortalResetLink(email: string): string | null {
  return lastLinkTokenTo(email, /(https?:\/\/\S+\/portal\/reset-password\/[A-Za-z0-9_-]+)/);
}

/**
 * THE MEMBER PLANE'S TWO RECOVERY LINKS (C30), whole, as the recipient
 * would click them — `readPortalResetLink`'s contract, for
 * `memberResetUrl` and `confirmEmailUrl` (src/auth/member-recovery.ts).
 *
 * **ANCHORED ON THE ORIGIN**, and that is the point of `[^/\s]+`: the path
 * must begin `/reset-password/` straight after the host, so the PORTAL's
 * `/portal/reset-password/…` can never be read as a member link — the
 * looser `\S+` the portal's pattern uses would match both. The
 * confirmation link is a JWT (three base64url parts joined by dots) and
 * may carry `?next=…`, which is part of the address the person opens.
 * Both mails go after the response, so a caller polls.
 */
const MEMBER_RESET_LINK = /(https?:\/\/[^/\s]+\/reset-password\/[A-Za-z0-9_-]+)/;
const MEMBER_CONFIRM_LINK = /(https?:\/\/[^/\s]+\/confirm-email\/[A-Za-z0-9_.-]+(?:\?\S*)?)/;

export function readMemberResetLink(email: string): string | null {
  return lastLinkTokenTo(email, MEMBER_RESET_LINK);
}

export function readMemberConfirmLink(email: string): string | null {
  return lastLinkTokenTo(email, MEMBER_CONFIRM_LINK);
}

/**
 * How many confirmation mails `email` has been sent — `member-recovery.spec.ts`
 * counts them, because "signing in with the right password to an address
 * nobody has confirmed mails a NEW link, and a wrong password mails
 * nothing" is a claim about how many there are, not about the last one.
 */
export function countMemberConfirmMails(email: string): number {
  return messagesTo(email, MEMBER_CONFIRM_LINK).length;
}

/**
 * THE LAST SHARE-LINK CODE mailed to `email` (3V slice 90), read out of the
 * dev outbox the way the recipient reads their mail. The share page mails
 * it after its transaction commits, before it answers — but a caller polls
 * anyway, as every outbox reader here does. English or Swedish, whichever
 * the visitor's page was in.
 */
export function readShareCode(email: string): string | null {
  return lastLinkTokenTo(email, /(?:Your code is|Din kod är) (\d{6})/);
}

/**
 * THE LAST REPLY-ADDRESS CONFIRMATION LINK mailed to `email` (Phase 5 slice
 * 100), whole, as the mailbox's holder would click it. The secret exists
 * nowhere else: only its hash is stored. Anchored on the origin, like the
 * member links above. Mailed before the action answers, but a caller polls.
 */
export function readReplyAddressMailLink(email: string): string | null {
  return lastLinkTokenTo(email, /(https?:\/\/[^/\s]+\/reply-address\/[A-Za-z0-9_.-]+)/);
}

/** The bodies of every message to `email` whose text matches `pattern`, oldest first. */
function messagesTo(email: string, pattern: RegExp): string[] {
  const file = join(process.cwd(), ".dev-outbox", "outbox.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as { to?: unknown; text?: unknown }];
      } catch {
        return [];
      }
    })
    .flatMap((msg) =>
      msg.to === email && typeof msg.text === "string" && pattern.test(msg.text) ? [msg.text] : [],
    );
}

/** The first capture of `pattern` in the last message to `email`, if any. */
function lastLinkTokenTo(email: string, pattern: RegExp): string | null {
  const text = messagesTo(email, pattern).at(-1);
  if (text === undefined) return null;
  return text.match(pattern)?.[1] ?? null;
}

/** Erase a contact the spec created, whatever state it reached. */
export async function removeSpecContact(tenantId: string, email: string): Promise<boolean> {
  const { removed } = await runCli<{ removed: boolean }>(["remove-contact", tenantId, email]);
  return removed;
}

/**
 * Erase people `member-recovery.spec.ts` signed up — users who belong to
 * no workspace, so no tenant teardown ever reaches them. The worker
 * refuses any address outside the recovery fixture's prefixes and
 * `@test.invalid`, and anyone holding a membership or a console role
 * (`removeRecoveryUsers`). An address that never became a user is not an
 * error. Returns how many were removed.
 */
export async function removeSpecUsers(emails: readonly string[]): Promise<number> {
  const { removed } = await runCli<{ removed: number }>(["remove-users", ...emails]);
  return removed;
}

export function readSeed(): E2ESeed | null {
  if (!existsSync(SEED_FILE)) return null;
  return JSON.parse(readFileSync(SEED_FILE, "utf8")) as E2ESeed;
}

/** For specs: the seed must exist, or global setup did not run. */
export function requireSeed(): E2ESeed {
  const seed = readSeed();
  if (!seed) throw new Error("e2e seed missing — global setup did not run");
  return seed;
}

export function clearAuthState(): void {
  rmSync(STORAGE_STATE, { force: true });
}
