"use client";

import { useSyncExternalStore } from "react";

type NetworkInformation = EventTarget & {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
};

type ConnectionStatus = "offline" | "slow" | "online";

function connectionStatus(): ConnectionStatus {
  if (!navigator.onLine) return "offline";
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (
    connection?.effectiveType === "slow-2g" ||
    connection?.effectiveType === "2g" ||
    (connection?.downlink !== undefined && connection.downlink < 0.75) ||
    (connection?.rtt !== undefined && connection.rtt >= 700)
  ) return "slow";
  return "online";
}

function subscribe(update: () => void) {
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  connection?.addEventListener("change", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
    connection?.removeEventListener("change", update);
  };
}

export default function ConnectionNotice() {
  const status = useSyncExternalStore(subscribe, connectionStatus, () => "online");
  if (status === "online") return null;
  return <p role="alert" className="no-print border-b border-error/30 bg-sticky px-4 py-3 text-center text-sm font-semibold text-roast">
    {status === "offline"
      ? "You are offline. With New order open, orders can be saved on this device and sent to the kitchen after they sync."
      : "Your connection is slow. Your ticket is saved in this tab; order saves may take longer. Keep this page open and wait for confirmation."}
  </p>;
}
