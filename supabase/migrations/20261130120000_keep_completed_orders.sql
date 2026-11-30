CREATE OR REPLACE FUNCTION public.transition_order(p_order_id uuid, p_next_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_status text;
BEGIN
  IF public.current_staff_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Owner access required.';
  END IF;

  SELECT status INTO current_status
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order was not found.';
  END IF;

  IF current_status = p_next_status THEN
    RETURN;
  END IF;

  IF (current_status = 'new' AND p_next_status = 'ready')
    OR (current_status = 'ready' AND p_next_status = 'completed') THEN
    UPDATE public.orders SET status = p_next_status WHERE id = p_order_id;
  ELSE
    RAISE EXCEPTION 'Order changed. Refresh before trying again.';
  END IF;
END;
$$;
