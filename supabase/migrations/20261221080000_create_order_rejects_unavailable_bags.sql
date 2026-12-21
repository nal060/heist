-- create_order only checked stock, so a paused (draft) or cancelled bag that still had
-- quantity_available > 0 could be bought from a stale screen or deep link. Lock the bag row
-- and require status = 'active' before reserving. Same body as 20260726010000 otherwise.
-- Pickup date is deliberately not checked: bags carry a creation date but sell on a weekly
-- schedule, so a date check would block every recurring bag.
CREATE OR REPLACE FUNCTION public.create_order(p_bag_id uuid, p_quantity integer)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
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

  -- FOR UPDATE: a concurrent pause/cancel can't slip between the status check and the reserve.
  SELECT * INTO v_bag FROM surplus_bags WHERE id = p_bag_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BAG_NOT_FOUND';
  END IF;
  -- Keep the specific sold-out message for buyers who lost the race for the last unit.
  IF v_bag.status = 'sold_out' THEN
    RAISE EXCEPTION 'SOLD_OUT';
  END IF;
  IF v_bag.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'BAG_UNAVAILABLE';
  END IF;

  v_subtotal := round(v_bag.discounted_price * p_quantity, 2);
  v_tax      := round(v_subtotal * v_tax_rate, 2);
  v_total    := v_subtotal + v_tax;

  IF NOT reserve_bag_quantity(p_bag_id, p_quantity) THEN
    RAISE EXCEPTION 'SOLD_OUT';
  END IF;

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

REVOKE ALL ON FUNCTION public.create_order(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_order(uuid, integer) TO authenticated, service_role;
