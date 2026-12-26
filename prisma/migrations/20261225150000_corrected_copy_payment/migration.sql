-- ═══════════════════════════════════════════════════════════════════
-- Slice 140 — A CORRECTED COPY PAID WITH ITS ORIGINAL'S PAYMENT (founder
-- decision C116, 2026-12-25). DATA_MODEL.md §6.7.
--
-- THE FAULT. A PAID invoice credited in full keeps its `paid_on` (109: a
-- refund keeps its history), and its corrected copy is a new, unpaid invoice.
-- Marked paid too, the copy booked the client's ONE payment a second time in
-- the cash method's bookkeeping file (111), and the first could not be taken
-- back: nothing leads out of CREDITED.
--
-- THE CURE. The payment stays where it arrived — on the original, on its day —
-- and the copy says it is paid WITH it:
--
-- 1. `invoice.corrects_invoice_id` — the invoice a corrected copy was made
--    from ("Credit… · Make a corrected copy", 108b), of the same client (the
--    composite foreign key), an INVOICE's only and never its own (CHECK), at
--    most one copy per invoice (unique). Written as the copy is made, by a
--    member holding `invoice:credit`; it never changes. NULL on every copy
--    made before this slice: nothing here guesses one.
-- 2. `invoice.paid_with_original` — this PAID (or paid, then credited) copy is
--    paid with the payment its original still holds. Said with the move to
--    PAID and taken back with it, never in between; only while the original is
--    CREDITED and has its `paid_on`, in the same currency and from the same
--    company (`invoice_org_digits`: whose books an entry goes into).
-- 3. `invoice_export_entry.paid_with_original` — how a PAYMENT was booked: in
--    full, or as the difference between the copy and its original. Its own
--    column because a mark taken back and made again on the SAME day may say
--    the other thing, and the books must then follow (`PAYMENT_UNDONE`).
--
-- `invoice_guard` REPLACED — 20261018090000's word for word, plus, marked
-- (140): the two columns' rules above; the renewal job's allow-list names the
-- new flag at its default; and A WAY OUT of a wrong mark found after the
-- credit: `paid_on` may be cleared on a CREDITED invoice, by a member holding
-- `invoice:record_payment`, its note going with it — refused while a corrected
-- copy is paid with it. Nothing else about CREDITED changes: it stays final,
-- and it is never marked paid again.
--
-- `invoice_export_entry_guard` REPLACED — 20261020090000's word for word, plus,
-- marked 140: a PAYMENT is booked as its mark says, one counted from the
-- original only once that payment stands in the books; and a booked payment is
-- also reversed when the same day is now marked with the other say.
--
-- `fortnox-send-migration.test.ts` holds both re-creations to their originals
-- line by line; `series-census.test.ts` gains this migration (the number's
-- allocation is unchanged). Both columns of `invoice` are the agency's own —
-- this row is class B — so they join the portal's never-selected list.
--
-- DDL ONLY, no DML — no `neon-smoke.yml` dispatch owed: the DEFAULTs fill the
-- two NOT NULL columns, and every CHECK holds on a row that has neither fact.
-- ═══════════════════════════════════════════════════════════════════

-- ── The table locks, FIRST ──────────────────────────────────────────
-- Behind a dev server or a test run writing either table the migration gets
-- them within ten seconds and holds them for its few milliseconds, or fails
-- clean (the saved views' migration's rule, 20261104090000).
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice, invoice_export_entry IN ACCESS EXCLUSIVE MODE;

-- AlterTable
ALTER TABLE "invoice" ADD COLUMN     "corrects_invoice_id" TEXT,
ADD COLUMN     "paid_with_original" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "invoice_export_entry" ADD COLUMN     "paid_with_original" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "invoice_tenant_id_client_id_corrects_invoice_id_key" ON "invoice"("tenant_id", "client_id", "corrects_invoice_id");

-- AddForeignKey
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_tenant_id_client_id_corrects_invoice_id_fkey" FOREIGN KEY ("tenant_id", "client_id", "corrects_invoice_id") REFERENCES "invoice"("tenant_id", "client_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE invoice
  ADD CONSTRAINT invoice_corrects
    CHECK (corrects_invoice_id IS NULL OR (kind = 'INVOICE' AND corrects_invoice_id <> id)),
  ADD CONSTRAINT invoice_paid_with_original
    CHECK (NOT paid_with_original OR (corrects_invoice_id IS NOT NULL AND paid_on IS NOT NULL));

ALTER TABLE invoice_export_entry
  ADD CONSTRAINT invoice_export_entry_paid_with_original
    CHECK (NOT paid_with_original OR event = 'PAYMENT');


-- ── The invoice's guard, replaced ───────────────────────────────────
-- Everything 113b held is held unchanged (its header and those before it are
-- the reference); what is new is marked (140).
CREATE OR REPLACE FUNCTION invoice_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  who text := current_setting('app.principal', true);
  who_id text := current_setting('app.principal_id', true);
  at timestamptz := statement_timestamp();
  slack constant interval := interval '5 minutes';
  maintenance boolean := current_setting('app.invoice_maintenance', true) = 'on' AND current_user = 'app_platform';
  -- (113b) The renewal job's narrow right (founder decision C88 (a)): set by
  -- `src/modules/invoicing/renewals.ts` alone (`renewal-census.test.ts`).
  -- coalesce: an unset setting reads NULL, and NOT NULL refuses nothing (the
  -- pre-apply review's high — the 2T `time_lock_bypass` idiom).
  drafting boolean := coalesce(current_setting('app.renewal_drafting', true), '') = 'on';
  -- What an ISSUED invoice may still change. (109) + the send and the payment.
  -- (140) + whether that payment is its original's.
  mutable constant text[] := ARRAY['status', 'updated_at', 'pdf_file_id', 'sent_at', 'paid_on', 'paid_with_original'];
  line_count int;
  sub numeric;
  vat numeric;
  vat_sek numeric;
  allocated int;
  rate_day date;
  seller record;
  buyer record;
  orig record;
  buyer_found boolean;
  buyer_country text;
  -- The EU's member states by country code (`src/modules/invoicing/vat.ts`'s
  -- EU_COUNTRIES, restated — change both together; Greece's VAT prefix is EL).
  eu constant text[] := ARRAY['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
                              'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- (113b) Never the SYSTEM principal: no job deletes a draft — the renewal
    -- job's right is to MAKE them (the design review's M1).
    IF who = 'system' AND maintenance IS NOT TRUE THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a draft is deleted by a person';
    END IF;
    IF OLD.status = 'DRAFT' OR maintenance THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'INVOICE_NOT_DRAFT: an issued invoice is never deleted — it is credited';
  END IF;

  -- Class B now (109) — its census denies give a contact nothing to write;
  -- the guard says so too.
  IF who = 'contact' THEN
    RAISE EXCEPTION 'INVOICE_GUARD: a contact writes no invoice';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- (113b) A RENEWAL DRAFT, made by the renewal job (founder decision C88
    -- (a)): SYSTEM, under its own GUC, for an ACTIVE client, now — and
    -- NOTHING else set: every column but the few the job derives from the
    -- client and the period is NULL or its default (an allow-list, so a
    -- column added later fails closed; no pay link, note, reference,
    -- project or hours page can ride on one).
    IF who = 'system' THEN
      IF NOT drafting THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a member makes a draft, as themselves';
      END IF;
      IF jsonb_strip_nulls(to_jsonb(NEW) - ARRAY['id', 'tenant_id', 'client_id', 'vat_profile', 'currency',
                                                  'payment_terms_days', 'period_start', 'period_end',
                                                  'created_at', 'updated_at'])
         -- (140) …and the new flag at its default, like the hours page's.
         IS DISTINCT FROM jsonb_build_object('kind', 'INVOICE', 'status', 'DRAFT', 'origin', 'RENEWAL', 'include_hours', false,
                                             'paid_with_original', false) THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a renewal draft carries nothing but its client''s terms and its period';
      END IF;
      IF NEW.created_at < at - slack OR NEW.created_at > at + slack THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a draft is made now';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM client c
                      WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.client_id AND c.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a renewal draft is for an active client';
      END IF;
      RETURN NEW;
    END IF;
    -- A DRAFT, made now by a member as themselves — a MEMBER's (113b).
    IF who IS DISTINCT FROM 'member' OR NEW.created_by_member_id IS DISTINCT FROM who_id THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a member makes a draft, as themselves';
    END IF;
    IF NEW.origin IS DISTINCT FROM 'MEMBER' THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a member makes a draft, as themselves';
    END IF;
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a new invoice is a draft';
    END IF;
    IF NEW.created_at < at - slack OR NEW.created_at > at + slack THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a draft is made now';
    END IF;
    IF NEW.project_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM project p
                        WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.project_id AND p.client_id = NEW.client_id) THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a project of the invoice''s client';
    END IF;
    -- (108b) A credit note: by a member who could finish it, for an issued
    -- INVOICE not yet credited in full, carrying that invoice's terms.
    IF NEW.kind = 'CREDIT_NOTE' THEN
      IF NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:credit')
         OR NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:issue') THEN
        RAISE EXCEPTION 'INVOICE_GUARD: only a member who may credit and issue invoices makes a credit note';
      END IF;
      SELECT o.kind, o.status, o.vat_profile, o.currency, o.locale, o.project_id, o.period_start, o.period_end, o.series_id
        INTO orig
        FROM invoice o
       WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.credits_invoice_id;
      IF NOT FOUND OR orig.kind <> 'INVOICE' OR orig.status NOT IN ('ISSUED', 'SENT', 'PAID') THEN
        RAISE EXCEPTION 'INVOICE_NOT_CREDITABLE: only an issued invoice not yet credited in full is credited';
      END IF;
      IF NEW.vat_profile IS DISTINCT FROM orig.vat_profile
         OR NEW.currency IS DISTINCT FROM orig.currency
         OR NEW.locale IS DISTINCT FROM orig.locale
         OR NEW.project_id IS DISTINCT FROM orig.project_id
         OR NEW.period_start IS DISTINCT FROM orig.period_start
         OR NEW.period_end IS DISTINCT FROM orig.period_end
         OR NEW.series_id IS DISTINCT FROM orig.series_id THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a credit note carries its invoice''s terms';
      END IF;
    END IF;
    -- (140) A CORRECTED COPY names the invoice it corrects as it is made, by a
    -- member who may credit: an invoice already issued. (Of this workspace and
    -- this client — the foreign key; one copy per invoice — the unique index;
    -- never on a credit note — the CHECK.)
    IF NEW.corrects_invoice_id IS NOT NULL THEN
      IF NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:credit') THEN
        RAISE EXCEPTION 'INVOICE_GUARD: only a member who may credit invoices makes a corrected copy';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM invoice o
                      WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.corrects_invoice_id
                        AND o.kind = 'INVOICE' AND o.status <> 'DRAFT') THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a corrected copy is of an issued invoice';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE. What never changes, in any state.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.credits_invoice_id IS DISTINCT FROM OLD.credits_invoice_id
     OR NEW.corrects_invoice_id IS DISTINCT FROM OLD.corrects_invoice_id -- (140)
     OR NEW.created_by_member_id IS DISTINCT FROM OLD.created_by_member_id
     OR NEW.origin IS DISTINCT FROM OLD.origin
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'INVOICE_GUARD: an invoice keeps its client, its kind and its origin';
  END IF;

  -- (108b) A credit note keeps its invoice's terms in every state.
  IF NEW.kind = 'CREDIT_NOTE'
     AND (   NEW.vat_profile IS DISTINCT FROM OLD.vat_profile
          OR NEW.currency IS DISTINCT FROM OLD.currency
          OR NEW.locale IS DISTINCT FROM OLD.locale
          OR NEW.project_id IS DISTINCT FROM OLD.project_id
          OR NEW.period_start IS DISTINCT FROM OLD.period_start
          OR NEW.period_end IS DISTINCT FROM OLD.period_end
          OR NEW.series_id IS DISTINCT FROM OLD.series_id) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: a credit note carries its invoice''s terms';
  END IF;

  IF OLD.status = 'DRAFT' AND NEW.status = 'DRAFT' THEN
    -- (113b) The renewal job widens a RENEWAL draft's period as it adds a
    -- renewal to it — and changes nothing else, on no other draft.
    IF who = 'system' AND drafting AND OLD.origin = 'RENEWAL'
       AND (to_jsonb(NEW) - ARRAY['period_start', 'period_end', 'updated_at'])
           IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['period_start', 'period_end', 'updated_at']) THEN
      RETURN NEW;
    END IF;
    -- A draft is a member's to edit; its project stays its client's. (109)
    -- Its pay link is a draft field like any other (the CHECK holds its
    -- shape); the issue takes the code when one is there (C79 (g) — the app).
    IF who IS DISTINCT FROM 'member' THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a member edits a draft';
    END IF;
    -- (108b) A credit note's draft, only by a member who may credit.
    IF NEW.kind = 'CREDIT_NOTE' AND NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:credit') THEN
      RAISE EXCEPTION 'INVOICE_GUARD: only a member who may credit invoices edits a credit note';
    END IF;
    IF NEW.project_id IS NOT NULL AND NEW.project_id IS DISTINCT FROM OLD.project_id
       AND NOT EXISTS (SELECT 1 FROM project p
                        WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.project_id AND p.client_id = NEW.client_id) THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a project of the invoice''s client';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'DRAFT' THEN
    -- LEAVING DRAFT: only to ISSUED, by a member as themselves who may issue.
    IF NEW.status <> 'ISSUED' THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a draft is issued, never anything else';
    END IF;
    IF who IS DISTINCT FROM 'member' OR NEW.issued_by_member_id IS DISTINCT FROM who_id THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a member issues an invoice, as themselves';
    END IF;
    IF NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:issue') THEN
      RAISE EXCEPTION 'INVOICE_GUARD: only a member who may issue invoices issues one';
    END IF;
    IF NEW.issued_at < at - slack OR NEW.issued_at > at + slack THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice is issued now';
    END IF;
    -- (109) Sent and paid come AFTER the issue, by their own rules below —
    -- never in the issue's own statement (the design review's medium).
    IF NEW.sent_at IS NOT NULL OR NEW.paid_on IS NOT NULL THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice is sent and paid after it is issued';
    END IF;
    -- (109) The pay link is the DRAFT's: the issue's code and the owners' mail
    -- are decided from it (C79 (g)), so the issue itself never sets or changes
    -- it (the pre-apply review's low).
    IF NEW.pay_link_url IS DISTINCT FROM OLD.pay_link_url THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a pay link is the draft''s, never set by the issue';
    END IF;
    -- Its date is today wherever the workspace is (a day either side of
    -- the UTC date covers every zone), and it falls due its payment terms
    -- later — never backdated, never a due date of its own.
    IF NEW.issue_date < (statement_timestamp() AT TIME ZONE 'UTC')::date - 1
       OR NEW.issue_date > (statement_timestamp() AT TIME ZONE 'UTC')::date + 1 THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice is dated the day it is issued';
    END IF;
    IF NEW.due_date IS DISTINCT FROM NEW.issue_date + NEW.payment_terms_days THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice falls due its payment terms after its date';
    END IF;
    IF NEW.project_id IS NOT NULL AND NEW.project_id IS DISTINCT FROM OLD.project_id
       AND NOT EXISTS (SELECT 1 FROM project p
                        WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.project_id AND p.client_id = NEW.client_id) THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a project of the invoice''s client';
    END IF;
    SELECT count(*), coalesce(sum(l.amount_ex_vat), 0)
      INTO line_count, sub
      FROM invoice_line l
     WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.id;
    IF line_count = 0 THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an issued invoice has at least one line';
    END IF;
    IF EXISTS (SELECT 1 FROM invoice_line l
                WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.id
                  AND NOT invoice_rate_allowed(NEW.vat_profile, l.vat_rate_pct)) THEN
      RAISE EXCEPTION 'INVOICE_RATE_NOT_ALLOWED: a line''s VAT rate does not fit the invoice''s VAT treatment';
    END IF;
    SELECT coalesce(sum(round(g.net * g.rate * 0.01, 2)), 0)
      INTO vat
      FROM (SELECT l.vat_rate_pct AS rate, sum(l.amount_ex_vat) AS net
              FROM invoice_line l
             WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.id
             GROUP BY l.vat_rate_pct) g;
    IF NEW.subtotal_ex_vat IS DISTINCT FROM sub
       OR NEW.vat_total IS DISTINCT FROM vat
       OR NEW.total IS DISTINCT FROM sub + vat THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an issued invoice''s totals are what its lines say';
    END IF;
    IF NEW.total < 0 THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice''s total is never below zero';
    END IF;

    -- (108) 1. A series to number it from (the FK proves it is this tenant's).
    IF NEW.series_id IS NULL THEN
      RAISE EXCEPTION 'INVOICE_NO_SERIES: set the first invoice number before issuing';
    END IF;

    IF NEW.kind = 'CREDIT_NOTE' THEN
      -- (108b) A CREDIT NOTE — what differs from an invoice.
      IF NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:credit') THEN
        RAISE EXCEPTION 'INVOICE_GUARD: only a member who may credit invoices issues a credit note';
      END IF;
      IF NEW.total <= 0 THEN
        RAISE EXCEPTION 'INVOICE_OVER_CREDIT: a credit note credits something';
      END IF;
      -- Its reason (C77 (b)), here and not only in the CHECK — before the
      -- number is taken (the migration review's low).
      IF coalesce(NEW.credit_reason, '') !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a credit note says why';
      END IF;
      -- The original, held (the app took it first — the one lock order): two
      -- credit notes on one invoice serialise on it, and the second's read
      -- below, a statement of its own, sees the first.
      SELECT o.kind, o.status, o.vat_profile, o.currency, o.locale, o.series_id,
             o.seller_snapshot, o.buyer_snapshot, o.fx_rate_to_sek, o.fx_rate_date,
             o.display_number, o.issue_date
        INTO orig
        FROM invoice o
       WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.credits_invoice_id
         FOR UPDATE;
      IF NOT FOUND OR orig.kind <> 'INVOICE' OR orig.status NOT IN ('ISSUED', 'SENT', 'PAID') THEN
        RAISE EXCEPTION 'INVOICE_NOT_CREDITABLE: only an issued invoice not yet credited in full is credited';
      END IF;
      IF NEW.vat_profile IS DISTINCT FROM orig.vat_profile
         OR NEW.currency IS DISTINCT FROM orig.currency
         OR NEW.locale IS DISTINCT FROM orig.locale
         OR NEW.series_id IS DISTINCT FROM orig.series_id THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a credit note carries its invoice''s terms';
      END IF;
      IF NEW.issue_date < orig.issue_date THEN
        RAISE EXCEPTION 'INVOICE_GUARD: a credit note is dated no earlier than its invoice';
      END IF;
      -- Never more than is left, at any rate (signed — see 108b's header).
      IF NOT invoice_credit_within(NEW.tenant_id, NEW.credits_invoice_id, NEW.id, false) THEN
        RAISE EXCEPTION 'INVOICE_OVER_CREDIT: a credit note credits no more than is left of its invoice at each VAT rate';
      END IF;
      -- The parties as the original named them; nothing to pay.
      NEW.seller_snapshot := orig.seller_snapshot;
      NEW.buyer_snapshot := orig.buyer_snapshot;
      NEW.payment_snapshot := '{}'::jsonb;
      -- …and what it credits, by number and date, in its own record.
      NEW.credits_display_number := orig.display_number;
      NEW.credits_issue_date := orig.issue_date;
      IF NEW.locale IS NULL THEN
        RAISE EXCEPTION 'INVOICE_GUARD: an issued invoice has its language';
      END IF;
      -- VAT in SEK at the ORIGINAL's rate and date (the VAT it reverses was
      -- stated at that rate), on another currency carrying VAT only.
      IF NEW.currency = 'SEK' OR vat = 0 THEN
        IF num_nonnulls(NEW.fx_rate_to_sek, NEW.fx_rate_date, NEW.vat_total_sek) <> 0 THEN
          RAISE EXCEPTION 'INVOICE_GUARD: VAT in SEK only on another currency carrying VAT';
        END IF;
      ELSE
        IF orig.fx_rate_to_sek IS NULL OR orig.fx_rate_date IS NULL
           OR NEW.fx_rate_to_sek IS DISTINCT FROM orig.fx_rate_to_sek
           OR NEW.fx_rate_date IS DISTINCT FROM orig.fx_rate_date THEN
          RAISE EXCEPTION 'INVOICE_GUARD: a credit note states its VAT in SEK at its invoice''s rate';
        END IF;
      END IF;
    ELSE
      -- (108) 2. The seller: what every invoice must say about it.
      SELECT t.legal_name, t.org_nr, t.vat_number, t.seat, t.f_skatt_approved,
             t.address_line1, t.address_line2, t.postal_code, t.city, t.country_code,
             t.invoice_footer_note, t.bankgiro, t.plusgiro, t.iban, t.bic
        INTO seller
        FROM tenant t
       WHERE t.id = NEW.tenant_id;
      IF NOT FOUND
         OR coalesce(seller.legal_name, '') !~ '[^[:space:]]'
         OR coalesce(seller.org_nr, '') !~ '[^[:space:]]'
         OR coalesce(seller.vat_number, '') !~ '[^[:space:]]'
         OR coalesce(seller.address_line1, '') !~ '[^[:space:]]'
         OR coalesce(seller.postal_code, '') !~ '[^[:space:]]'
         OR coalesce(seller.city, '') !~ '[^[:space:]]'
         OR num_nonnulls(nullif(seller.bankgiro, ''), nullif(seller.plusgiro, ''), nullif(seller.iban, '')) = 0
         -- An aktiebolag's registered office (ABL 28 kap. 5 §): the org.
         -- number's group digit 5 and a third digit of 2 or more, as
         -- `isAktiebolagOrgNr` reads it.
         OR (regexp_replace(seller.org_nr, '[^0-9]', '', 'g') ~ '^5[0-9][2-9]'
             AND coalesce(seller.seat, '') !~ '[^[:space:]]') THEN
        RAISE EXCEPTION 'INVOICE_SELLER_INCOMPLETE: the workspace''s invoice details are missing something an invoice must carry';
      END IF;

      -- (108) 3. The buyer. A blank country is no country (the migration
      -- review's nit: a CHAR(2) of spaces is not NULL, and the app reads it as
      -- missing).
      SELECT c.name, c.org_nr, c.vat_number, c.address_line1, c.address_line2, c.postal_code, c.city, c.country_code
        INTO buyer
        FROM client c
       WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.client_id;
      buyer_found := FOUND;
      buyer_country := nullif(upper(trim(buyer.country_code)), '');
      IF NOT buyer_found
         OR coalesce(buyer.name, '') !~ '[^[:space:]]'
         OR coalesce(buyer.address_line1, '') !~ '[^[:space:]]'
         OR coalesce(buyer.city, '') !~ '[^[:space:]]'
         OR (NEW.vat_profile <> 'SE_DOMESTIC' AND buyer_country IS NULL)
         OR (NEW.vat_profile = 'EU_REVERSE_CHARGE' AND coalesce(buyer.vat_number, '') !~ '[^[:space:]]') THEN
        RAISE EXCEPTION 'INVOICE_BUYER_INCOMPLETE: the client''s details are missing something an invoice must carry';
      END IF;
      -- The VAT treatment fits the buyer's country (the design review's low —
      -- not a VIES check, C76 (h)): a reverse charge is to a business in ANOTHER
      -- EU country whose VAT number carries that country's prefix; outside the
      -- scope is a buyer outside the EU.
      IF (NEW.vat_profile = 'EU_REVERSE_CHARGE'
          AND (NOT (buyer_country = ANY (eu)) OR buyer_country = 'SE'
               OR left(regexp_replace(upper(buyer.vat_number), '[^A-Z0-9]', '', 'g'), 2)
                  IS DISTINCT FROM CASE buyer_country WHEN 'GR' THEN 'EL' ELSE buyer_country END))
         OR (NEW.vat_profile = 'OUTSIDE_SCOPE' AND buyer_country = ANY (eu)) THEN
        RAISE EXCEPTION 'INVOICE_BUYER_INCOMPLETE: the VAT treatment does not fit the client''s country';
      END IF;

      -- (108) 4. What the invoice says about its parties, written here and
      -- nowhere else (whatever the application sent is overwritten).
      NEW.seller_snapshot := jsonb_build_object(
        'legalName', seller.legal_name, 'orgNr', seller.org_nr, 'vatNumber', seller.vat_number,
        'seat', seller.seat, 'fSkattApproved', seller.f_skatt_approved,
        'addressLine1', seller.address_line1, 'addressLine2', seller.address_line2,
        'postalCode', seller.postal_code, 'city', seller.city, 'countryCode', seller.country_code,
        'footerNote', seller.invoice_footer_note);
      NEW.payment_snapshot := jsonb_build_object(
        'bankgiro', nullif(seller.bankgiro, ''), 'plusgiro', nullif(seller.plusgiro, ''),
        'iban', nullif(seller.iban, ''), 'bic', nullif(seller.bic, ''));
      NEW.buyer_snapshot := jsonb_build_object(
        'name', buyer.name, 'orgNr', buyer.org_nr, 'vatNumber', buyer.vat_number,
        'addressLine1', buyer.address_line1, 'addressLine2', buyer.address_line2,
        'postalCode', buyer.postal_code, 'city', buyer.city, 'countryCode', buyer.country_code);

      -- (108) 5. Its language, fixed now.
      IF NEW.locale IS NULL THEN
        RAISE EXCEPTION 'INVOICE_GUARD: an issued invoice has its language';
      END IF;

      -- (108) 6. VAT in SEK — on another currency carrying VAT, and only then.
      IF NEW.currency = 'SEK' OR vat = 0 THEN
        IF num_nonnulls(NEW.fx_rate_to_sek, NEW.fx_rate_date, NEW.vat_total_sek) <> 0 THEN
          RAISE EXCEPTION 'INVOICE_GUARD: VAT in SEK only on another currency carrying VAT';
        END IF;
      ELSE
        -- (108b) At the rate of the day the WORK ENDED (C78 (a)): the work
        -- period's last day, the invoice date without one, never after it —
        -- the latest file on or before that day, at most ten days earlier.
        rate_day := least(coalesce(NEW.period_end, NEW.issue_date), NEW.issue_date);
        IF NEW.fx_rate_date < rate_day - 10 OR NEW.fx_rate_date > rate_day THEN
          RAISE EXCEPTION 'INVOICE_GUARD: the exchange rate is the one of the day the work ended';
        END IF;
      END IF;
    END IF;

    -- (108) VAT in SEK, both kinds: the trio all set or none (CHECK), and the
    -- SEK VAT each rate's VAT at the rate, rounded, summed.
    IF NEW.currency <> 'SEK' AND vat <> 0 THEN
      IF num_nulls(NEW.fx_rate_to_sek, NEW.fx_rate_date, NEW.vat_total_sek) <> 0 THEN
        RAISE EXCEPTION 'INVOICE_GUARD: an invoice in another currency states its VAT in SEK';
      END IF;
      SELECT coalesce(sum(round(round(g.net * g.rate * 0.01, 2) * NEW.fx_rate_to_sek, 2)), 0)
        INTO vat_sek
        FROM (SELECT l.vat_rate_pct AS rate, sum(l.amount_ex_vat) AS net
                FROM invoice_line l
               WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.id
               GROUP BY l.vat_rate_pct) g;
      IF NEW.vat_total_sek IS DISTINCT FROM vat_sek THEN
        RAISE EXCEPTION 'INVOICE_GUARD: the VAT in SEK is each rate''s VAT at the rate, summed';
      END IF;
    END IF;

    -- (108) 7. No PDF yet: it is made from the issued record, after it commits.
    IF NEW.pdf_file_id IS NOT NULL THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice''s PDF is made after it is issued';
    END IF;

    -- (108) 8. LAST — the number: the series' next, taken under its row lock.
    -- Last, so a refusal above never holds the series.
    UPDATE invoice_series s
       SET next_number = s.next_number + 1,
           updated_at = statement_timestamp()
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.series_id
    RETURNING s.next_number - 1 INTO allocated;
    IF allocated IS NULL THEN
      RAISE EXCEPTION 'INVOICE_NO_SERIES: set the first invoice number before issuing';
    END IF;
    NEW.number := allocated;
    NEW.display_number := allocated::text;
    RETURN NEW;
  END IF;

  -- AN ISSUED INVOICE: its content never changes, and its status moves forward
  -- — or (109) a payment is undone.
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'INVOICE_NOT_DRAFT: an issued invoice never changes';
  END IF;
  -- Its PDF is recorded once: a committed INVOICE_PDF file of the tenant.
  IF NEW.pdf_file_id IS DISTINCT FROM OLD.pdf_file_id THEN
    IF OLD.pdf_file_id IS NOT NULL THEN
      RAISE EXCEPTION 'INVOICE_NOT_DRAFT: an issued invoice''s PDF is made once';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM file_object f
                    WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.pdf_file_id
                      AND f.kind = 'INVOICE_PDF' AND f.status = 'COMMITTED') THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice''s PDF is a committed invoice PDF of its workspace';
    END IF;
  END IF;

  -- (109) SENT — once, now, by a member who may send, as themselves, and only
  -- with this transaction's record of the send by that member.
  IF NEW.sent_at IS DISTINCT FROM OLD.sent_at THEN
    IF OLD.sent_at IS NOT NULL THEN
      RAISE EXCEPTION 'INVOICE_ALREADY_SENT: an invoice is first sent once';
    END IF;
    IF who IS DISTINCT FROM 'member' THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a member sends an invoice';
    END IF;
    IF NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:send') THEN
      RAISE EXCEPTION 'INVOICE_GUARD: only a member who may send invoices sends one';
    END IF;
    IF NEW.sent_at < at - slack OR NEW.sent_at > at + slack THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice is sent now';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM invoice_delivery d
                    WHERE d.tenant_id = NEW.tenant_id AND d.invoice_id = NEW.id
                      AND d.sent_by_member_id = who_id
                      AND d.xmin = pg_current_xact_id()::xid) THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a send is recorded in the same transaction';
    END IF;
  END IF;

  -- (108b → 109) A credit note's status moves once: it is sent.
  IF NEW.kind = 'CREDIT_NOTE' AND NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'ISSUED' AND NEW.status = 'SENT') THEN
    RAISE EXCEPTION 'INVOICE_GUARD: a credit note is sent, nothing else';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (   (OLD.status = 'ISSUED' AND NEW.status IN ('SENT', 'PAID', 'CREDITED'))
              OR (OLD.status = 'SENT' AND NEW.status IN ('PAID', 'CREDITED'))
              -- (109) PAID → CREDITED, or the payment undone (C79 (h)): back
              -- to SENT or ISSUED, which one the CHECK decides by sent_at.
              OR (OLD.status = 'PAID' AND NEW.status IN ('CREDITED', 'SENT', 'ISSUED'))) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: an issued invoice''s status only moves forward, or a payment is undone';
  END IF;

  -- (109) A payment is recorded with a move TO paid, or undone with a move
  -- FROM it — never rewritten in place (its note is `invoice_payment_note`'s,
  -- never changed either).
  IF NEW.paid_on IS DISTINCT FROM OLD.paid_on
     AND NOT (   (NEW.status = 'PAID' AND OLD.status <> 'PAID')
              OR (OLD.status = 'PAID' AND NEW.status IN ('SENT', 'ISSUED'))
              -- (140) …or taken off an invoice already credited in full: a
              -- payment marked on the wrong invoice, found after the credit.
              OR (OLD.status = 'CREDITED' AND NEW.status = 'CREDITED' AND NEW.paid_on IS NULL)) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: a payment is recorded or undone, never rewritten';
  END IF;
  -- (140) PAID WITH ITS ORIGINAL'S PAYMENT: said with the move to paid, taken
  -- back with the payment — never in between.
  IF NEW.paid_with_original IS DISTINCT FROM OLD.paid_with_original
     AND NOT (   (NEW.paid_with_original AND NEW.status = 'PAID' AND OLD.status <> 'PAID')
              OR (NOT NEW.paid_with_original AND NEW.paid_on IS NULL)) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: whose payment an invoice is paid with is said as it is paid';
  END IF;
  -- (140) …and only while the invoice it corrects is credited in full and still
  -- holds its payment, in the same currency and from the same company. The
  -- original is held: taking its payment off waits for this, or was first.
  IF NEW.paid_with_original AND NOT OLD.paid_with_original THEN
    SELECT o.status, o.paid_on, o.currency, invoice_org_digits(o.seller_snapshot ->> 'orgNr') AS org
      INTO orig
      FROM invoice o
     WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.corrects_invoice_id
       FOR SHARE;
    IF NOT FOUND
       OR orig.status <> 'CREDITED'
       OR orig.paid_on IS NULL
       OR orig.currency IS DISTINCT FROM NEW.currency
       -- (140) Two companies whose number cannot be read are never the same one.
       OR orig.org IS NULL
       OR orig.org IS DISTINCT FROM invoice_org_digits(NEW.seller_snapshot ->> 'orgNr') THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a corrected copy is paid with the payment its original still holds';
    END IF;
  END IF;
  -- (140) A payment that counts for a corrected copy stays where it is until
  -- the copy's own mark is taken back.
  IF OLD.paid_on IS NOT NULL AND NEW.paid_on IS NULL
     AND EXISTS (SELECT 1 FROM invoice c
                  WHERE c.tenant_id = NEW.tenant_id AND c.corrects_invoice_id = NEW.id AND c.paid_with_original) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: a payment that counts for the corrected copy stays';
  END IF;
  -- The day the money arrived: not after tomorrow (UTC — every zone's today),
  -- not more than a year before the invoice's date.
  IF NEW.status = 'PAID' AND OLD.status <> 'PAID'
     AND (   NEW.paid_on > (statement_timestamp() AT TIME ZONE 'UTC')::date + 1
          OR NEW.paid_on < NEW.issue_date - 366) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: the day a payment arrived is not in the future nor long before the invoice';
  END IF;

  -- Moving an issued invoice on is a member's act, as themselves, holding the
  -- code for that step — (109) keyed on where it comes from AND goes: sent —
  -- `invoice:send`; paid, and a payment undone — `invoice:record_payment`;
  -- credited — `invoice:credit`.
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF who IS DISTINCT FROM 'member' THEN
      RAISE EXCEPTION 'INVOICE_GUARD: a member moves an issued invoice on';
    END IF;
    IF NOT invoice_member_holds(NEW.tenant_id, who_id,
                                CASE
                                  WHEN NEW.status = 'CREDITED' THEN 'invoice:credit'
                                  WHEN NEW.status = 'PAID' OR OLD.status = 'PAID' THEN 'invoice:record_payment'
                                  ELSE 'invoice:send'
                                END) THEN
      RAISE EXCEPTION 'INVOICE_GUARD: only a member who may take that step moves an issued invoice on';
    END IF;
    -- (108b) Credited only once its issued credit notes cover all of it, at
    -- every rate — and at least one does.
    IF NEW.status = 'CREDITED'
       AND (NOT EXISTS (SELECT 1 FROM invoice cn
                         WHERE cn.tenant_id = NEW.tenant_id AND cn.kind = 'CREDIT_NOTE'
                           AND cn.credits_invoice_id = NEW.id AND cn.status <> 'DRAFT')
            OR NOT invoice_credit_within(NEW.tenant_id, NEW.id, NULL, true)) THEN
      RAISE EXCEPTION 'INVOICE_GUARD: an invoice is credited only once credit notes cover all of it';
    END IF;
    -- (109) The move to PAID marks this transaction for its note's guard
    -- (a note is written with its payment, never added to an old one).
    IF NEW.status = 'PAID' THEN
      PERFORM set_config('app.invoice_paid_now', NEW.id, true);
    END IF;
    -- (109) A payment undone takes its note with it (the delta re-check's
    -- nit): never left on an unpaid invoice for the next payment to inherit.
    -- The note's guard admits a delete from inside this trigger (depth > 1).
    IF OLD.status = 'PAID' AND NEW.status IN ('SENT', 'ISSUED') THEN
      DELETE FROM invoice_payment_note n
       WHERE n.tenant_id = NEW.tenant_id AND n.client_id = NEW.client_id AND n.invoice_id = NEW.id;
    END IF;
  -- (140) A payment taken off a credited invoice is the same act as one undone:
  -- a member's, holding the same code, and its note goes with it.
  ELSIF NEW.paid_on IS DISTINCT FROM OLD.paid_on THEN
    IF who IS DISTINCT FROM 'member' OR NOT invoice_member_holds(NEW.tenant_id, who_id, 'invoice:record_payment') THEN
      RAISE EXCEPTION 'INVOICE_GUARD: only a member who may record payments takes one off';
    END IF;
    -- (140) …the note's own guard admits it from here, as when a payment is undone.
    DELETE FROM invoice_payment_note n
     WHERE n.tenant_id = NEW.tenant_id AND n.client_id = NEW.client_id AND n.invoice_id = NEW.id;
  END IF;
  RETURN NEW;
END
$fn$;


-- ── A booked event's guard, replaced ────────────────────────────────
-- Re-created from 20261020090000 (the newest body); 140's hunks marked.
CREATE OR REPLACE FUNCTION invoice_export_entry_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  who text := current_setting('app.principal', true);
  who_id text := current_setting('app.principal_id', true);
  maintenance boolean := current_setting('app.invoice_maintenance', true) = 'on' AND current_user = 'app_platform';
  file_row record;
  doc record;
  booked_count bigint;
  last_paid record;
  -- 111b. Named apart from every column they meet (42702).
  v_end date;
  v_paid_by boolean;
  v_withdrawn boolean;
  v_booked_end date;
  ye_row record;
  rev_row record;
  -- 114b: the nightly send (as in `invoice_export_guard`; never NULL), and the
  -- per-seller destination's facts.
  sender boolean := coalesce(current_setting('app.principal', true), '') = 'system'
                    AND coalesce(current_setting('app.fortnox_sending', true), '') = 'on';
  live_conn record;
  v_connected boolean;
  v_seller text;
  v_ours boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF maintenance THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: what a file booked is never deleted';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: what a file booked never changes';
  END IF;

  IF who IS DISTINCT FROM 'member' AND NOT sender THEN -- 114b: or the nightly send
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a member makes a bookkeeping file';
  END IF;
  -- Its file was made IN THIS TRANSACTION, by this member: a file never grows
  -- after it is made.
  -- 114b: by its maker — the member, or the nightly send (a file of no
  -- member's); and where the file goes.
  SELECT f.method, f.made_on, f.year_end, f.created_by_member_id, (f.xmin = pg_current_xact_id()::xid) AS fresh,
         f.destination, f.connection_id
    INTO file_row
    FROM invoice_export f
   WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.export_id;
  IF NOT FOUND OR NOT file_row.fresh
     OR file_row.created_by_member_id IS DISTINCT FROM (CASE WHEN sender THEN NULL ELSE who_id END) THEN -- 114b
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: an entry joins a file made in its own transaction, by its maker';
  END IF;

  PERFORM invoice_export_lock(NEW.tenant_id);

  -- FOR SHARE (the pre-apply review's 2): a Mark as paid / unpaid in flight
  -- is waited for and its committed row read, so "paid on that day" holds at
  -- commit, not only at this read (`invoice_line_time_entry_guard`'s precedent).
  -- 114b: and its seller's org. number (the destination is per seller).
  -- 140: and whether its payment is its original's.
  SELECT i.kind, i.status, i.issue_date, i.paid_on, i.seller_snapshot ->> 'orgNr' AS seller_org,
         i.corrects_invoice_id, i.paid_with_original
    INTO doc
    FROM invoice i
   WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.invoice_id
     FOR SHARE;
  IF NOT FOUND OR doc.status = 'DRAFT' THEN
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a file books issued invoices only';
  END IF;
  IF NEW.voucher IS NOT NULL AND NOT invoice_export_voucher_ok(NEW.voucher) THEN
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a voucher is well formed and balances';
  END IF;
  -- The file's method decides its events.
  IF (NEW.event = 'ISSUE') IS DISTINCT FROM (file_row.method = 'INVOICE') THEN
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: an event of the file''s method';
  END IF;
  -- 111b: a year-end file holds its year end only, and a year end goes only
  -- in the year-end file of its day.
  IF (NEW.event = 'YEAR_END') IS DISTINCT FROM (file_row.year_end IS NOT NULL) THEN
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a year end goes in its own file, and nothing else does';
  END IF;
  -- 114b: EACH COMPANY'S SALES ONLY INTO ITS OWN BOOKS (the design review's
  -- R3, §10.3). The workspace's live Fortnox connection, read FOR SHARE (a
  -- disconnect waits for this file): an entry of the seller whose org. number
  -- is that connection's goes ONLY into a Fortnox file to it, any other
  -- seller's ONLY into a download file — never both. Ten digits on each side
  -- (`invoice_org_digits`); none on either side is never a match (S6).
  SELECT c.id, invoice_org_digits(c.company_org_nr) AS org
    INTO live_conn
    FROM integration_connection c
   WHERE c.tenant_id = NEW.tenant_id AND c.provider = 'FORTNOX' AND c.status <> 'DISCONNECTED'
     FOR SHARE;
  v_connected := FOUND;
  v_seller := invoice_org_digits(doc.seller_org);
  v_ours := v_connected AND v_seller IS NOT NULL AND live_conn.org IS NOT DISTINCT FROM v_seller;
  IF file_row.destination = 'FORTNOX' THEN
    IF NOT v_ours OR live_conn.id IS DISTINCT FROM file_row.connection_id THEN
      RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a Fortnox file holds its connected company''s entries only';
    END IF;
  ELSIF v_ours THEN
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: the connected company''s entries go to Fortnox, never into a download file';
  END IF;

  IF NEW.event = 'ISSUE' THEN
    IF NEW.booked_on IS DISTINCT FROM doc.issue_date THEN
      RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: an issue is booked on its date';
    END IF;

  ELSIF NEW.event = 'CREDIT_NOTED' THEN
    IF doc.kind <> 'CREDIT_NOTE' OR NEW.booked_on IS DISTINCT FROM doc.issue_date THEN
      RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a credit note is listed on its date';
    END IF;

  ELSIF NEW.event IN ('PAYMENT', 'PAYMENT_UNDONE') THEN
    -- An invoice's, counted under the lock (this transaction's own earlier
    -- entries included).
    IF doc.kind <> 'INVOICE' THEN
      RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: only an invoice is paid';
    END IF;
    SELECT count(*) FILTER (WHERE x.event = 'PAYMENT') - count(*) FILTER (WHERE x.event = 'PAYMENT_UNDONE')
      INTO booked_count
      FROM invoice_export_entry x
     WHERE x.tenant_id = NEW.tenant_id AND x.invoice_id = NEW.invoice_id;

    IF NEW.event = 'PAYMENT' THEN
      IF booked_count <> 0 OR doc.paid_on IS NULL OR NEW.booked_on IS DISTINCT FROM doc.paid_on THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a payment is booked once, on the day it arrived';
      END IF;
      -- 140: a corrected copy paid with its original's payment is booked as
      -- one — only what differs — and only once that payment stands in the
      -- books (this transaction's own earlier entries included).
      IF NEW.paid_with_original IS DISTINCT FROM doc.paid_with_original THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a payment is booked as it was marked';
      END IF;
      IF NEW.paid_with_original
         AND (SELECT count(*) FILTER (WHERE x.event = 'PAYMENT') - count(*) FILTER (WHERE x.event = 'PAYMENT_UNDONE')
                FROM invoice_export_entry x
               WHERE x.tenant_id = NEW.tenant_id AND x.invoice_id = doc.corrects_invoice_id) <> 1 THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a payment counted from another invoice waits for that one';
      END IF;
      -- 111b: the payment's own year — closed by the workspace's EARLIEST
      -- booked year end on or after the day. While the invoice's year end
      -- there still books it as unpaid, the payment waits for that
      -- withdrawal (filed with it): the sale would otherwise stand twice in
      -- that year. Later year ends of the invoice are withdrawn after it, by
      -- what the books then hold (the design review's M1, its re-check's R2).
      SELECT min(e.year_end)
        INTO v_end
        FROM invoice_export e
       WHERE e.tenant_id = NEW.tenant_id AND e.year_end >= NEW.booked_on;
      IF v_end IS NOT NULL
         AND EXISTS (SELECT 1
                       FROM invoice_export_entry y
                      WHERE y.tenant_id = NEW.tenant_id AND y.invoice_id = NEW.invoice_id
                        AND y.event = 'YEAR_END' AND y.year_end = v_end)
         AND NOT EXISTS (SELECT 1
                           FROM invoice_export_entry u
                          WHERE u.tenant_id = NEW.tenant_id AND u.invoice_id = NEW.invoice_id
                            AND u.event = 'YEAR_END_UNDONE' AND u.year_end = v_end) THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a payment by a booked year end waits for that year end''s withdrawal';
      END IF;

    ELSE
      -- PAYMENT_UNDONE: of the newest booked payment, no longer the mark.
      -- 140: on that day, and with the same say about the original's payment.
      SELECT x.booked_on, x.voucher, x.paid_with_original
        INTO last_paid
        FROM invoice_export_entry x
        JOIN invoice_export f ON f.tenant_id = x.tenant_id AND f.id = x.export_id
       WHERE x.tenant_id = NEW.tenant_id AND x.invoice_id = NEW.invoice_id AND x.event = 'PAYMENT'
       ORDER BY f.number DESC, x.position DESC
       LIMIT 1;
      IF booked_count <> 1
         OR (    last_paid.booked_on IS NOT DISTINCT FROM doc.paid_on
             AND last_paid.paid_with_original IS NOT DISTINCT FROM doc.paid_with_original) THEN -- 140
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a booked payment no longer marked is reversed';
      END IF;
      -- On the file's day — or EXACTLY one day back, before the file's
      -- (111b: the design review's M3, its re-check's R3–R5, its code review's
      -- 1, its security review's L1 — migration 20261011090200):
      --   re-marked in the same ended year: the last day of the LATER day's
      --     month, with no booked year end between the later day and it;
      --   unmarked, or moved to another year: the last day of the BOOKED
      --     day's month, only while no year end on or after the booked day is
      --     booked.
      -- (The database cannot tell the financial year — the app picks between
      -- the two; nothing else is admitted.) Every test spelled out against
      -- NULL — an `IF NOT (… NULL …)` would never raise.
      IF NEW.booked_on IS DISTINCT FROM file_row.made_on THEN
        v_booked_end := (date_trunc('month', last_paid.booked_on::timestamp) + interval '1 month - 1 day')::date;
        IF NOT (NEW.booked_on < file_row.made_on) THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a payment''s reversal is never dated after its file''s day';
        END IF;
        IF doc.paid_on IS NOT NULL
           AND NEW.booked_on = (date_trunc('month', greatest(last_paid.booked_on, doc.paid_on)::timestamp) + interval '1 month - 1 day')::date
           AND NOT EXISTS (SELECT 1 FROM invoice_export e
                            WHERE e.tenant_id = NEW.tenant_id
                              AND e.year_end >= greatest(last_paid.booked_on, doc.paid_on)
                              AND e.year_end < NEW.booked_on) THEN
          NULL; -- re-marked within the year: its later day's month end
        ELSIF NEW.booked_on = v_booked_end
              AND NOT EXISTS (SELECT 1 FROM invoice_export e
                               WHERE e.tenant_id = NEW.tenant_id AND e.year_end >= last_paid.booked_on) THEN
          NULL; -- unmarked, or moved to another year, while its year is open: its booked day's month end
        ELSE
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a payment''s reversal dated back is on the month end the rules name';
        END IF;
      END IF;
      IF (last_paid.voucher IS NULL) IS DISTINCT FROM (NEW.voucher IS NULL)
         OR (NEW.voucher IS NOT NULL AND NOT invoice_export_rows_negated(last_paid.voucher, NEW.voucher)) THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a reversal negates what was booked, row by row';
      END IF;
    END IF;

  ELSIF NEW.event IN ('YEAR_END', 'YEAR_END_REVERSED', 'YEAR_END_UNDONE', 'YEAR_END_REVERSAL_UNDONE') THEN
    -- ── 111b: the year end ───────────────────────────────────────────
    -- Every one an invoice's, of the year end in `year_end` (CHECKs hold it
    -- set and the voucher present). "Paid by E": marked paid on or before E,
    -- or a payment standing in the books at E.
    IF doc.kind <> 'INVOICE' THEN
      RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: only an invoice is unpaid at a year end';
    END IF;
    v_end := NEW.year_end;
    v_paid_by := (doc.paid_on IS NOT NULL AND doc.paid_on <= v_end)
                 OR invoice_export_paid_in_books(NEW.tenant_id, NEW.invoice_id, v_end);

    IF NEW.event = 'YEAR_END' THEN
      -- Unpaid on E: in E's own file, booked on E, issued by then, not paid by then.
      IF v_end IS DISTINCT FROM file_row.year_end OR NEW.booked_on IS DISTINCT FROM v_end THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a year end is booked on its year''s last day, in its own file';
      END IF;
      IF doc.issue_date > v_end THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: only an invoice issued by the year end is unpaid at it';
      END IF;
      IF v_paid_by THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: an invoice paid by the year end is not unpaid at it';
      END IF;

    ELSE
      -- A reversal or a withdrawal: of the invoice's year end at E.
      SELECT x.voucher
        INTO ye_row
        FROM invoice_export_entry x
       WHERE x.tenant_id = NEW.tenant_id AND x.invoice_id = NEW.invoice_id
         AND x.event = 'YEAR_END' AND x.year_end = v_end;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: no year end to reverse or withdraw';
      END IF;
      v_withdrawn := EXISTS (SELECT 1
                               FROM invoice_export_entry x
                              WHERE x.tenant_id = NEW.tenant_id AND x.invoice_id = NEW.invoice_id
                                AND x.event = 'YEAR_END_UNDONE' AND x.year_end = v_end);

      IF NEW.event = 'YEAR_END_REVERSED' THEN
        -- The day after, while it stands and its invoice was not paid by E.
        IF NEW.booked_on IS DISTINCT FROM v_end + 1 THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a year end is reversed the day after';
        END IF;
        IF v_withdrawn OR v_paid_by THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: only a year end that stands is reversed';
        END IF;
        IF NOT invoice_export_rows_negated(ye_row.voucher, NEW.voucher) THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a reversal negates what was booked, row by row';
        END IF;

      ELSIF NEW.event = 'YEAR_END_UNDONE' THEN
        -- Withdrawn on E: the invoice was paid by then after all (C83 (b)).
        IF NEW.booked_on IS DISTINCT FROM v_end THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a year end is withdrawn on its own day';
        END IF;
        IF NOT v_paid_by THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a year end is withdrawn only for a payment by then';
        END IF;
        IF NOT invoice_export_rows_negated(ye_row.voucher, NEW.voucher) THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a withdrawal negates what was booked, row by row';
        END IF;

      ELSIF NEW.event = 'YEAR_END_REVERSAL_UNDONE' THEN
        -- The reversal of a withdrawn year end, withdrawn on a day of its own
        -- year up to the file's (the design review's L1).
        SELECT x.voucher
          INTO rev_row
          FROM invoice_export_entry x
         WHERE x.tenant_id = NEW.tenant_id AND x.invoice_id = NEW.invoice_id
           AND x.event = 'YEAR_END_REVERSED' AND x.year_end = v_end;
        IF NOT FOUND OR NOT v_withdrawn THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: only the reversal of a withdrawn year end is withdrawn';
        END IF;
        -- Never past the next booked year end (the re-check's R7).
        IF NEW.booked_on < v_end + 1 OR NEW.booked_on > file_row.made_on
           OR EXISTS (SELECT 1 FROM invoice_export e
                       WHERE e.tenant_id = NEW.tenant_id AND e.year_end > v_end AND e.year_end < NEW.booked_on) THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a reversal is withdrawn inside its own year, by the file''s day';
        END IF;
        IF NOT invoice_export_rows_negated(rev_row.voucher, NEW.voucher) THEN
          RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: a withdrawal negates what was booked, row by row';
        END IF;

      ELSE
        RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: an event this guard does not know';
      END IF;
    END IF;

  ELSE
    RAISE EXCEPTION 'INVOICE_EXPORT_ENTRY_GUARD: an event this guard does not know';
  END IF;
  RETURN NEW;
END
$fn$;
