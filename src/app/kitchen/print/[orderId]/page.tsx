import { connection } from "next/server";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatPeso } from "@/lib/money";
import { SHOP_NAME } from "@/lib/shop";
import PrintTicketButton from "@/components/PrintTicketButton";
import RouteLoading from "@/components/RouteLoading";
import type { Tables } from "@/types/database";

type PrintableOrder = Pick<Tables<"orders">, "id" | "order_number" | "status" | "created_at" | "customer_name" | "order_type" | "total_centavos">
  & { order_items: Pick<Tables<"order_items">, "item_name" | "unit_price_centavos" | "quantity" | "note">[] };

export default function PrintOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  return <Suspense fallback={<RouteLoading screen="ticket" title="Order ticket" />}><AuthorizedPrintOrderPage params={params} /></Suspense>;
}

async function AuthorizedPrintOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  await connection();
  await requireStaffRole();
  const { orderId } = await params;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(orderId)) notFound();

  const supabase = await createClient();
  const { data, error } = await supabase.from("orders")
    .select("id, order_number, status, created_at, customer_name, order_type, total_centavos, order_items(item_name, unit_price_centavos, quantity, note)")
    .eq("id", orderId).maybeSingle();
  if (error || !data) notFound();
  const order = data as PrintableOrder;
  const receiptHeightMm = Math.min(300, Math.max(90, 78 + order.order_items.reduce((height, item) => {
    const nameLines = Math.max(1, Math.ceil(item.item_name.length / 28));
    const noteLines = item.note ? Math.max(1, Math.ceil(item.note.length / 36)) : 0;
    return height + 10 + (nameLines - 1) * 4 + noteLines * 5;
  }, 0)));

  return (
    <main className="min-h-screen bg-steam px-3 py-5 sm:px-4 sm:py-8 text-roast print:min-h-0 print:bg-white print:p-0">
      <div className="no-print mx-auto mb-5 flex max-w-xl items-center justify-between gap-3"><Link href="/kitchen" className="font-semibold underline underline-offset-4">Back to queue</Link><div className="text-right"><p className="mb-1 text-xs text-muted">Receipt paper: 80 × {receiptHeightMm} mm</p><PrintTicketButton /></div></div>
      <article className="mx-auto max-w-xl rounded-2xl border border-roast/15 bg-counter p-4 sm:p-8 print:max-w-none print:rounded-none print:border-0 print:bg-white print:p-0">
        <header className="border-b-2 border-dashed border-roast/30 pb-4 text-center print:border-b print:pb-2"><p className="text-sm font-bold uppercase tracking-[0.2em] print:text-[9pt]">{SHOP_NAME}</p><h1 className="mt-2 break-words font-display text-3xl sm:text-4xl print:mt-1 print:text-2xl">Order #{order.order_number}</h1><p className="mt-2 text-sm print:mt-1 print:text-[9pt]">{new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(new Date(order.created_at))}</p><p className="mt-1 text-sm capitalize print:text-[9pt]">{order.order_type?.replace("_", " ") ?? "Order"} · {order.status}</p>{order.customer_name?.trim() && <p className="mt-1 text-sm print:text-[9pt]">Customer: {order.customer_name.trim()}</p>}</header>
        <ul className="divide-y divide-dashed divide-roast/25">{order.order_items.map((item, index) => <li key={`${item.item_name}-${index}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-4 print:gap-2 print:py-2"><p className="break-words text-lg font-bold print:text-[10pt]"><span className="mr-3 print:mr-1">{item.quantity}×</span>{item.item_name}</p><span className="text-right font-semibold tabular-nums print:text-[10pt]">{formatPeso(item.unit_price_centavos * item.quantity)}</span>{item.note && <p className="col-span-2 mt-2 break-words pl-8 text-sm print:mt-1 print:pl-4 print:text-[8pt]">Note: {item.note}</p>}</li>)}</ul>
        <footer className="border-t-2 border-dashed border-roast/30 pt-4 text-right print:border-t print:pt-2"><p className="text-sm capitalize print:text-[9pt]">{order.status}</p><p className="mt-1 text-xl font-bold print:text-[11pt]">Total: {formatPeso(order.total_centavos)}</p></footer>
      </article>
      <style>{`@page { size: 80mm ${receiptHeightMm}mm; margin: 4mm; } @media print { html, body { margin: 0 !important; background: white !important; } }`}</style>
    </main>
  );
}
