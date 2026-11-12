import "server-only";
import { canAdminTransition, istDateString, NO_SLOT_LABEL, type OrderStatus, type PaymentStatus } from "@freshbasket/shared";
import { escapeRegex, col, labelStockChange, lockDoc, tx } from "../db";
import { conflict, notFound } from "../http";
import { getOrderById, hydrateOrders, releaseExpired } from "../orders";
import { notificationSetup, notifyEventForStatus, orderNotifications, scheduleOrderNotification } from "../notify/whatsapp";
import { cancelPaymentLinkFor } from "../payments/link-cancel";
import { getSettings, legalGaps, supportGaps } from "../settings";
import { serviceAreaMismatches, toArea } from "../delivery";
import { addOrderEvent, cancelOrderTx, packLabelGrams } from "../stock";
import type { OrderDoc } from "../schema";

const OPEN = ["placed", "packed", "out_for_delivery"];
const istInstant = (day: string, hhmm: string) => new Date(`${day}T${hhmm.padStart(5, "0")}:00+05:30`);
const nextDay = (day: string) => new Date(new Date(`${day}T00:00:00+05:30`).getTime() + 24 * 3600_000);

/**
 * Late = still open (placed / packed / out for delivery) after the delivery window the customer was
 * promised. That window is the one saved on the order ("Afternoon, 12:00–15:00"); the slot's current
 * end time only when the label has none, so editing a slot's hours later doesn't make already-booked
 * orders late (or on time). Orders without a slot are late after the end of their delivery day.
 */
export function isLate(o: Pick<OrderDoc, "status" | "slot_label" | "delivery_date" | "slot_id">, slotEnd: Map<string, string>, now = new Date()): boolean {
  if (!OPEN.includes(o.status)) return false;
  const m = /[–-]\s*(\d{1,2}:\d{2})\s*$/.exec(o.slot_label ?? "");
  const end = m ? istInstant(o.delivery_date, m[1]!) : o.slot_id && slotEnd.has(o.slot_id) ? istInstant(o.delivery_date, slotEnd.get(o.slot_id)!.slice(0, 5)) : nextDay(o.delivery_date);
  return end < now;
}

async function slotEnds(): Promise<Map<string, string>> {
  return new Map((await (await col("delivery_slots")).find({}, { projection: { end_time: 1 } }).toArray()).map((s) => [s._id, s.end_time]));
}

/** Open orders that are late (computed in code; the list of open orders is small). */
async function lateOrderIds(): Promise<string[]> {
  const ends = await slotEnds();
  const open = await (await col("orders")).find({ status: { $in: OPEN } }, { projection: { status: 1, slot_label: 1, delivery_date: 1, slot_id: 1 } }).toArray();
  return open.filter((o) => isLate(o, ends)).map((o) => o._id);
}

export type LowStockRow = { productId: string; productName: string; variantId: string | null; label: string | null; stock: number | null; stockGrams: number | null; out: boolean };

/**
 * Low stock, judged per PRODUCT for stock-by-weight items (their sizes share one total: low when it
 * makes 5 or fewer of the smallest active size, out when it can't make even one) and per pack for
 * everything else (5 or fewer left).
 */
export async function lowStockList(): Promise<LowStockRow[]> {
  const cats = new Set((await (await col("categories")).find({ active: true }, { projection: { _id: 1 } }).toArray()).map((c) => c._id));
  const products = (await (await col("products")).find({ active: true }).toArray()).filter((p) => cats.has(p.category_id));
  const byProduct = new Map(products.map((p) => [p._id, p]));
  const packs = await (await col("product_variants")).find({ active: true, product_id: { $in: products.map((p) => p._id) } }).toArray();
  const out: LowStockRow[] = [];
  const weight = new Set<string>();
  for (const p of products) {
    if (p.stock_grams === null || p.stock_grams === undefined) continue;
    const mine = packs.filter((v) => v.product_id === p._id);
    if (!mine.length) continue;
    const gs = mine.map((v) => packLabelGrams(v.label));
    if (gs.some((g) => !g || g <= 0)) continue;
    weight.add(p._id);
    const smallest = Math.min(...(gs as number[]));
    if (p.stock_grams <= 5 * smallest) out.push({ productId: p._id, productName: p.name, variantId: null, label: null, stock: null, stockGrams: p.stock_grams, out: p.stock_grams < smallest });
  }
  for (const v of packs) {
    if (weight.has(v.product_id) || v.stock > 5) continue;
    out.push({ productId: v.product_id, productName: byProduct.get(v.product_id)!.name, variantId: v._id, label: v.label, stock: v.stock, stockGrams: null, out: v.stock === 0 });
  }
  return out.sort((a, b) => Number(b.out) - Number(a.out) || a.productName.localeCompare(b.productName) || String(a.label ?? "").localeCompare(String(b.label ?? "")));
}

export async function adminListOrders(f: { status?: string | null; q?: string | null; date?: string | null; limit?: number }) {
  await releaseExpired();
  const filter: Record<string, unknown> = {};
  if (f.status === "late") filter._id = { $in: await lateOrderIds() };
  else if (f.status === "whatsapp") filter.channel = "whatsapp";
  else if (f.status) filter.status = f.status;
  if (f.date) filter.delivery_date = f.date;
  if (f.q) {
    const re = new RegExp(escapeRegex(f.q), "i");
    filter.$or = [{ order_number: re }, { "address.fullName": re }, { "address.phone": re }];
  }
  const rows = await (await col("orders")).find(filter).sort({ created_at: -1 }).limit(f.limit ?? 200).toArray();
  const counts = new Map(
    (await (await col("order_items")).aggregate<{ _id: string; n: number }>([{ $match: { order_id: { $in: rows.map((r) => r._id) } } }, { $group: { _id: "$order_id", n: { $sum: 1 } } }]).toArray())
      .map((c) => [c._id, c.n]),
  );
  const ends = await slotEnds();
  return rows.map((o) => ({
    id: o._id, orderNumber: o.order_number, status: o.status, paymentMethod: o.payment_method, paymentStatus: o.payment_status,
    total: o.total, deliveryDate: o.delivery_date, slotLabel: o.slot_label, customerName: o.address?.fullName ?? null,
    pincode: o.address?.pincode ?? null, createdAt: o.created_at, itemCount: counts.get(o._id) ?? 0, late: isLate(o, ends), channel: o.channel,
  }));
}

export async function adminGetOrder(id: string) {
  const o = await getOrderById(id);
  if (!o) throw notFound();
  const payments = (await (await col("payments")).find({ order_id: id }).sort({ created_at: 1 }).toArray()).map((p) => ({
    provider: p.provider, paymentId: p.provider_payment_id, amount: p.amount, status: p.status, source: p.source, createdAt: p.created_at,
  }));
  const prof = o.userId ? await (await col("profiles")).findOne({ _id: o.userId }) : null;
  const customer = prof ? { email: prof.email, fullName: prof.full_name, phone: prof.phone } : null;
  const doc = (await (await col("orders")).findOne({ _id: id }))!;
  const notifications = await orderNotifications(id);
  return { ...o, payments, customer, late: isLate(doc, await slotEnds()), notifications, notificationSetup: notificationSetup() };
}

export async function adminUpdateOrderStatus(id: string, to: OrderStatus, actorId: string, note?: string | null) {
  await tx(async (t) => {
    const so = { session: t.session };
    const orders = await col("orders");
    await lockDoc(t, "orders", id);
    const cur = await orders.findOne({ _id: id }, so);
    const from = cur?.status as OrderStatus | undefined;
    if (!cur || !from) throw notFound();
    if (!canAdminTransition(from, to)) throw conflict(`An order that is "${from.replaceAll("_", " ")}" can't be moved to "${to.replaceAll("_", " ")}".`);
    if (to === "cancelled") {
      labelStockChange(t, "order_cancelled", { orderId: id, actorId });
      await cancelOrderTx(t, id, `admin:${actorId}`, note || "Cancelled by store");
      return;
    }
    const set: Partial<OrderDoc> = { status: to, updated_at: new Date() };
    // Confirming a WhatsApp order ends its "confirm within 24 hours" hold. If its booked delivery window
    // is already over (or it has no slot and its day has passed), it becomes "time agreed on WhatsApp",
    // today — so it isn't "overdue" the moment it's confirmed and no past slot is promised.
    if (from === "pending_confirmation" && to === "placed") {
      const today = istDateString(new Date());
      const slot = cur.slot_id ? await (await col("delivery_slots")).findOne({ _id: cur.slot_id }, so) : null;
      if (cur.delivery_date < today || (slot && new Date() >= istInstant(cur.delivery_date, slot.end_time.slice(0, 5)))) {
        Object.assign(set, { slot_id: null, slot_label: NO_SLOT_LABEL, delivery_date: cur.delivery_date > today ? cur.delivery_date : today });
      }
    }
    if (to === "placed") set.reservation_expires_at = null;
    await orders.updateOne({ _id: id }, { $set: set }, so);
    await addOrderEvent(t, id, to, note ?? null, `admin:${actorId}`);
  });
  // Customer's WhatsApp update (packed / out for delivery / delivered), once per event.
  scheduleOrderNotification(id, notifyEventForStatus(to));
  if (to === "cancelled") cancelPaymentLinkFor(id);
  return adminGetOrder(id);
}

/** Manual payment bookkeeping that only staff can confirm offline. */
const PAYMENT_TRANSITIONS: Partial<Record<PaymentStatus, PaymentStatus[]>> = {
  cod_pending: ["cod_collected"],
  cod_cancelled: [],
  refund_pending: ["refunded"],
};

export async function adminUpdatePaymentStatus(id: string, to: PaymentStatus, actorId: string) {
  await tx(async (t) => {
    const orders = await col("orders");
    await lockDoc(t, "orders", id);
    const found = await orders.findOne({ _id: id }, { session: t.session });
    if (!found) throw notFound();
    const o = { status: found.status as OrderStatus, payment_status: found.payment_status as PaymentStatus };
    if (!(PAYMENT_TRANSITIONS[o.payment_status] ?? []).includes(to)) throw conflict("That payment update isn't allowed for this order.");
    if (to === "cod_collected" && o.status !== "delivered") throw conflict("Mark the order delivered before recording cash collected.");
    await orders.updateOne({ _id: id }, { $set: { payment_status: to, updated_at: new Date() } }, { session: t.session });
    await addOrderEvent(t, id, o.status, to === "cod_collected" ? "Cash collected" : "Refund completed", `admin:${actorId}`);
  });
  return adminGetOrder(id);
}

/**
 * Everything the dashboard shows, in one call: expired holds are released first (so the counts are
 * right), then the counts, recent orders and low-stock list are read in parallel.
 */
export async function adminStats() {
  await releaseExpired();
  const orders = await col("orders");
  const dayStart = new Date(`${istDateString(new Date())}T00:00:00+05:30`);
  const n = (f: Record<string, unknown>) => orders.countDocuments(f);
  const [ordersToday, revenueAgg, toFulfil, newOrders, toConfirm, late, outForDelivery, awaitingPayment, refundsPending, upiToCheck, lowStock, openMessages, recentRows] = await Promise.all([
    // Same rule as Analytics: cancelled orders and unpaid online orders aren't counted.
    n({ status: { $nin: ["cancelled", "pending_payment"] }, created_at: { $gte: dayStart } }),
    orders.aggregate<{ total: number }>([
      { $match: { status: { $nin: ["cancelled", "pending_confirmation"] }, payment_status: { $in: ["paid", "cod_pending", "cod_collected"] }, created_at: { $gte: dayStart } } },
      { $lookup: { from: "order_adjustments", let: { id: "$_id" }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ["$order_id", "$$id"] }, { $eq: ["$kind", "refund"] }] } } }], as: "refunds" } },
      { $group: { _id: null, total: { $sum: { $subtract: ["$total", { $sum: "$refunds.amount" }] } } } },
    ]).toArray(),
    n({ status: { $in: ["placed", "packed"] } }),
    n({ status: "placed" }),
    n({ status: "pending_confirmation" }),
    lateOrderIds(),
    n({ status: "out_for_delivery" }),
    n({ status: "pending_payment" }),
    n({ payment_status: "refund_pending" }),
    n({ status: "pending_payment", payment_method: "upi", upi_reference: { $ne: null } }),
    lowStockList(),
    (await col("support_messages")).countDocuments({ status: "open" }),
    orders.find({}).sort({ created_at: -1 }).limit(8).toArray(),
  ]);
  const [settings, areaDocs] = await Promise.all([getSettings(), (await col("delivery_areas")).find({ active: true }).toArray()]);
  return {
    ordersToday, revenueToday: revenueAgg[0]?.total ?? 0, toFulfil, newOrders, toConfirm, lateOrders: late.length, outForDelivery,
    awaitingPayment, refundsPending, upiToCheck, lowStockCount: lowStock.length, openMessages,
    recent: await hydrateOrders(recentRows), lowStock: lowStock.slice(0, 10), notificationSetup: notificationSetup(),
    supportGaps: supportGaps(settings),
    legalGaps: legalGaps(settings),
    areaMismatches: serviceAreaMismatches(areaDocs.map((d) => toArea({ id: d._id, ...d }))),
  };
}
