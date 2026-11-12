import "server-only";
import type { Order } from "@freshbasket/shared";
import { col } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { cancelOrder } from "../orders";
import { cancelPaymentLinkAtRazorpay, createPaymentLink } from "./razorpay";
import { trackUrlFor } from "./start";

/**
 * Creates (once) the Razorpay Payment Link for an order paid by link, for exactly the order total
 * stored in the database. Returns the link URL, or null when not applicable.
 * The order is marked paid only by the verified `payment_link.paid` webhook — never by the link itself.
 */
export async function ensurePaymentLink(order: Order): Promise<string | null> {
  if (order.paymentMethod !== "razorpay_link" || order.status !== "pending_payment" || order.paymentStatus !== "pending") return null;
  const orders = await col("orders");
  const doc = await orders.findOne({ _id: order.id }, { projection: { razorpay_payment_link_url: 1, reservation_expires_at: 1 } });
  const stored = doc ? { url: doc.razorpay_payment_link_url, expires: doc.reservation_expires_at } : null;
  if (stored?.url) return stored.url;
  if (env.payments.online !== "razorpay") throw new HttpError(503, "Online payment links aren't configured.");

  // Only one request creates the link: claim it with a placeholder id (a retry or double tap waits for
  // the first one instead of creating a second link or cancelling the order). A claim older than a minute
  // is from a request that died and can be taken over.
  const nowMs = Date.now();
  const claim = `creating:${nowMs}:${order.id}`;
  const current = await orders.findOne({ _id: order.id }, { projection: { razorpay_payment_link_id: 1 } });
  const stale = (() => {
    const m = /^creating:(\d+):/.exec(current?.razorpay_payment_link_id ?? "");
    return m ? Number(m[1]) < nowMs - 60_000 : false;
  })();
  const claimed = await orders.updateOne(
    {
      _id: order.id, status: "pending_payment", payment_status: "pending", razorpay_payment_link_url: null,
      razorpay_payment_link_id: current?.razorpay_payment_link_id === undefined || current?.razorpay_payment_link_id === null ? null : stale ? current.razorpay_payment_link_id : "__never__",
    },
    { $set: { razorpay_payment_link_id: claim } },
  );
  if (claimed.modifiedCount !== 1) {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const s2 = await orders.findOne({ _id: order.id }, { projection: { razorpay_payment_link_url: 1, status: 1 } });
      if (s2?.razorpay_payment_link_url) return s2.razorpay_payment_link_url;
      if (s2?.status !== "pending_payment") break;
    }
    throw new HttpError(503, "Your payment link is still being created. Please try again in a moment.");
  }

  // The link expires with the stock hold (Razorpay needs at least 15 minutes from now).
  const expireBy = Math.max(
    Math.floor((stored?.expires?.getTime() ?? Date.now() + 24 * 3600_000) / 1000),
    Math.floor(Date.now() / 1000) + 20 * 60,
  );
  let link: Awaited<ReturnType<typeof createPaymentLink>>;
  try {
    link = await createPaymentLink({
      amount: order.total,
      orderNumber: order.orderNumber,
      orderId: order.id,
      description: `Order ${order.orderNumber}`,
      customer: { name: order.address.fullName, contact: `+91${order.address.phone}` },
      callbackUrl: trackUrlFor(order.id),
      expireBy,
    });
    if (link.amount !== order.total) throw new Error(`Payment link amount ${link.amount} != order total ${order.total}`);
  } catch (e) {
    console.error("[razorpay] payment link failed", e);
    // Cancel first while the claim is still held, so no other request starts a link for this order.
    await cancelOrder(order.id, "system", "Could not create the payment link");
    throw new HttpError(502, "We couldn't create the payment link. Your order was cancelled — please try again or choose another payment method.", "ORDER_CANCELLED");
  }
  const saved = await orders.updateOne(
    { _id: order.id, razorpay_payment_link_id: claim, status: "pending_payment" },
    { $set: { razorpay_payment_link_id: link.id, razorpay_payment_link_url: link.short_url } },
  );
  if (saved.modifiedCount !== 1) {
    // The order was cancelled (or expired) while the link was being created: switch the new link off.
    await cancelPaymentLinkAtRazorpay(link.id).catch((e) => console.error("[razorpay] cancel orphan link failed", link.id, e));
    return null;
  }
  return (await orders.findOne({ _id: order.id }, { projection: { razorpay_payment_link_url: 1 } }))?.razorpay_payment_link_url ?? null;
}
