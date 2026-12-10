import type { DeliveryArea } from "@freshbasket/shared";

/**
 * R01 / B01: the delivery numbers used in SEO copy (meta descriptions, social previews) come from the SAME
 * records as the cart and checkout — the active delivery areas (Admin → Delivery) and the store-wide minimum
 * (Admin → Settings). Nothing here is hard-coded, so a meta description can never promise "free delivery"
 * without its threshold, or a fee the cart doesn't charge.
 */
export interface DeliveryFacts {
  /** Lowest effective minimum order across active areas (paise); 0 = no minimum. */
  minOrder: number;
  /** Free-delivery threshold shared by EVERY active area (paise), or null when areas differ or have none. */
  freeAbove: number | null;
  /** Lowest and highest non-zero delivery fee (paise), or null when every area is free. */
  feeMin: number | null;
  feeMax: number | null;
}

export function deliveryFacts(areas: Pick<DeliveryArea, "fee" | "freeAbove" | "minOrder">[], defaultMinOrder: number): DeliveryFacts | null {
  if (!areas.length) return null;
  const frees = new Set(areas.map((a) => a.freeAbove));
  const freeAbove = frees.size === 1 ? [...frees][0] ?? null : null;
  const fees = areas.map((a) => a.fee).filter((f) => f > 0);
  const mins = areas.map((a) => Math.max(a.minOrder, defaultMinOrder));
  return {
    minOrder: Math.min(...mins),
    freeAbove,
    feeMin: fees.length ? Math.min(...fees) : null,
    feeMax: fees.length ? Math.max(...fees) : null,
  };
}

/** "₹99", "₹19.50" — whole rupees without decimals (meta descriptions stay short). */
export function rupees(paise: number): string {
  const r = paise / 100;
  return `₹${Number.isInteger(r) ? r.toLocaleString("en-IN") : r.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * A short, truthful delivery phrase, e.g. "Min order ₹99, free delivery on ₹199+ orders". Parts that can't
 * be stated for every area (different thresholds) are left out rather than guessed. Empty string = no data.
 */
export function deliveryPhrase(f: DeliveryFacts | null, opts: { fees?: boolean } = {}): string {
  if (!f) return "";
  const parts: string[] = [];
  if (f.minOrder > 0) parts.push(`Min order ${rupees(f.minOrder)}`);
  if (opts.fees && f.feeMin !== null && f.freeAbove !== null) {
    const fee = f.feeMin === f.feeMax ? rupees(f.feeMin) : `${rupees(f.feeMin)}–${rupees(f.feeMax!)}`;
    parts.push(`charges ${fee} below ${rupees(f.freeAbove)}`);
  }
  if (f.freeAbove !== null && f.feeMin !== null) parts.push(`free delivery on ${rupees(f.freeAbove)}+ orders`);
  else if (f.feeMin === null) parts.push("free delivery");
  return parts.join(", ");
}

/**
 * Spec §14 home meta description. With the owner's rules (min ₹99, ₹10–₹25 below ₹199, free from ₹199) it is exactly:
 * "Order fresh fruits and vegetables from Rams Fresh Basket in Faridabad. Min order ₹99, free delivery on ₹199+
 * orders, and cash or UPI payment on delivery." When areas disagree, the free-delivery part is dropped (never guessed).
 */
export function homeDescription(f: DeliveryFacts | null, opts: { site: string; city: string; codEnabled: boolean }): string {
  const lead = `Order fresh fruits and vegetables from ${opts.site} in ${opts.city}.`;
  const phrase = deliveryPhrase(f);
  const pay = opts.codEnabled ? "cash or UPI payment on delivery" : "";
  if (phrase && pay) {
    // "A, B, and C" when the phrase has two parts; "A. Cash or UPI payment on delivery." otherwise.
    return phrase.includes(", ") ? `${lead} ${phrase}, and ${pay}.` : `${lead} ${phrase}. ${pay.charAt(0).toUpperCase()}${pay.slice(1)}.`;
  }
  const only = phrase || pay;
  return only ? `${lead} ${only.charAt(0).toUpperCase()}${only.slice(1)}.` : lead;
}
