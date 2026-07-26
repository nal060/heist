-- Phase 2 (server-authoritative pricing) + Phase 5 (atomic inventory) — one migration
-- because they share the create_order RPC.
--
-- Before this, checkout trusted a client-supplied total and inventory was decremented with
-- a floor-at-0 function that could never reject an oversell. Now the server is the sole
-- authority for money, and a guarded reserve serializes concurrent buyers of the last bag.

-- ─── Phase 5: guarded reserve ───────────────────────────────────────────────────
-- Atomically claim `amount` units. The WHERE row-locks the bag so concurrent buyers are
-- serialized; if stock is insufficient no row matches and we return false ("sold out").
CREATE OR REPLACE FUNCTION public.reserve_bag_quantity(bag_id uuid, amount integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  updated integer;
BEGIN
  UPDATE surplus_bags
     SET quantity_available = quantity_available - amount,
         status = CASE WHEN quantity_available - amount = 0
                       THEN 'sold_out'::bag_status ELSE status END,
         updated_at = now()
   WHERE id = bag_id AND quantity_available >= amount;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated = 1;
END;
$$;

-- ─── Phase 5: guarded restore ───────────────────────────────────────────────────
-- Return `amount` units on a release path (charge failed, order/bag cancelled). Capped at
-- quantity_total so it can never overshoot, and reopens a bag that had sold out.
CREATE OR REPLACE FUNCTION public.restore_bag_quantity(bag_id uuid, amount integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE surplus_bags
     SET quantity_available = LEAST(quantity_available + amount, quantity_total),
         status = CASE WHEN status = 'sold_out'::bag_status
                         AND LEAST(quantity_available + amount, quantity_total) > 0
                       THEN 'active'::bag_status ELSE status END,
         updated_at = now()
   WHERE id = bag_id;
END;
$$;

-- ─── Phase 2 + 5: create_order (server-authoritative pricing + atomic reserve) ───
-- The client sends only bag_id and quantity. The server reads the price, computes the
-- money, reserves stock, and inserts the order + payment in one transaction. A failed
-- reserve raises, so nothing persists (no orphaned order, no oversell).
CREATE OR REPLACE FUNCTION public.create_order(p_bag_id uuid, p_quantity integer)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- ITBMS (Panama sales tax) applied to the bag subtotal only — single server-side source.
  v_tax_rate constant numeric := 0.07;
  v_alphabet constant text    := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_user_id  uuid := auth.uid();
  v_bag      surplus_bags%ROWTYPE;
  v_subtotal numeric(10,2);
  v_tax      numeric(10,2);
  v_total    numeric(10,2);
  v_code     text := '';
  v_order    orders%ROWTYPE;
  i          integer;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;

  SELECT * INTO v_bag FROM surplus_bags WHERE id = p_bag_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BAG_NOT_FOUND';
  END IF;

  -- Server-authoritative money. Commission (Phase 1a) accrues on this subtotal, not the total.
  v_subtotal := round(v_bag.discounted_price * p_quantity, 2);
  v_tax      := round(v_subtotal * v_tax_rate, 2);
  v_total    := v_subtotal + v_tax;

  -- Guarded reserve — false means another buyer took the last unit.
  IF NOT reserve_bag_quantity(p_bag_id, p_quantity) THEN
    RAISE EXCEPTION 'SOLD_OUT';
  END IF;

  -- 6-char unambiguous pickup code (matches the former JS generator's alphabet).
  FOR i IN 1..6 LOOP
    v_code := v_code || substr(v_alphabet, floor(random() * length(v_alphabet))::int + 1, 1);
  END LOOP;

  INSERT INTO orders (
    user_id, surplus_bag_id, quantity, total_price, pickup_code,
    pickup_start_time, pickup_end_time, pickup_date, status, reserved_at
  ) VALUES (
    v_user_id, p_bag_id, p_quantity, v_total, v_code,
    v_bag.pickup_start_time, v_bag.pickup_end_time, COALESCE(v_bag.date, CURRENT_DATE),
    'reserved', now()
  )
  RETURNING * INTO v_order;

  INSERT INTO payments (
    order_id, total, subtotal, tax_amount, payment_method, payment_status, breakdown
  ) VALUES (
    v_order.id, v_total, v_subtotal, v_tax, 'tilopay', 'pending',
    jsonb_build_object('subtotal', v_subtotal, 'tax', v_tax)
  );

  RETURN v_order;
END;
$$;

-- create_order is the client's only order-creation path; reserve/restore stay server-side.
-- (reserve is called internally by create_order under the definer's rights, so it needs no
-- client grant.) restore is granted to authenticated because the cancel paths in
-- src/data/business.ts call it directly; edge functions use it via service_role.
REVOKE ALL ON FUNCTION public.create_order(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_bag_quantity(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.restore_bag_quantity(uuid, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_order(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_bag_quantity(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_bag_quantity(uuid, integer) TO authenticated, service_role;

-- The floor-at-0 decrement can no longer reject an oversell; create_order supersedes it.
DROP FUNCTION IF EXISTS public.decrement_bag_quantity(uuid, integer);
