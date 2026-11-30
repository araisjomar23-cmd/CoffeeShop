CREATE FUNCTION public.get_sales_report_summary_v2(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH base_items AS (
    SELECT split_part(oi.item_name, ' + ', 1) AS name, sum(oi.quantity) AS quantity
    FROM public.order_items AS oi
    JOIN public.orders AS o ON o.id = oi.order_id
    WHERE o.order_date >= p_from
      AND o.order_date <= p_to
      AND o.status <> 'cancelled'
    GROUP BY split_part(oi.item_name, ' + ', 1)
    ORDER BY sum(oi.quantity) DESC, split_part(oi.item_name, ' + ', 1) ASC
    LIMIT 5
  )
  SELECT jsonb_set(
    public.get_sales_report_summary(p_from, p_to),
    '{rankedItems}',
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', base_items.name, 'quantity', base_items.quantity) ORDER BY base_items.quantity DESC, base_items.name ASC)
      FROM base_items
    ), '[]'::jsonb),
    true
  );
$$;

REVOKE ALL ON FUNCTION public.get_sales_report_summary_v2(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_report_summary_v2(date, date) TO authenticated;
