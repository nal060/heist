-- ─── Phase 1a — Merchant payout accrual ledger ──────────────────────────────
-- Every completed charge records, exactly once, how much is owed to the merchant vs
-- kept by MONCH, so the month-end balance is a pure read (no summation over payments).
--
-- Design: the accrual is written by a DB trigger that fires when a payment transitions
-- to 'completed', in the SAME transaction as the payment update. This makes the ledger
-- impossible to drift from payments, and means EVERY completion path — the saved-card
-- charge (Phase 3), reconciliation (Phase 4), the mock fast-path, or a manual admin fix —
-- accrues automatically with zero duplicated money math. The money math lives here, in
-- one server-authoritative place, consistent with Phase 2 moving pricing into the DB.
--
-- Commission accrues on the bag SUBTOTAL (discounted_price × quantity), never on tax.
-- ITBMS (7%) is a pass-through we remit; it is tracked separately and is never MONCH revenue.
--   monch_commission = round(subtotal × platform_fee_bps / 10000)
--   merchant_net     = subtotal − monch_commission          (what the business is owed)
--   tax_amount       = payments.tax_amount (= total − subtotal, already set at order creation)

-- ─── 1. settlement_lines — immutable per-payment audit line ──────────────────
-- One row per completed payment (payment_id UNIQUE = idempotent accrual). Retains
-- tilopay_order_id so a future monthly liquidation can split per-order OR in aggregate.
CREATE TABLE public.settlement_lines (
  id                uuid          DEFAULT gen_random_uuid() PRIMARY KEY,
  business_id       uuid          NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  payment_id        uuid          NOT NULL UNIQUE REFERENCES public.payments(id) ON DELETE RESTRICT,
  order_id          uuid          NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,

  -- Tilopay's charged-order id — kept so liquidation can reference the original charge.
  tilopay_order_id  text,

  -- gross_amount is the bag subtotal (merchant_net + monch_commission == gross_amount).
  -- The card was charged gross_amount + tax_amount; tax is remitted, not split.
  gross_amount      numeric(10,2) NOT NULL,
  merchant_net      numeric(10,2) NOT NULL,
  monch_commission  numeric(10,2) NOT NULL,
  tax_amount        numeric(10,2) NOT NULL,

  -- Accrual period = the month the charge completed.
  period_year       smallint      NOT NULL,
  period_month      smallint      NOT NULL,

  created_at        timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT settlement_lines_period_month_check CHECK (period_month BETWEEN 1 AND 12),
  CONSTRAINT settlement_lines_net_sums_to_gross_check
    CHECK (merchant_net + monch_commission = gross_amount)
);

CREATE INDEX settlement_lines_business_id_idx ON public.settlement_lines (business_id);
CREATE INDEX settlement_lines_order_id_idx    ON public.settlement_lines (order_id);
CREATE INDEX settlement_lines_period_idx      ON public.settlement_lines (business_id, period_year, period_month);

-- ─── 2. merchant_monthly_settlements — the EOM source of truth ───────────────
-- One row per (business, month), incremented in lockstep with settlement_lines. Month-end
-- liquidation is a SELECT of this row — no aggregation. Also carries liquidation state so
-- the deferred monthly job (Phase 1b) can flip open → liquidating → liquidated idempotently.
CREATE TABLE public.merchant_monthly_settlements (
  id                    uuid          DEFAULT gen_random_uuid() PRIMARY KEY,
  business_id           uuid          NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  period_year           smallint      NOT NULL,
  period_month          smallint      NOT NULL,

  gross_total           numeric(12,2) NOT NULL DEFAULT 0,
  merchant_net_total    numeric(12,2) NOT NULL DEFAULT 0,
  monch_total           numeric(12,2) NOT NULL DEFAULT 0,
  tax_total             numeric(12,2) NOT NULL DEFAULT 0,
  order_count           integer       NOT NULL DEFAULT 0,

  -- open       → still accruing / awaiting liquidation
  -- liquidating→ a liquidation run is in flight (guards double-pay)
  -- liquidated → paid out; tilopay_split_reference + liquidated_at set
  status                text          NOT NULL DEFAULT 'open',
  tilopay_split_reference text,
  liquidated_at         timestamptz,

  created_at            timestamptz   NOT NULL DEFAULT now(),
  updated_at            timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT merchant_monthly_settlements_unique
    UNIQUE (business_id, period_year, period_month),
  CONSTRAINT merchant_monthly_settlements_period_month_check
    CHECK (period_month BETWEEN 1 AND 12),
  CONSTRAINT merchant_monthly_settlements_status_check
    CHECK (status IN ('open', 'liquidating', 'liquidated'))
);

CREATE INDEX merchant_monthly_settlements_business_id_idx
  ON public.merchant_monthly_settlements (business_id);
-- The monthly liquidation job (Phase 1b) scans open rows for a closed period.
CREATE INDEX merchant_monthly_settlements_open_period_idx
  ON public.merchant_monthly_settlements (period_year, period_month)
  WHERE status = 'open';

-- ─── 3. Accrual triggers ─────────────────────────────────────────────────────
-- Split into BEFORE (populate the payment's own fee/net columns) and AFTER (write the
-- ledger, referencing the now-committed-in-this-txn payment row). Both use the same
-- transition predicate and only fire on the first move into 'completed'.

-- 3a. BEFORE: fill payments.platform_fee_amount / business_net_amount / tilopay_business_account_id.
CREATE OR REPLACE FUNCTION public.accrue_payment_fees()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_business_id uuid;
  v_account_id  uuid;
  v_bps         smallint;
  v_commission  numeric(10,2);
BEGIN
  IF NEW.payment_status <> 'completed'
     OR (TG_OP = 'UPDATE' AND OLD.payment_status IS NOT DISTINCT FROM 'completed') THEN
    RETURN NEW;
  END IF;

  SELECT sb.business_id
    INTO v_business_id
    FROM public.orders o
    JOIN public.surplus_bags sb ON sb.id = o.surplus_bag_id
   WHERE o.id = NEW.order_id;

  -- Exactly one Tilopay account per business (UNIQUE(business_id)). No account = not
  -- onboarded (dev/mock data); skip accrual rather than fail the charge completion.
  SELECT id, platform_fee_bps
    INTO v_account_id, v_bps
    FROM public.tilopay_business_accounts
   WHERE business_id = v_business_id;

  IF v_account_id IS NULL THEN
    RETURN NEW;
  END IF;

  v_commission := round(NEW.subtotal * v_bps / 10000.0, 2);

  NEW.platform_fee_amount         := v_commission;
  NEW.business_net_amount         := NEW.subtotal - v_commission;
  NEW.tilopay_business_account_id := v_account_id;
  -- tax_amount was set to (total − subtotal) at order creation; left as-is.

  RETURN NEW;
END;
$$;

-- 3b. AFTER: write the immutable line + increment the monthly rollup, both idempotent.
CREATE OR REPLACE FUNCTION public.write_settlement_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_business_id uuid;
  v_year        smallint := extract(year  FROM now());
  v_month       smallint := extract(month FROM now());
BEGIN
  IF NEW.payment_status <> 'completed'
     OR (TG_OP = 'UPDATE' AND OLD.payment_status IS NOT DISTINCT FROM 'completed')
     OR NEW.tilopay_business_account_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT business_id
    INTO v_business_id
    FROM public.tilopay_business_accounts
   WHERE id = NEW.tilopay_business_account_id;

  -- payment_id UNIQUE makes this the idempotency guard: a re-fire never double-accrues.
  INSERT INTO public.settlement_lines (
    business_id, payment_id, order_id, tilopay_order_id,
    gross_amount, merchant_net, monch_commission, tax_amount,
    period_year, period_month
  ) VALUES (
    v_business_id, NEW.id, NEW.order_id, NEW.tilopay_order_id,
    NEW.subtotal, NEW.business_net_amount, NEW.platform_fee_amount, NEW.tax_amount,
    v_year, v_month
  )
  ON CONFLICT (payment_id) DO NOTHING;

  -- Only roll up when the line was newly inserted (not a duplicate re-fire).
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.merchant_monthly_settlements AS m (
    business_id, period_year, period_month,
    gross_total, merchant_net_total, monch_total, tax_total, order_count
  ) VALUES (
    v_business_id, v_year, v_month,
    NEW.subtotal, NEW.business_net_amount, NEW.platform_fee_amount, NEW.tax_amount, 1
  )
  ON CONFLICT (business_id, period_year, period_month) DO UPDATE SET
    gross_total        = m.gross_total        + EXCLUDED.gross_total,
    merchant_net_total = m.merchant_net_total + EXCLUDED.merchant_net_total,
    monch_total        = m.monch_total        + EXCLUDED.monch_total,
    tax_total          = m.tax_total          + EXCLUDED.tax_total,
    order_count        = m.order_count        + 1,
    updated_at         = now();

  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_accrue_fees
  BEFORE INSERT OR UPDATE OF payment_status ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.accrue_payment_fees();

CREATE TRIGGER payments_write_settlement_ledger
  AFTER INSERT OR UPDATE OF payment_status ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.write_settlement_ledger();

-- ─── 4. RLS — businesses read their own; all writes are service-role/trigger only ────
ALTER TABLE public.settlement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_monthly_settlements ENABLE ROW LEVEL SECURITY;

CREATE POLICY "business_owners_read_own_settlement_lines"
  ON public.settlement_lines FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.businesses b
      WHERE b.id = settlement_lines.business_id
        AND b.user_id = auth.uid()
    )
  );

CREATE POLICY "business_owners_read_own_monthly_settlements"
  ON public.merchant_monthly_settlements FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.businesses b
      WHERE b.id = merchant_monthly_settlements.business_id
        AND b.user_id = auth.uid()
    )
  );
-- No INSERT/UPDATE/DELETE policies: only the SECURITY DEFINER accrual trigger and the
-- service role (which bypasses RLS) may write these tables.
