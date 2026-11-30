CREATE FUNCTION public.get_sales_report_summary_v3(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH report AS (
    SELECT public.get_sales_report_summary_v2(p_from, p_to) AS data
  ),
  daily_sales AS (
    SELECT
      o.order_date,
      coalesce(sum(o.total_centavos) FILTER (WHERE o.status <> 'cancelled'), 0) AS total_centavos,
      (count(*) FILTER (WHERE o.status <> 'cancelled'))::integer AS order_count
    FROM public.orders AS o
    WHERE o.order_date >= p_from
      AND o.order_date <= p_to
    GROUP BY o.order_date
  ),
  with_daily_sales AS (
    SELECT jsonb_set(
      report.data,
      '{dailySales}',
      coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'date', daily_sales.order_date,
          'total', daily_sales.total_centavos,
          'orderCount', daily_sales.order_count
        ) ORDER BY daily_sales.order_date)
        FROM daily_sales
      ), '[]'::jsonb),
      true
    ) AS data
    FROM report
  ),
  recent_orders AS (
    SELECT id, order_date, order_number, customer_name, status, total_centavos, created_at, payment_method
    FROM public.orders
    WHERE order_date >= p_from
      AND order_date <= p_to
    ORDER BY created_at DESC, id DESC
    LIMIT 25
  )
  SELECT jsonb_set(
    with_daily_sales.data,
    '{recentOrders}',
    coalesce((
      SELECT jsonb_agg(to_jsonb(recent_orders) ORDER BY recent_orders.created_at DESC, recent_orders.id DESC)
      FROM recent_orders
    ), '[]'::jsonb),
    true
  )
  FROM with_daily_sales;
$$;

REVOKE ALL ON FUNCTION public.get_sales_report_summary_v3(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_report_summary_v3(date, date) TO authenticated;
