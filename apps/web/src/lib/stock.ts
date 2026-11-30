import "server-only";
import { ObjectId } from "mongodb";
import { istDateString, packGrams } from "@freshbasket/shared";
import { col, lockDoc, mongoDb, newId, tx, type StockReason, type Tx } from "./db";
import { conflict, notFound } from "./http";
import type { OrderDoc, ProductDoc, VariantDoc } from "./schema";

/**
 * Stock, cancellation and payment rules that used to live in Postgres functions and triggers
 * (take_stock, return_stock, release_order_stock, cancel_order, release_expired_reservations,
 * mark_order_paid, derive_pack_stock, log_stock_movement, next_order_number). Every function
 * that takes a `Tx` must be called inside db.tx().
 */

const INT_MAX = 2147483647;
const opt = (t: Tx) => ({ session: t.session });

/** Grams in a pack label ("500 g" → 500, "1 kg" → 1000), else null. Same rule as SQL pack_label_grams. */
export const packLabelGrams = (label: string | null | undefined): number | null => (label ? packGrams(label) : null);

/* ------------------------------------------------------------------ */
/* Stock movement history (was the log_stock_movement trigger)          */
/* ------------------------------------------------------------------ */

async function logMovement(
  t: Tx | null,
  m: { product_id: string; variant_id: string | null; unit: "packs" | "grams"; before: number; after: number; fallback: string },
) {
  if (m.before === m.after) return;
  const s = t?.stock;
  await (await col("stock_movements")).insertOne(
    {
      _id: new ObjectId(), created_at: new Date(), product_id: m.product_id, variant_id: m.variant_id, unit: m.unit,
      before: m.before, after: m.after, change: m.after - m.before,
      reason: (s?.reason ? String(s.reason).slice(0, 120) : null) ?? m.fallback,
      order_id: s?.orderId || null, actor_id: s?.actorId || null,
    },
    t ? opt(t) : undefined,
  );
}

/** Record a change of a pack's own stock (skipped for weight packs, whose stock follows the product's grams). */
export async function recordPackChange(t: Tx | null, product: Pick<ProductDoc, "stock_grams">, v: Pick<VariantDoc, "_id" | "product_id" | "label">, before: number, after: number, fallback = "unlabelled") {
  if (product.stock_grams !== null && product.stock_grams !== undefined && packLabelGrams(v.label) !== null) return;
  await logMovement(t, { product_id: v.product_id, variant_id: v._id, unit: "packs", before, after, fallback });
}

/** Record a change of a product's total grams (stock by weight). */
export async function recordGramsChange(t: Tx | null, productId: string, before: number | null, after: number | null, fallback = "unlabelled") {
  if (after === null || before === after) return;
  await logMovement(t, { product_id: productId, variant_id: null, unit: "grams", before: before ?? 0, after, fallback });
}

/* ------------------------------------------------------------------ */
/* Stock by weight (was derive_pack_stock / refresh_pack_stock)        */
/* ------------------------------------------------------------------ */

/** The stock a weight pack shows, derived from the product's total grams; null = the pack keeps its own stock. */
export function derivedPackStock(stockGrams: number | null | undefined, label: string): number | null {
  const g = packLabelGrams(label);
  if (stockGrams === null || stockGrams === undefined || !g || g <= 0) return null;
  return Math.min(Math.floor(stockGrams / g), INT_MAX);
}

/** After a product's grams changed (or its packs were edited): recompute every weight pack's stock. */
export async function refreshPackStock(t: Tx | null, productId: string): Promise<void> {
  const products = await col("products");
  const variants = await col("product_variants");
  const o = t ? opt(t) : undefined;
  const p = await products.findOne({ _id: productId }, o);
  if (!p || p.stock_grams === null || p.stock_grams === undefined) return;
  const list = await variants.find({ product_id: productId }, o).toArray();
  for (const v of list) {
    const stock = derivedPackStock(p.stock_grams, v.label);
    if (stock !== null && stock !== v.stock) {
      await variants.updateOne({ _id: v._id }, { $set: { stock, updated_at: new Date() } }, o);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Take / return stock                                                 */
/* ------------------------------------------------------------------ */

/**
 * Guarded take: from the product's total grams for weight packs (using the pack size that was sold,
 * `label`), else from the pack itself. Returns false when there isn't enough (nothing changes).
 */
export async function takeStock(t: Tx, variantId: string, qty: number, requireActive = false, label: string | null = null): Promise<boolean> {
  const variants = await col("product_variants");
  const products = await col("products");
  const v = await variants.findOne({ _id: variantId }, opt(t));
  if (!v || (requireActive && !v.active)) return false;
  const p = await products.findOne({ _id: v.product_id }, opt(t));
  if (!p) return false;
  const grams = packLabelGrams(label ?? v.label);
  if (p.stock_grams !== null && p.stock_grams !== undefined && grams && grams > 0) {
    const need = qty * grams;
    if (p.stock_grams < need) return false;
    const r = await products.updateOne({ _id: p._id, stock_grams: { $gte: need } }, { $inc: { stock_grams: -need }, $set: { updated_at: new Date() } }, opt(t));
    if (r.modifiedCount !== 1) return false;
    await recordGramsChange(t, p._id, p.stock_grams, p.stock_grams - need);
    await refreshPackStock(t, p._id);
    return true;
  }
  const r = await variants.updateOne({ _id: variantId, stock: { $gte: qty } }, { $inc: { stock: -qty }, $set: { updated_at: new Date() } }, opt(t));
  if (r.modifiedCount !== 1) return false;
  await recordPackChange(t, p, v, v.stock, v.stock - qty);
  return true;
}

export async function returnStock(t: Tx, variantId: string, qty: number, label: string | null = null): Promise<void> {
  const variants = await col("product_variants");
  const products = await col("products");
  const v = await variants.findOne({ _id: variantId }, opt(t));
  if (!v) return;
  const p = await products.findOne({ _id: v.product_id }, opt(t));
  const grams = packLabelGrams(label ?? v.label);
  if (p && p.stock_grams !== null && p.stock_grams !== undefined && grams && grams > 0) {
    const add = qty * grams;
    await products.updateOne({ _id: p._id }, { $inc: { stock_grams: add }, $set: { updated_at: new Date() } }, opt(t));
    await recordGramsChange(t, p._id, p.stock_grams, p.stock_grams + add);
    await refreshPackStock(t, p._id);
    return;
  }
  await variants.updateOne({ _id: variantId }, { $inc: { stock: qty }, $set: { updated_at: new Date() } }, opt(t));
  if (p) await recordPackChange(t, p, v, v.stock, v.stock + qty);
}

/** Order lines whose pack still exists, in a stable order (product, then pack). */
async function stockLines(t: Tx, orderId: string) {
  const items = await (await col("order_items")).find({ order_id: orderId, variant_id: { $ne: null } }, opt(t)).toArray();
  const ids = items.map((i) => i.variant_id!);
  const vs = await (await col("product_variants")).find({ _id: { $in: ids } }, opt(t)).toArray();
  const byId = new Map(vs.map((v) => [v._id, v]));
  return items
    .filter((i) => byId.has(i.variant_id!))
    .map((i) => ({ variantId: i.variant_id!, quantity: i.quantity, label: i.variant_label, productId: byId.get(i.variant_id!)!.product_id }))
    .sort((a, b) => a.productId.localeCompare(b.productId) || a.variantId.localeCompare(b.variantId));
}

/** Give an order's stock and coupon use back (once). */
export async function releaseOrderStock(t: Tx, orderId: string): Promise<void> {
  const orders = await col("orders");
  const o = await orders.findOne({ _id: orderId }, opt(t));
  if (!o || o.stock_released) return;
  for (const l of await stockLines(t, orderId)) await returnStock(t, l.variantId, l.quantity, l.label);
  const red = await (await col("coupon_redemptions")).findOneAndDelete({ order_id: orderId }, opt(t));
  if (red) {
    await (await col("coupons")).updateOne({ _id: red.coupon_id }, [{ $set: { used_count: { $max: [{ $subtract: ["$used_count", 1] }, 0] } } }], opt(t));
  }
  await orders.updateOne({ _id: orderId }, { $set: { stock_released: true, updated_at: new Date() } }, opt(t));
}

/* ------------------------------------------------------------------ */
/* Order events / numbers                                              */
/* ------------------------------------------------------------------ */

export async function addOrderEvent(t: Tx | null, orderId: string, status: string, note: string | null, actor = "system") {
  await (await col("order_events")).insertOne(
    { _id: new ObjectId(), order_id: orderId, status, note, actor, created_at: new Date() },
    t ? opt(t) : undefined,
  );
}

/**
 * "RFB-0042": the owner's order ID format — a shop-wide sequential counter, unique (and unique-indexed),
 * never inside a transaction (like a SQL sequence). Older orders keep their "FB261112-00042" numbers.
 */
export async function nextOrderNumber(): Promise<string> {
  const r = await (await col("counters")).findOneAndUpdate({ _id: "order_number" }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
  const n = r?.seq ?? 1;
  return `RFB-${String(n).padStart(4, "0")}`;
}

/* ------------------------------------------------------------------ */
/* Cancel                                                              */
/* ------------------------------------------------------------------ */

/** Cancels an order (idempotent): stock and coupon back, payment status adjusted, history written. */
export async function cancelOrderTx(t: Tx, orderId: string, actor: string, reason: string): Promise<OrderDoc> {
  const orders = await col("orders");
  await lockDoc(t, "orders", orderId);
  const o = await orders.findOne({ _id: orderId }, opt(t));
  if (!o) throw notFound("Order not found.");
  if (o.status === "cancelled") return o;
  // Out for delivery: only the store can cancel (customer refused / not reachable). Delivered: never.
  if (o.status === "delivered" || (o.status === "out_for_delivery" && !actor.startsWith("admin:"))) {
    throw conflict("Order can no longer be cancelled.");
  }
  const captured = (await (await col("payments")).countDocuments({ order_id: orderId, status: "captured" }, opt(t))) > 0;
  await releaseOrderStock(t, orderId);
  const ps = o.payment_status;
  const paymentStatus =
    ps === "paid" ? "refund_pending"
    : ps === "pending" && captured ? "refund_pending"
    : ps === "pending" ? "failed"
    : ps === "cod_pending" ? "cod_cancelled"
    : ps;
  const updated = (await orders.findOneAndUpdate(
    { _id: orderId },
    { $set: { status: "cancelled", cancelled_reason: reason, reservation_expires_at: null, payment_status: paymentStatus, updated_at: new Date() } },
    { ...opt(t), returnDocument: "after" },
  ))!;
  await addOrderEvent(t, orderId, "cancelled", reason, actor);
  if (captured && paymentStatus === "refund_pending" && !o.paid_at) {
    await addOrderEvent(t, orderId, "cancelled", "A captured payment exists for this unpaid order — refund required", "system");
  }
  return updated;
}

/** Orders whose stock hold ran out (a customer-reported UPI payment waits up to 48 h for staff). */
function expiredFilter(now = new Date()) {
  return {
    status: { $in: ["pending_payment", "pending_confirmation"] },
    reservation_expires_at: { $lt: now },
    $nor: [{ payment_method: "upi", upi_reference: { $ne: null }, $or: [{ upi_reference_at: null }, { upi_reference_at: { $gt: new Date(now.getTime() - 48 * 3600_000) } }] }],
  };
}

/** Cancels every order whose hold expired; returns how many. One small transaction per order. */
export async function releaseExpiredReservations(reason: StockReason = "hold_expired"): Promise<number> {
  const ids = (await (await col("orders")).find(expiredFilter(), { projection: { _id: 1 }, sort: { reservation_expires_at: 1 } }).toArray()).map((o) => o._id);
  let n = 0;
  for (const id of ids) {
    const done = await tx(async (t) => {
      t.stock = { reason, orderId: id, actorId: null };
      const o = await (await col("orders")).findOne({ _id: id, ...expiredFilter() }, opt(t));
      if (!o) return false; // paid / confirmed / cancelled meanwhile
      await cancelOrderTx(t, id, "system", o.status === "pending_payment" ? "Payment was not completed in time" : "Not confirmed by the store in time");
      return true;
    }).catch((e) => {
      console.error("[stock] releasing an expired hold failed", id, e instanceof Error ? e.message : e);
      return false;
    });
    if (done) n += 1;
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* Payments (was mark_order_paid)                                      */
/* ------------------------------------------------------------------ */

export type MarkPaidResult =
  | "not_found" | "payment_reused" | "duplicate_payment" | "already_processed" | "amount_mismatch" | "paid" | "paid_late" | "refund_required";

/** The instant a delivery date + "HH:MM" is reached in India. */
const istInstant = (day: string, hhmm: string) => new Date(`${day}T${hhmm.slice(0, 5)}:00+05:30`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const NEW_TIME_LABEL = "Delivery time confirmed on WhatsApp";

class RevivalBlocked extends Error {}

/**
 * Records a captured payment and applies it to the order. Idempotent per (provider, payment id).
 * A payment arriving after the hold expired re-reserves the stock and coupon if everything is still
 * available (else the order stays cancelled and is flagged for a refund).
 */
export async function markOrderPaid(
  orderId: string, provider: string, providerOrderId: string | null, paymentId: string, amount: number, source: string,
): Promise<MarkPaidResult> {
  return tx((t) => markOrderPaidTx(t, orderId, provider, providerOrderId, paymentId, amount, source));
}

export async function markOrderPaidTx(
  t: Tx, orderId: string, provider: string, providerOrderId: string | null, paymentId: string, amount: number, source: string,
): Promise<MarkPaidResult> {
  const orders = await col("orders");
  const payments = await col("payments");
  t.stock = { reason: "late_payment", orderId, actorId: null };
  await lockDoc(t, "orders", orderId);
  const o = await orders.findOne({ _id: orderId }, opt(t));
  if (!o) return "not_found";
  const now = new Date();
  const today = istDateString(now);

  const existing = await payments.findOne({ provider, provider_payment_id: paymentId }, opt(t));
  const isNew = !existing;
  if (isNew) {
    await payments.insertOne(
      { _id: newId(), order_id: orderId, provider, provider_order_id: providerOrderId, provider_payment_id: paymentId, amount, status: "captured", source, created_at: now },
      opt(t),
    );
  } else if (existing.order_id !== orderId) {
    // A payment id already recorded for ANOTHER order is never reused to pay this one.
    await addOrderEvent(t, orderId, o.status, `Payment ${paymentId} belongs to another order — not applied, needs review`);
    return "payment_reused";
  }

  if (["paid", "refund_pending", "refunded"].includes(o.payment_status)) {
    if (isNew) {
      await addOrderEvent(t, orderId, o.status, `Second payment ${paymentId} (${amount} paise) received for an order that was already paid — refund required`);
      return "duplicate_payment";
    }
    return "already_processed";
  }

  if (amount !== o.total) {
    await addOrderEvent(t, orderId, o.status, `Payment ${paymentId} amount ${amount} does not match order total ${o.total} — needs review`);
    return "amount_mismatch";
  }

  const slots = await col("delivery_slots");
  const newTime = (note: string) => ({ slot_id: null, delivery_date: o.delivery_date > today ? o.delivery_date : today, slot_label: NEW_TIME_LABEL, _note: note });

  if (o.status === "pending_payment") {
    let slotNote: string | null = null;
    if (o.delivery_date < today) slotNote = "the delivery date had passed";
    else if (o.slot_id) {
      const s = await slots.findOne({ _id: o.slot_id }, opt(t));
      if (s && now >= istInstant(o.delivery_date, s.end_time)) slotNote = "the delivery slot had ended";
    }
    const base = { status: "placed", payment_status: "paid", paid_at: now, reservation_expires_at: null, updated_at: now };
    if (!slotNote) {
      await orders.updateOne({ _id: orderId }, { $set: base }, opt(t));
      await addOrderEvent(t, orderId, "placed", "Payment confirmed");
    } else {
      const { _note, ...nt } = newTime(slotNote);
      await orders.updateOne({ _id: orderId }, { $set: { ...base, ...nt } }, opt(t));
      await addOrderEvent(t, orderId, "placed", `Payment confirmed. ${cap(_note)}, so the store will agree a new delivery time with you.`);
    }
    return "paid";
  }

  if (o.status === "cancelled" && o.stock_released && o.cancelled_reason === "Payment was not completed in time") {
    try {
      const plan = await checkRevival(t, o, now, today);
      for (const l of plan.lines) {
        if (!(await takeStock(t, l.variantId, l.quantity, true, l.label))) throw new RevivalBlocked("items are out of stock");
      }
      if (plan.couponId) {
        const reds = await col("coupon_redemptions");
        if (!(await reds.findOne({ order_id: orderId }, opt(t)))) {
          await reds.insertOne({ _id: newId(), coupon_id: plan.couponId, order_id: orderId, user_id: o.user_id, created_at: now }, opt(t));
          await (await col("coupons")).updateOne({ _id: plan.couponId }, { $inc: { used_count: 1 } }, opt(t));
        }
      }
      const base = { status: "placed", payment_status: "paid", paid_at: now, stock_released: false, cancelled_reason: null, updated_at: now };
      if (!plan.slotNote) {
        await orders.updateOne({ _id: orderId }, { $set: base }, opt(t));
        await addOrderEvent(t, orderId, "placed", "Payment confirmed after reservation expired; stock re-reserved");
      } else {
        const { _note, ...nt } = newTime(plan.slotNote);
        await orders.updateOne({ _id: orderId }, { $set: { ...base, ...nt } }, opt(t));
        await addOrderEvent(t, orderId, "placed", `Payment confirmed after reservation expired; stock re-reserved. ${cap(_note)}, so the store will agree a new delivery time with you.`);
      }
      return "paid_late";
    } catch (e) {
      if (!(e instanceof RevivalBlocked)) throw e;
      // Checks run before any change, so nothing was taken. Keep the order cancelled; flag the payment.
      await orders.updateOne({ _id: orderId }, { $set: { payment_status: "refund_pending", paid_at: now, updated_at: now } }, opt(t));
      await addOrderEvent(t, orderId, "cancelled", `Payment received after expiry but ${e.message || "the order can no longer be fulfilled"} — refund required`);
      return "refund_required";
    }
  }

  if (o.status === "cancelled") {
    await orders.updateOne({ _id: orderId }, { $set: { payment_status: "refund_pending", paid_at: now, updated_at: now } }, opt(t));
    await addOrderEvent(t, orderId, "cancelled", "Payment received for a cancelled order — refund required");
    return "refund_required";
  }

  await orders.updateOne({ _id: orderId }, { $set: { payment_status: "paid", paid_at: now, updated_at: now } }, opt(t));
  return "paid";
}

/**
 * Everything a late payment needs to revive a cancelled order, checked BEFORE anything changes:
 * items still on sale, enough stock (weight packs of one product share its grams), coupon still
 * valid, slot still usable. Throws RevivalBlocked with the reason otherwise.
 */
async function checkRevival(t: Tx, o: OrderDoc, now: Date, today: string) {
  const items = await (await col("order_items")).find({ order_id: o._id }, opt(t)).toArray();
  const vIds = items.map((i) => i.variant_id).filter((x): x is string => Boolean(x));
  const variants = new Map((await (await col("product_variants")).find({ _id: { $in: vIds } }, opt(t)).toArray()).map((v) => [v._id, v]));
  const products = new Map((await (await col("products")).find({ _id: { $in: [...variants.values()].map((v) => v.product_id) } }, opt(t)).toArray()).map((p) => [p._id, p]));
  const cats = new Map((await (await col("categories")).find({ _id: { $in: [...products.values()].map((p) => p.category_id) } }, opt(t)).toArray()).map((c) => [c._id, c]));

  // 1. Every item must still exist and be sellable.
  for (const i of items) {
    const v = i.variant_id ? variants.get(i.variant_id) : undefined;
    const p = v ? products.get(v.product_id) : undefined;
    const c = p ? cats.get(p.category_id) : undefined;
    if (!v || !v.active || !p || !p.active || !c || !c.active) throw new RevivalBlocked("an item in the order is no longer available");
  }

  // 2. Stock (grams per product for weight packs, else per pack).
  const lines = items
    .map((i) => ({ variantId: i.variant_id!, quantity: i.quantity, label: i.variant_label, productId: variants.get(i.variant_id!)!.product_id }))
    .sort((a, b) => a.productId.localeCompare(b.productId) || a.variantId.localeCompare(b.variantId));
  const gramsNeed = new Map<string, number>();
  const packsNeed = new Map<string, number>();
  for (const l of lines) {
    const p = products.get(l.productId)!;
    const g = packLabelGrams(l.label);
    if (p.stock_grams !== null && p.stock_grams !== undefined && g && g > 0) gramsNeed.set(p._id, (gramsNeed.get(p._id) ?? 0) + l.quantity * g);
    else packsNeed.set(l.variantId, (packsNeed.get(l.variantId) ?? 0) + l.quantity);
  }
  for (const [pid, need] of gramsNeed) if ((products.get(pid)!.stock_grams ?? 0) < need) throw new RevivalBlocked("items are out of stock");
  for (const [vid, need] of packsNeed) if (variants.get(vid)!.stock < need) throw new RevivalBlocked("items are out of stock");

  // 3. Coupon, this order excluded from its own counts.
  let couponId: string | null = null;
  if (!o.coupon_id && o.discount > 0) throw new RevivalBlocked("the coupon used no longer exists");
  if (o.coupon_id) {
    await lockDoc(t, "coupons", o.coupon_id);
    const c = await (await col("coupons")).findOne({ _id: o.coupon_id }, opt(t));
    if (!c) throw new RevivalBlocked("the coupon used no longer exists");
    if (!c.active || (c.ends_at && c.ends_at < now)) throw new RevivalBlocked(`coupon ${c.code} is no longer valid`);
    const reds = await col("coupon_redemptions");
    if (c.usage_limit !== null) {
      const n = await reds.countDocuments({ coupon_id: c._id, order_id: { $ne: o._id } }, opt(t));
      if (Math.max(n, c.used_count) >= c.usage_limit) throw new RevivalBlocked(`coupon ${c.code} has reached its usage limit`);
    }
    if (c.per_user_limit !== null && o.user_id) {
      const n = await reds.countDocuments({ coupon_id: c._id, user_id: o.user_id, order_id: { $ne: o._id } }, opt(t));
      if (n >= c.per_user_limit) throw new RevivalBlocked(`coupon ${c.code} was already used by this customer`);
    }
    if (c.first_order_only) {
      const n = o.user_id ? await (await col("orders")).countDocuments({ user_id: o.user_id, status: { $ne: "cancelled" }, _id: { $ne: o._id } }, opt(t)) : 1;
      if (!o.user_id || n > 0) throw new RevivalBlocked(`coupon ${c.code} is for a first order only`);
    }
    couponId = c._id;
  }

  // 4. Delivery slot. Not usable → no slot, today or later, time agreed with the customer.
  let slotNote: string | null = null;
  if (o.slot_id) {
    await lockDoc(t, "delivery_slots", o.slot_id);
    const s = await (await col("delivery_slots")).findOne({ _id: o.slot_id }, opt(t));
    if (!s || !s.active) slotNote = "the delivery slot is no longer offered";
    else if (o.delivery_date < today) slotNote = "the delivery date had passed";
    else if (now.getTime() >= istInstant(o.delivery_date, s.start_time).getTime() - s.cutoff_minutes * 60_000) slotNote = "the delivery slot had closed";
    else {
      const n = await (await col("orders")).countDocuments({ slot_id: o.slot_id, delivery_date: o.delivery_date, status: { $ne: "cancelled" }, _id: { $ne: o._id } }, opt(t));
      if (n >= s.capacity) slotNote = "the delivery slot was full";
    }
  } else if (o.delivery_date < today) slotNote = "the delivery date had passed";

  return { lines, couponId, slotNote };
}

/* ------------------------------------------------------------------ */
/* Standard pack sizes (was add_standard_pack_sizes)                   */
/* ------------------------------------------------------------------ */

/**
 * Adds 100 g / 250 g / 500 g / 1 kg packs to weight products (every pack of the product sold by
 * weight) that don't have them yet, priced pro rata from the nearest existing pack (rounded up to
 * a whole rupee). New packs start with no stock of their own. Returns how many packs were added.
 */
export async function addStandardPackSizes(productId: string | null = null): Promise<number> {
  const SIZES = [100, 250, 500, 1000];
  const variants = await col("product_variants");
  const productIds = productId ? [productId] : (await (await col("products")).find({}, { projection: { _id: 1 }, sort: { _id: 1 } }).toArray()).map((p) => p._id);
  let added = 0;
  for (const pid of productIds) {
    added += await tx(async (t) => {
      const list = await variants.find({ product_id: pid }, opt(t)).toArray();
      if (!list.length || list.some((v) => packLabelGrams(v.label) === null)) return 0;
      const product = await (await col("products")).findOne({ _id: pid }, opt(t));
      let here = 0;
      let maxSort = Math.max(0, ...list.map((v) => v.sort_order));
      for (const g of SIZES) {
        if (list.some((v) => packLabelGrams(v.label) === g)) continue;
        const src = list
          .filter((v) => v.active && (packLabelGrams(v.label) ?? 0) > 0)
          .sort((a, b) => Math.abs(packLabelGrams(a.label)! - g) - Math.abs(packLabelGrams(b.label)! - g) || packLabelGrams(a.label)! - packLabelGrams(b.label)!)[0];
        if (!src) continue;
        const sg = packLabelGrams(src.label)!;
        const label = g >= 1000 ? `${g / 1000} kg` : `${g} g`;
        const doc: VariantDoc = {
          _id: newId(), product_id: pid, label,
          price: Math.ceil((src.price * g) / sg / 100) * 100,
          mrp: src.mrp === null ? null : Math.ceil((src.mrp * g) / sg / 100) * 100,
          stock: derivedPackStock(product?.stock_grams, label) ?? 0, sort_order: ++maxSort, active: true, updated_at: new Date(), note: null,
        };
        await variants.insertOne(doc, opt(t));
        if (product) await recordPackChange(t, product, doc, 0, doc.stock, "new pack");
        list.push(doc);
        here += 1;
      }
      if (here > 0) {
        // Show sizes smallest first.
        const ordered = [...list].sort((a, b) => packLabelGrams(a.label)! - packLabelGrams(b.label)! || a.sort_order - b.sort_order || a.label.localeCompare(b.label));
        for (let i = 0; i < ordered.length; i++) {
          if (ordered[i]!.sort_order !== i) await variants.updateOne({ _id: ordered[i]!._id }, { $set: { sort_order: i } }, opt(t));
        }
      }
      return here;
    });
  }
  return added;
}

/** For callers that only need the database handle (index setup, health checks). */
export { mongoDb };
