/**
 * R06 — faceted navigation rules for the product listings (/shop, /category/<slug>, /in-season).
 *
 * The audit found ~5,000 filter URLs known to Google (e.g. /category/everyday?price=lt20,20-40,40-60,60+&off=upto10).
 * Rules applied here:
 *  - A view that only re-orders the list (sort) is a DUPLICATE: canonical → the clean listing, indexable.
 *  - A view that changes WHICH products are shown (price, off, inStock, q, seasonal inside a category) is a
 *    low-value variant: `noindex, follow` with no canonical (never both canonical-elsewhere and noindex).
 *  - An empty listing (zero products) is never indexed (soft-404 fix, R07).
 *  - Equivalent spellings of the same filter (order, repeats, unknown values, "+" decoded as a space) are
 *    308-redirected to ONE normalised URL, so permutations collapse instead of multiplying.
 * The filter UI keeps working: links stay crawlable for users, but carry rel="nofollow" (see shop-view).
 */
export const PRICE_KEYS = ["lt20", "20-40", "40-60", "60+"] as const;
export const DISCOUNT_KEYS = ["upto10", "10-25", "25+"] as const;
export const SORT_KEYS = ["featured", "price_asc", "price_desc", "name"] as const;

type SP = Record<string, string | string[] | undefined>;

/** Keys whose value changes which products are listed. */
const NARROWING = ["q", "price", "off", "inStock", "seasonal"] as const;

/** A "+" in a query string arrives as a space ("25+" → "25 "); put it back before matching. */
function values(raw: string | string[] | undefined, allowed: readonly string[]): string[] {
  const list = (Array.isArray(raw) ? raw.join(",") : raw ?? "").split(",").map((v) => {
    const t = v.trim();
    return !allowed.includes(t) && allowed.includes(`${t}+`) ? `${t}+` : t;
  });
  // Canonical order = the order the buckets are shown in; repeats and unknown values are dropped.
  return allowed.filter((k) => list.includes(k));
}

export function normalisedFacets(sp: SP) {
  return {
    price: values(sp.price, PRICE_KEYS),
    off: values(sp.off, DISCOUNT_KEYS),
  };
}

/**
 * The normalised query string when `sp`'s price/off filters are spelled differently from their canonical
 * form, else null (no redirect needed). Other parameters (sort, q, utm_…) are kept exactly as they were.
 */
export function facetRedirectQuery(sp: SP): string | null {
  const n = normalisedFacets(sp);
  const same = (key: "price" | "off", norm: string[]) => {
    const raw = sp[key];
    if (raw === undefined) return true;
    return typeof raw === "string" && raw === norm.join(",") && norm.length > 0;
  };
  if (same("price", n.price) && same("off", n.off)) return null;
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (k === "price" || k === "off" || v === undefined) continue;
    for (const one of Array.isArray(v) ? v.slice(0, 1) : [v]) out.set(k, one);
  }
  if (n.price.length) out.set("price", n.price.join(","));
  if (n.off.length) out.set("off", n.off.join(","));
  return out.toString();
}

/** True when the view narrows the product list (so it must not be indexed). */
export function isNarrowedView(sp: SP, opts: { seasonalIsPage?: boolean } = {}): boolean {
  return NARROWING.some((k) => {
    if (k === "seasonal" && opts.seasonalIsPage) return false;
    const v = sp[k];
    return typeof v === "string" ? v.trim() !== "" : Array.isArray(v) && v.length > 0;
  });
}

/**
 * Robots/canonical for a listing page. `index` → keep the page's own clean canonical;
 * `noindex` → `noindex, follow` and NO canonical (avoids the contradictory pair).
 */
export function listingIndexing(sp: SP, opts: { productCount?: number; seasonalIsPage?: boolean } = {}): "index" | "noindex" {
  if (opts.productCount === 0) return "noindex";
  return isNarrowedView(sp, opts) ? "noindex" : "index";
}
