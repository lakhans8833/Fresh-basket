import "server-only";
import { formatINR, type AdminAdjustmentInput } from "@freshbasket/shared";
import { col, labelStockChange, lockDoc, newId, tx } from "../db";
import { addOrderEvent, takeStock } from "../stock";
import { conflict, notFound } from "../http";
import { adminGetOrder } from "./orders";

/**
 * After delivery, items that were missing, damaged, spoiled or wrong are put right with a refund or a
 * replacement (returns policy §3). Rules:
 * - only for delivered orders;
 * - an item can't be claimed for more than was delivered (over all records together);
 * - a refund is at most the value of the chosen items, and all refunds together at most what was paid;
 * - refunds only once the money was actually received (paid online / cash collected).
 * Who may do what is decided by the route (refunds: admin only).
 */
export async function adminAddAdjustment(orderId: string, input: AdminAdjustmentInput, actorId: string) {
  await tx(async (t) => {
    const so = { session: t.session };
    labelStockChange(t, "order_adjustment", { orderId, actorId });
    await lockDoc(t, "orders", orderId);
    const o = await (await col("orders")).findOne({ _id: orderId }, so);
    if (!o) throw notFound();
    if (o.status !== "delivered") throw conflict("Refunds and replacements are recorded once the order is delivered. Before that, cancel or edit the order instead.");
    if (input.kind === "refund" && !["paid", "cod_collected"].includes(o.payment_status)) {
      throw conflict(
        o.payment_status === "cod_pending"
          ? "Record the cash as collected first (if the customer paid less at the door, record what they paid and refund nothing)."
          : "This order has no payment to refund.",
      );
    }

    const lines = await (await col("order_items")).find({ order_id: orderId }, so).toArray();
    const byId = new Map(lines.map((l) => [l._id, l]));
    const previous = (await (await col("order_adjustments")).find({ order_id: orderId }, so).toArray()).map((p) => ({
      kind: p.kind, amount: p.amount, items: (Array.isArray(p.items) ? p.items : []) as { itemId: string; quantity: number }[],
    }));
    const claimed = new Map<string, number>();
    for (const p of previous) for (const it of p.items) claimed.set(it.itemId, (claimed.get(it.itemId) ?? 0) + it.quantity);

    const merged = new Map<string, number>();
    for (const it of input.items) merged.set(it.itemId, (merged.get(it.itemId) ?? 0) + it.quantity);
    let itemsValue = 0;
    const snapshot: { itemId: string; name: string; label: string; quantity: number }[] = [];
    for (const [itemId, qty] of merged) {
      const line = byId.get(itemId);
      if (!line) throw conflict("That item isn't part of this order.");
      const left = line.quantity - (claimed.get(itemId) ?? 0);
      if (qty > left) {
        throw conflict(
          left <= 0
            ? `${line.product_name} (${line.variant_label}) has already been refunded or replaced in full.`
            : `Only ${left} × ${line.product_name} (${line.variant_label}) can still be refunded or replaced.`,
        );
      }
      itemsValue += line.unit_price * qty;
      snapshot.push({ itemId, name: line.product_name, label: line.variant_label, quantity: qty });
    }

    if (input.kind === "refund") {
      // What the customer actually paid for these items: their share after the order's coupon discount.
      const paidForItems = o.subtotal > 0 ? Math.floor((itemsValue * (o.subtotal - o.discount)) / o.subtotal) : itemsValue;
      if (input.amount > paidForItems) {
        throw conflict(
          `A refund for these items can be at most ${formatINR(paidForItems)}${o.discount ? ` (their price less their share of the ${formatINR(o.discount)} discount)` : ""}.`,
        );
      }
      const refunded = previous.filter((p) => p.kind === "refund").reduce((s, p) => s + p.amount, 0);
      if (refunded + input.amount > o.total) {
        throw conflict(`Refunds can't add up to more than the ${formatINR(o.total)} paid (${formatINR(refunded)} already recorded).`);
      }
    }

    if (input.kind === "replacement") {
      // A replacement sends the goods again: they leave the shop's stock (same lock order as checkout).
      const take = snapshot
        .map((s) => ({ ...s, variantId: byId.get(s.itemId)!.variant_id }))
        .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));
      if (take.some((x) => !x.variantId)) throw conflict("A pack in this order no longer exists in the catalogue — record a refund instead.");
      for (const x of take) {
        const ok = await takeStock(t, x.variantId!, x.quantity, false, x.label);
        if (!ok) throw conflict(`Not enough ${x.name} (${x.label}) in stock for a replacement. Restock it in Inventory first, or record a refund.`);
      }
    }

    await (await col("order_adjustments")).insertOne(
      {
        _id: newId(), order_id: orderId, kind: input.kind, items: snapshot, amount: input.kind === "refund" ? input.amount : 0, reason: input.reason,
        status: "pending", created_by: `admin:${actorId}`, created_at: new Date(), done_by: null, done_at: null,
      },
      so,
    );
    const what = snapshot.map((s) => `${s.quantity} × ${s.name} (${s.label})`).join(", ");
    await addOrderEvent(
      t, orderId, "delivered",
      input.kind === "refund" ? `Refund of ${formatINR(input.amount)} for ${what}: ${input.reason}` : `Replacement for ${what}: ${input.reason}`,
      `admin:${actorId}`,
    );
  });
  return adminGetOrder(orderId);
}

/** Refund sent / replacement delivered. */
export async function adminCompleteAdjustment(orderId: string, adjustmentId: string, actorId: string) {
  await tx(async (t) => {
    const so = { session: t.session };
    labelStockChange(t, "order_adjustment", { orderId, actorId });
    const adj = await col("order_adjustments");
    await lockDoc(t, "order_adjustments", adjustmentId);
    const a = await adj.findOne({ _id: adjustmentId, order_id: orderId }, so);
    if (!a) throw notFound();
    if (a.status === "done") return; // already done: nothing to change
    await adj.updateOne({ _id: adjustmentId }, { $set: { status: "done", done_by: `admin:${actorId}`, done_at: new Date() } }, so);
    await addOrderEvent(t, orderId, "delivered", a.kind === "refund" ? `Refund of ${formatINR(a.amount)} sent` : "Replacement delivered", `admin:${actorId}`);
  });
  return adminGetOrder(orderId);
}

export async function adjustmentKind(orderId: string, adjustmentId: string): Promise<string | null> {
  const r = await (await col("order_adjustments")).findOne({ _id: adjustmentId, order_id: orderId }, { projection: { kind: 1 } });
  return r?.kind ?? null;
}
