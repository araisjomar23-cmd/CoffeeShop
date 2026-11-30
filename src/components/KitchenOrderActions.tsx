"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { duplicateCompletedOrder, transitionOrder } from "@/app/actions";
import Icon from "@/components/Icon";
import { useKitchenOrderStatus } from "@/components/KitchenOrderStatus";

export default function KitchenOrderActions({ orderId, status }: { orderId: string; status: string }) {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();
  const { status: currentStatus, setStatus } = useKitchenOrderStatus(status as "new" | "ready" | "completed");
  const isCompleted = currentStatus === "completed";
  const nextStatus = currentStatus === "new" ? "ready" : currentStatus === "ready" ? "completed" : null;
  const actionLabel = isCompleted ? "Reopen as new order" : currentStatus === "new" ? "Mark ready" : "Mark completed";

  async function advance() {
    setMessage(null);
    setError(null);

    if (isCompleted) {
      try {
        const result = await duplicateCompletedOrder(orderId, crypto.randomUUID());
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setMessage(`Created order #${result.orderNumber} in Preparing. This completed order stays here.`);
      } catch {
        setError("Connection interrupted. Refresh to check whether the new order was created.");
      }
      return;
    }

    if (!nextStatus) return;
    const previousStatus = currentStatus;
    setStatus(nextStatus);
    try {
      const result = await transitionOrder(orderId, nextStatus);
      if (!result.ok) {
        setStatus(previousStatus);
        setError(result.error);
      }
      // The server action revalidates /kitchen and returns the updated queue.
    } catch {
      setStatus(previousStatus);
      setError("Connection interrupted. Refresh to check the order status.");
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {(nextStatus || isCompleted) && <button type="button" onClick={() => startTransition(advance)} disabled={saving} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-pistachio px-4 text-sm font-semibold text-counter hover:brightness-95 disabled:opacity-60">{saving ? <Icon name="refresh" className="shrink-0" /> : !isCompleted && <Icon name="check" className="shrink-0" />}{saving ? "Saving..." : actionLabel}</button>}
      <Link href={`/kitchen/print/${orderId}`} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium text-muted hover:bg-steam hover:text-roast"><Icon name="printer" />Print ticket</Link>
      {error && <p role="alert" className="w-full text-sm text-error">{error}</p>}
      {message && <p role="status" className="w-full text-sm text-muted">{message}</p>}
    </div>
  );
}
