"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

type OrderStatus = "new" | "ready" | "completed";
type StatusContextValue = { status: OrderStatus; setStatus: (status: OrderStatus) => void };

const KitchenOrderStatusContext = createContext<StatusContextValue | null>(null);

export function useKitchenOrderStatus(fallback: OrderStatus): StatusContextValue {
  return useContext(KitchenOrderStatusContext) ?? { status: fallback, setStatus: () => {} };
}

export function KitchenOrderStatusBadge({ initialStatus }: { initialStatus: OrderStatus }) {
  const { status } = useKitchenOrderStatus(initialStatus);
  const label = status === "new" ? "Preparing" : status;
  const tone = status === "new" ? "bg-sticky text-roast" : status === "ready" ? "bg-pistachio/10 text-pistachio" : "bg-steam text-muted";
  return <span className={`inline-flex min-h-8 shrink-0 items-center rounded-full px-3 text-sm font-semibold capitalize ${tone}`}>{label}</span>;
}

export default function KitchenOrderStatus({
  initialStatus,
  queueView,
  children,
}: {
  initialStatus: OrderStatus;
  queueView: OrderStatus;
  children: ReactNode;
}) {
  const [status, setStatus] = useState(initialStatus);
  const hidden = status !== queueView;

  return (
    <KitchenOrderStatusContext.Provider value={{ status, setStatus }}>
      <li data-status={status} hidden={hidden} className="cafe-order-card min-w-0 rounded-2xl border bg-counter p-4 sm:p-5">
        {children}
      </li>
    </KitchenOrderStatusContext.Provider>
  );
}
