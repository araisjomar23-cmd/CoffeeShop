import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { formatPeso } from "@/lib/money";
import { requireStaffRole } from "@/lib/auth";
import Icon from "@/components/Icon";
import PageHeader from "@/components/PageHeader";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/types/database";
import RouteLoading from "@/components/RouteLoading";
import SalesDatePicker from "@/components/SalesDatePicker";
import type { SalesReportSummary } from "@/lib/sales-report";
import styles from "./sales.module.css";

type Order = Tables<"orders">;
type OrderItem = Tables<"order_items">;
type OrderWithItems = Omit<Order, "revision"> & { order_items: Pick<OrderItem, "item_name" | "quantity" | "note">[] };
type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const SALES_PAGE_SIZE = 50;

export default function SummaryPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<SummaryLoading />}>
      <AuthorizedSummaryPage searchParams={searchParams} />
    </Suspense>
  );
}

async function AuthorizedSummaryPage({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const role = await requireStaffRole(["owner"]);
  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <PageHeader current="sales" role={role} title="Sales overview" description="Sales, favorites, and the numbers behind every cup." />
        <Suspense key={`${(await searchParams).date?.toString() ?? "today"}:${(await searchParams).page?.toString() ?? "1"}`} fallback={<RouteLoading screen="sales" title="Sales overview" contentOnly />}>
          <SummaryContent searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function SummaryContent({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const params = await searchParams;
  const requestedDate = params.date;
  const date = typeof requestedDate === "string" && isRealDate(requestedDate) && requestedDate <= manilaToday()
    ? requestedDate
    : manilaToday();
  const dateLabel = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(`${date}T12:00:00+08:00`));
  const today = manilaToday();
  const requestedPageValue = typeof params.page === "string" ? Number.parseInt(params.page, 10) : 1;
  const requestedPage = Number.isSafeInteger(requestedPageValue) && requestedPageValue > 0 && requestedPageValue <= 1_000_000 ? requestedPageValue : 1;
  let report: SalesReportSummary;
  let orders: OrderWithItems[];
  let page: number;
  let totalPages: number;
  try {
    const supabase = await createClient();
    const requestStartedAt = performance.now();
    const [reportResult, ordersResult] = await Promise.all([
      supabase.rpc("get_sales_report_summary_v2", { p_from: date, p_to: date }),
      supabase.from("orders")
        .select("id, order_date, order_number, customer_name, status, total_centavos, created_at, order_type, payment_method, cash_received_centavos, change_centavos, cancellation_reason, order_items(item_name, quantity, note)")
        .eq("order_date", date)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range((requestedPage - 1) * SALES_PAGE_SIZE, requestedPage * SALES_PAGE_SIZE - 1),
    ]);
    if (reportResult.error) throw reportResult.error;
    if (ordersResult.error) throw ordersResult.error;
    if (!reportResult.data) throw new Error("The sales summary was empty.");
    report = reportResult.data as unknown as SalesReportSummary;
    totalPages = Math.max(1, Math.ceil(report.orderCount / SALES_PAGE_SIZE));
    page = Math.min(requestedPage, totalPages);
    if (page !== requestedPage) {
      const correctedOrders = await supabase.from("orders")
        .select("id, order_date, order_number, customer_name, status, total_centavos, created_at, order_type, payment_method, cash_received_centavos, change_centavos, cancellation_reason, order_items(item_name, quantity, note)")
        .eq("order_date", date)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range((page - 1) * SALES_PAGE_SIZE, page * SALES_PAGE_SIZE - 1);
      if (correctedOrders.error) throw correctedOrders.error;
      orders = (correctedOrders.data ?? []) as OrderWithItems[];
    } else {
      orders = (ordersResult.data ?? []) as OrderWithItems[];
    }
    console.info("sales_report_fetch", {
      durationMs: Math.round(performance.now() - requestStartedAt),
      vercelRegion: process.env.VERCEL_REGION ?? "local",
    });

  } catch {
    return (
      <p role="alert" className="rounded-2xl border border-error/30 bg-counter p-6 font-semibold text-error">
        Couldn&apos;t load the sales summary. Refresh to try again.
      </p>
    );
  }

  const { salesCentavos, averageCentavos, paymentTotals, unrecordedCount, rankedItems, rankedAddons, collections } = report;

  const paymentTotal = paymentTotals.cash + paymentTotals.e_wallet + paymentTotals.card + paymentTotals.unrecorded;
  return (
    <>
      <section aria-label="Date navigation" className={styles.toolbar}>
        <div><p className={styles.eyebrow}>{date === today ? "Today's sales" : "Sales for"}</p><h2 className={styles.dateTitle}>{dateLabel}</h2></div>
        <div className={styles.dateActions}>
          <SalesDatePicker date={date} today={today} />
          <form action="/summary/export" method="get" className={styles.downloadForm}>
            <input type="hidden" name="date" value={date} />
            <label className={styles.startingCash}>Starting cash <span>(optional)</span><input type="number" name="startingCash" min="0" step="0.01" inputMode="decimal" placeholder="PHP" aria-label="Starting cash in pesos for the cash drawer check" /></label>
            <button className={styles.download}><Icon name="download" />Download PDF</button>
          </form>
        </div>
      </section>
      <section aria-label="Sales statistics" className={styles.stats}>
        <StatTile label="Order sales" value={formatPeso(salesCentavos)} featured />
        <StatTile label="Orders" value={String(report.salesOrderCount)} />
        <StatTile label="Average order" value={averageCentavos === null ? "--" : formatPeso(averageCentavos)} />
        <StatTile label="Cancelled" value={String(report.cancelledCount)} cancelled={report.cancelledCount > 0} />
      </section>
      <div className={styles.overview}>
        <section aria-labelledby="payments-heading" className={styles.panel}>
          <h2 id="payments-heading">Payments</h2>
          <div className={styles.paymentBar} aria-hidden="true">
            {paymentTotal > 0 && <>
              <span style={{ width: `${paymentTotals.cash / paymentTotal * 100}%`, background: "#2b211c" }} />
              <span style={{ width: `${paymentTotals.e_wallet / paymentTotal * 100}%`, background: "#c77d27" }} />
              <span style={{ width: `${(paymentTotals.card + paymentTotals.unrecorded) / paymentTotal * 100}%`, background: "#b8afa3" }} />
            </>}
          </div>
          <dl className={styles.paymentAmounts}>
            <PaymentTile label="Cash" amount={paymentTotals.cash} marker="cash" />
            <PaymentTile label="GCash" amount={paymentTotals.e_wallet} marker="gcash" />
            {paymentTotals.card > 0 && <PaymentTile label="Card" amount={paymentTotals.card} />}
            {unrecordedCount > 0 && <PaymentTile label="Method not recorded" amount={paymentTotals.unrecorded} />}
          </dl>
          <p className={styles.refunds}>{date === today ? "Refunds today:" : "Refunds this day:"} <strong>{formatPeso(collections.returned)}</strong></p>
          <details className={styles.extraDetails}>
            <summary>Collection details</summary>
            <p>Payment totals above include active orders and exclude cancelled orders.</p>
            {unrecordedCount > 0 && <p>{unrecordedCount} older orders have no payment method recorded.</p>}
            {report.paymentEventCount === 0 ? <p>No payment movements recorded for this date.</p> : <dl className={styles.paymentAmounts}>
              <PaymentTile label="Received" amount={collections.received} />
              <PaymentTile label="Returned" amount={collections.returned} />
              <PaymentTile label="Net cash" amount={collections.cash} />
              <PaymentTile label="Net GCash" amount={collections.e_wallet} />
              {collections.card !== 0 && <PaymentTile label="Net card" amount={collections.card} />}
            </dl>}
            <p>Collections reflect money movements on this date. Refunds for older cancelled orders may be unavailable if they were not recorded at the time.</p>
          </details>
        </section>
        <section aria-labelledby="top-items-heading" className={styles.panel}>
          <h2 id="top-items-heading">Top items</h2>
        {rankedItems.length === 0 ? <p className={styles.empty}>No items sold.</p> : <ol className={styles.topItems}>
            {rankedItems.map((item, index) => <li key={item.name}><span>{index + 1}. {item.name}</span><strong>{item.quantity}</strong></li>)}
          </ol>}
          {rankedAddons.length > 0 && <div className={styles.addonList}><h3>Add-ons sold</h3><ol className={styles.topItems}>{rankedAddons.map((addon) => <li key={addon.name}><span>{addon.name}</span><strong>{addon.quantity}</strong></li>)}</ol></div>}
        </section>
      </div>
      <section aria-labelledby="orders-heading" className={`${styles.panel} ${styles.orders}`}>
        <div className={styles.panelHeading}><h2 id="orders-heading">Orders</h2><span>Newest first</span></div>
        {report.orderCount === 0 ? <p className={styles.empty}>No orders for this day yet.</p> : <ul className={styles.orderList}>
          {orders.map((order) => <li key={order.id}>
            <details>
              <summary className={styles.orderSummary}>
                <span className={styles.orderNumber}>#{String(order.order_number).padStart(3, "0")}</span>
                <span className={styles.itemSummary}>{summarizeItems(order.order_items)}</span>
                <StatusBadge status={order.status} />
                <span className={`${styles.orderTotal} ${order.status === "cancelled" ? styles.cancelledTotal : ""}`}>{formatPeso(order.total_centavos)}</span>
              </summary>
              <OrderCard order={order} />
            </details>
          </li>)}
        </ul>}
        {totalPages > 1 && <nav aria-label="Sales order pages" className={styles.orderPagination}>
          {page > 1 ? <Link href={`/summary?date=${date}&page=${page - 1}`}>Newer orders</Link> : <span aria-disabled="true">Newer orders</span>}
          <span>Page {page} of {totalPages}</span>
          {page < totalPages ? <Link href={`/summary?date=${date}&page=${page + 1}`}>Older orders</Link> : <span aria-disabled="true">Older orders</span>}
        </nav>}
      </section>
      <details className={`${styles.panel} ${styles.rangeExport}`}>
        <summary>Export a date range</summary>
        <form action="/summary/export" method="get" className={styles.rangeForm}>
          <label>From<input type="date" name="startDate" required defaultValue={date} max={today} /></label>
          <label>To<input type="date" name="endDate" required defaultValue={date} max={today} /></label>
          <label>Starting cash (optional)<input type="number" name="startingCash" min="0" step="0.01" inputMode="decimal" placeholder="PHP" /></label>
          <button className={styles.download}><Icon name="download" />Download range PDF</button>
        </form>
        <p className={styles.eyebrow}>Download sales and order details for up to one year.</p>
      </details>
    </>
  );
}

function PaymentTile({ label, amount, marker }: { label: string; amount: number; marker?: "cash" | "gcash" }) {
  const markerClass = marker === "cash" ? styles.cashDot : marker === "gcash" ? styles.gcashDot : "";
  return <div><dt className={marker ? styles.paymentMarkerLabel : undefined}>{marker && <span aria-hidden="true" className={`${styles.paymentDot} ${markerClass}`} />}{label}</dt><dd>{formatPeso(amount)}</dd></div>;
}

function StatTile({ label, value, featured = false, cancelled = false }: { label: string; value: string; featured?: boolean; cancelled?: boolean }) {
  return <div className={`${styles.stat} ${featured ? styles.featured : ""}`}>
    <p>{label}</p><strong className={cancelled ? styles.cancelledValue : undefined}>{value}</strong>
    {featured && <small>Includes orders still being prepared</small>}
  </div>;
}
function OrderCard({ order }: { order: OrderWithItems }) {
  return (
    <div className="rounded-xl bg-steam/50 p-4">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0"><p className="font-display text-xl">Order #{order.order_number}</p><p className="break-words text-sm capitalize text-muted">{order.order_type?.replace("_", " ") ?? "Legacy order"} · {paymentLabel(order.payment_method)}</p><p className="break-words text-sm text-muted">{formatManilaTime(order.created_at)} · {order.customer_name?.trim() || "No name"}</p></div>
        <StatusBadge status={order.status} />
      </div>
      <p className="mt-3 break-words text-sm">{summarizeItems(order.order_items)}</p>
      {order.order_items.some((item) => item.note) && <ul className="mt-2 space-y-1 text-xs text-muted">{order.order_items.filter((item) => item.note).map((item, index) => <li key={`${item.item_name}-${index}`}>{item.item_name}: {item.note}</li>)}</ul>}
      <p className="mt-3 text-right font-semibold tabular-nums">{formatPeso(order.total_centavos)}</p>
      {order.cash_received_centavos !== null && <p className="text-right text-xs text-muted">Received {formatPeso(order.cash_received_centavos)} · change {formatPeso(order.change_centavos ?? 0)}</p>}
      {order.cancellation_reason && <p className="mt-2 text-xs text-error">Cancellation reason: {order.cancellation_reason}</p>}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`${styles.badge} ${status === "cancelled" ? styles.cancelledBadge : status === "completed" ? styles.completedBadge : styles.preparingBadge}`}>{status === "new" ? "Preparing" : status.replaceAll("_", " ")}</span>;
}

function paymentLabel(method: string | null) {
  if (method === "e_wallet") return "Cashless · GCash";
  return method ? `${method[0].toUpperCase()}${method.slice(1)}` : "Payment not recorded";
}

function summarizeItems(items: OrderWithItems["order_items"]) {
  return items.map((item) => `${item.quantity}× ${item.item_name}`).join(", ");
}

function formatManilaTime(value: string) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function isRealDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function manilaToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: "year" | "month" | "day") => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function SummaryLoading() {
  return <RouteLoading screen="sales" title="Sales summary" />;
}
