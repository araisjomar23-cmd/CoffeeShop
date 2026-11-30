CREATE OR REPLACE FUNCTION public.get_sales_report_summary_v2(p_from date, p_to date)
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
  ),
  addon_counts AS (
    SELECT btrim(addon.name) AS name, sum(oi.quantity) AS quantity
    FROM public.order_items AS oi
    JOIN public.orders AS o ON o.id = oi.order_id
    CROSS JOIN LATERAL regexp_split_to_table(
      split_part(oi.item_name, ' + ', 2),
      ',[[:space:]]*'
    ) AS addon(name)
    WHERE o.order_date >= p_from
      AND o.order_date <= p_to
      AND o.status <> 'cancelled'
      AND oi.item_name LIKE '% + %'
    GROUP BY btrim(addon.name)
  ),
  hourly_orders AS (
    SELECT extract(hour FROM (o.created_at AT TIME ZONE 'Asia/Manila'))::integer AS hour,
      count(*)::integer AS order_count
    FROM public.orders AS o
    WHERE o.order_date >= p_from
      AND o.order_date <= p_to
      AND o.status <> 'cancelled'
    GROUP BY extract(hour FROM (o.created_at AT TIME ZONE 'Asia/Manila'))::integer
    ORDER BY count(*) DESC, hour ASC
    LIMIT 1
  ),
  report AS (
    SELECT public.get_sales_report_summary(p_from, p_to) AS data
  ),
  with_items AS (
    SELECT jsonb_set(
      report.data,
      '{rankedItems}',
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('name', base_items.name, 'quantity', base_items.quantity) ORDER BY base_items.quantity DESC, base_items.name ASC)
        FROM base_items
      ), '[]'::jsonb),
      true
    ) AS data
    FROM report
  ),
  with_addons AS (
    SELECT jsonb_set(
      with_items.data,
      '{rankedAddons}',
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('name', addon_counts.name, 'quantity', addon_counts.quantity) ORDER BY addon_counts.quantity DESC, addon_counts.name ASC)
        FROM addon_counts
      ), '[]'::jsonb),
      true
    ) AS data
    FROM with_items
  ),
  with_peak_hour AS (
    SELECT jsonb_set(
      with_addons.data,
      '{peakHour}',
      coalesce((SELECT jsonb_build_object('hour', hourly_orders.hour, 'count', hourly_orders.order_count) FROM hourly_orders), 'null'::jsonb),
      true
    ) AS data
    FROM with_addons
  )
  SELECT jsonb_set(
    with_peak_hour.data,
    '{unpaidCount}',
    to_jsonb((
      SELECT count(*)::integer
      FROM public.orders AS o
      WHERE o.order_date >= p_from
        AND o.order_date <= p_to
        AND o.status <> 'cancelled'
        AND o.paid_at IS NULL
    )),
    true
  )
  FROM with_peak_hour;
$$;

REVOKE ALL ON FUNCTION public.get_sales_report_summary_v2(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_report_summary_v2(date, date) TO authenticated;
