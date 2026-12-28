-- ═══════════════════════════════════════════════════════════════════
-- Slice 154 — A SHARED BUDGET SAYS WHAT IT IS FOR (DATA_MODEL.md §6.15).
--
-- A budget may be for the whole project, or for each week, month, quarter or
-- year. The client's monthly row carried the figure without saying which, so
-- "20 h a month" stood beside every hour ever logged and read as 240 h of 20 h.
--
-- WHAT IT DOES.
--   1. `project_time_summary.budget_period` — what the shared budget is for.
--   2. `project_time_summary.budget_counted_seconds` — of THIS month's hours,
--      those the shared HOURS budget counts: the billable ones, or all of them
--      when the budget says so, and none before the budget's first day. The
--      client's page adds the months of the current period up and says how much
--      of the budget is used; the same hours `budgetBurns`
--      (src/modules/time/budgets.ts) counts for the agency.
--      `budget_billable_only` and `budget_from`: those two rules themselves, so
--      that the page can say why the count is less than the month's hours.
--   3. `project_shared_budget()` — the seven budget columns of one month as ONE
--      answer, asked by all three writers of the row: the entry write
--      (`recomputeProjectMonth`), the sharing fan-out and the budget fan-out,
--      which each had the subqueries written out.
--   4. The stamp and the two fan-outs, replaced: the bodies of 20261225180000
--      with that answer in them (every changed line is marked 154). The budget
--      fan-out also fires when only the period, the first day or the
--      non-billable tick changes. BOTH TAKE THEIR ROWS FIRST, in a statement of
--      its own: an entry being saved holds its month's row until it commits, and
--      an UPDATE that waited for it would count the month as it was before (the
--      code review of slice 154). `recomputeProjectMonth` does the same, for a
--      budget being saved while an entry is. A month with no row yet has none to
--      take: a budget's own write ends by making the current month's
--      (`takeThisMonth`, src/modules/time/budgets.ts).
--   5. THE REPAIR, last: the rows already there, for projects that share hours.
--
-- WHO SEES WHAT: no policy, no grant on a table and no visibility rule is
-- touched. The table stays class B under `portal_gate`. The four new columns are
-- nulled by the stamp whenever the budget they belong to is not shared. A client
-- who is shown the budget learns from them what it is for, which hours it counts
-- and from which day; both sums of hours were on the row before.
--
-- ORDER OF DEPLOY: this first, then the code. Between the two, the old code's
-- entry writes leave the new columns of the months they touch as they were; the
-- next write to that month puts them right, and the UPDATE at the end of this
-- file, run once more, all of them. Written on 2026-12-28, before production was
-- ever live.
--
-- THE REPAIR IS DML. On an empty database (CI) it touches nothing.
-- ═══════════════════════════════════════════════════════════════════

-- ── The table locks, FIRST (20261225180000's rule) ──────────────────
SET LOCAL lock_timeout = '10s';
LOCK TABLE project_budget, project_time_summary IN ACCESS EXCLUSIVE MODE;

-- ── 1, 2. The columns ───────────────────────────────────────────────
ALTER TABLE project_time_summary ADD COLUMN budget_period budget_period;
ALTER TABLE project_time_summary ADD COLUMN budget_counted_seconds INTEGER;
ALTER TABLE project_time_summary ADD COLUMN budget_billable_only BOOLEAN;
ALTER TABLE project_time_summary ADD COLUMN budget_from DATE;

-- ── 3. The seven budget columns of one month, as the project shares them ─
-- One row, always. The hours budget with its count whenever hours are shared;
-- the money budget only when amounts are. `greatest()` passes over a NULL, so a
-- budget with no first day counts the whole month. Invoker's rights: the
-- caller's row-level policies decide what it can read, and a contact, who reads
-- no `project_budget` and no `time_entry`, gets seven NULLs. BOTH of the app's
-- roles run it (the sharing fan-out fires on whoever changes the project).
CREATE OR REPLACE FUNCTION project_shared_budget(p_tenant text, p_project text, p_month date)
RETURNS TABLE (seconds integer, counted_seconds integer, billable_only boolean, counts_from date,
               amount numeric, currency bpchar, period budget_period)
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE WHEN b.kind = 'HOURS' THEN round(b.amount * 3600)::int END,
         CASE WHEN b.kind = 'HOURS' THEN (
           SELECT coalesce(sum(e.duration_seconds), 0)::int
             FROM time_entry e
            WHERE e.tenant_id = b.tenant_id AND e.project_id = b.project_id
              AND e.deleted_at IS NULL AND e.stopped_at IS NOT NULL
              AND (b.include_non_billable OR e.billable)
              AND e.local_date >= greatest(p_month, b.period_anchor)
              AND e.local_date <  (p_month + interval '1 month')::date) END,
         CASE WHEN b.kind = 'HOURS' THEN NOT b.include_non_billable END,
         CASE WHEN b.kind = 'HOURS' THEN b.period_anchor END,
         CASE WHEN b.kind = 'MONEY' THEN b.amount END,
         CASE WHEN b.kind = 'MONEY' THEN b.currency END,
         b.period
    FROM (SELECT 1) one
    LEFT JOIN (project_budget b JOIN project p ON p.tenant_id = b.tenant_id AND p.id = b.project_id)
      ON b.tenant_id = p_tenant AND b.project_id = p_project AND b.status = 'ACTIVE'
     AND (p.hours_sharing_mode = 'BILLABLE_AMOUNT' OR (p.hours_sharing_mode = 'HOURS' AND b.kind = 'HOURS'))
$fn$;

REVOKE EXECUTE ON FUNCTION project_shared_budget(text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION project_shared_budget(text, text, date) TO app_runtime, app_platform;


-- ── 4a. The per-row stamp: a budget not shared has no period and no count ─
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
  IF NEW.budget_seconds IS NULL THEN -- 154
    NEW.budget_counted_seconds := NULL;
    NEW.budget_billable_only   := NULL;
    NEW.budget_from            := NULL;
    IF NEW.budget_amount IS NULL THEN
      NEW.budget_period := NULL;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS project_time_summary_stamp_visibility ON project_time_summary;
CREATE TRIGGER project_time_summary_stamp_visibility
  BEFORE INSERT OR UPDATE OF project_id, visibility, billable_amount, currency, budget_amount, budget_currency, budget_seconds, -- 141
                             budget_counted_seconds, budget_billable_only, budget_from, budget_period -- 154
  ON project_time_summary
  FOR EACH ROW EXECUTE FUNCTION project_time_summary_stamp_visibility();


-- ── 4b. Mode change: re-derive every shared column of every month ───
-- The same answers as recomputeProjectMonth (src/modules/time/summary.ts).
CREATE OR REPLACE FUNCTION project_hours_sharing_fanout() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.hours_sharing_mode IS DISTINCT FROM OLD.hours_sharing_mode THEN
    PERFORM 1 FROM project_time_summary s -- 154: the rows first, or an entry being saved is not counted
      WHERE s.tenant_id = NEW.tenant_id AND s.project_id = NEW.id
      ORDER BY s.period_month
      FOR NO KEY UPDATE;
    UPDATE project_time_summary s
       SET visibility = CASE WHEN NEW.hours_sharing_mode <> 'NONE'
                             THEN 'CLIENT_VISIBLE'::"Visibility" ELSE 'INTERNAL'::"Visibility" END,
           (billable_amount, currency) = ( -- 141: the pair is one answer
             SELECT CASE WHEN NEW.hours_sharing_mode = 'BILLABLE_AMOUNT' THEN billed.amount ELSE NULL END,
                    CASE WHEN NEW.hours_sharing_mode = 'BILLABLE_AMOUNT' THEN billed.currency ELSE NEW.billing_currency END
               FROM project_billed_amount(s.tenant_id, s.project_id, s.period_month,
                                          (s.period_month + interval '1 month')::date, NEW.billing_currency) billed),
           (budget_seconds, budget_counted_seconds, budget_billable_only, budget_from,
            budget_amount, budget_currency, budget_period) = ( -- 154
             SELECT b.seconds, b.counted_seconds, b.billable_only, b.counts_from, b.amount, b.currency, b.period
               FROM project_shared_budget(s.tenant_id, s.project_id, s.period_month) b),
           computed_at = now()
     WHERE s.tenant_id = NEW.tenant_id AND s.project_id = NEW.id;
  END IF;
  RETURN NULL;
END
$fn$;


-- ── 4c. Budget change: restamp the budget columns of the summary ────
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
  PERFORM 1 FROM project_time_summary s -- 154: the rows first, or an entry being saved is not counted
    WHERE s.tenant_id = v_tenant AND s.project_id = v_project
    ORDER BY s.period_month
    FOR NO KEY UPDATE;
  UPDATE project_time_summary s
     SET (budget_seconds, budget_counted_seconds, budget_billable_only, budget_from,
          budget_amount, budget_currency, budget_period) = ( -- 154
           SELECT b.seconds, b.counted_seconds, b.billable_only, b.counts_from, b.amount, b.currency, b.period
             FROM project_shared_budget(s.tenant_id, s.project_id, s.period_month) b),
         computed_at = now()
   WHERE s.tenant_id = v_tenant AND s.project_id = v_project;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS project_budget_summary_fanout ON project_budget;
CREATE TRIGGER project_budget_summary_fanout
  AFTER INSERT OR DELETE OR UPDATE OF status, amount, currency, kind, -- 141: the currency too
                                      period, period_anchor, include_non_billable -- 154: what is counted too
  ON project_budget
  FOR EACH ROW EXECUTE FUNCTION project_budget_summary_fanout();


-- ── 5. The repair: the months already there ─────────────────────────
-- Projects that share hours, and those alone: elsewhere the row holds no
-- budget. `row_security = off` for the reason 20260906150000 records: under a
-- role subject to the policies this would report success having changed
-- nothing; off, Postgres refuses instead. SET LOCAL: this migration's
-- transaction only.
SET LOCAL row_security = off;

UPDATE project_time_summary s
   SET (budget_seconds, budget_counted_seconds, budget_billable_only, budget_from,
        budget_amount, budget_currency, budget_period) = (
         SELECT b.seconds, b.counted_seconds, b.billable_only, b.counts_from, b.amount, b.currency, b.period
           FROM project_shared_budget(s.tenant_id, s.project_id, s.period_month) b)
  FROM project p
 WHERE p.tenant_id = s.tenant_id AND p.id = s.project_id
   AND p.hours_sharing_mode <> 'NONE';
