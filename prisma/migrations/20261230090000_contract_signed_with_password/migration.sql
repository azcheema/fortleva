-- ═══════════════════════════════════════════════════════════════════
-- Slice 159 — A CLIENT TYPES THEIR PASSWORD ONCE MORE AS THEY SIGN A CONTRACT
-- (founder decision C121 (c), 2026-12-29).
--
-- Until now a signature in the portal took a tick and a typed name, from
-- whoever sat at a browser that was signed in, and a client's sign-in lasts for
-- weeks. From now on the app checks the signer's portal password first
-- (`confirmSignerPassword`, src/modules/contracts/portal-writes.ts), and the
-- signature says that it did.
--
-- 1. `contract_signature.confirmed_with`, of a new enum with one value,
--    PASSWORD. Another way to make sure who signs (BankID) is a value added
--    then. It stands on a client's SIGNED row and on no other (CHECK): the
--    agency signs as it sends, signed in as a member, and a refusal asks for
--    no password.
-- 2. `contract_signature_guard` REPLACED, word for word what 20261013090000
--    wrote but for two rules. A row is written without the mark, whatever the
--    app says. And a signature made from now on must carry it: the database
--    cannot check a password, but it holds the app to saying that one was
--    checked, so a writer that forgot to ask cannot sign.
-- 3. The columns a signer may write (`portal_contact_columns_only`) gain this
--    one. The trigger is replaced in place: there is no moment without it.
--
-- Signatures made before this keep NULL. Their signer was signed in, and no more
-- was asked of them; nothing rewrites them, and their signed copy says so.
--
-- DDL only, no DML: no `neon-smoke.yml` run is owed. The grants are the table's,
-- so the new column needs none. Code from before this migration signs nothing
-- once it is applied: the guard refuses it, and the client reads "try again".
-- ═══════════════════════════════════════════════════════════════════

-- ── 1. The mark ─────────────────────────────────────────────────────
CREATE TYPE "signature_confirmation" AS ENUM ('PASSWORD');

ALTER TABLE "contract_signature" ADD COLUMN "confirmed_with" "signature_confirmation";

ALTER TABLE contract_signature
  ADD CONSTRAINT contract_signature_confirmed CHECK (confirmed_with IS NULL OR (party = 'CLIENT' AND status = 'SIGNED'));


-- ── 2. contract_signature_guard, replaced ───────────────────────────
CREATE OR REPLACE FUNCTION contract_signature_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  who text := current_setting('app.principal', true);
  who_id text := current_setting('app.principal_id', true);
  maintenance boolean := current_setting('app.contract_maintenance', true) = 'on' AND current_user = 'app_platform';
  k record;
  person record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only with its contract (a draft's — none has any — or a tenant's
    -- teardown), never on its own.
    IF maintenance OR pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: a signature is never deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- During the send that marked this transaction, by its sender.
    IF who IS DISTINCT FROM 'member' OR current_setting('app.contract_sent_now', true) IS DISTINCT FROM NEW.contract_id THEN
      RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: signatures are written by the send';
    END IF;
    SELECT c.status, c.sent_by_member_id, c.signer_contact_id, c.content_sha256 INTO k
      FROM contract c
     WHERE c.tenant_id = NEW.tenant_id AND c.client_id = NEW.client_id AND c.id = NEW.contract_id;
    IF NOT FOUND OR k.status <> 'SENT' OR k.sent_by_member_id IS DISTINCT FROM who_id THEN
      RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: signatures are written by the send';
    END IF;
    NEW.content_sha256 := k.content_sha256;
    NEW.level := 'SES';
    NEW.ip := NULL;
    NEW.user_agent := NULL;
    NEW.created_at := clock_timestamp();
    -- Nobody has been asked for a password yet, on either side (slice 159).
    NEW.confirmed_with := NULL;
    IF NEW.party = 'TENANT' THEN
      -- The sender's own signature, made as they send (C84 (b)).
      IF NEW.signer_member_id IS DISTINCT FROM who_id OR NEW.signer_contact_id IS NOT NULL
         OR NEW.status <> 'SIGNED' OR NEW.typed_name IS NULL OR NEW.decline_reason IS NOT NULL THEN
        RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: the agency signs as the sender, as they send';
      END IF;
      -- The sender's NAME, and the WORKSPACE'S confirmed reply address — never
      -- the sender's login email (C85 (e)); NULL when none is confirmed.
      SELECT u.name AS name,
             (SELECT NULLIF(lower(btrim(p.value ->> 'email')), '')
                FROM tenant_preference p
               WHERE p.tenant_id = NEW.tenant_id AND p.key = 'mail.replyTo'
                 AND jsonb_typeof(p.value -> 'email') = 'string'
                 AND jsonb_typeof(p.value -> 'confirmedAt') = 'string'
                 AND p.value ? 'requestedByMemberId') AS email
        INTO person
        FROM member m JOIN "user" u ON u.id = m.user_id
       WHERE m.tenant_id = NEW.tenant_id AND m.id = who_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: a signer is a person of the record';
      END IF;
      NEW.decided_at := clock_timestamp();
    ELSE
      -- The client's row, waiting for the signer the contract names.
      IF NEW.signer_contact_id IS DISTINCT FROM k.signer_contact_id OR NEW.signer_member_id IS NOT NULL
         OR NEW.status <> 'PENDING' OR NEW.typed_name IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decline_reason IS NOT NULL THEN
        RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: the client''s signature waits for the contract''s signer';
      END IF;
      SELECT c.name AS name, lower(c.email) AS email INTO person
        FROM contact c
       WHERE c.tenant_id = NEW.tenant_id AND c.client_id = NEW.client_id AND c.id = NEW.signer_contact_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: a signer is a person of the record';
      END IF;
    END IF;
    -- Names and addresses from the record, never the app's.
    NEW.signer_name := person.name;
    NEW.signer_email := person.email;
    RETURN NEW;
  END IF;

  -- UPDATE: only a contact deciding their own pending row (the census's
  -- policy and column trigger say which row and which columns; this says the
  -- move). Nobody else changes a signature.
  IF who IS DISTINCT FROM 'contact' THEN
    RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: only the signer decides, in the portal';
  END IF;
  IF OLD.party <> 'CLIENT' OR OLD.status <> 'PENDING' OR NEW.status NOT IN ('SIGNED', 'DECLINED')
     OR OLD.signer_contact_id IS DISTINCT FROM who_id THEN
    RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: a pending signature is decided once, by its signer';
  END IF;
  -- Dated by the DATABASE, whatever the signer's request said (the pre-apply
  -- review's low: a contact could otherwise backdate their own evidence).
  NEW.decided_at := clock_timestamp();
  IF NEW.status = 'SIGNED' AND NEW.decline_reason IS NOT NULL THEN
    RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: a signature gives no reason to decline';
  END IF;
  -- How the app made sure that it is them (slice 159). A writer that did not ask cannot sign.
  IF NEW.status = 'SIGNED' AND NEW.confirmed_with IS NULL THEN
    RAISE EXCEPTION 'CONTRACT_SIGNATURE_GUARD: a signature says how its signer was confirmed';
  END IF;
  RETURN NEW;
END
$fn$;


-- ── 3. The signer's columns ─────────────────────────────────────────
CREATE OR REPLACE TRIGGER contract_signature_portal_columns
  BEFORE UPDATE ON contract_signature
  FOR EACH ROW EXECUTE FUNCTION portal_contact_columns_only(
    'confirmed_with', 'decided_at', 'decline_reason', 'ip', 'status', 'typed_name', 'user_agent'
  );
