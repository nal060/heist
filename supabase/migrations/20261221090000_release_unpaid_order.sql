-- A declined charge left its order 'reserved' and the stock decremented forever (nothing else
-- releases it). The charge edge function calls this after a decline. Idempotent: only a still-
-- reserved order with no completed payment is cancelled, and stock is restored at most once.
CREATE OR REPLACE FUNCTION public.release_unpaid_order(p_order_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_bag_id   uuid;
  v_quantity integer;
BEGIN
  -- Lock the payment row so a completion committing concurrently is seen by the check below.
  PERFORM 1 FROM payments WHERE order_id = p_order_id FOR UPDATE;

  UPDATE orders
     SET status = 'cancelled', cancelled_at = now()
   WHERE id = p_order_id
     AND status = 'reserved'
     AND NOT EXISTS (
       SELECT 1 FROM payments
        WHERE payments.order_id = p_order_id AND payments.payment_status = 'completed'
     )
  RETURNING surplus_bag_id, quantity INTO v_bag_id, v_quantity;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_bag_id IS NOT NULL THEN
    PERFORM restore_bag_quantity(v_bag_id, v_quantity);
  END IF;
  RETURN true;
END;
$$;

-- Server-only: clients must never be able to cancel orders through this path.
REVOKE ALL ON FUNCTION public.release_unpaid_order(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_unpaid_order(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_unpaid_order(uuid) TO service_role;
