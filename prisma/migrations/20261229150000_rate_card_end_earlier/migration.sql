-- ═══════════════════════════════════════════════════════════════════
-- Slice 158: A RATE'S END MAY BE MOVED EARLIER, never later (DATA_MODEL.md
-- §6.15, "RateCard").
--
-- `rate_card_immutable` (20260820220000) let `effective_to` go from NULL to a
-- date once, and nothing after. Since slice 158 a rate added for the time before
-- another begins is made WITH its end, and a new one may take over from one that
-- has ended: so an amount mistyped for days that are over could not be put right
-- by anybody, and neither could a last day chosen wrongly.
--
-- THE RULE NOW: a rate may lose days and never gain any. The end may go from NULL
-- to a date, or to an earlier date, down to its own first day, when it applies to
-- none (`effective_to >= effective_from` is a CHECK). Its amount, its currency and
-- what it is for never change, so an hour's snapshot always means what it said.
-- Two rates for one day stay impossible (`rate_card_no_overlap`).
--
-- One function is replaced; the trigger that runs it stays. No table, no row, no
-- policy and no grant is touched, and there is no DML. The old code never moves an
-- end twice, so either order of deploy works.
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION rate_card_immutable() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF (to_jsonb(NEW) - 'effective_to') IS DISTINCT FROM (to_jsonb(OLD) - 'effective_to') THEN
    RAISE EXCEPTION 'RATE_CARD_IMMUTABLE: rate card rows are immutable — close the card and insert a new one';
  END IF;
  IF OLD.effective_to IS NOT NULL AND (NEW.effective_to IS NULL OR NEW.effective_to > OLD.effective_to) THEN
    RAISE EXCEPTION 'RATE_CARD_IMMUTABLE: the end of a rate card may be moved earlier, never later';
  END IF;
  RETURN NEW;
END
$fn$;
