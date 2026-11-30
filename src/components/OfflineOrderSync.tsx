"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { createOrder } from "@/app/actions";
import {
  getOfflineOrders,
  OFFLINE_ORDER_SYNCED,
  OFFLINE_QUEUE_CHANGED,
  removeOfflineOrder,
} from "@/lib/offline-order-queue";

export default function OfflineOrderSync() {
  const pathname = usePathname();
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const syncingRef = useRef(false);

  const refreshCount = useCallback(() => {
    setPendingCount(getOfflineOrders().length);
  }, []);

  const syncPendingOrders = useCallback(async () => {
    if (!navigator.onLine || syncingRef.current || pathname === "/login" || pathname === "/health") return;
    syncingRef.current = true;
    setSyncing(true);
    setSyncError(null);
    try {
      for (const order of getOfflineOrders()) {
        if (!navigator.onLine) break;
        try {
          const result = await createOrder(
            order.items,
            order.customerName,
            order.orderType,
            order.paymentMethod,
            order.requestId,
          );
          if (!result.ok) {
            setSyncError(result.error);
            break;
          }
          removeOfflineOrder(order.requestId);
          window.dispatchEvent(new CustomEvent(OFFLINE_ORDER_SYNCED, {
            detail: { requestId: order.requestId, orderNumber: result.orderNumber, totalCentavos: result.totalCentavos, orderType: order.orderType },
          }));
        } catch {
          setSyncError("Could not sync a queued order. It is still saved on this device; check the connection and retry.");
          break;
        }
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      refreshCount();
    }
  }, [pathname, refreshCount]);

  useEffect(() => {
    const syncOnReconnect = () => void syncPendingOrders();
    const updateQueue = () => {
      refreshCount();
      syncOnReconnect();
    };
    const syncWhenFocused = () => {
      if (document.visibilityState === "visible") syncOnReconnect();
    };
    window.addEventListener(OFFLINE_QUEUE_CHANGED, updateQueue);
    window.addEventListener("storage", updateQueue);
    window.addEventListener("online", syncOnReconnect);
    window.addEventListener("focus", syncOnReconnect);
    document.addEventListener("visibilitychange", syncWhenFocused);
    refreshCount();
    syncOnReconnect();
    return () => {
      window.removeEventListener(OFFLINE_QUEUE_CHANGED, updateQueue);
      window.removeEventListener("storage", updateQueue);
      window.removeEventListener("online", syncOnReconnect);
      window.removeEventListener("focus", syncOnReconnect);
      document.removeEventListener("visibilitychange", syncWhenFocused);
    };
  }, [refreshCount, syncPendingOrders, pathname]);

  if (pendingCount === 0) return null;
  return <div role={syncError ? "alert" : "status"} className="no-print border-b border-caramel/30 bg-sticky px-4 py-3 text-center text-sm text-roast">
    <span className="font-semibold">{syncing ? "Syncing" : "Pending sync"}: {pendingCount} {pendingCount === 1 ? "offline order" : "offline orders"}.</span>{" "}
    {syncError
      ? <><span>{syncError}</span>{" "}<button type="button" onClick={() => void syncPendingOrders()} disabled={syncing} className="font-semibold underline underline-offset-2 disabled:opacity-60">Retry sync</button></>
      : <span>{syncing ? "They will appear in Orders and Sales after the server confirms them." : pathname === "/login" ? "Log in to sync these orders." : "They will sync when the connection returns and appear in Orders and Sales after confirmation."}</span>}
  </div>;
}
