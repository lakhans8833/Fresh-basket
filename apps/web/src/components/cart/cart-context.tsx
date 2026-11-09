"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MAX_LINES, MAX_QTY_PER_LINE } from "@freshbasket/shared";

export interface CartLine {
  variantId: string;
  quantity: number;
  /** Display hints only — prices and totals always come from the server quote. */
  productName: string;
  productSlug: string;
  variantLabel: string;
  imageUrl: string | null;
  priceHint: number;
}

interface DeliveryLocation {
  pincode: string;
  areaName: string;
  city: string;
}

interface CartState {
  lines: CartLine[];
  count: number;
  /** Items value from the prices seen when added (shown in the header / cart bar; checkout uses the server's price). */
  itemsTotal: number;
  hydrated: boolean;
  couponCode: string | null;
  location: DeliveryLocation | null;
  /** false when the basket already has the maximum number of different items (nothing was added). */
  add: (line: Omit<CartLine, "quantity">, qty?: number) => boolean;
  setQuantity: (variantId: string, qty: number) => void;
  remove: (variantId: string) => void;
  clear: () => void;
  quantityOf: (variantId: string) => number;
  setCouponCode: (c: string | null) => void;
  setLocation: (l: DeliveryLocation | null) => void;
  replaceAll: (lines: CartLine[]) => void;
  /** Today's unit prices from a server quote, so the header / cart bar total matches the cart. */
  syncPrices: (prices: { variantId: string; unitPrice: number }[]) => void;
}

const Ctx = createContext<CartState | null>(null);
const KEY = "fb_cart_v1";
const LOC_KEY = "fb_location_v1";

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode) — cart still works for this visit */
  }
}

export const FULL_BASKET = `Your basket already has ${MAX_LINES} different items — remove one to add another.`;

export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>([]);
  const [couponCode, setCouponCodeState] = useState<string | null>(null);
  const [location, setLocationState] = useState<DeliveryLocation | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const stored = load<{ lines: CartLine[]; couponCode: string | null }>(KEY, { lines: [], couponCode: null });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from localStorage after mount
    setLines(Array.isArray(stored.lines) ? stored.lines.filter((l) => l && l.variantId && l.quantity > 0) : []);
    setCouponCodeState(stored.couponCode ?? null);
    setLocationState(load<DeliveryLocation | null>(LOC_KEY, null));
    setHydrated(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) {
        const s = load<{ lines: CartLine[]; couponCode: string | null }>(KEY, { lines: [], couponCode: null });
        setLines(s.lines ?? []);
        setCouponCodeState(s.couponCode ?? null);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (hydrated) save(KEY, { lines, couponCode });
  }, [lines, couponCode, hydrated]);

  // A basket saved yesterday shows yesterday's prices in the header / cart bar until a quote runs. Once
  // per page load, ask the server for today's prices (no coupon: that endpoint is rate-limited per coupon).
  const pricesChecked = useRef(false);
  useEffect(() => {
    if (!hydrated || pricesChecked.current || lines.length === 0) return;
    pricesChecked.current = true;
    fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })) }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { quote?: { lines: { variantId: string; unitPrice: number }[] } } | null) => {
        const today = new Map((j?.quote?.lines ?? []).map((l) => [l.variantId, l.unitPrice]));
        if (today.size === 0) return;
        setLines((prev) => {
          let changed = false;
          const next = prev.map((l) => {
            const p = today.get(l.variantId);
            if (p === undefined || p === l.priceHint) return l;
            changed = true;
            return { ...l, priceHint: p };
          });
          return changed ? next : prev;
        });
      })
      .catch(() => undefined);
  }, [hydrated, lines]);

  const linesRef = useRef(lines);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);
  const add = useCallback((line: Omit<CartLine, "quantity">, qty = 1) => {
    const cur = linesRef.current;
    if (!cur.some((l) => l.variantId === line.variantId) && cur.length >= MAX_LINES) return false;
    setLines((prev) => {
      const i = prev.findIndex((l) => l.variantId === line.variantId);
      if (i >= 0) {
        const next = [...prev];
        next[i] = { ...next[i]!, ...line, quantity: Math.min(next[i]!.quantity + qty, MAX_QTY_PER_LINE) };
        return next;
      }
      if (prev.length >= MAX_LINES) return prev;
      return [...prev, { ...line, quantity: Math.min(qty, MAX_QTY_PER_LINE) }];
    });
    return true;
  }, []);

  const setQuantity = useCallback((variantId: string, qty: number) => {
    setLines((prev) =>
      qty <= 0
        ? prev.filter((l) => l.variantId !== variantId)
        : prev.map((l) => (l.variantId === variantId ? { ...l, quantity: Math.min(qty, MAX_QTY_PER_LINE) } : l)),
    );
  }, []);

  const value = useMemo<CartState>(
    () => ({
      lines,
      count: lines.reduce((s, l) => s + l.quantity, 0),
      itemsTotal: lines.reduce((s, l) => s + l.quantity * (l.priceHint || 0), 0),
      hydrated,
      couponCode,
      location,
      add,
      setQuantity,
      remove: (id) => setLines((prev) => prev.filter((l) => l.variantId !== id)),
      clear: () => {
        setLines([]);
        setCouponCodeState(null);
      },
      quantityOf: (id) => lines.find((l) => l.variantId === id)?.quantity ?? 0,
      setCouponCode: setCouponCodeState,
      syncPrices: (prices) =>
        setLines((prev) => {
          let changed = false;
          const next = prev.map((l) => {
            const p = prices.find((x) => x.variantId === l.variantId)?.unitPrice;
            if (p === undefined || p === l.priceHint) return l;
            changed = true;
            return { ...l, priceHint: p };
          });
          return changed ? next : prev; // same array when nothing changed: no re-render loop
        }),
      setLocation: (l) => {
        setLocationState(l);
        save(LOC_KEY, l);
      },
      replaceAll: setLines,
    }),
    [lines, hydrated, couponCode, location, add, setQuantity],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Outside a CartProvider (should never happen: the root layout wraps the whole site; seen once in production on
 * 6 Nov 2026 during server rendering, not reproducible): an empty, not-yet-loaded cart instead of failing the
 * whole page. Logged so it stays visible. Nothing can be added to it (add → false).
 */
const NO_CART: CartState = {
  lines: [], count: 0, itemsTotal: 0, hydrated: false, couponCode: null, location: null,
  add: () => false, setQuantity: () => {}, remove: () => {}, clear: () => {}, quantityOf: () => 0,
  setCouponCode: () => {}, setLocation: () => {}, replaceAll: () => {}, syncPrices: () => {},
};

export function useCart(): CartState {
  const c = useContext(Ctx);
  if (!c) {
    console.error("[cart] useCart used outside CartProvider — rendering an empty cart", typeof window === "undefined" ? "(server)" : "(browser)");
    return NO_CART;
  }
  return c;
}
