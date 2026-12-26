-- ═══════════════════════════════════════════════════════════════════
-- Slice 141 — HOURS IN THEIR OWN CURRENCY (founder order 2026-12-25,
-- C116 (b); DATA_MODEL.md §6.15).
--
-- An hour keeps the currency of the rate it was written with, and that need
-- not be its project's: a project billed in EUR whose hours fall under the
-- workspace's rate in SEK. The client's monthly row added the hours up
-- whatever they were priced in and wrote the PROJECT'S currency beside the
-- sum, so 900 kronor stood there as 900 euros.
--
-- WHAT IT DOES.
--   1. `project_billed_amount()` — what a project's hours are worth over some
--      days, as the ONE figure a client may be shown, WITH the currency it is
--      in. Every client-facing sum asks it: the monthly row on each entry
--      write (`recomputeProjectMonth`), the sharing fan-out below, and the
--      hours a published update freezes (`sumHours`).
--   2. `project_time_summary.budget_currency` — a money budget keeps the
--      currency it was set in, which the row did not carry.
--   3. The stamp and the two fan-outs, replaced: the same bodies as
--      20260821120000 / 20260821130000 with the two answers above in them
--      (every changed line is marked 141). The stamp also keeps `currency` the
--      PROJECT'S on a row that shares no amount, whoever wrote it.
--   4. THE REPAIR, last: the rows already there, for projects that share
--      amounts.
--
-- NOTHING IS CONVERTED (plan §3.3: no FX in time money), and two currencies
-- are never added together.
--
-- WHO SEES WHAT DOES NOT CHANGE: no policy, no grant and no visibility rule is
-- touched. The table stays class B under `portal_gate`; the new column is
-- nulled by the stamp unless the project shares amounts, like the amount it
-- belongs to, and what the hours are priced in is not said either: a client
-- who is shown hours alone is not told there is a price in kronor behind them.
--
-- ORDER OF DEPLOY: this first, then the code. Between the two, the old code
-- goes on writing the old pair (the sum, the project's currency) on the months
-- it touches; the new code recomputes a month on every write to it, and a month
-- nobody writes to again keeps the old pair. So where people log time in
-- between, run section 4 once more when the new code serves (it only says again
-- what the hours say). Written on 2026-12-25, before production was ever live.
--
-- THE REPAIR IS DML. On an empty database (CI) it touches nothing. A database
-- test runs this statement on rows the old code would have written
-- (`currencies.dbtest.ts`); the dev database had none to repair (PLAN §0).
-- ═══════════════════════════════════════════════════════════════════

-- ── The table locks, FIRST ──────────────────────────────────────────
-- Behind a dev server or a test run writing either table the migration gets
-- them within ten seconds and holds them until its repair is done, or fails
-- clean (the saved views' migration's rule, 20261104090000).
SET LOCAL lock_timeout = '10s';
LOCK TABLE project_budget, project_time_summary IN ACCESS EXCLUSIVE MODE;

-- ── 1. One figure, in the currency its hours were priced in ─────────
-- Over the days [p_from, p_to) — NULL is no bound. Nothing priced: a zero in
-- `p_zero`, the project's currency. One currency: that sum, in that currency,
-- whatever the project is billed in. SEVERAL: BOTH NULL — no figure; a reader
-- shows the hours alone. An hour counts when it is billable, closed, has a rate
-- above nothing and says what the rate is in: the same hours `sumByCurrency`
-- (src/modules/time/amounts.ts) counts for the agency's own screens.
-- Invoker's rights: the caller's row-level policies decide what it can add up,
-- and a contact, who reads no `time_entry` at all, gets a zero. BOTH of the
-- app's roles run it: the fan-out below fires on whoever changes the project,
-- the platform's role included.
CREATE OR REPLACE FUNCTION project_billed_amount(p_tenant text, p_project text, p_from date, p_to date, p_zero bpchar)
RETURNS TABLE (amount numeric, currency bpchar)
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE count(DISTINCT e.currency)
           WHEN 0 THEN 0::numeric
           WHEN 1 THEN round(sum(e.duration_seconds::numeric / 3600 * e.bill_rate), 2)
         END,
         CASE count(DISTINCT e.currency)
           WHEN 0 THEN p_zero
           WHEN 1 THEN min(e.currency)
         END
    FROM time_entry e
   WHERE e.tenant_id = p_tenant AND e.project_id = p_project
     AND e.deleted_at IS NULL AND e.stopped_at IS NOT NULL
     AND (p_from IS NULL OR e.local_date >= p_from)
     AND (p_to IS NULL OR e.local_date < p_to)
     AND e.billable AND e.bill_rate > 0 AND e.duration_seconds > 0 AND e.currency IS NOT NULL
$fn$;

REVOKE EXECUTE ON FUNCTION project_billed_amount(text, text, date, date, bpchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION project_billed_amount(text, text, date, date, bpchar) TO app_runtime, app_platform;


-- ── 2. The shared money budget's own currency ───────────────────────
ALTER TABLE project_time_summary ADD COLUMN budget_currency CHAR(3);


-- ── 3a. The per-row stamp: what an amount is in goes with the amount ─
CREATE OR REPLACE FUNCTION project_time_summary_stamp_visibility() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  mode "HoursSharingMode";
  billed_in char(3); -- 141
BEGIN
  SELECT p.hours_sharing_mode, p.billing_currency INTO mode, billed_in -- 141
    FROM project p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'project_time_summary: project not found in tenant';
  END IF;
  NEW.visibility := CASE WHEN mode <> 'NONE' THEN 'CLIENT_VISIBLE'::"Visibility" ELSE 'INTERNAL'::"Visibility" END;
  IF mode <> 'BILLABLE_AMOUNT' THEN
    NEW.billable_amount := NULL;
    NEW.currency        := billed_in; -- 141
    NEW.budget_amount   := NULL;
    NEW.budget_currency := NULL; -- 141
  END IF;
  IF mode = 'NONE' THEN
    NEW.budget_seconds := NULL;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS project_time_summary_stamp_visibility ON project_time_summary;
CREATE TRIGGER project_time_summary_stamp_visibility
  BEFORE INSERT OR UPDATE OF project_id, visibility, billable_amount, currency, budget_amount, budget_currency, budget_seconds -- 141
  ON project_time_summary
  FOR EACH ROW EXECUTE FUNCTION project_time_summary_stamp_visibility();


-- ── 3b. Mode change: re-derive every shared column of every month ───
-- The same answers as recomputeProjectMonth (src/modules/time/summary.ts).
CREATE OR REPLACE FUNCTION project_hours_sharing_fanout() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.hours_sharing_mode IS DISTINCT FROM OLD.hours_sharing_mode THEN
    UPDATE project_time_summary s
       SET visibility = CASE WHEN NEW.hours_sharing_mode <> 'NONE'
                             THEN 'CLIENT_VISIBLE'::"Visibility" ELSE 'INTERNAL'::"Visibility" END,
           (billable_amount, currency) = ( -- 141: the pair is one answer
             SELECT CASE WHEN NEW.hours_sharing_mode = 'BILLABLE_AMOUNT' THEN billed.amount ELSE NULL END,
                    CASE WHEN NEW.hours_sharing_mode = 'BILLABLE_AMOUNT' THEN billed.currency ELSE NEW.billing_currency END
               FROM project_billed_amount(s.tenant_id, s.project_id, s.period_month,
                                          (s.period_month + interval '1 month')::date, NEW.billing_currency) billed),
           budget_seconds = CASE WHEN NEW.hours_sharing_mode <> 'NONE'
             THEN (SELECT round(b.amount * 3600)::int FROM project_budget b
                    WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                      AND b.status = 'ACTIVE' AND b.kind = 'HOURS')
             ELSE NULL END,
           budget_amount = CASE WHEN NEW.hours_sharing_mode = 'BILLABLE_AMOUNT'
             THEN (SELECT b.amount FROM project_budget b
                    WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                      AND b.status = 'ACTIVE' AND b.kind = 'MONEY')
             ELSE NULL END,
           budget_currency = CASE WHEN NEW.hours_sharing_mode = 'BILLABLE_AMOUNT' -- 141
             THEN (SELECT b.currency FROM project_budget b
                    WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                      AND b.status = 'ACTIVE' AND b.kind = 'MONEY')
             ELSE NULL END,
           computed_at = now()
     WHERE s.tenant_id = NEW.tenant_id AND s.project_id = NEW.id;
  END IF;
  RETURN NULL;
END
$fn$;


-- ── 3c. Budget change: restamp the budget columns of the summary ────
CREATE OR REPLACE FUNCTION project_budget_summary_fanout() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_tenant  text := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_project text := COALESCE(NEW.project_id, OLD.project_id);
BEGIN
  -- A cascade from the project itself: nothing left to restamp.
  IF NOT EXISTS (SELECT 1 FROM project p WHERE p.tenant_id = v_tenant AND p.id = v_project) THEN
    RETURN NULL;
  END IF;
  UPDATE project_time_summary s
     SET budget_seconds = (SELECT CASE WHEN p.hours_sharing_mode <> 'NONE'
             THEN (SELECT round(b.amount * 3600)::int FROM project_budget b
                    WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                      AND b.status = 'ACTIVE' AND b.kind = 'HOURS')
             ELSE NULL END
             FROM project p WHERE p.tenant_id = s.tenant_id AND p.id = s.project_id),
         budget_amount = (SELECT CASE WHEN p.hours_sharing_mode = 'BILLABLE_AMOUNT'
             THEN (SELECT b.amount FROM project_budget b
                    WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                      AND b.status = 'ACTIVE' AND b.kind = 'MONEY')
             ELSE NULL END
             FROM project p WHERE p.tenant_id = s.tenant_id AND p.id = s.project_id),
         budget_currency = (SELECT CASE WHEN p.hours_sharing_mode = 'BILLABLE_AMOUNT' -- 141
             THEN (SELECT b.currency FROM project_budget b
                    WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                      AND b.status = 'ACTIVE' AND b.kind = 'MONEY')
             ELSE NULL END
             FROM project p WHERE p.tenant_id = s.tenant_id AND p.id = s.project_id),
         computed_at = now()
   WHERE s.tenant_id = v_tenant AND s.project_id = v_project;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS project_budget_summary_fanout ON project_budget;
CREATE TRIGGER project_budget_summary_fanout
  AFTER INSERT OR DELETE OR UPDATE OF status, amount, currency, kind ON project_budget -- 141: the currency too
  FOR EACH ROW EXECUTE FUNCTION project_budget_summary_fanout();


-- ── 4. The repair: the months already there ─────────────────────────
-- Projects that share amounts, and those alone: outside BILLABLE_AMOUNT the row
-- holds no amount. `row_security = off` for the reason 20260906150000 records:
-- the three tables are FORCE ROW LEVEL SECURITY with policies TO app_runtime,
-- so under a role subject to them this would report success having changed
-- nothing; off, Postgres refuses instead. SET LOCAL: this migration's
-- transaction only.
SET LOCAL row_security = off;

UPDATE project_time_summary s
   SET (billable_amount, currency) = (
         SELECT billed.amount, billed.currency
           FROM project_billed_amount(s.tenant_id, s.project_id, s.period_month,
                                      (s.period_month + interval '1 month')::date, p.billing_currency) billed),
       budget_currency = (SELECT b.currency FROM project_budget b
                           WHERE b.tenant_id = s.tenant_id AND b.project_id = s.project_id
                             AND b.status = 'ACTIVE' AND b.kind = 'MONEY')
  FROM project p
 WHERE p.tenant_id = s.tenant_id AND p.id = s.project_id
   AND p.hours_sharing_mode = 'BILLABLE_AMOUNT';
