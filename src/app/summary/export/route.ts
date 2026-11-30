import { createClient } from "@/lib/supabase/server";
import { requireStaffRole } from "@/lib/auth";
import type { SalesReportSummary } from "@/lib/sales-report";
type PdfPage = { commands: string[] };
const PAGE_WIDTH = 842;
const PAGE_HEIGHT = 595;
const LEFT = 40;
const RIGHT = 802;

export async function GET(request: Request) {
  await requireStaffRole(["owner"]);
  const params = new URL(request.url).searchParams;
  const requestedDate = params.get("date");
  const requestedStart = params.get("startDate");
  const requestedEnd = params.get("endDate");
  const startingCashValue = params.get("startingCash");
  const startingCashCentavos = parseStartingCash(startingCashValue);
  if (startingCashValue?.trim() && startingCashCentavos === null) {
    return new Response("Enter starting cash as a valid peso amount.", { status: 400 });
  }
  let startDate: string;
  let endDate: string;

  if (requestedStart !== null || requestedEnd !== null) {
    if (!requestedStart || !requestedEnd || !isRealDate(requestedStart) || !isRealDate(requestedEnd) || requestedStart > requestedEnd || daysBetween(requestedStart, requestedEnd) > 365) {
      return new Response("Choose a valid date range no longer than one year.", { status: 400 });
    }
    startDate = requestedStart;
    endDate = requestedEnd;
  } else {
    const selectedDate = requestedDate && isRealDate(requestedDate) && requestedDate <= manilaToday() ? requestedDate : manilaToday();
    startDate = selectedDate;
    endDate = selectedDate;
  }

  const fileRange = startDate === endDate ? startDate : `${startDate}-to-${endDate}`;

  try {
    const supabase = await createClient();
    const comparison = getComparisonPeriod(startDate, endDate, manilaToday());
    const [currentResult, previousResult] = await Promise.all([
      supabase.rpc("get_sales_report_summary_v2", { p_from: startDate, p_to: endDate }),
      supabase.rpc("get_sales_report_summary_v2", { p_from: comparison.startDate, p_to: comparison.endDate }),
    ]);
    if (currentResult.error) throw currentResult.error;
    if (previousResult.error) throw previousResult.error;
    if (!currentResult.data || !previousResult.data) throw new Error("The sales summary was empty.");
    const report = currentResult.data as unknown as SalesReportSummary;
    const previousReport = previousResult.data as unknown as SalesReportSummary;
    const pdf = buildSalesReport(startDate, endDate, report, previousReport, comparison.label, startingCashCentavos);
    return new Response(pdf, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="coffee-shop-sales-${fileRange}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new Response("Could not export sales data. Please try again.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
}

function buildSalesReport(startDate: string, endDate: string, report: SalesReportSummary, previousReport: SalesReportSummary, comparisonLabel: string, startingCashCentavos: number | null) {
  const { salesOrderCount, cancelledCount, salesCentavos, averageCentavos, paymentTotals, collections, rankedItems, rankedAddons } = report;
  const openOrders = report.statusCounts.new + report.statusCounts.ready;
  let page: PdfPage = { commands: [] };
  const pages: PdfPage[] = [page];

  text(page, "MariTea's  |  SALES REPORT", LEFT, 42, 20, true);
  text(page, `Reporting period: ${dateRangeLabel(startDate, endDate)}`, LEFT, 65, 10);
  text(page, `Generated: ${dateTimeLabel(new Date().toISOString())}`, 610, 65, 9);
  rule(page, 77);

  sectionTitle(page, "SALES OVERVIEW", 101);
  const metrics = [
    ["ORDER SALES", pesos(salesCentavos)],
    ["ORDERS", String(salesOrderCount)],
    ["AVERAGE ORDER", averageCentavos === null ? "--" : pesos(averageCentavos)],
    ["CANCELLED ORDERS", String(cancelledCount)],
  ];
  const metricX = [LEFT, 235, 430, 625];
  metrics.forEach(([label, value], index) => {
    text(page, label, metricX[index], 124, 8, true, "muted");
    text(page, value, metricX[index], 148, 17, true, index === 0 ? "green" : "dark");
  });
  wrapText(page, "Order sales include non-cancelled orders, including orders still being prepared.", LEFT, 168, RIGHT - LEFT, 8, 10, "muted");
  const openOrderNote = openOrders > 0
    ? `${openOrders} ${openOrders === 1 ? "order is" : "orders are"} still open (preparing or ready); sales may change when they are completed or cancelled.`
    : "No orders are still open for this period; order sales are final.";
  wrapText(page, openOrderNote, LEFT, 180, RIGHT - LEFT, 8, 10, openOrders > 0 ? "muted" : "green");
  rule(page, 196);

  sectionTitle(page, "PAYMENTS", 219);
  const paymentRows = [
    `Cash: ${pesos(paymentTotals.cash)}`,
    `GCash: ${pesos(paymentTotals.e_wallet)}`,
    `Refunds: ${pesos(collections.returned)}`,
    ...(paymentTotals.card > 0 ? [`Card: ${pesos(paymentTotals.card)}`] : []),
    ...(paymentTotals.unrecorded > 0 ? [`Method not recorded: ${pesos(paymentTotals.unrecorded)}`] : []),
  ];
  const paymentColumns = [LEFT, 300, 560];
  paymentRows.forEach((value, index) => {
    text(page, value, paymentColumns[index % paymentColumns.length], 244 + Math.floor(index / paymentColumns.length) * 18, 9);
  });

  let nextSectionTop = 244 + Math.ceil(paymentRows.length / paymentColumns.length) * 18 + 12;
  const netCollections = collections.received - collections.returned;
  const collectionsDiffer = collections.returned > 0 || netCollections !== salesCentavos;
  if (collectionsDiffer) {
    sectionTitle(page, "RECORDED COLLECTIONS AND REFUNDS", nextSectionTop);
    const collectedRows = [
      `Money received: ${pesos(collections.received)}`,
      `Money returned: ${pesos(collections.returned)}`,
      `Net collections: ${pesos(netCollections)}`,
      `Net cash: ${pesos(collections.cash)}`,
      `Net GCash: ${pesos(collections.e_wallet)}`,
      ...(collections.card !== 0 ? [`Net card: ${pesos(collections.card)}`] : []),
    ];
    collectedRows.forEach((value, index) => {
      text(page, value, paymentColumns[index % paymentColumns.length], nextSectionTop + 22 + Math.floor(index / paymentColumns.length) * 17, 8.5);
    });
    nextSectionTop += 22 + Math.ceil(collectedRows.length / paymentColumns.length) * 17;
    nextSectionTop = wrapText(
      page,
      "Recorded collections can differ from order sales when a refund is made or a sale has not been collected. Older cancelled-order refunds may not have been recorded.",
      LEFT,
      nextSectionTop + 4,
      RIGHT - LEFT,
      7.5,
      9,
      "muted",
    ) + 6;
  }

  if (startingCashCentavos !== null) {
    sectionTitle(page, "CASH DRAWER CHECK", nextSectionTop);
    wrapText(
      page,
      `Starting cash ${pesos(startingCashCentavos)} + net cash ${pesos(collections.cash)} = expected cash in drawer ${pesos(startingCashCentavos + collections.cash)}`,
      LEFT,
      nextSectionTop + 22,
      RIGHT - LEFT,
      8.5,
      10,
    );
    nextSectionTop += 42;
  }

  rule(page, nextSectionTop);
  sectionTitle(page, "TOP ITEMS", nextSectionTop + 22);
  if (rankedAddons.length > 0) text(page, "ADD-ONS SOLD", LEFT + 390, nextSectionTop + 22, 11, true);
  if (!rankedItems.length) {
    text(page, "No items sold during this period.", LEFT, nextSectionTop + 44, 9, false, "muted");
  } else {
    rankedItems.forEach((item, index) => {
      const y = nextSectionTop + 40 + index * 14;
      text(page, `${index + 1}. ${item.name}`, LEFT, y, 9);
      text(page, `${item.quantity} sold`, LEFT + 330, y, 9, true, "green");
    });
  }
  rankedAddons.forEach((addon, index) => {
    const y = nextSectionTop + 40 + index * 14;
    text(page, addon.name, LEFT + 390, y, 9);
    text(page, `${addon.quantity} sold`, RIGHT - 70, y, 9, true, "green");
  });

  const insights = buildInsights(report, previousReport, comparisonLabel);
  if (insights.length > 0) {
    const listRows = Math.max(rankedItems.length, rankedAddons.length, rankedItems.length === 0 ? 1 : 0);
    const insightTop = nextSectionTop + 51 + listRows * 14;
    rule(page, insightTop - 8, "light");
    sectionTitle(page, "INSIGHTS", insightTop);
    insights.forEach((insight, index) => wrapText(page, insight, LEFT, insightTop + 20 + index * 9, RIGHT - LEFT, 7.5, 9, "dark"));
  }

  return serializePdf(pages);
}

function wrapText(page: PdfPage, value: string, x: number, top: number, width: number, size: number, lineHeight: number, color: "dark" | "green" | "muted" = "dark") {
  const maxChars = Math.max(1, Math.floor(width / (size * 0.52)));
  const words = value.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && line.length + 1 + word.length > maxChars) {
      lines.push(line);
      line = word;
    } else {
      line += `${line ? " " : ""}${word}`;
    }
  }
  if (line) lines.push(line);
  lines.forEach((entry, index) => text(page, entry, x, top + index * lineHeight, size, false, color));
  return top + lines.length * lineHeight;
}

function serializePdf(pages: PdfPage[]) {
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const pageRefs = pages.map((_, index) => `${5 + index * 2} 0 R`).join(" ");
  objects[2] = `<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  pages.forEach((page, index) => {
    const pageObject = 5 + index * 2;
    const contentObject = pageObject + 1;
    const stream = page.commands.join("\n");
    objects[pageObject] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObject} 0 R >>`;
    objects[contentObject] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });

  let output = "%PDF-1.4\n%CoffeeShopSalesReport\n";
  const offsets = [0];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = output.length;
    output += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = output.length;
  output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) output += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new TextEncoder().encode(output);
}

function text(page: PdfPage, value: string, x: number, top: number, size: number, bold = false, color: "dark" | "green" | "muted" = "dark") {
  const colors = { dark: "0.16 0.13 0.11", green: "0.24 0.36 0.27", muted: "0.42 0.39 0.36" };
  const y = PAGE_HEIGHT - top;
  page.commands.push(`BT ${colors[color]} rg /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${pdfString(value)}) Tj ET`);
}

function sectionTitle(page: PdfPage, value: string, top: number) {
  text(page, value, LEFT, top, 11, true);
}

function rule(page: PdfPage, top: number, shade: "normal" | "light" = "normal") {
  const gray = shade === "light" ? "0.9" : "0.78";
  const y = PAGE_HEIGHT - top;
  page.commands.push(`q ${gray} G 0.6 w ${LEFT} ${y} m ${RIGHT} ${y} l S Q`);
}

function pdfString(value: string) {
  const safe = value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "?");
  return safe.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function pesos(centavos: number) {
  return `PHP ${new Intl.NumberFormat("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(centavos / 100)}`;
}

function dateRangeLabel(startDate: string, endDate: string) {
  if (startDate === endDate) return dateLabel(startDate);
  return `${dateLabel(startDate)} to ${dateLabel(endDate)}`;
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", year: "numeric", month: "long", day: "numeric" }).format(new Date(`${value}T12:00:00+08:00`));
}

function dateTimeLabel(value: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "2-digit", hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function getComparisonPeriod(startDate: string, endDate: string, today: string) {
  if (startDate === endDate) {
    if (startDate === today) {
      const previousDate = shiftDate(startDate, -1);
      return { startDate: previousDate, endDate: previousDate, label: "vs. yesterday" };
    }
    const previousDate = shiftDate(startDate, -7);
    const weekday = new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", weekday: "long" }).format(new Date(`${startDate}T12:00:00+08:00`));
    return { startDate: previousDate, endDate: previousDate, label: `vs. last ${weekday}` };
  }

  const dayCount = daysBetween(startDate, endDate) + 1;
  const previousEnd = shiftDate(startDate, -1);
  const previousStart = shiftDate(previousEnd, -(dayCount - 1));
  return {
    startDate: previousStart,
    endDate: previousEnd,
    label: `vs. previous period (${dateRangeLabel(previousStart, previousEnd)})`,
  };
}

function buildInsights(report: SalesReportSummary, previousReport: SalesReportSummary, comparisonLabel: string) {
  const insights: string[] = [];
  const warningParts: string[] = [];
  const openOrders = report.statusCounts.new + report.statusCounts.ready;

  if (report.cancelledCount > 0) warningParts.push(`${report.cancelledCount} cancelled order${report.cancelledCount === 1 ? "" : "s"}`);
  if (report.unpaidCount > 0) warningParts.push(`${report.unpaidCount} order${report.unpaidCount === 1 ? "" : "s"} still unpaid`);
  if (openOrders > 0) warningParts.push(`${openOrders} still open`);
  if (report.collections.returned > 0) warningParts.push(`refunds ${pesos(report.collections.returned)}`);
  if (warningParts.length > 0) insights.push(`Warnings: ${warningParts.join("; ")}.`);

  const topSeller = report.rankedItems[0];
  if (topSeller && topSeller.quantity >= 2) {
    insights.push(`Top seller: ${topSeller.name}, ${topSeller.quantity} sold.`);
  }

  if (report.salesOrderCount >= 5 && previousReport.salesOrderCount >= 5) {
    const difference = report.salesCentavos - previousReport.salesCentavos;
    const period = comparisonLabel === "vs. yesterday"
      ? "yesterday"
      : comparisonLabel.startsWith("vs. last ")
        ? comparisonLabel.slice(4)
        : "the previous period";
    const comparison = difference === 0
      ? `Sales matched ${period} at ${pesos(report.salesCentavos)}.`
      : `Sales were ${pesos(Math.abs(difference))} ${difference > 0 ? "higher" : "lower"} than ${period}.`;
    insights.push(comparison);
  }

  if (report.salesOrderCount >= 3 && report.salesCentavos > 0) {
    const paymentLeaders = [
      { name: "Cash", amount: report.paymentTotals.cash },
      { name: "GCash", amount: report.paymentTotals.e_wallet },
      { name: "Card", amount: report.paymentTotals.card },
    ].filter((method) => method.amount > 0).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    const leader = paymentLeaders[0];
    if (leader) {
      const share = Math.round(leader.amount / report.salesCentavos * 100);
      insights.push(`Payment mix: ${leader.name} led with ${share}% of sales (${pesos(leader.amount)} of ${pesos(report.salesCentavos)}).`);
    }
  }

  if (report.salesOrderCount >= 5 && report.peakHour && report.peakHour.count >= 2) {
    insights.push(`Busiest hour: ${hourRange(report.peakHour.hour)} (${report.peakHour.count} orders).`);
  }

  return insights.slice(0, 4);
}

function hourRange(hour: number) {
  const nextHour = (hour + 1) % 24;
  const twelveHour = (value: number) => value % 12 || 12;
  const startPeriod = hour < 12 ? "AM" : "PM";
  const endPeriod = nextHour < 12 ? "AM" : "PM";
  return startPeriod === endPeriod
    ? `${twelveHour(hour)}–${twelveHour(nextHour)} ${startPeriod}`
    : `${twelveHour(hour)} ${startPeriod}–${twelveHour(nextHour)} ${endPeriod}`;
}

function parseStartingCash(value: string | null) {
  if (!value?.trim()) return null;
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents <= 2_147_483_647 ? cents : null;
}

function shiftDate(value: string, amount: number) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function isRealDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function daysBetween(startDate: string, endDate: string) {
  return (Date.parse(endDate + "T00:00:00Z") - Date.parse(startDate + "T00:00:00Z")) / 86400000;
}

function manilaToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: "year" | "month" | "day") => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
