-- restore_bag_quantity is granted to authenticated (business cancel paths call it from the client)
-- but checked nothing: any signed-in user could refill a competitor's bag or reopen a sold-out
-- one, and a negative amount could zero its stock. Require a positive amount and, for end users,
-- ownership of the bag's business. service_role (edge functions, definer RPCs) is unchanged.
CREATE OR REPLACE FUNCTION public.restore_bag_quantity(bag_id uuid, amount integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF amount IS NULL OR amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  IF auth.role() = 'authenticated' AND NOT EXISTS (
    SELECT 1
      FROM surplus_bags sb
      JOIN businesses b ON b.id = sb.business_id
     WHERE sb.id = restore_bag_quantity.bag_id
       AND b.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  UPDATE surplus_bags
     SET quantity_available = LEAST(quantity_available + amount, quantity_total),
         status = CASE WHEN status = 'sold_out'::bag_status
                         AND LEAST(quantity_available + amount, quantity_total) > 0
                       THEN 'active'::bag_status ELSE status END,
         updated_at = now()
   WHERE id = restore_bag_quantity.bag_id;
END;
$$;

REVOKE ALL ON FUNCTION public.restore_bag_quantity(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_bag_quantity(uuid, integer) TO authenticated, service_role;
