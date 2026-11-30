-- Match the report filters and ordering used by the Dashboard and Sales pages.
CREATE INDEX IF NOT EXISTS orders_report_date_created_id_idx
  ON public.orders (order_date, created_at DESC, id DESC);

-- Keep the active kitchen queue fast without indexing completed/cancelled rows.
CREATE INDEX IF NOT EXISTS orders_active_queue_created_idx
  ON public.orders (created_at DESC, order_number DESC, id)
  WHERE status IN ('new', 'ready');
