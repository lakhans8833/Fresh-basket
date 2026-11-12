import "server-only";
import { addDays, istDateString } from "@freshbasket/shared";
import { col } from "../db";
import type { OrderDoc } from "../schema";

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

/** Orders that count as sales: same rule as "Revenue today" on the dashboard. */
const isSale = (o: OrderDoc) => !["cancelled", "pending_confirmation", "pending_payment"].includes(o.status) && ["paid", "cod_pending", "cod_collected"].includes(o.payment_status);
/** Orders that were really placed (not abandoned online payments, not cancelled). */
const isPlaced = (o: OrderDoc) => !["cancelled", "pending_payment"].includes(o.status);

export interface Analytics {
  days: number;
  /** One row per India-time day, oldest first, including days without orders. */
  daily: { date: string; sales: number; orders: number }[];
  totals: { sales: number; orders: number; avgOrder: number; items: number };
  previous: { sales: number; orders: number };
  statuses: { status: string; count: number }[];
  topProducts: { name: string; quantity: number; sales: number }[];
  areas: { pincode: string; name: string; orders: number; sales: number }[];
}

/** Read-only sales figures for the dashboard charts (whole India-time days; today included). */
export async function adminAnalytics(days: AnalyticsRange): Promise<Analytics> {
  const today = istDateString(new Date());
  const from = addDays(today, -(days - 1));
  const prevFrom = addDays(from, -days);
  const start = new Date(`${prevFrom}T00:00:00+05:30`);
  const orders = await (await col("orders")).find({ created_at: { $gte: start } }).toArray();
  const ids = orders.map((o) => o._id);
  const refunds = await (await col("order_adjustments")).find({ order_id: { $in: ids }, kind: "refund" }).toArray();
  const items = await (await col("order_items")).find({ order_id: { $in: ids } }).toArray();
  const areaNames = new Map<string, { name: string; active: boolean }>();
  for (const a of await (await col("delivery_areas")).find({}).toArray()) {
    const cur = areaNames.get(a.pincode);
    if (!cur || (!cur.active && a.active)) areaNames.set(a.pincode, { name: a.area_name, active: a.active });
  }

  const refundBy = new Map<string, number>();
  const refundedQty = new Map<string, number>(); // order item id → packs refunded after delivery
  for (const r of refunds) {
    refundBy.set(r.order_id, (refundBy.get(r.order_id) ?? 0) + r.amount);
    for (const e of (Array.isArray(r.items) ? r.items : []) as { itemId?: string; quantity?: number }[]) {
      if (e?.itemId) refundedQty.set(String(e.itemId), (refundedQty.get(String(e.itemId)) ?? 0) + Number(e.quantity ?? 0));
    }
  }
  const net = (o: OrderDoc) => o.total - (refundBy.get(o._id) ?? 0);
  const dayOf = (o: OrderDoc) => istDateString(o.created_at);
  const inRange = orders.filter((o) => dayOf(o) >= from && dayOf(o) <= today);
  const inPrev = orders.filter((o) => dayOf(o) >= prevFrom && dayOf(o) < from);

  const daily = Array.from({ length: days }, (_, i) => addDays(from, i)).map((date) => {
    const mine = inRange.filter((o) => dayOf(o) === date);
    return { date, sales: mine.filter(isSale).reduce((s, o) => s + net(o), 0), orders: mine.filter(isPlaced).length };
  });
  const saleIds = new Set(inRange.filter(isSale).map((o) => o._id));
  const keptQty = (i: { _id: string; quantity: number }) => Math.max(i.quantity - (refundedQty.get(i._id) ?? 0), 0);
  const saleItems = items.filter((i) => saleIds.has(i.order_id));
  const sales = inRange.filter(isSale).reduce((s, o) => s + net(o), 0);
  const nSales = saleIds.size;

  const statusCount = new Map<string, number>();
  for (const o of inRange) if (o.status !== "pending_payment") statusCount.set(o.status, (statusCount.get(o.status) ?? 0) + 1);

  const byProduct = new Map<string, { quantity: number; sales: number }>();
  for (const i of saleItems) {
    const q = keptQty(i);
    const cur = byProduct.get(i.product_name) ?? { quantity: 0, sales: 0 };
    byProduct.set(i.product_name, { quantity: cur.quantity + q, sales: cur.sales + i.unit_price * q });
  }

  const byArea = new Map<string, { name: string; orders: number; sales: number }>();
  for (const o of inRange.filter(isPlaced)) {
    const pin = o.address?.pincode || "—";
    const cur = byArea.get(pin) ?? { name: areaNames.get(pin)?.name ?? o.address?.city ?? "", orders: 0, sales: 0 };
    cur.orders += 1;
    if (isSale(o)) cur.sales += net(o);
    byArea.set(pin, cur);
  }

  return {
    days,
    daily,
    totals: { sales, orders: inRange.filter(isPlaced).length, items: saleItems.reduce((s, i) => s + keptQty(i), 0), avgOrder: nSales ? Math.round(sales / nSales) : 0 },
    previous: { sales: inPrev.filter(isSale).reduce((s, o) => s + net(o), 0), orders: inPrev.filter(isPlaced).length },
    statuses: [...statusCount].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count),
    topProducts: [...byProduct].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.sales - a.sales || b.quantity - a.quantity).slice(0, 6),
    areas: [...byArea].map(([pincode, v]) => ({ pincode, ...v })).sort((a, b) => b.orders - a.orders || b.sales - a.sales).slice(0, 6),
  };
}
