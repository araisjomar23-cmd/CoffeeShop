"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { createOrder } from "@/app/actions";
import { formatPeso } from "@/lib/money";
import ProductPhoto from "@/components/ProductPhoto";
import { calculateTicketTotal, cartLineKey, isAddonAllowed, restoreTicketSnapshot } from "@/lib/order-ticket";
import { enqueueOfflineOrder, OFFLINE_ORDER_SYNCED } from "@/lib/offline-order-queue";
import type { Tables } from "@/types/database";

type MenuItem = Pick<Tables<"menu_items">, "id" | "name" | "category" | "price_centavos">;
type CartLine = { key: string; item: MenuItem; quantity: number; note: string; addons: MenuItem[] };
type Cart = Record<string, CartLine>;
type MenuDisplayCard =
  | { kind: "item"; item: MenuItem }
  | { kind: "sized-drink"; name: string; sizes: MenuItem[] };
type SaveFeedback =
  | {
      kind: "success";
      orderNumber: number;
      totalCentavos: number;
      orderType: "dine_in" | "takeaway";
    }
  | { kind: "queued"; requestId: string }
  | { kind: "error"; detail: string };

type TicketAction =
  | { type: "add"; item: MenuItem; addons: MenuItem[] }
  | { type: "increase"; id: string }
  | { type: "decrease"; id: string }
  | { type: "set_note"; id: string; note: string }
  | { type: "restore"; cart: Cart }
  | { type: "clear" };

const EMPTY_CART: Cart = {};

function ProductMark({ category, itemName = "" }: { category: string; itemName?: string }) {
  return <span className="cafe-product-mark">
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {category === "Combos" ? <>
        <path d="m17 7 2-5h3M14 7h8l-1.5 13H17M15 11h6" />
        <circle cx="18.5" cy="16" r=".7" fill="currentColor" stroke="none" />
        <circle cx="19.5" cy="18" r=".7" fill="currentColor" stroke="none" />
        <path d="M2 14a6 5 0 0 1 12 0H2Zm0 3h12M2 20h12l-1 2H3l-1-2ZM6 11h.01M10 11h.01" />
      </> : category === "Sides" && /nachos/i.test(itemName) ? <>
        <path d="m4 16 5-12 7 11-12 1Zm7 1 6-9 5 12-11-3Z" />
        <path d="m8 11 1 1m3 1h.01m5 2h.01M3 21h18" />
      </> : category === "Sides" && /fries/i.test(itemName) ? <>
        <path d="M5 11 7 22h10l2-11H5ZM7 11 5 3l3-1 2 9m0 0V1h3v10m1 0 2-8 3 1-2 7M9 15v3m6-3v3" />
      </> : category === "Milk Tea" ? <>
        <path d="m13 8 2-6h3M5 8h14M6 8l2 13h8l2-13M7 12h10" />
        <circle cx="10" cy="16" r=".75" fill="currentColor" stroke="none" />
        <circle cx="14" cy="17" r=".75" fill="currentColor" stroke="none" />
        <circle cx="11.5" cy="19" r=".75" fill="currentColor" stroke="none" />
      </> : category === "Coffee" ? <><path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8Zm13 1h1a3 3 0 1 1 0 6h-1M3 22h16M8 2v2m4-2v2" /></> : <><path d="M4 10a8 7 0 0 1 16 0H4Zm0 4h16M4 18h16l-1 3H5l-1-3ZM9 6h.01M14 5h.01" /></>}
    </svg>
    {category}
  </span>;
}

function productQuantity(cart: Cart, itemId: string) {
  return Object.values(cart).reduce((total, line) => total + (line.item.id === itemId ? line.quantity : 0), 0);
}

function updateQuantity(cart: Cart, key: string, amount: number): Cart {
  const line = cart[key];
  if (!line) return cart;
  if (amount > 0 && line.quantity >= 99) return cart;

  const quantity = line.quantity + amount;
  if (quantity <= 0) {
    const nextCart = { ...cart };
    delete nextCart[key];
    return nextCart;
  }

  return { ...cart, [key]: { ...line, quantity } };
}

function ticketReducer(cart: Cart, action: TicketAction): Cart {
  switch (action.type) {
    case "add": {
      const key = cartLineKey(action.item.id, action.addons.map((addon) => addon.id));
      const existingLine = cart[key];
      if (existingLine?.quantity >= 99) return cart;
      return {
        ...cart,
        [key]: {
          key,
          item: action.item,
          quantity: existingLine ? existingLine.quantity + 1 : 1,
          note: existingLine?.note ?? "",
          addons: action.addons,
        },
      };
    }
    case "increase":
      return updateQuantity(cart, action.id, 1);
    case "decrease":
      return updateQuantity(cart, action.id, -1);
    case "set_note":
      return cart[action.id]
        ? { ...cart, [action.id]: { ...cart[action.id], note: action.note } }
        : cart;
    case "restore":
      return action.cart;
    case "clear":
      return EMPTY_CART;
  }
}

export default function OrderScreen({ items, addons }: { items: MenuItem[]; addons: MenuItem[] }) {
  const [cart, dispatch] = useReducer(ticketReducer, EMPTY_CART);
  const [selectedCategory, setSelectedCategory] = useState(
    () => items.some((item) => item.category === "Coffee") ? "Coffee" : items.some((item) => item.category === "Milk Tea") ? "Milk Tea" : items[0]?.category ?? "",
  );
  const [customerName, setCustomerName] = useState("");
  const [orderType, setOrderType] = useState<"dine_in" | "takeaway">("takeaway");
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "e_wallet">("cash");
  const [cartRestored, setCartRestored] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [slowSave, setSlowSave] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<SaveFeedback | null>(null);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [selectedAddonIds, setSelectedAddonIds] = useState<string[]>([]);
  const didRestore = useRef(false);
  const requestIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isSaving) return;
    const timer = window.setTimeout(() => setSlowSave(true), 6000);
    return () => window.clearTimeout(timer);
  }, [isSaving]);

  useEffect(() => {
    const onOfflineOrderSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId: string; orderNumber: number; totalCentavos: number; orderType: "dine_in" | "takeaway" }>).detail;
      if (!detail) return;
      setSaveFeedback((current) => current?.kind === "queued" && current.requestId === detail.requestId
        ? { kind: "success", orderNumber: detail.orderNumber, totalCentavos: detail.totalCentavos, orderType: detail.orderType }
        : current);
    };
    window.addEventListener(OFFLINE_ORDER_SYNCED, onOfflineOrderSynced);
    return () => window.removeEventListener(OFFLINE_ORDER_SYNCED, onOfflineOrderSynced);
  }, []);

  useEffect(() => {
    if (didRestore.current) return;
    didRestore.current = true;
    try {
      const saved = sessionStorage.getItem("coffee-pos-order-ticket-v1");
      if (saved) {
        const restored = restoreTicketSnapshot(JSON.parse(saved), items, addons);
        dispatch({ type: "restore", cart: restored.cart });
        // Restoring from sessionStorage is an intentional external-to-React state sync.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setCustomerName(restored.customerName);
        setOrderType(restored.orderType);
        setPaymentMethod(restored.paymentMethod);
        requestIdRef.current = restored.requestId;
      }
    } catch {
      // Storage can be unavailable in private browsing; the in-memory ticket still works.
    }
    setCartRestored(true);
  }, [items, addons]);

  useEffect(() => {
    if (!cartRestored) return;
    try {
      sessionStorage.setItem("coffee-pos-order-ticket-v1", JSON.stringify({
        lines: Object.values(cart).map((line) => ({ id: line.item.id, addonIds: line.addons.map((addon) => addon.id), quantity: line.quantity, note: line.note })),
        customerName,
        orderType,
        paymentMethod,
        requestId: requestIdRef.current,
      }));
    } catch {
      // Storage can be unavailable in private browsing; the in-memory ticket still works.
    }
  }, [cart, customerName, orderType, paymentMethod, cartRestored]);
  const lines = Object.values(cart);
  const orderTotalCentavos = calculateTicketTotal(lines);
  const itemCount = lines.reduce((count, line) => count + line.quantity, 0);
  const canSubmit = lines.length > 0 && !isSaving && cartRestored;

  function scrollToOrder() {
    document.getElementById("order-ticket")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function updateTicket(action: TicketAction) {
    requestIdRef.current = null;
    setSaveFeedback(null);
    dispatch(action);
  }

  function updateCustomerName(name: string) {
    requestIdRef.current = null;
    setSaveFeedback(null);
    setCustomerName(name);
  }

  function updateOrderType(value: "dine_in" | "takeaway") {
    requestIdRef.current = null;
    setSaveFeedback(null);
    setOrderType(value);
  }

  function updatePaymentMethod(value: "cash" | "e_wallet") {
    requestIdRef.current = null;
    setSaveFeedback(null);
    setPaymentMethod(value);
  }

  function queueCurrentOrder(requestId: string) {
    const queued = enqueueOfflineOrder({
      requestId,
      queuedAt: Date.now(),
      items: lines.map((line) => ({
        menu_item_id: line.item.id,
        quantity: line.quantity,
        note: line.note,
        addon_ids: line.addons.map((addon) => addon.id),
      })),
      customerName,
      orderType,
      paymentMethod,
    });
    if (!queued) {
      setSaveFeedback({ kind: "error", detail: "This browser could not store the order offline. Keep this page open and reconnect before trying again." });
      return false;
    }
    dispatch({ type: "clear" });
    requestIdRef.current = null;
    setCustomerName("");
    setPaymentMethod("cash");
    setSaveFeedback({ kind: "queued", requestId });
    return true;
  }

  function beginAddItem(item: MenuItem) {
    const choices = addons.filter((addon) => isAddonAllowed(item.category, addon.name));
    if (choices.length === 0) {
      updateTicket({ type: "add", item, addons: [] });
      return;
    }
    setCustomizingItem(item);
    setSelectedAddonIds([]);
  }

  function addCustomizedItem() {
    if (!customizingItem) return;
    const selectedAddons = addons.filter((addon) => selectedAddonIds.includes(addon.id));
    updateTicket({ type: "add", item: customizingItem, addons: selectedAddons });
    setCustomizingItem(null);
    setSelectedAddonIds([]);
  }

  async function handleSaveOrder() {
    if (!canSubmit) return;
    const requestId = requestIdRef.current ?? crypto.randomUUID();
    requestIdRef.current = requestId;
    try {
      sessionStorage.setItem("coffee-pos-order-ticket-v1", JSON.stringify({
        lines: lines.map((line) => ({ id: line.item.id, addonIds: line.addons.map((addon) => addon.id), quantity: line.quantity, note: line.note })),
        customerName,
        orderType,
        paymentMethod,
        requestId,
      }));
    } catch {
      // The server still deduplicates during this page session if storage is unavailable.
    }
    setIsSaving(true);
    setSlowSave(false);
    setSaveFeedback(null);

    try {
      if (!navigator.onLine) {
        queueCurrentOrder(requestId);
        return;
      }
      const result = await createOrder(
        lines.map((line) => ({
          menu_item_id: line.item.id,
          quantity: line.quantity,
          note: line.note,
          addon_ids: line.addons.map((addon) => addon.id),
        })),
        customerName,
        orderType,
        paymentMethod,
        requestId,
      );

      if (!result.ok) {
        if (result.retryable) {
          queueCurrentOrder(requestId);
          return;
        }
        setSaveFeedback({ kind: "error", detail: result.error });
        return;
      }

      dispatch({ type: "clear" });
      requestIdRef.current = null;
      setCustomerName("");
      setPaymentMethod("cash");
      setSaveFeedback({
        kind: "success",
        orderNumber: result.orderNumber,
        totalCentavos: result.totalCentavos,
        orderType,
      });
    } catch (error) {
      const queued = queueCurrentOrder(requestId);
      if (!queued) setSaveFeedback({ kind: "error", detail: error instanceof Error ? error.message : "Unable to save or queue the order." });
    } finally {
      setIsSaving(false);
    }
  }

  const itemsByCategory = new Map<string, MenuItem[]>();
  for (const item of items) {
    const categoryItems = itemsByCategory.get(item.category) ?? [];
    categoryItems.push(item);
    itemsByCategory.set(item.category, categoryItems);
  }
  const categoryPriority = ["Coffee", "Milk Tea", "Burgers", "Sides", "Combos", "Add-ons"];
  const categories = Array.from(itemsByCategory.keys()).sort((a, b) => {
    const aPriority = categoryPriority.indexOf(a);
    const bPriority = categoryPriority.indexOf(b);
    return (aPriority < 0 ? categoryPriority.length : aPriority) - (bPriority < 0 ? categoryPriority.length : bPriority) || a.localeCompare(b);
  });
  const visibleItems = [...(itemsByCategory.get(selectedCategory) ?? [])].sort((a, b) =>
    a.price_centavos - b.price_centavos || a.name.localeCompare(b.name),
  );
  const displayCards = groupSizedDrinks(visibleItems);

  return (
    <>
      <div className="flex min-w-0 flex-col gap-5 pb-[calc(8rem+env(safe-area-inset-bottom))] lg:gap-6 lg:pb-0">
        <div className="min-w-0">
          <div className="mb-5 flex items-end justify-between gap-4">
            <h2 className="text-lg font-semibold text-roast">Menu</h2>
            <p className="text-right text-sm text-muted">Choose a category</p>
          </div>
          {selectedCategory === "Add-ons" && <p className="mb-4 rounded-xl bg-counter px-4 py-3 text-sm text-muted">Add an extra, then use its item note to say which burger or milk tea it goes with.</p>}
          {selectedCategory === "Combos" && <p className="mb-4 rounded-xl bg-counter px-4 py-3 text-sm text-muted">Add a note with the burger and milk tea choices for each combo.</p>}

          <div
            role="group"
            aria-label="Menu categories"
            className="sticky top-0 z-10 -mx-3 mb-4 flex gap-2 overflow-x-auto bg-steam/95 px-3 py-2 pb-2 backdrop-blur sm:mx-0 sm:px-0 sm:py-2 lg:static lg:bg-transparent lg:py-0 lg:backdrop-blur-0"
          >
              {categories.map((category) => {
              const isSelected = category === selectedCategory;

              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedCategory(category)}
                  className={`min-h-12 shrink-0 rounded-xl border px-4 text-sm sm:px-5 sm:text-base font-semibold transition-colors duration-100 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio ${
                    isSelected
                      ? "border-pistachio bg-pistachio text-counter"
                      : "border-roast/20 bg-counter text-roast hover:border-pistachio"
                  }`}
                >
                  {category}
                </button>
              );
            })}
          </div>

          <section aria-labelledby="selected-category-heading">
            <h3
              id="selected-category-heading"
              className="mb-4 font-sans font-semibold text-2xl text-roast sm:text-3xl"
            >
              {selectedCategory}
            </h3>
            {displayCards.length === 0 ? <p className="rounded-2xl border border-dashed border-roast/20 bg-counter p-8 text-center text-muted">No items in this category yet.</p> : <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 2xl:grid-cols-6">
              {displayCards.map((card) => {
                if (card.kind === "sized-drink") {
                  return <article key={`sized-drink-${card.name}`} className="cafe-product min-w-0 rounded-2xl border p-2 text-roast sm:p-3">
                    <ProductMark category={selectedCategory} itemName={card.name} />
                    <ProductPhoto name={card.name} />
                    <h4 className="mb-3 min-h-7 text-sm font-semibold leading-snug sm:text-base">{card.name}</h4>
                    <div className="grid grid-cols-2 gap-2">{card.sizes.map((item) => {
                      const quantity = productQuantity(cart, item.id);
                      const size = item.name.match(/\((\d+) oz\)$/)?.[1] ?? "";
                      return <button key={item.id} type="button" aria-label={`Add ${card.name}, ${size} ounces, to order`} disabled={isSaving || !cartRestored || quantity >= 99} onClick={() => beginAddItem(item)} className={`relative flex min-h-12 touch-manipulation flex-col items-center justify-center rounded-xl border px-2 py-1 text-xs font-semibold hover:border-pistachio focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio disabled:opacity-50 sm:text-sm ${quantity > 0 ? "border-pistachio bg-pistachio/10" : "border-roast/20"}`}>
                        <span>{size} oz</span><span className="mt-0.5 tabular-nums">{formatPeso(item.price_centavos)}</span>
                        {quantity > 0 && <span className="absolute -right-2 -top-2 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-pistachio px-1 text-xs text-counter">{quantity}</span>}
                      </button>;
                    })}</div>
                  </article>;
                }
                const { item } = card;
                const quantity = productQuantity(cart, item.id);
                const quantityLimitReached = quantity >= 99;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={
                      quantityLimitReached
                        ? `Maximum quantity reached for ${item.name}`
                        : `Add ${item.name} to order`
                    }
                    disabled={isSaving || !cartRestored || quantityLimitReached}
                    onClick={() => beginAddItem(item)}
                    className={`cafe-product relative flex min-h-0 touch-manipulation flex-col justify-between rounded-2xl border bg-counter p-2 text-left text-roast transition-transform duration-100 active:scale-[0.98] hover:border-pistachio/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 sm:p-3 ${quantity > 0 ? "border-pistachio ring-1 ring-pistachio/40" : "border-roast/15"}`}
                  >
                    {quantity > 0 && (
                      <span className="absolute right-3 top-3 inline-flex min-h-7 min-w-7 items-center justify-center rounded-full bg-pistachio px-2 text-sm font-bold text-counter tabular-nums">
                        {quantity}
                      </span>
                    )}
                    <ProductMark category={selectedCategory} itemName={item.name} />
                    <ProductPhoto name={item.name} />
                    <span className="pr-7 text-sm font-semibold leading-snug sm:text-base">
                      {item.name}
                    </span>
                    <span className="mt-2 text-base font-semibold text-roast tabular-nums sm:text-lg">
                      {formatPeso(item.price_centavos)}
                    </span>
                  </button>
                );
              })}
            </div>}
          </section>
        </div>

        <aside
          id="order-ticket"
          aria-labelledby="ticket-heading"
          className="cafe-ticket relative mx-auto w-full min-w-0 max-w-2xl scroll-mt-24 overflow-hidden rounded-2xl border border-roast/10 p-4 text-roast sm:p-5 lg:p-6"
        >
          {saveFeedback?.kind === "success" && (
            <div aria-live="polite" className="mb-4 rounded-xl border border-pistachio/25 bg-counter/70 p-4 text-center text-pistachio motion-safe:animate-[feedback-fade_180ms_ease-out] motion-reduce:animate-none">
              <span className="block text-sm font-semibold">Order placed · {saveFeedback.orderType === "dine_in" ? "Dine in" : "Take out"}</span>
              <span className="font-sans font-semibold text-3xl">Order #{saveFeedback.orderNumber}</span>
              <span className="mt-1 block text-sm">{formatPeso(saveFeedback.totalCentavos)} total</span>
            </div>
          )}
          {saveFeedback?.kind === "queued" && <div role="status" aria-live="polite" className="mb-4 rounded-xl border border-caramel/30 bg-sticky p-4 text-center text-roast"><span className="block font-semibold">Order saved on this device · waiting to sync</span><span className="mt-1 block text-sm">It will reach the kitchen and appear in Orders after the server confirms it.</span></div>}
          <TicketPanel
            lines={lines}
            totalCentavos={orderTotalCentavos}
            dispatch={updateTicket}
            customerName={customerName}
            setCustomerName={updateCustomerName}
            isSaving={isSaving}
            saveFeedback={saveFeedback?.kind === "error" ? saveFeedback : null}
            orderType={orderType}
            setOrderType={updateOrderType}
            paymentMethod={paymentMethod}
            setPaymentMethod={updatePaymentMethod}
            canSubmit={canSubmit}
            onSave={() => void handleSaveOrder()}
          />
          {isSaving && slowSave && <p role="status" aria-live="polite" className="mt-3 rounded-xl bg-pistachio/10 px-4 py-3 text-center text-sm font-medium text-roast">The connection is taking longer. Keep this page open and wait for the order confirmation before trying again.</p>}
        </aside>
      </div>

      {customizingItem && <div className="fixed inset-0 z-50 flex items-end justify-center bg-roast/50 p-0 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setCustomizingItem(null); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="customize-item-heading" className="max-h-[calc(100dvh-1rem)] w-full min-w-0 overflow-y-auto overscroll-contain rounded-t-3xl bg-counter p-5 text-roast shadow-2xl sm:max-w-md sm:rounded-2xl">
          <div className="flex items-start justify-between gap-4">
            <div><h2 id="customize-item-heading" className="font-display text-2xl">{customizingItem.name}</h2><p className="mt-1 text-sm text-muted">Add extras (optional)</p></div>
            <button type="button" onClick={() => setCustomizingItem(null)} className="min-h-11 min-w-11 rounded-full border border-roast/20 text-xl" aria-label="Close item options">×</button>
          </div>
          <div className="mt-4 space-y-2">{addons.filter((addon) => isAddonAllowed(customizingItem.category, addon.name)).map((addon) => {
            const checked = selectedAddonIds.includes(addon.id);
            return <label key={addon.id} className="flex min-h-14 cursor-pointer items-center justify-between gap-4 rounded-xl border border-roast/15 px-4 py-3 hover:border-pistachio">
              <span className="font-semibold">{addon.name}</span><span className="ml-auto text-sm tabular-nums">+{formatPeso(addon.price_centavos)}</span>
              <input type="checkbox" checked={checked} onChange={() => setSelectedAddonIds((current) => checked ? current.filter((id) => id !== addon.id) : [...current, addon.id])} className="h-5 w-5 accent-roast" />
            </label>;
          })}</div>
          <p className="mt-5 flex items-center justify-between border-t border-roast/10 pt-4 font-semibold"><span>Item total</span><span className="tabular-nums">{formatPeso(customizingItem.price_centavos + addons.filter((addon) => selectedAddonIds.includes(addon.id)).reduce((sum, addon) => sum + addon.price_centavos, 0))}</span></p>
          <button type="button" onClick={addCustomizedItem} className="mt-4 min-h-14 w-full rounded-xl bg-pistachio px-4 font-bold text-counter">Add to order</button>
        </section>
      </div>}

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-roast/15 bg-sticky p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-1">
          <button
            type="button"
            aria-controls="order-ticket"
            aria-label={`View order ticket, ${itemCount} ${itemCount === 1 ? "item" : "items"}`}
            onClick={scrollToOrder}
            className="min-h-14 min-w-0 flex-1 rounded-xl px-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio"
          >
            <p className="text-xs font-medium text-muted">
              Ticket · {itemCount} {itemCount === 1 ? "item" : "items"}
            </p>
            <p className="text-lg font-bold text-roast tabular-nums">
              {formatPeso(orderTotalCentavos)}
            </p>
          </button>
          <button
            type="button"
            onClick={scrollToOrder}
            disabled={!canSubmit}
            className="inline-flex min-h-14 shrink-0 items-center justify-center rounded-xl bg-pistachio px-5 font-semibold text-counter focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio disabled:cursor-not-allowed disabled:bg-[#6B6259] disabled:text-white"
          >
            {isSaving ? "Saving…" : "Review order"}
          </button>
        </div>
      </div>
    </>
  );
}

function groupSizedDrinks(items: MenuItem[]): MenuDisplayCard[] {
  const cards: MenuDisplayCard[] = [];
  const sizedDrinkCards = new Map<string, Extract<MenuDisplayCard, { kind: "sized-drink" }>>();

  for (const item of items) {
    const match = item.category === "Milk Tea" || item.category === "Coffee" ? item.name.match(/^(.*) \((?:12|16) oz\)$/) : null;
    if (!match) {
      cards.push({ kind: "item", item });
      continue;
    }

    const flavor = match[1];
    let card = sizedDrinkCards.get(flavor);
    if (!card) {
      card = { kind: "sized-drink", name: flavor, sizes: [] };
      sizedDrinkCards.set(flavor, card);
      cards.push(card);
    }
    card.sizes.push(item);
  }

  return cards;
}

function TicketPanel({
  lines,
  totalCentavos,
  dispatch,
  customerName,
  setCustomerName,
  isSaving,
  saveFeedback,
  orderType,
  setOrderType,
  paymentMethod,
  setPaymentMethod,
  canSubmit,
  onSave,
}: {
  lines: CartLine[];
  totalCentavos: number;
  dispatch: (action: TicketAction) => void;
  customerName: string;
  setCustomerName: (name: string) => void;
  isSaving: boolean;
  saveFeedback: Extract<SaveFeedback, { kind: "error" }> | null;
  orderType: "dine_in" | "takeaway";
  setOrderType: (value: "dine_in" | "takeaway") => void;
  paymentMethod: "cash" | "e_wallet";
  setPaymentMethod: (value: "cash" | "e_wallet") => void;
  canSubmit: boolean;
  onSave: () => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <h2 id="ticket-heading" className="font-display text-2xl tracking-tight">
          Your order
        </h2>
        <button
          type="button"
          onClick={() => dispatch({ type: "clear" })}
          disabled={lines.length === 0 || isSaving}
          className="min-h-12 rounded-xl px-3 text-sm font-semibold text-roast/75 underline decoration-roast/30 underline-offset-4 hover:text-roast disabled:cursor-not-allowed disabled:opacity-60"
        >
          Clear order
        </button>
      </div>

      {lines.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed border-roast/25 bg-counter/45 p-5 text-center text-sm text-roast">
          Tap an item to start an order.
        </p>
      ) : (
        <ul className="mt-5">
          {lines.map((line) => {
            const unitTotalCentavos = line.item.price_centavos + line.addons.reduce((sum, addon) => sum + addon.price_centavos, 0);
            const lineTotalCentavos = unitTotalCentavos * line.quantity;

            return (
              <li
                key={line.key}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-dashed border-roast/30 py-4 first:pt-0 motion-safe:animate-[ticket-pop_120ms_ease-out] motion-reduce:animate-none"
              >
                <div className="col-span-2 min-w-0">
                  <ProductPhoto name={line.item.name} thumbnail />
                  <p className="break-words font-semibold">{line.item.name}</p>
                  {line.addons.length > 0 && <p className="mt-1 text-xs text-muted">+ {line.addons.map((addon) => addon.name).join(", ")}</p>}
                  <p className="mt-1 text-sm text-muted tabular-nums">
                    {line.quantity} × {formatPeso(unitTotalCentavos)}
                  </p>
                  <label className="mt-2 block text-xs font-semibold text-muted">
                    Item note (optional)
                    <input
                      type="text"
                      value={line.note}
                      maxLength={140}
                      disabled={isSaving}
                      onChange={(event) => dispatch({ type: "set_note", id: line.key, note: event.target.value })}
                      placeholder="e.g. pearl for Milk Tea #1; combo choices"
                      className="mt-1 min-h-10 w-full rounded-lg border border-roast/20 bg-counter px-3 text-sm font-normal text-roast outline-none focus:border-pistachio"
                    />
                  </label>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    aria-label={`Remove one ${line.item.name}`}
                    onClick={() =>
                      dispatch({ type: "decrease", id: line.key })
                    }
                    disabled={isSaving}
                    className="min-h-12 min-w-12 rounded-xl border border-roast/25 text-xl font-semibold text-roast hover:bg-counter/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    −
                  </button>
                  <span className="w-6 text-center font-semibold">
                    {line.quantity}
                  </span>
                  <button
                    type="button"
                    aria-label={`Add one ${line.item.name}`}
                    onClick={() =>
                      dispatch({ type: "increase", id: line.key })
                    }
                    disabled={isSaving || line.quantity >= 99}
                    className="min-h-12 min-w-12 rounded-xl border border-roast/25 text-xl font-semibold text-roast hover:bg-counter/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    +
                  </button>
                </div>
                <p className="min-w-0 break-words text-right font-semibold tabular-nums">
                  {formatPeso(lineTotalCentavos)}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-5 flex items-baseline justify-between border-t border-roast/15 pt-4">
        <span className="font-semibold text-roast">Total</span>
        <span className="font-display text-3xl text-[#8A5A14] tabular-nums underline decoration-[#8A5A14]/30 underline-offset-4">
          {formatPeso(totalCentavos)}
        </span>
      </div>

      <div className="mt-5 space-y-4 border-t border-roast/20 pt-5">
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Order type</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["takeaway", "dine_in"] as const).map((value) => (
              <label key={value} className={`flex min-h-12 cursor-pointer items-center justify-center rounded-xl border px-3 text-sm font-semibold capitalize ${orderType === value ? "border-pistachio bg-pistachio/15" : "border-roast/20 bg-counter"}`}>
                <input className="sr-only" type="radio" name="order-type" value={value} checked={orderType === value} disabled={isSaving} onChange={() => setOrderType(value)} />
                {value === "dine_in" ? "Dine in" : "Take out"}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Payment method</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["cash", "e_wallet"] as const).map((value) => (
              <label key={value} className={`flex min-h-12 cursor-pointer items-center justify-center rounded-xl border px-3 text-sm font-semibold ${paymentMethod === value ? "border-pistachio bg-pistachio/15" : "border-roast/20 bg-counter"}`}>
                <input className="sr-only" type="radio" name="payment-method" value={value} checked={paymentMethod === value} disabled={isSaving} onChange={() => setPaymentMethod(value)} />
                {value === "cash" ? "Cash" : "Cashless · GCash"}
              </label>
            ))}
          </div>
        </fieldset>

      </div>

      <div className="mt-5 space-y-4 border-t border-roast/20 pt-5">
        <div>
          <label
            htmlFor="customer-name"
            className="mb-2 block text-sm font-semibold text-roast"
          >
            Name (optional)
          </label>
          <input
            id="customer-name"
            type="text"
            maxLength={100}
            value={customerName}
            disabled={isSaving}
            onChange={(event) => {
              setCustomerName(event.target.value);
            }}
            className="min-h-12 w-full border-0 border-b-2 border-roast/35 bg-transparent px-1 text-roast outline-none placeholder:text-roast/55 focus:border-pistachio focus:ring-0 disabled:opacity-60"
          />
        </div>

        {saveFeedback && (
          <p
            role="alert"
            className="rounded-xl border border-error/30 bg-counter p-3 text-sm text-error"
          >
            <span className="block font-semibold">Couldn&apos;t save the order. Your ticket is still here. Retry without changes, or check Orders before editing to avoid a duplicate.</span>
            {saveFeedback.detail && <span className="mt-1 block break-words text-xs text-roast/75">{saveFeedback.detail}</span>}
          </p>
        )}

        <button
          type="button"
          onClick={onSave}
          disabled={!canSubmit}
          className="min-h-14 w-full rounded-xl bg-pistachio px-5 font-semibold text-counter hover:bg-pistachio/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pistachio disabled:cursor-not-allowed disabled:bg-[#6B6259] disabled:text-white"
        >
          {isSaving ? "Saving order…" : saveFeedback ? "Retry order" : "Save Order"}
        </button>
      </div>
    </div>
  );
}
