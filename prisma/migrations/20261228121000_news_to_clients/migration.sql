-- ═══════════════════════════════════════════════════════════════════
-- Slice 152 — WHEN SOMETHING WAS PUT TO THE CLIENT (founder decision
-- C119 (c); DATA_MODEL.md §6.8, §6.14, §6.18 item 19). The agency's people act,
-- and about half an hour later the client gets ONE mail about all of it
-- (`src/jobs/client-news.ts`). To say what is new, that mail needs the
-- moment of each act. A new file version and an approval asked for carry
-- theirs already. The others left none:
--
--   · a task given to somebody at the client, or opened again when it was
--     over and theirs                         → `contact_asked_at`;
--   · the agency's answer to a client's request: a yes, a no, or a no
--     taken back                              → `request_answered_at`;
--   · a file shown to the client              → `document.shared_at`,
--     which is not when it was uploaded: a file is often checked first
--     and shared days later;
--   · a comment or an update kept to the team first and shown to the client
--     afterwards                              → `shared_at` on both. One they
--     could read from the start has a day of its own, and NULL here.
--
-- KEPT BY TRIGGERS, NEVER BY A WRITER. Tasks are given, taken back and
-- answered from a dozen places (the panel, the board, the lane, bulk
-- changes, a repeat's copy, a contact's removal), and files shown from
-- four. A stamp every one of them had to remember is one that one of them
-- would forget, and the forgotten one is a client who is never told. A
-- value written by hand is replaced, so the columns say one thing only,
-- except under the maintenance switch (`app.work_maintenance`,
-- 20260925200000), which nothing in the app sets.
--
-- EVERY ROW THAT STANDS HERE NOW KEEPS NULL: a task given, a request answered
-- and a file shared before today are not news. What has a day of its own is: the
-- first run tells of the comments, updates, file versions and approvals of the
-- 24 hours before it.
--
-- `clock_timestamp()`, not `now()`: the latter is when the transaction
-- began, and a bulk change that runs for a while would date its last row
-- before the mail that was already counting.
--
-- DDL only, no DML — no `neon-smoke.yml` dispatch is owed. No grant: the
-- grants on all four tables are table-level. No policy: their gates are
-- unchanged. What the portal tells a client's person is new goes by
-- `shared_at`; none of these columns is shown to anybody.

ALTER TABLE "work_item"
  ADD COLUMN "contact_asked_at"    TIMESTAMPTZ(6),
  ADD COLUMN "request_answered_at" TIMESTAMPTZ(6);
ALTER TABLE "document"       ADD COLUMN "shared_at" TIMESTAMPTZ(6);
ALTER TABLE "comment"        ADD COLUMN "shared_at" TIMESTAMPTZ(6);
ALTER TABLE "project_update" ADD COLUMN "shared_at" TIMESTAMPTZ(6);

CREATE OR REPLACE FUNCTION work_item_to_client_stamp() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.work_maintenance', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.contact_asked_at := CASE WHEN NEW.assignee_contact_id IS NOT NULL THEN clock_timestamp() END;
    -- A request filed on the client's behalf and taken on in the same
    -- stroke was agreed with them by phone: nothing to tell them.
    NEW.request_answered_at := NULL;
    RETURN NEW;
  END IF;

  -- A task that was over and is opened again waits for the same person once
  -- more: being over cleared their tick and kept them on it (`states.ts`).
  IF NEW.assignee_contact_id IS NULL THEN
    NEW.contact_asked_at := NULL;
  ELSIF NEW.assignee_contact_id IS DISTINCT FROM OLD.assignee_contact_id
     OR (OLD.state_category IN ('DONE', 'CANCELLED') AND NEW.state_category NOT IN ('DONE', 'CANCELLED')) THEN
    NEW.contact_asked_at := clock_timestamp();
  ELSE
    NEW.contact_asked_at := OLD.contact_asked_at;
  END IF;

  -- `accepted_at` is stamped the first time a request is taken on and
  -- never cleared (C31); `triage_reason` is the no the client reads. A no
  -- taken back is an answer too: they may have been mailed about the no. A
  -- duplicate's reason on the agency's own task is not an answer to anybody.
  IF NEW.kind = 'REQUEST' AND (
       (NEW.accepted_at IS NOT NULL AND OLD.accepted_at IS NULL)
    OR (NEW.triage_reason IS NULL) <> (OLD.triage_reason IS NULL)
  ) THEN
    NEW.request_answered_at := clock_timestamp();
  ELSE
    NEW.request_answered_at := OLD.request_answered_at;
  END IF;
  RETURN NEW;
END
$fn$;
-- NAMED TO FIRE AFTER `work_item_state_sync` (triggers of one kind fire in the
-- order of their names), which is what sets `state_category` from the stage.
CREATE TRIGGER work_item_to_client_stamp
  BEFORE INSERT OR UPDATE OF state_id, assignee_contact_id, contact_asked_at, kind, accepted_at, triage_reason, request_answered_at
  ON work_item
  FOR EACH ROW EXECUTE FUNCTION work_item_to_client_stamp();

CREATE OR REPLACE FUNCTION document_shared_stamp() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.work_maintenance', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.visibility <> 'CLIENT_VISIBLE' THEN
    NEW.shared_at := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.shared_at := clock_timestamp();
  ELSIF OLD.visibility <> 'CLIENT_VISIBLE' THEN
    NEW.shared_at := clock_timestamp();
  ELSE
    NEW.shared_at := OLD.shared_at;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER document_shared_stamp
  BEFORE INSERT OR UPDATE OF visibility, shared_at ON document
  FOR EACH ROW EXECUTE FUNCTION document_shared_stamp();

-- SHOWN LATER THAN IT WAS WRITTEN. On `project_update` this fires after
-- `project_update_immutable`, which has then compared the row as its writer
-- sent it; publishing for the client shows it in the same stroke, and stamps it.
CREATE OR REPLACE FUNCTION shown_to_client_stamp() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.work_maintenance', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.visibility <> 'CLIENT_VISIBLE' THEN
    NEW.shared_at := NULL;
  ELSIF OLD.visibility <> 'CLIENT_VISIBLE' THEN
    NEW.shared_at := clock_timestamp();
  ELSE
    NEW.shared_at := OLD.shared_at;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER comment_shown_to_client_stamp
  BEFORE INSERT OR UPDATE OF visibility, shared_at ON comment
  FOR EACH ROW EXECUTE FUNCTION shown_to_client_stamp();
CREATE TRIGGER project_update_shown_to_client_stamp
  BEFORE INSERT OR UPDATE OF visibility, shared_at ON project_update
  FOR EACH ROW EXECUTE FUNCTION shown_to_client_stamp();

-- The job asks every few minutes what was put to clients in the last day;
-- each index holds only the rows that ever were.
CREATE INDEX "work_item_contact_asked_idx" ON "work_item" ("tenant_id", "contact_asked_at")
  WHERE contact_asked_at IS NOT NULL;
CREATE INDEX "work_item_request_answered_idx" ON "work_item" ("tenant_id", "request_answered_at")
  WHERE request_answered_at IS NOT NULL;
CREATE INDEX "document_shared_idx" ON "document" ("tenant_id", "shared_at")
  WHERE shared_at IS NOT NULL;
CREATE INDEX "comment_shared_idx" ON "comment" ("tenant_id", "shared_at")
  WHERE shared_at IS NOT NULL;
CREATE INDEX "project_update_shared_idx" ON "project_update" ("tenant_id", "shared_at")
  WHERE shared_at IS NOT NULL;
-- A new version of a file has carried its day all along, with no index on it.
CREATE INDEX "file_version_tenant_id_created_at_idx" ON "file_version" ("tenant_id", "created_at");
