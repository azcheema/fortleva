-- ═══════════════════════════════════════════════════════════════════
-- Slice 152 — THE CLIENT IS ASKED BEFORE THE LAUNCH (founder decision
-- C119). DATA_MODEL.md §6.5, TENANCY.md §7.2, AUTHZ.md §8
-- (`portal.version.approve`).
--
-- Since 20260816180000 a version was the client's to see once it was
-- SHIPPED, so they could be asked to approve it only once it was live. An
-- agency asks first and launches after. Three things change on
-- `project_version`, and nothing on any other table:
--
--   1. `approval_url`, the page the client is asked to look at;
--   2. `portal_gate` shows a version that is launched OR has been put to
--      the client, so an ask can be about a draft;
--   3. what the client was asked about does not change under them.
--
-- DDL only, no DML — no `neon-smoke.yml` dispatch is owed.

-- ── 1. Where to look ─────────────────────────────────────────────────
--
-- A link belongs to an ask: a version nobody has been asked about has
-- none, and taking an ask back takes its link with it. Only an address a
-- browser opens is stored, and none with a space or a name and password
-- in it; the service's check (`src/lib/web-address.ts`) is stricter. The
-- portal draws it while the question is open and never afterwards.
ALTER TABLE "project_version" ADD COLUMN "approval_url" TEXT;
ALTER TABLE "project_version"
  ADD CONSTRAINT project_version_approval_url_shape CHECK (
    approval_url IS NULL
    OR (
      approval_status <> 'NOT_REQUESTED'
      AND char_length(approval_url) <= 500
      AND approval_url ~ '^https?://[^[:space:]/?#@]+([/?#][^[:space:]]*)?$'
    )
  ) NOT VALID;
ALTER TABLE "project_version" VALIDATE CONSTRAINT project_version_approval_url_shape;

-- ── 2. The gate ──────────────────────────────────────────────────────
--
-- As it was (20260816180000), with one term widened: SHIPPED, or put to
-- the client. An ask is staff's deliberate act — `requestVersionSignoff`,
-- under `project:manage_versions`, for a project whose portal is on — and
-- `approval_status` leaves NOT_REQUESTED in no other way, so a draft is
-- the client's to see from that moment, and not one moment before. A
-- draft whose ask was taken back is out of sight again.
--
-- WITH CHECK widens with it, or the client's own answer about a draft
-- would be refused as a row they may not see. What they may write is still
-- `portal_approval_update`'s and the two triggers' (20260927120000): a
-- decision, by them, dated, on an open ask, in those columns alone.
ALTER POLICY portal_gate ON project_version
  USING (
    (SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact'
    OR (
      client_id = (SELECT current_setting('app.client_id', true))
      AND (status = 'SHIPPED' OR approval_status <> 'NOT_REQUESTED')
      AND portal_enabled
    )
  )
  WITH CHECK (
    (SELECT current_setting('app.principal', true)) IS DISTINCT FROM 'contact'
    OR (
      client_id = (SELECT current_setting('app.client_id', true))
      AND (status = 'SHIPPED' OR approval_status <> 'NOT_REQUESTED')
      AND portal_enabled
    )
  );

-- ── 3. What they were asked about stands ─────────────────────────────
--
-- While an ask is open its words are what the client is reading, and once
-- they have approved, those words are what they approved. So neither
-- changes underneath them, whoever writes: staff take the ask back first,
-- and after an approval they add a new version. A version the client sent
-- back is staff's to change again — the next ask is about the new words, and
-- until then the portal shows neither title nor notes. ITS NAME STANDS all the
-- while: the portal goes on saying that they asked for changes to it, and
-- under another name that would be a version they never saw.
--
-- `approval_url` may go only together with the ask itself. The label, the
-- title and the notes may not change even in that statement: "take it
-- back" is one act and "change it" another, and the log says which.
CREATE OR REPLACE FUNCTION project_version_words_stand() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF (OLD.approval_status <> 'NOT_REQUESTED' AND NEW.version IS DISTINCT FROM OLD.version)
     OR (OLD.approval_status IN ('PENDING', 'APPROVED') AND (
           NEW.title IS DISTINCT FROM OLD.title
        OR NEW.release_notes IS DISTINCT FROM OLD.release_notes
        OR (NEW.approval_url IS DISTINCT FROM OLD.approval_url AND NEW.approval_status <> 'NOT_REQUESTED')
     )) THEN
    RAISE EXCEPTION 'VERSION_WORDS_STAND: the client was asked about this version as it is'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER project_version_words_stand
  BEFORE UPDATE OF version, title, release_notes, approval_url ON project_version
  FOR EACH ROW EXECUTE FUNCTION project_version_words_stand();

-- ── What this does not touch ─────────────────────────────────────────
--
-- `comment_denorm_guard` (20260915120000) goes on calling a version
-- visible when it is SHIPPED, so a comment for the client on a draft is
-- refused. No screen writes a comment on a version, and refusing is the
-- safe side.
--
-- No grant: the UPDATE grant on the table is table-level and covers the
-- new column; `portal_contact_columns_only` refuses a contact that column
-- because it is not on its list.
