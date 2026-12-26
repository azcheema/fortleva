-- A SNOOZED NOTIFICATION DOES NOT SILENCE THE NEXT ONE (slice 142).
--
-- `notification_dedupe_unread` folds a repeat into the row that stands unread
-- in the inbox: ten comments on a task, one row. A row its reader has SNOOZED
-- is out of sight, and it held the key all the same - so "the site is down"
-- went into a row parked until Monday: no row, no mail, no push.
--
-- So a row that carries a snooze holds no key. The news gets a row of its own,
-- and the parked one still comes back when it said it would. `snoozed_till`
-- stays on a row once its time has passed, and an index cannot ask the clock,
-- so one that has come back holds no key either: each snooze leaves room for
-- one row more about the same thing. One too many, never one too few.
--
-- Fewer rows are held than before, so no existing row can break it. The index
-- is what `emit`'s insert leans on (skipDuplicates), which names no predicate:
-- the code before this and the code after it both run against either.
DROP INDEX notification_dedupe_unread;
CREATE UNIQUE INDEX notification_dedupe_unread ON notification
  (tenant_id, receiver_type, receiver_id, dedupe_key)
  WHERE read_at IS NULL AND archived_at IS NULL AND snoozed_till IS NULL AND dedupe_key IS NOT NULL;
