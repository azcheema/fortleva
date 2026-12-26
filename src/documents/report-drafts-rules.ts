import type { MadeReportContent } from "./made-report-shape";

/**
 * The drafter's pure rules (Phase 7 slice 120; founder decision C96) — a
 * module with no database import, so the unit test can read them without
 * a connection. The drafter itself is `./report-drafts.ts`.
 */

export type DraftOutcome = "DRAFTED" | "EXISTS" | "NO_AUDIENCE" | "EMPTY" | "TOO_LARGE" | "FAILED";

/** The most clients one kick considers per workspace; the rest are considered next kick. */
export const DRAFT_CLIENT_CAP = 100;
/** A FAILED (client, month) is tried this many times one kick after the other; the ledger's CHECK counts no further. */
export const DRAFT_MAX_ATTEMPTS = 3;
/**
 * And after that this long after each try, for as long as the month is the one
 * that just ended (slice 146). Left alone after its third, a storage that was
 * down for one night of the 1st cost every client that month's report.
 */
export const DRAFT_AGAIN_AFTER_MS = 6 * 60 * 60_000;
/**
 * With less room than this left in the workspace's storage no draft is drawn
 * (slice 146): it would be stored, refused and deleted again, hour after hour.
 * A report takes a fraction of it.
 */
export const DRAFT_NEEDS_ROOM_BYTES = 1_000_000;

/** EMPTY when no project has a finished task or a published update in the month (C96 (a)). */
export const isEmptyContent = (content: MadeReportContent): boolean =>
  content.projects.every((p) => p.tasks.length === 0 && p.updates.length === 0);
