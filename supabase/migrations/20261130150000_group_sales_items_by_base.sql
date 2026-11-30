CREATE OR REPLACE FUNCTION public.get_sales_report_summary(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH filtered_orders AS MATERIALIZED (
    SELECT
      o.id,
      o.order_date,
      o.order_number,
      o.customer_name,
      o.status,
      o.total_centavos,
      o.created_at,
      o.payment_method
    FROM public.orders AS o
    WHERE o.order_date >= p_from
      AND o.order_date <= p_to
  ),
  order_totals AS (
    SELECT
      count(*) AS order_count,
      count(*) FILTER (WHERE status <> 'cancelled') AS sales_order_count,
      count(*) FILTER (WHERE status = 'cancelled') AS cancelled_count,
      coalesce(sum(total_centavos) FILTER (WHERE status <> 'cancelled'), 0) AS sales_centavos,
      coalesce(round(avg(total_centavos) FILTER (WHERE status <> 'cancelled')), 0) AS average_centavos,
      count(*) FILTER (WHERE status = 'new') AS new_count,
      count(*) FILTER (WHERE status = 'ready') AS ready_count,
      count(*) FILTER (WHERE status = 'completed') AS completed_count,
      coalesce(sum(total_centavos) FILTER (WHERE status <> 'cancelled' AND payment_method = 'cash'), 0) AS cash_centavos,
      coalesce(sum(total_centavos) FILTER (WHERE status <> 'cancelled' AND payment_method = 'card'), 0) AS card_centavos,
      coalesce(sum(total_centavos) FILTER (WHERE status <> 'cancelled' AND payment_method = 'e_wallet'), 0) AS e_wallet_centavos,
      coalesce(sum(total_centavos) FILTER (WHERE status <> 'cancelled' AND payment_method IS NULL), 0) AS unrecorded_centavos,
      count(*) FILTER (WHERE status <> 'cancelled' AND payment_method IS NULL) AS unrecorded_count
    FROM filtered_orders
  ),
  payment_totals AS (
    SELECT
      count(*) AS payment_event_count,
      coalesce(sum(e.amount_centavos) FILTER (WHERE e.amount_centavos > 0), 0) AS received_centavos,
      coalesce(sum(abs(e.amount_centavos)) FILTER (WHERE e.amount_centavos < 0), 0) AS returned_centavos,
      coalesce(sum(e.amount_centavos) FILTER (WHERE e.payment_method = 'cash'), 0) AS cash_centavos,
      coalesce(sum(e.amount_centavos) FILTER (WHERE e.payment_method = 'e_wallet'), 0) AS e_wallet_centavos,
      coalesce(sum(e.amount_centavos) FILTER (WHERE e.payment_method = 'card'), 0) AS card_centavos
    FROM public.order_payment_events AS e
    WHERE e.created_at >= (p_from::timestamp AT TIME ZONE 'Asia/Manila')
      AND e.created_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Manila')
  ),
  item_counts AS (
    SELECT split_part(oi.item_name, ' + ', 1) AS name, sum(oi.quantity) AS quantity
    FROM public.order_items AS oi
    JOIN filtered_orders AS fo ON fo.id = oi.order_id
    WHERE fo.status <> 'cancelled'
    GROUP BY split_part(oi.item_name, ' + ', 1)

    UNION ALL

    SELECT 'Add-on: ' || btrim(addon.name), sum(oi.quantity) AS quantity
    FROM public.order_items AS oi
    JOIN filtered_orders AS fo ON fo.id = oi.order_id
    CROSS JOIN LATERAL regexp_split_to_table(
      split_part(oi.item_name, ' + ', 2),
      ',[[:space:]]*'
    ) AS addon(name)
    WHERE fo.status <> 'cancelled'
      AND oi.item_name LIKE '% + %'
    GROUP BY btrim(addon.name)
  )
  SELECT jsonb_build_object(
    'orderCount', ot.order_count,
    'salesOrderCount', ot.sales_order_count,
    'cancelledCount', ot.cancelled_count,
    'salesCentavos', ot.sales_centavos,
    'averageCentavos', CASE WHEN ot.sales_order_count = 0 THEN NULL ELSE ot.average_centavos END,
    'unrecordedCount', ot.unrecorded_count,
    'statusCounts', jsonb_build_object(
      'new', ot.new_count,
      'ready', ot.ready_count,
      'completed', ot.completed_count,
      'cancelled', ot.cancelled_count
    ),
    'paymentTotals', jsonb_build_object(
      'cash', ot.cash_centavos,
      'card', ot.card_centavos,
      'e_wallet', ot.e_wallet_centavos,
      'unrecorded', ot.unrecorded_centavos
    ),
    'paymentEventCount', pt.payment_event_count,
    'collections', jsonb_build_object(
      'received', pt.received_centavos,
      'returned', pt.returned_centavos,
      'cash', pt.cash_centavos,
      'e_wallet', pt.e_wallet_centavos,
      'card', pt.card_centavos
    ),
    'dailySales', coalesce((
      SELECT jsonb_agg(jsonb_build_object('date', day_totals.order_date, 'total', day_totals.total_centavos) ORDER BY day_totals.order_date)
      FROM (
        SELECT fo.order_date, sum(fo.total_centavos) AS total_centavos
        FROM filtered_orders AS fo
        WHERE fo.status <> 'cancelled'
        GROUP BY fo.order_date
      ) AS day_totals
    ), '[]'::jsonb),
    'rankedItems', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', ranked.name, 'quantity', ranked.quantity) ORDER BY ranked.quantity DESC, ranked.name ASC)
      FROM (
        SELECT item_counts.name, sum(item_counts.quantity) AS quantity
        FROM item_counts
        GROUP BY item_counts.name
        ORDER BY sum(item_counts.quantity) DESC, item_counts.name ASC
        LIMIT 5
      ) AS ranked
    ), '[]'::jsonb),
    'recentOrders', coalesce((
      SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.created_at DESC, recent.id DESC)
      FROM (
        SELECT id, order_date, order_number, customer_name, status, total_centavos, created_at, payment_method
        FROM filtered_orders
        ORDER BY created_at DESC, id DESC
        LIMIT 5
      ) AS recent
    ), '[]'::jsonb)
  )
  FROM order_totals AS ot
  CROSS JOIN payment_totals AS pt;
$$;

REVOKE ALL ON FUNCTION public.get_sales_report_summary(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_report_summary(date, date) TO authenticated;
