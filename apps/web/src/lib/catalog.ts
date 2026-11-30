import "server-only";
import type { Category, ProductDetail, ProductSummary, Variant } from "@freshbasket/shared";
import { expandSearchTerms, listedPercentOff, looseMatch } from "@freshbasket/shared";
import { col } from "./db";
import { firstImages } from "./quote";
import { CACHE_TAGS, cached } from "./cache";
import { defaultVariant } from "@/components/product/default-variant";

/**
 * The price a customer sees first on a product card (the 500 g pack when in stock, else the
 * first in-stock pack). Price filters and price sorting use this — not the smallest pack, which
 * since 100 g packs would put almost everything "Under ₹20".
 */
export const shownPrice = (p: ProductSummary) => defaultVariant(p.variants)?.price ?? p.fromPrice;
const inBucket = (p: ProductSummary, b: { min: number; max: number | null }) => {
  const price = shownPrice(p);
  return price >= b.min && (b.max === null || price <= b.max);
};

type ProductRow = {
  id: string; slug: string; name: string; category_id: string; category_name: string; category_slug: string;
  description: string | null; highlights: string[]; seasonal: boolean; featured: boolean;
  storage_tips?: string | null; shelf_life?: string | null; origin?: string | null; nutrition?: string | null;
  image_url: string | null; variants: { id: string; label: string; price: number; mrp: number | null; stock: number; active: boolean }[] | null;
  stock_grams?: number | null;
};

/** Products (with category, first photo and active packs) as the old SQL view returned them. */
async function productRows(filter: { activeOnly: boolean }): Promise<ProductRow[]> {
  const cats = await (await col("categories")).find(filter.activeOnly ? { active: true } : {}).toArray();
  const byCat = new Map(cats.map((c) => [c._id, c]));
  const products = (await (await col("products")).find(filter.activeOnly ? { active: true } : {}).toArray()).filter((p) => byCat.has(p.category_id));
  const ids = products.map((p) => p._id);
  const packs = await (await col("product_variants")).find({ product_id: { $in: ids }, active: true }).sort({ sort_order: 1, price: 1 }).toArray();
  const imgs = await firstImages(ids);
  return products
    .map((p) => {
      const c = byCat.get(p.category_id)!;
      const vs = packs.filter((v) => v.product_id === p._id).map((v) => ({ id: v._id, label: v.label, price: v.price, mrp: v.mrp, stock: v.stock, active: v.active, note: v.note }));
      return {
        id: p._id, slug: p.slug, name: p.name, category_id: p.category_id, category_name: c.name, category_slug: c.slug,
        description: p.description, highlights: p.highlights ?? [], seasonal: p.seasonal, featured: p.featured,
        storage_tips: p.storage_tips, shelf_life: p.shelf_life, origin: p.origin, nutrition: p.nutrition,
        stock_grams: p.stock_grams ?? null, image_url: imgs.get(p._id) ?? null, variants: vs.length ? vs : null,
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function toSummary(r: ProductRow): ProductSummary {
  const variants: Variant[] = (r.variants ?? []).map((v) => ({ ...v }));
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    imageUrl: r.image_url,
    seasonal: r.seasonal,
    featured: r.featured,
    variants,
    fromPrice: variants.length ? Math.min(...variants.map((v) => v.price)) : 0,
    inStock: variants.some((v) => v.stock > 0),
    stockGrams: r.stock_grams ?? null,
  };
}

/** Active categories with product counts (cached; see lib/cache.ts). */
export const listCategories = cached("categories-v1", [CACHE_TAGS.catalog], 300, async (): Promise<Category[]> => {
  const cats = await (await col("categories")).find({ active: true }).sort({ sort_order: 1, name: 1 }).toArray();
  const counts = new Map(
    (await (await col("products")).aggregate<{ _id: string; n: number }>([{ $match: { active: true } }, { $group: { _id: "$category_id", n: { $sum: 1 } } }]).toArray()).map((c) => [c._id, c.n]),
  );
  return cats.map((r) => ({
    id: r._id, slug: r.slug, name: r.name, description: r.description, imageUrl: r.image_url, sortOrder: r.sort_order,
    productCount: counts.get(r._id) ?? 0,
  }));
});

export type SortKey = "featured" | "price_asc" | "price_desc" | "name";
export interface ProductFilters {
  q?: string | null;
  category?: string | null; // slug
  seasonal?: boolean;
  featured?: boolean;
  inStockOnly?: boolean;
  sort?: SortKey;
  limit?: number;
  /** Price buckets in rupees, e.g. ["lt20", "20-40", "60+"]; matched against the price of the pack shown on the card (see shownPrice). */
  prices?: string[];
  /** Only these product ids (order of the result still follows `sort`). */
  ids?: string[];
  /** Discount buckets, e.g. ["10+", "25+"]; matched against the product's best % off (in-stock packs). */
  discounts?: string[];
}

/** % off filter like big grocery apps. Uses only the MRP the admin entered — nothing is made up. */
export const DISCOUNT_BUCKETS: { key: string; label: string; min: number; max: number | null }[] = [
  { key: "upto10", label: "Up to 10% off", min: 1, max: 9 },
  { key: "10-25", label: "10% – 24% off", min: 10, max: 24 },
  { key: "25+", label: "25% off or more", min: 25, max: null },
];

/** The product's % off as shown on every page (the first-shown pack's saving; see listedPercentOff). */
export function bestPercentOff(variants: { label: string; price: number; mrp: number | null; stock: number }[]): number {
  return listedPercentOff(variants);
}

export const PRICE_BUCKETS: { key: string; label: string; min: number; max: number | null }[] = [
  { key: "lt20", label: "Under ₹20", min: 0, max: 1999 },
  { key: "20-40", label: "₹20 – ₹40", min: 2000, max: 4000 },
  { key: "40-60", label: "₹40 – ₹60", min: 4001, max: 6000 },
  { key: "60+", label: "₹60 and above", min: 6001, max: null },
];

/**
 * Every product on sale (active product in an active category), cached across requests and dropped
 * whenever stock or the catalogue changes (lib/cache.ts). Filtering happens in memory — the whole
 * shop is a few hundred rows at most, and one cached read is far faster than a query per page.
 */
const activeProductRows = cached("products-v3", [CACHE_TAGS.catalog], 300, () => productRows({ activeOnly: true }));

export async function listProducts(f: ProductFilters = {}): Promise<ProductSummary[]> {
  if (f.ids && f.ids.length === 0) return [];
  let rows = await activeProductRows();
  if (f.q && f.q.trim()) {
    // "tamatar" also searches "tomato" (Hindi/Hinglish names, see packages/shared/src/catalog-search.ts)
    const terms = expandSearchTerms(f.q);
    const list = (terms.length ? terms : [f.q.trim()]).map((t) => t.toLowerCase());
    const hayOf = (r: ProductRow) => [r.name.toLowerCase(), r.category_name.toLowerCase(), r.slug.replace(/-/g, " ")];
    const exact = rows.filter((r) => list.some((t) => hayOf(r).some((h) => h.includes(t))));
    // Nothing found: forgive plurals, extra words and one-letter typos ("tomatoes", "green capsicum", "brocoli").
    rows = exact.length ? exact : rows.filter((r) => looseMatch(f.q!, hayOf(r)));
  }
  if (f.category) rows = rows.filter((r) => r.category_slug === f.category);
  if (f.ids) {
    const want = new Set(f.ids);
    rows = rows.filter((r) => want.has(r.id));
  }
  if (f.seasonal) rows = rows.filter((r) => r.seasonal);
  if (f.featured) rows = rows.filter((r) => r.featured);
  let items = rows.map(toSummary).filter((p) => p.variants.length > 0);
  if (f.inStockOnly) items = items.filter((p) => p.inStock);
  const buckets = PRICE_BUCKETS.filter((b) => f.prices?.includes(b.key));
  if (buckets.length) items = items.filter((p) => buckets.some((b) => inBucket(p, b)));
  const off = DISCOUNT_BUCKETS.filter((b) => f.discounts?.includes(b.key));
  if (off.length) {
    items = items.filter((p) => {
      const pct = bestPercentOff(p.variants);
      return off.some((b) => pct >= b.min && (b.max === null || pct <= b.max));
    });
  }
  const sort = f.sort ?? "featured";
  items.sort((a, b) => {
    // Products with every size sold out always go to the end, whatever the sort.
    if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
    if (sort === "price_asc") return shownPrice(a) - shownPrice(b);
    if (sort === "price_desc") return shownPrice(b) - shownPrice(a);
    if (sort === "name") return a.name.localeCompare(b.name);
    // "Recommended": what can be bought now first, then featured, then products with a photo, then name.
    return Number(b.inStock) - Number(a.inStock) || Number(b.featured) - Number(a.featured)
      || Number(Boolean(b.imageUrl)) - Number(Boolean(a.imageUrl)) || a.name.localeCompare(b.name);
  });
  return f.limit ? items.slice(0, f.limit) : items;
}

const productImages = cached("product-images-v1", [CACHE_TAGS.catalog], 300, async (productId: string) =>
  (await (await col("product_images")).find({ product_id: productId }).sort({ sort_order: 1 }).toArray()).map((i) => ({ id: i._id, url: i.url, alt: i.alt })),
);

export async function getProduct(slug: string): Promise<ProductDetail | null> {
  const r = (await activeProductRows()).find((x) => x.slug === slug);
  if (!r) return null;
  // Same rule as the listings: a product whose sizes are all switched off isn't shown.
  if (!toSummary(r).variants.length) return null;
  const images = await productImages(r.id);
  return { ...toSummary(r), description: r.description, highlights: r.highlights ?? [],
    storageTips: r.storage_tips ?? null, shelfLife: r.shelf_life ?? null, origin: r.origin ?? null, nutrition: r.nutrition ?? null, images, categorySlug: r.category_slug };
}

/** Variants for cart display; includes inactive ones so the cart can explain why they're unavailable. */
export async function getVariantsForCart(ids: string[]) {
  if (ids.length === 0) return [];
  const { loadVariantRows } = await import("./quote");
  const rows = await loadVariantRows(ids);
  const slugs = new Map((await (await col("products")).find({ _id: { $in: [...new Set(rows.map((r) => r.product_id))] } }, { projection: { slug: 1 } }).toArray()).map((p) => [p._id, p.slug]));
  return rows.map((r) => ({
    variant_id: r.id, label: r.label, price: r.price, stock: r.stock, variant_active: r.active,
    product_id: r.product_id, product_slug: slugs.get(r.product_id) ?? "", product_name: r.product_name, product_active: r.product_active, image_url: r.image_url,
  }));
}

/**
 * Best sellers by units sold in the last 30 days (excluding cancelled orders).
 * Returns an empty list when there isn't enough sales history yet.
 */
/** Ids of products sold most in the last 30 days (≥3 units), or [] when there are fewer than 4. */
export const bestSellerIds = cached("best-sellers-v1", [CACHE_TAGS.catalog], 600, async (limit: number = 8): Promise<string[]> => {
  const since = new Date(Date.now() - 30 * 24 * 3600_000);
  const rows = (await (await col("orders")).aggregate<{ _id: string; q: number }>([
    { $match: { status: { $ne: "cancelled" }, created_at: { $gt: since } } },
    { $lookup: { from: "order_items", localField: "_id", foreignField: "order_id", as: "items" } },
    { $unwind: "$items" },
    { $match: { "items.product_id": { $ne: null } } },
    { $group: { _id: "$items.product_id", q: { $sum: "$items.quantity" } } },
    { $match: { q: { $gte: 3 } } },
    { $sort: { q: -1 } },
    { $limit: limit },
  ]).toArray()).map((r) => ({ product_id: r._id }));
  return rows.length < 4 ? [] : rows.map((r) => r.product_id);
});

export async function listBestSellers(limit = 8): Promise<ProductSummary[]> {
  const ids = await bestSellerIds(limit);
  if (!ids.length) return [];
  const byId = new Map((await listProducts({ ids })).map((p) => [p.id, p]));
  return ids.map((id) => byId.get(id)).filter((p): p is ProductSummary => Boolean(p));
}

/** The product's % off as shown on its card and product page (0 when not below MRP). */
export function bestSavingPct(p: ProductSummary): number {
  return listedPercentOff(p.variants);
}

/** Deals rule (owner's brief): a real deal is ≥ 25% off MRP, or a combo / value pack. */
export const DEAL_MIN_PCT = 25;
export const DEALS_MAX = 15;
const isCombo = (p: ProductSummary) => /combo|value\s*pack/i.test(`${p.categoryName} ${p.name}`);

/**
 * Today's deals: in-stock products whose shown pack is at least 25% below MRP, plus combos / value packs
 * that are below MRP — biggest saving first, at most 15. Uses the same % as every card (listedPercentOff).
 */
export function dealsFrom(items: ProductSummary[], max = DEALS_MAX): ProductSummary[] {
  return items
    .filter((p) => p.inStock)
    .map((p) => ({ p, pct: bestSavingPct(p) }))
    .filter((x) => x.pct >= DEAL_MIN_PCT || (isCombo(x.p) && x.pct >= 1))
    .sort((a, b) => b.pct - a.pct || a.p.name.localeCompare(b.p.name))
    .slice(0, max)
    .map((x) => x.p);
}

export async function listDeals(): Promise<ProductSummary[]> {
  return dealsFrom(await listProducts({ inStockOnly: true }));
}

/** Product counts per price bucket (by each product's lowest price), for the home page tiles. */
export function priceBucketsFrom(items: ProductSummary[]): { key: string; label: string; count: number }[] {
  return PRICE_BUCKETS.map((b) => ({
    key: b.key,
    label: b.label,
    count: items.filter((p) => inBucket(p, b)).length,
  }));
}

/**
 * "Buy again": products from the customer's past orders (not cancelled), most recently ordered
 * first, with the pack size they bought last time. Only products still on sale are returned.
 */
export async function listBuyAgain(userId: string, limit = 12): Promise<{ products: ProductSummary[]; lastVariant: Record<string, string> }> {
  const rows = (await (await col("orders")).aggregate<{ _id: string; variant_id: string | null; created_at: Date }>([
    { $match: { user_id: userId, status: { $ne: "cancelled" } } },
    { $lookup: { from: "order_items", localField: "_id", foreignField: "order_id", as: "items" } },
    { $unwind: "$items" },
    { $match: { "items.product_id": { $ne: null } } },
    { $sort: { created_at: -1 } },
    { $group: { _id: "$items.product_id", variant_id: { $first: "$items.variant_id" }, created_at: { $first: "$created_at" } } },
  ]).toArray()).map((r) => ({ product_id: r._id, variant_id: r.variant_id, created_at: r.created_at }));
  if (!rows.length) return { products: [], lastVariant: {} };
  const recency = new Map(rows.map((r) => [r.product_id, new Date(r.created_at).getTime()]));
  const products = (await listProducts({ ids: rows.map((r) => r.product_id) }))
    .sort((a, b) => (recency.get(b.id) ?? 0) - (recency.get(a.id) ?? 0))
    .slice(0, limit);
  const lastVariant: Record<string, string> = {};
  for (const r of rows) if (r.variant_id) lastVariant[r.product_id] = r.variant_id;
  return { products, lastVariant };
}
