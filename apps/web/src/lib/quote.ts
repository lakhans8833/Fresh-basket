import "server-only";
import { emailIdentity } from "./account-identity";
import {
  computeQuote, describeIssue, effectiveMinOrder, formatINR, MAX_QTY_PER_LINE,
  type CouponRule, type DeliveryArea, type PricedLineInput, type Quote, type QuoteResponse,
} from "@freshbasket/shared";
import { col, lockDoc, type Tx } from "./db";
import { getArea, getDefaultMinOrder } from "./delivery";
import { packLabelGrams } from "./stock";

export interface QuoteContext {
  quote: Quote;
  area: DeliveryArea | null;
  couponId: string | null;
  variants: Map<string, { productId: string; productName: string; label: string; imageUrl: string | null }>;
  /** Store-wide minimum (applies before a PIN code is known, and as a floor for every area). */
  storeMinOrder: number;
}

type VariantRow = {
  id: string; label: string; price: number; stock: number; active: boolean;
  product_id: string; product_name: string; product_active: boolean; image_url: string | null;
  /** Product total for stock-by-weight products, else null. */
  stock_grams: number | null; grams: number | null;
};

/** Packs with their product, category state and first photo (one query per collection). */
export async function loadVariantRows(ids: string[], t?: Tx): Promise<VariantRow[]> {
  if (!ids.length) return [];
  const o = t ? { session: t.session } : undefined;
  const vs = await (await col("product_variants")).find({ _id: { $in: ids } }, o).toArray();
  const pIds = [...new Set(vs.map((v) => v.product_id))];
  const ps = new Map((await (await col("products")).find({ _id: { $in: pIds } }, o).toArray()).map((p) => [p._id, p]));
  const cats = new Map((await (await col("categories")).find({ _id: { $in: [...new Set([...ps.values()].map((p) => p.category_id))] } }, o).toArray()).map((c) => [c._id, c]));
  const imgs = await firstImages(pIds, t);
  const out: VariantRow[] = [];
  for (const v of vs) {
    const p = ps.get(v.product_id);
    if (!p) continue;
    const c = cats.get(p.category_id);
    if (!c) continue;
    out.push({
      id: v._id, label: v.label, price: v.price, stock: v.stock, active: v.active, product_id: p._id, product_name: p.name,
      product_active: p.active && c.active, image_url: imgs.get(p._id) ?? null,
      stock_grams: p.stock_grams ?? null, grams: packLabelGrams(v.label),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** First photo (lowest sort_order) of each product. */
export async function firstImages(productIds: string[], t?: Tx): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!productIds.length) return out;
  const rows = await (await col("product_images"))
    .find({ product_id: { $in: productIds } }, { sort: { sort_order: 1, _id: 1 }, projection: { product_id: 1, url: 1 }, ...(t ? { session: t.session } : {}) })
    .toArray();
  for (const r of rows) if (!out.has(r.product_id)) out.set(r.product_id, r.url);
  return out;
}

/**
 * Loads current prices/stock/coupon/delivery rules from the database and computes the
 * order total. With `lock: true` (inside a transaction) the products and coupon are locked so the
 * values cannot change before the order is written.
 */
export async function buildQuote(
  input: { items: { variantId: string; quantity: number }[]; couponCode?: string | null; pincode?: string | null },
  opts: { userId?: string | null; t?: Tx; lock?: boolean; deliveryRequired?: boolean } = {},
): Promise<QuoteContext> {
  const t = opts.t;
  const o = t ? { session: t.session } : undefined;
  // Merge duplicate lines defensively.
  const qty = new Map<string, number>();
  for (const it of input.items) qty.set(it.variantId, (qty.get(it.variantId) ?? 0) + it.quantity);
  const ids = [...qty.keys()].sort();

  if (opts.lock && t && ids.length) {
    const pIds = [...new Set((await (await col("product_variants")).find({ _id: { $in: ids } }, { ...o, projection: { product_id: 1 } }).toArray()).map((v) => v.product_id))].sort();
    for (const pid of pIds) await lockDoc(t, "products", pid);
  }
  const vrows = await loadVariantRows(ids, t);
  const byId = new Map(vrows.map((r) => [r.id, r]));

  // Stock by weight: several pack sizes of one product share its total grams. Each line may use
  // what the OTHER lines of the same product leave (e.g. 20 kg total, 15 × 1 kg in the cart → at
  // most 10 × 500 g). Every line passes exactly when the product's total fits, so an oversized
  // basket flags each size involved (not just whichever line happened to come last).
  // Only lines that can actually be bought use stock: a switched-off size or an invalid quantity
  // is reported on its own and must not make the other sizes look out of stock.
  const sellable = (r: VariantRow) => r.active && r.product_active && Number.isInteger(qty.get(r.id)) && qty.get(r.id)! >= 1 && qty.get(r.id)! <= MAX_QTY_PER_LINE;
  const gramsInBasket = new Map<string, number>();
  for (const r of vrows) {
    if (sellable(r) && r.stock_grams !== null && r.grams) {
      gramsInBasket.set(r.product_id, (gramsInBasket.get(r.product_id) ?? 0) + qty.get(r.id)! * r.grams);
    }
  }
  const linesPerProduct = new Map<string, number>();
  for (const r of vrows) if (sellable(r)) linesPerProduct.set(r.product_id, (linesPerProduct.get(r.product_id) ?? 0) + 1);
  const isShared = (r: VariantRow) => r.stock_grams !== null && Boolean(r.grams);
  const available = (r: VariantRow): number => {
    if (!isShared(r)) return r.stock;
    const others = (gramsInBasket.get(r.product_id) ?? 0) - (sellable(r) ? qty.get(r.id)! * r.grams! : 0);
    return Math.max(0, Math.floor((Number(r.stock_grams) - others) / r.grams!));
  };

  const lines: PricedLineInput[] = ids.map((id) => {
    const r = byId.get(id);
    return r
      ? { variantId: id, productName: r.product_name, variantLabel: r.label, unitPrice: r.price, quantity: qty.get(id)!, stock: available(r), active: r.active && r.product_active,
          sharedStock: isShared(r) && (linesPerProduct.get(r.product_id) ?? 0) > 1 }
      : { variantId: id, productName: "Unavailable item", variantLabel: "", unitPrice: 0, quantity: qty.get(id)!, stock: 0, active: false };
  });

  let coupon: CouponRule | null = null;
  let couponId: string | null = null;
  const code = input.couponCode?.trim().toUpperCase() || null;
  if (code) {
    const coupons = await col("coupons");
    let found = await coupons.findOne({ code }, o);
    if (found && opts.lock && t) {
      await lockDoc(t, "coupons", found._id);
      found = await coupons.findOne({ _id: found._id }, o);
    }
    const c = found ? { ...found, id: found._id } : null;
    if (c) {
      // A deleted account's coupon history follows its email to a new account (see deleteAccount).
      let past: { had_orders: boolean; coupon_uses: Record<string, number> } | null = null;
      if (opts.userId && (c.first_order_only || c.per_user_limit !== null)) {
        const e = await (await col("profiles")).findOne({ _id: opts.userId }, { ...o, projection: { email: 1 } });
        const identity = emailIdentity(e?.email);
        if (identity) {
          past = await (await col("deleted_account_identities")).findOne({ _id: identity }, o);
        }
      }
      let usedByUser = Number(past?.coupon_uses?.[c.id] ?? 0);
      if (opts.userId && c.per_user_limit !== null) {
        usedByUser += await (await col("coupon_redemptions")).countDocuments({ coupon_id: c.id, user_id: opts.userId }, o);
      }
      // First-order coupons: count the customer's earlier orders that weren't cancelled.
      let isFirstOrder: boolean | null = null;
      if (c.first_order_only && opts.userId) {
        const n = await (await col("orders")).countDocuments({ user_id: opts.userId, status: { $ne: "cancelled" } }, o);
        isFirstOrder = n === 0 && !past?.had_orders;
      }
      couponId = c.id;
      coupon = {
        firstOrderOnly: Boolean(c.first_order_only), isFirstOrder,
        code: c.code, kind: c.kind, value: c.value, minOrder: c.min_order, maxDiscount: c.max_discount,
        active: c.active, startsAt: c.starts_at, endsAt: c.ends_at, usageLimit: c.usage_limit,
        usedCount: c.used_count, perUserLimit: c.per_user_limit, usedByUser,
      };
    }
  }

  const area = input.pincode ? await getArea(input.pincode, t) : null;
  const globalMin = await getDefaultMinOrder(t);

  const quote = computeQuote({
    lines,
    coupon,
    couponCodeRequested: code,
    delivery: area ? { fee: area.fee, freeAbove: area.freeAbove, minOrder: effectiveMinOrder(area.minOrder, globalMin) } : null,
    deliveryRequired: opts.deliveryRequired ?? Boolean(input.pincode),
  });
  if (!quote.couponCode) couponId = null;

  const variants = new Map(
    vrows.map((r) => [r.id, { productId: r.product_id, productName: r.product_name, label: r.label, imageUrl: r.image_url }]),
  );
  return { quote, area, couponId, variants, storeMinOrder: globalMin };
}

export function quoteMessages(quote: Quote): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of quote.issues) {
    const key = "variantId" in issue ? issue.variantId : issue.code === "COUPON_INVALID" ? "_coupon" : "_cart";
    out[key] = out[key] ? `${out[key]} ${describeIssue(issue, formatINR)}` : describeIssue(issue, formatINR);
  }
  return out;
}

export function toQuoteResponse(ctx: QuoteContext): QuoteResponse {
  return { quote: ctx.quote, messages: quoteMessages(ctx.quote), area: ctx.area, minOrder: ctx.area ? ctx.area.minOrder : ctx.storeMinOrder };
}
