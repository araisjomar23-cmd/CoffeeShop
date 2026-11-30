export type OfflineOrderItem = {
  menu_item_id: string;
  quantity: number;
  note: string;
  addon_ids: string[];
};

export type OfflineOrder = {
  requestId: string;
  queuedAt: number;
  items: OfflineOrderItem[];
  customerName: string;
  orderType: "dine_in" | "takeaway";
  paymentMethod: "cash" | "e_wallet";
};

export const OFFLINE_QUEUE_CHANGED = "coffee-pos-offline-queue-changed";
export const OFFLINE_ORDER_SYNCED = "coffee-pos-offline-order-synced";

const STORAGE_KEY = "coffee-pos-offline-orders-v1";

function isOfflineOrder(value: unknown): value is OfflineOrder {
  if (!value || typeof value !== "object") return false;
  const order = value as Partial<OfflineOrder>;
  return typeof order.requestId === "string" &&
    typeof order.queuedAt === "number" &&
    typeof order.customerName === "string" &&
    (order.orderType === "dine_in" || order.orderType === "takeaway") &&
    (order.paymentMethod === "cash" || order.paymentMethod === "e_wallet") &&
    Array.isArray(order.items) &&
    order.items.every((item) => item && typeof item.menu_item_id === "string" && Number.isInteger(item.quantity) && typeof item.note === "string" && Array.isArray(item.addon_ids));
}

function publishQueueChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OFFLINE_QUEUE_CHANGED));
}

export function getOfflineOrders(): OfflineOrder[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter(isOfflineOrder).sort((a, b) => a.queuedAt - b.queuedAt) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineOrder(order: OfflineOrder): boolean {
  try {
    const orders = getOfflineOrders();
    if (!orders.some((saved) => saved.requestId === order.requestId)) orders.push(order);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));
    publishQueueChange();
    return true;
  } catch {
    return false;
  }
}

export function removeOfflineOrder(requestId: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(getOfflineOrders().filter((order) => order.requestId !== requestId)));
    publishQueueChange();
  } catch {
    // Keep the request in storage when the browser cannot update it.
  }
}
