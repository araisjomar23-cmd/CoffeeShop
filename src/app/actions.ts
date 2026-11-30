"use server";

import { createClient } from "@/lib/supabase/server";
import { requireStaffRole } from "@/lib/auth";
import { revalidatePath } from "next/cache";

type OrderItemInput = {
  menu_item_id: string;
  quantity: number;
  note: string;
  addon_ids: string[];
};

type OrderType = "dine_in" | "takeaway";
type PaymentMethod = "cash" | "e_wallet";
type EditOrderItemInput = { order_item_id?: string; menu_item_id?: string; quantity: number; note: string; addon_ids?: string[] };

const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function createOrder(
  items: OrderItemInput[],
  customerName: string,
  orderType: OrderType,
  paymentMethod: PaymentMethod,
  requestId: string,
): Promise<
  | { ok: true; orderNumber: number; totalCentavos: number }
  | { ok: false; error: string; retryable?: boolean }
> {
  await requireStaffRole();

  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: "Add at least one item before saving." };
  }

  if (items.length > 50) {
    return { ok: false, error: "An order cannot contain more than 50 items." };
  }

  if (typeof customerName !== "string" || customerName.length > 100) {
    return { ok: false, error: "Customer name must be text." };
  }

  if (orderType !== "dine_in" && orderType !== "takeaway") {
    return { ok: false, error: "Choose dine-in or takeaway." };
  }
  if (paymentMethod !== "cash" && paymentMethod !== "e_wallet") {
    return { ok: false, error: "Choose cash or cashless (GCash)." };
  }
  if (typeof requestId !== "string" || !UUID_PATTERN.test(requestId)) {
    return { ok: false, error: "This order could not be safely retried. Refresh and try again." };
  }
  const rpcItems: OrderItemInput[] = [];
  for (const item of items) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.menu_item_id !== "string" ||
      !UUID_PATTERN.test(item.menu_item_id)
    ) {
      return { ok: false, error: "Each item must have a valid menu item ID." };
    }

    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
      return {
        ok: false,
        error: "Each item quantity must be an integer between 1 and 99.",
      };
    }

    if (typeof item.note !== "string" || item.note.length > 140) {
      return { ok: false, error: "Item notes must be 140 characters or fewer." };
    }
    if (!Array.isArray(item.addon_ids) || item.addon_ids.length > 3 || item.addon_ids.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id)) || new Set(item.addon_ids).size !== item.addon_ids.length) {
      return { ok: false, error: "Choose valid, non-duplicate add-ons." };
    }

    rpcItems.push({
      menu_item_id: item.menu_item_id,
      quantity: item.quantity,
      note: item.note.trim(),
      addon_ids: item.addon_ids,
    });
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("create_order_idempotent", {
      p_request_id: requestId,
      p_customer_name: customerName.trim(),
      p_items: rpcItems,
      p_order_type: orderType,
      p_payment_method: paymentMethod,
    });

    if (error) {
      const retryable = !error.code || /fetch|network|timeout|temporar|connection|gateway/i.test(error.message);
      return { ok: false, error: error.message, retryable };
    }

    const savedOrder = data?.[0];
    if (!savedOrder) {
      return { ok: false, error: "The order was not saved. Please try again." };
    }

    return {
      ok: true,
      orderNumber: savedOrder.order_number,
      totalCentavos: savedOrder.total_centavos,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Unable to save the order.",
      retryable: true,
    };
  }
}

export async function duplicateCompletedOrder(
  orderId: string,
  requestId: string,
): Promise<{ ok: true; orderNumber: number } | { ok: false; error: string }> {
  await requireStaffRole(["owner"]);
  if (!UUID_PATTERN.test(orderId)) return { ok: false, error: "Invalid order." };
  if (!UUID_PATTERN.test(requestId)) return { ok: false, error: "This duplicate could not be safely retried. Try again." };

  try {
    const supabase = await createClient();
    const [orderResult, menuResult] = await Promise.all([
      supabase.from("orders")
        .select("id, status, customer_name, order_type, payment_method, order_items(menu_item_id, item_name, quantity, note)")
        .eq("id", orderId)
        .maybeSingle(),
      supabase.from("menu_items")
        .select("id, name, category")
        .eq("is_active", true),
    ]);
    if (orderResult.error) return { ok: false, error: orderResult.error.message };
    if (menuResult.error) return { ok: false, error: menuResult.error.message };

    const order = orderResult.data;
    if (!order) return { ok: false, error: "Order was not found." };
    if (order.status !== "completed") return { ok: false, error: "Only completed orders can be reopened." };
    if (order.payment_method !== "cash" && order.payment_method !== "e_wallet") {
      return { ok: false, error: "This order has no supported payment method to copy. Create a new order from the menu instead." };
    }
    if (order.order_type && order.order_type !== "dine_in" && order.order_type !== "takeaway") {
      return { ok: false, error: "This order has an unsupported order type and cannot be copied." };
    }
    if (order.order_items.length === 0) return { ok: false, error: "This order has no items to copy." };

    const menuItems = menuResult.data ?? [];
    const duplicateItems: OrderItemInput[] = [];
    for (const line of order.order_items) {
      const menuItem = menuItems.find((item) => item.id === line.menu_item_id && item.category !== "Add-ons");
      if (!menuItem) {
        return { ok: false, error: `“${line.item_name}” is no longer available, so this order cannot be copied.` };
      }

      let addonIds: string[] = [];
      const addonPrefix = `${menuItem.name} + `;
      if (line.item_name !== menuItem.name && line.item_name.startsWith(addonPrefix)) {
        const addonNames = line.item_name.slice(addonPrefix.length).split(",").map((name) => name.trim()).filter(Boolean);
        const matchingAddons = addonNames.map((name) => menuItems.find((item) => item.category === "Add-ons" && item.name === name));
        if (addonNames.length === 0 || matchingAddons.some((addon) => !addon)) {
          return { ok: false, error: `An add-on from “${line.item_name}” is no longer available, so this order cannot be copied.` };
        }
        addonIds = matchingAddons.map((addon) => addon!.id);
      } else if (line.item_name !== menuItem.name) {
        return { ok: false, error: `“${line.item_name}” has changed on the menu, so this order cannot be copied safely.` };
      }

      duplicateItems.push({
        menu_item_id: menuItem.id,
        quantity: line.quantity,
        note: line.note ?? "",
        addon_ids: addonIds,
      });
    }

    const result = await createOrder(
      duplicateItems,
      order.customer_name ?? "",
      order.order_type === "dine_in" ? "dine_in" : "takeaway",
      order.payment_method,
      requestId,
    );
    if (!result.ok) return result;

    revalidatePath("/kitchen");
    revalidatePath("/summary");
    revalidatePath("/dashboard");
    return { ok: true, orderNumber: result.orderNumber };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Unable to copy this order." };
  }
}

export async function cancelPaidOrder(
  orderId: string,
  reason: string,
  revision: number,
  refundConfirmed: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireStaffRole(["owner"]);
  if (!UUID_PATTERN.test(orderId)) return { ok: false, error: "Invalid order." };
  if (typeof reason !== "string" || reason.trim().length < 3 || reason.trim().length > 250) {
    return { ok: false, error: "Enter a reason between 3 and 250 characters." };
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("cancel_order", {
      p_order_id: orderId,
      p_reason: reason.trim(),
      p_expected_revision: revision,
      p_refund_confirmed: refundConfirmed,
    });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/kitchen");
    revalidatePath("/summary");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Unable to cancel the order." };
  }
}

export async function editActiveOrder(
  orderId: string,
  customerName: string,
  orderType: OrderType,
  items: EditOrderItemInput[],
  revision: number,
  paymentConfirmed: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireStaffRole();
  if (!UUID_PATTERN.test(orderId)) return { ok: false, error: "Invalid order." };
  if (typeof customerName !== "string" || customerName.length > 100) {
    return { ok: false, error: "Customer name must be 100 characters or fewer." };
  }
  if (orderType !== "dine_in" && orderType !== "takeaway") {
    return { ok: false, error: "Choose dine-in or takeaway." };
  }
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
    return { ok: false, error: "The order edit contains too many lines." };
  }
  const seenIds = new Set<string>();
  const seenNewLines = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object") {
      return { ok: false, error: "Each edited item is invalid." };
    }
    const isExistingItem = typeof item.order_item_id === "string";
    const isNewItem = typeof item.menu_item_id === "string";
    if (isExistingItem === isNewItem) {
      return { ok: false, error: "Each item must be an existing order line or a new menu item." };
    }
    if (isExistingItem) {
      if (!UUID_PATTERN.test(item.order_item_id!) || seenIds.has(item.order_item_id!)) {
        return { ok: false, error: "Each edited item must have a unique, valid ID." };
      }
      seenIds.add(item.order_item_id!);
    } else {
      if (!UUID_PATTERN.test(item.menu_item_id!)) return { ok: false, error: "Choose a valid menu item." };
      const addonIds = item.addon_ids ?? [];
      if (!Array.isArray(addonIds) || addonIds.length > 3 || addonIds.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id)) || new Set(addonIds).size !== addonIds.length) {
        return { ok: false, error: "Choose valid, non-duplicate add-ons." };
      }
      const signature = `${item.menu_item_id}:${[...addonIds].sort().join(",")}`;
      if (seenNewLines.has(signature)) return { ok: false, error: "Combine identical new items into one line." };
      seenNewLines.add(signature);
    }
    if (!Number.isInteger(item.quantity) || item.quantity < (isExistingItem ? 0 : 1) || item.quantity > 99) {
      return { ok: false, error: "Item quantities must be between 0 and 99." };
    }
    if (typeof item.note !== "string" || item.note.length > 140) {
      return { ok: false, error: "Item notes must be 140 characters or fewer." };
    }
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("edit_active_order", {
      p_order_id: orderId,
      p_customer_name: customerName.trim(),
      p_order_type: orderType,
      p_items: items,
      p_expected_revision: revision,
      p_payment_confirmed: paymentConfirmed,
    });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/kitchen");
    revalidatePath("/summary");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Unable to edit the order." };
  }
}

export async function transitionOrder(
  orderId: string,
  nextStatus: "ready" | "completed",
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireStaffRole();
  if (!UUID_PATTERN.test(orderId)) return { ok: false, error: "Invalid order." };
  if (nextStatus !== "ready" && nextStatus !== "completed") {
    return { ok: false, error: "Unsupported order status." };
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("transition_order", {
      p_order_id: orderId,
      p_next_status: nextStatus,
    });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/kitchen");
    revalidatePath("/summary");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Unable to update the order." };
  }
}
