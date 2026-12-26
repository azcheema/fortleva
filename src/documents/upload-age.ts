/**
 * HOW LONG AN UPLOAD MAY TAKE. A file's row stands PENDING from the moment its
 * upload is presigned until it is committed (`commitFileObject`), and holds its
 * share of the workspace's storage. One that is abandoned is released by the
 * hourly run, which deletes its bytes first and gives the row up after
 * (`src/jobs/expire-pending-uploads.ts`).
 *
 * THE TWO ARE AN HOUR APART, so that no file is committed while its bytes are
 * being deleted: a day-old upload cannot be committed any more, and has not been
 * able to for an hour. (A contract signed elsewhere asks for no age: what it keeps
 * is a copy at a key of its own, `src/modules/contracts/uploads.ts`.)
 */
const HOUR_MS = 60 * 60_000;
export const COMMITTED_WITHIN_MS = 23 * HOUR_MS;
export const RELEASED_AFTER_MS = 24 * HOUR_MS;
