import { connection } from "next/server";
import { Suspense } from "react";
import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import RouteLoading from "@/components/RouteLoading";
import { requireStaffRole } from "@/lib/auth";
import { formatPeso } from "@/lib/money";
import type { SalesReportSummary } from "@/lib/sales-report";
import { createClient } from "@/lib/supabase/server";
import SalesTrendChart, { type SalesTrendPoint } from "./SalesTrendChart";
import styles from "./dashboard.module.css";

type DashboardPeriod = "today" | "this-week" | "last-week" | "this-month" | "custom";
type DashboardQuery = Record<string, string | string[] | undefined>;
type DashboardSearchParams = Promise<DashboardQuery>;
type DateRange = { startDate: string; endDate: string; period: DashboardPeriod };
type TrendPoint = SalesTrendPoint;

export default function DashboardPage({ searchParams }: { searchParams: DashboardSearchParams }) {
  return <Suspense fallback={<RouteLoading screen="dashboard" title="Dashboard" />}><AuthorizedDashboard searchParams={searchParams} /></Suspense>;
}

async function AuthorizedDashboard({ searchParams }: { searchParams: DashboardSearchParams }) {
  await connection();
  const role = await requireStaffRole(["owner"]);

  return (
    <main className="cafe-shell">
      <PageHeader current="dashboard" role={role} title="Dashboard" description="Sales, order trends, and best sellers across any period." />
      <Suspense fallback={<RouteLoading screen="dashboard" title="Dashboard" contentOnly />}>
        <DashboardContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function DashboardContent({ searchParams }: { searchParams: DashboardSearchParams }) {
  await connection();
  const params = await searchParams;
  const today = manilaToday();
  const range = getDateRange(params, today);
  const { startDate, endDate, period } = range;
  const periodLabel = getPeriodLabel(period);
  let report: SalesReportSummary;

  try {
    const supabase = await createClient();
    const requestStartedAt = performance.now();
    const { data, error } = await supabase.rpc("get_sales_report_summary_v3", { p_from: startDate, p_to: endDate });
    if (error) throw error;
    if (!data) throw new Error("The report summary was empty.");
    report = data as unknown as SalesReportSummary;
    console.info("dashboard_report_fetch", {
      durationMs: Math.round(performance.now() - requestStartedAt),
      vercelRegion: process.env.VERCEL_REGION ?? "local",
    });
  } catch {
    return <p role="alert" className={styles.error}>Could not load the dashboard. Refresh to try again.</p>;
  }

  const { salesOrderCount, cancelledCount, salesCentavos, averageCentavos, paymentTotals, rankedItems, collections, statusCounts, recentOrders } = report;
  const paymentTotal = paymentTotals.cash + paymentTotals.e_wallet + paymentTotals.card + paymentTotals.unrecorded;
  const dateLabel = formatDateRange(startDate, endDate);
  const trend = buildSalesTrend(report.dailySales, startDate, endDate, today);
  const dailySalesTitle = differenceInDays(startDate, endDate) > 35 ? "Weekly sales trend" : "Sales by day";

  return (
    <div className={styles.dashboard}>
      <div className={styles.toolbar}>
        <div><p className={styles.eyebrow}>{periodLabel} snapshot</p><h2 className={styles.date}>{dateLabel}</h2></div>
      </div>

      <section aria-label="Choose sales period" className={styles.rangePanel}>
        <div className={styles.rangeHeading}><h2>Sales period</h2><span>Choose a quick view or set your own dates.</span></div>
        <nav aria-label="Quick sales periods" className={styles.periods}>
          {([
            ["today", "Today"],
            ["this-week", "This week"],
            ["last-week", "Last week"],
            ["this-month", "This month"],
          ] as const).map(([value, label]) => <Link key={value} href={periodHref(value)} aria-current={period === value ? "page" : undefined} className={`${styles.periodLink} ${period === value ? styles.periodActive : ""}`}>{label}</Link>)}
        </nav>
        <form action="/dashboard" method="get" className={styles.rangeForm}>
          <input type="hidden" name="period" value="custom" />
          <label>From<input type="date" name="startDate" required max={manilaToday()} defaultValue={startDate} /></label>
          <label>To<input type="date" name="endDate" required max={manilaToday()} defaultValue={endDate} /></label>
          <button type="submit">Apply range</button>
        </form>
      </section>

      <section aria-label="Key numbers for selected sales period" className={styles.metrics}>
        <Metric label="Order sales" value={formatPeso(salesCentavos)} detail="Non-cancelled orders" featured />
        <Metric label="Orders" value={String(salesOrderCount)} detail={`${statusCounts.new + statusCounts.ready} still in progress`} />
        <Metric label="Average order" value={averageCentavos === null ? "--" : formatPeso(averageCentavos)} detail="Per non-cancelled order" />
        <Metric label="Cancelled" value={String(cancelledCount)} detail="Excluded from sales" alert={cancelledCount > 0} />
      </section>

      <section aria-labelledby="trend-heading" className={styles.panel}>
        <div className={styles.panelHeading}><div><h2 id="trend-heading">{dailySalesTitle}</h2><p>Order sales by date, excluding cancelled orders. Tap or hover a bar for sales and order count.</p></div></div>
        {trend.length ? <SalesTrendChart key={`${startDate}:${endDate}`} points={trend} fitDesktop={differenceInDays(startDate, endDate) <= 35} fitPhone={trend.length <= 7} /> : <p className={styles.empty}>No sales for this period yet.</p>}
      </section>

      <section aria-labelledby="flow-heading" className={styles.panel}>
        <div className={styles.panelHeading}><div><h2 id="flow-heading">Order status</h2><p>Current status of orders placed {periodLabel.toLowerCase()}.</p></div><Link href="/kitchen">Open kitchen <span aria-hidden="true">→</span></Link></div>
        <div className={styles.flowGrid}>
          <StatusTile label="New" count={statusCounts.new} tone="new" />
          <StatusTile label="Ready" count={statusCounts.ready} tone="ready" />
          <StatusTile label="Completed" count={statusCounts.completed} tone="completed" />
          <StatusTile label="Cancelled" count={statusCounts.cancelled} tone="cancelled" />
        </div>
      </section>

      <div className={styles.contentGrid}>
        <section aria-labelledby="payments-heading" className={styles.panel}>
          <div className={styles.panelHeading}><div><h2 id="payments-heading">Payments</h2><p>Order totals by recorded payment method for this period.</p></div></div>
          <div className={styles.paymentBar} aria-hidden="true">
            {paymentTotal > 0 && <>
              <span className={styles.cashBar} style={{ width: `${paymentTotals.cash / paymentTotal * 100}%` }} />
              <span className={styles.gcashBar} style={{ width: `${paymentTotals.e_wallet / paymentTotal * 100}%` }} />
              <span className={styles.otherBar} style={{ width: `${(paymentTotals.card + paymentTotals.unrecorded) / paymentTotal * 100}%` }} />
            </>}
          </div>
          <dl className={styles.paymentList}>
            <PaymentRow label="Cash" amount={paymentTotals.cash} marker="cash" />
            <PaymentRow label="GCash" amount={paymentTotals.e_wallet} marker="gcash" />
            {paymentTotals.card > 0 && <PaymentRow label="Card" amount={paymentTotals.card} />}
            {paymentTotals.unrecorded > 0 && <PaymentRow label="Method not recorded" amount={paymentTotals.unrecorded} />}
          </dl>
          <div className={styles.collectionBox}>
            <h3>Money recorded {period === "today" ? "today" : "during this period"}</h3>
            <p>Payments and refunds can include orders placed on a different day.</p>
            <dl className={styles.collectionTotals}>
              <PaymentRow label="Received" amount={collections.received} />
              <PaymentRow label="Returned" amount={collections.returned} />
            </dl>
          </div>
        </section>

        <section aria-labelledby="popular-heading" className={styles.panel}>
          <div className={styles.panelHeading}><div><h2 id="popular-heading">Top items</h2><p>Most ordered items {periodLabel.toLowerCase()}.</p></div></div>
          {rankedItems.length ? <ol className={styles.popularList}>{rankedItems.map((item, index) => <li key={item.name}><span className={styles.rank}>{String(index + 1).padStart(2, "0")}</span><span className={styles.itemName}>{item.name}</span><strong>{item.quantity}<small> sold</small></strong></li>)}</ol> : <p className={styles.empty}>No items sold in this period yet.</p>}
          <Link href={`/summary?date=${endDate}`} className={styles.textLink}>View sales for {formatShortDate(endDate)} <span aria-hidden="true">→</span></Link>
        </section>
      </div>

      <section aria-labelledby="recent-heading" className={styles.panel}>
        <div className={styles.panelHeading}><div><h2 id="recent-heading">Recent orders</h2><p>Latest tickets placed {periodLabel.toLowerCase()}.</p></div><Link href="/kitchen">All orders <span aria-hidden="true">→</span></Link></div>
        {recentOrders.length ? <div className={styles.recentScroller} tabIndex={0} aria-label="Recent orders; scroll to see more"><ul className={styles.recentList}>{recentOrders.map((order) => <li key={order.id}>
          <div className={styles.orderIdentity}><strong>#{order.order_number}</strong><span>{order.customer_name?.trim() || "No name"}</span></div>
          <span className={styles.orderTime}>{formatManilaTime(order.created_at)}</span>
          <StatusPill status={order.status} />
          <strong className={`${styles.orderAmount} ${order.status === "cancelled" ? styles.cancelledAmount : ""}`}>{formatPeso(order.status === "cancelled" ? 0 : order.total_centavos)}</strong>
        </li>)}</ul></div> : <p className={styles.empty}>No orders placed in this period yet.</p>}
      </section>

      <p className={styles.footnote}>Order sales are based on orders placed in the selected period and exclude cancellations. Money recorded reflects payment events logged during that period.</p>
    </div>
  );
}

function Metric({ label, value, detail, featured = false, alert = false }: { label: string; value: string; detail: string; featured?: boolean; alert?: boolean }) {
  return <article className={`${styles.metric} ${featured ? styles.featured : ""}`}><p>{label}</p><strong>{value}</strong><small className={alert ? styles.alert : ""}>{detail}</small></article>;
}

function StatusTile({ label, count, tone }: { label: string; count: number; tone: "new" | "ready" | "completed" | "cancelled" }) {
  return <div className={`${styles.statusTile} ${styles[tone]}`}><span>{label}</span><strong>{count}</strong></div>;
}

function PaymentRow({ label, amount, marker }: { label: string; amount: number; marker?: "cash" | "gcash" }) {
  const markerClass = marker === "cash" ? styles.paymentDotCash : marker === "gcash" ? styles.paymentDotGcash : "";
  return <div className={styles.paymentRow}><dt className={marker ? styles.paymentLabel : undefined}>{marker && <span aria-hidden="true" className={`${styles.paymentDot} ${markerClass}`} />}{label}</dt><dd>{formatPeso(amount)}</dd></div>;
}

function StatusPill({ status }: { status: string }) {
  const knownStatus = ["new", "ready", "completed", "cancelled"].includes(status) ? status as "new" | "ready" | "completed" | "cancelled" : "completed";
  return <span className={`${styles.statusPill} ${styles[knownStatus]}`}>{status}</span>;
}

function formatManilaTime(value: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function getDateRange(params: DashboardQuery, today: string): DateRange {
  const period = typeof params.period === "string" ? params.period : "";
  const requestedStart = typeof params.startDate === "string" ? params.startDate : "";
  const requestedEnd = typeof params.endDate === "string" ? params.endDate : "";
  if (period === "custom" || requestedStart || requestedEnd) {
    const startDate = requestedStart;
    const endDate = requestedEnd;
    if (isRealDate(startDate) && isRealDate(endDate) && startDate <= endDate && endDate <= today && differenceInDays(startDate, endDate) <= 365) {
      return { startDate, endDate, period: "custom" };
    }
    return { startDate: today, endDate: today, period: "today" };
  }

  switch (period) {
    case "this-week":
      return { startDate: weekStart(today), endDate: today, period: "this-week" };
    case "last-week": {
      const endDate = shiftDate(weekStart(today), -1);
      return { startDate: shiftDate(endDate, -6), endDate, period: "last-week" };
    }
    case "this-month":
      return { startDate: `${today.slice(0, 7)}-01`, endDate: today, period: "this-month" };
    default:
      return { startDate: today, endDate: today, period: "today" };
  }
}

function getPeriodLabel(period: DashboardPeriod) {
  if (period === "this-week") return "This week";
  if (period === "last-week") return "Last week";
  if (period === "this-month") return "This month";
  if (period === "custom") return "Custom range";
  return "Today";
}

function periodHref(period: Exclude<DashboardPeriod, "custom">) {
  return `/dashboard?period=${period}`;
}

function buildSalesTrend(dailySales: SalesReportSummary["dailySales"], startDate: string, endDate: string, today: string): TrendPoint[] {
  const days = differenceInDays(startDate, endDate);
  const daily = new Map<string, { total: number; orderCount: number }>();
  for (const point of dailySales) daily.set(point.date, { total: point.total, orderCount: point.orderCount ?? 0 });
  let points: Omit<TrendPoint, "isBest">[];

  if (days <= 35) {
    points = Array.from({ length: days }, (_, index) => {
      const key = shiftDate(startDate, index);
      const previousKey = index > 0 ? shiftDate(key, -1) : "";
      const monthChanged = index === 0 || key.slice(0, 7) !== previousKey.slice(0, 7);
      const label = monthChanged ? formatShortDate(key) : days <= 7 ? weekdayLabel(key) : String(Number(key.slice(-2)));
      const value = daily.get(key) ?? { total: 0, orderCount: 0 };
      const tooltip = `${formatShortDate(key)} · ${formatPeso(value.total)} · ${value.orderCount} ${value.orderCount === 1 ? "order" : "orders"}`;
      return { key, label, total: value.total, orderCount: value.orderCount, tooltip, isToday: key === today };
    });
  } else {
    const weeks = new Map<string, { total: number; orderCount: number }>();
    for (const point of dailySales) {
      const key = weekStart(point.date);
      const total = weeks.get(key) ?? { total: 0, orderCount: 0 };
      total.total += point.total;
      total.orderCount += point.orderCount ?? 0;
      weeks.set(key, total);
    }
    const firstWeek = weekStart(startDate);
    const lastWeek = weekStart(endDate);
    const weekCount = Math.floor((Date.parse(`${lastWeek}T00:00:00Z`) - Date.parse(`${firstWeek}T00:00:00Z`)) / 604800000) + 1;
    points = Array.from({ length: weekCount }, (_, index) => {
      const key = shiftDate(firstWeek, index * 7);
      const weekEnd = shiftDate(key, 6);
      const displayStart = key < startDate ? startDate : key;
      const displayEnd = weekEnd > endDate ? endDate : weekEnd;
      const value = weeks.get(key) ?? { total: 0, orderCount: 0 };
      const tooltip = `${formatWeekRange(displayStart, displayEnd)} · ${formatPeso(value.total)} · ${value.orderCount} ${value.orderCount === 1 ? "order" : "orders"}`;
      return { key, label: formatWeekRange(displayStart, displayEnd), total: value.total, orderCount: value.orderCount, tooltip, isToday: today >= displayStart && today <= displayEnd };
    });
  }

  const bestTotal = Math.max(0, ...points.map((point) => point.total));
  return points.map((point) => ({ ...point, isBest: bestTotal > 0 && point.total === bestTotal }));
}

function weekdayLabel(value: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", weekday: "short" }).format(new Date(`${value}T12:00:00+08:00`));
}

function formatShortDate(value: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric" }).format(new Date(`${value}T12:00:00+08:00`));
}

function formatWeekRange(startDate: string, endDate: string) {
  const startMonth = startDate.slice(0, 7);
  const endDay = String(Number(endDate.slice(-2)));
  return startMonth === endDate.slice(0, 7)
    ? `${formatShortDate(startDate)}–${endDay}`
    : `${formatShortDate(startDate)}–${formatShortDate(endDate)}`;
}

function formatDateRange(startDate: string, endDate: string) {
  if (startDate === endDate) {
    return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${startDate}T12:00:00+08:00`));
  }
  return `${formatShortDate(startDate)} - ${new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${endDate}T12:00:00+08:00`))}`;
}

function isRealDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function differenceInDays(startDate: string, endDate: string) {
  return (Date.parse(endDate + "T00:00:00Z") - Date.parse(startDate + "T00:00:00Z")) / 86400000 + 1;
}

function weekStart(value: string) {
  const dayOfWeek = new Date(`${value}T12:00:00Z`).getUTCDay();
  return shiftDate(value, -((dayOfWeek + 6) % 7));
}

function shiftDate(value: string, amount: number) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function manilaToday() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: "year" | "month" | "day") => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
