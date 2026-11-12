import "server-only";
import { after } from "next/server";
import { col } from "../db";
import { env } from "../env";
import { cancelPaymentLinkAtRazorpay } from "./razorpay";

/**
 * When a payment-link order is cancelled, cancel its Razorpay Payment Link too, so the link still
 * sitting in the customer's WhatsApp can't take money for a cancelled order. Runs after the response;
 * failures are logged only (an unpaid link also expires on its own).
 */
export function cancelPaymentLinkFor(orderId: string) {
  const run = async () => {
    try {
      const orders = await col("orders");
      const d = await orders.findOne({ _id: orderId }, { projection: { razorpay_payment_link_id: 1, payment_method: 1, payment_status: 1 } });
      const o = d ? { link: d.razorpay_payment_link_id, method: d.payment_method, payment_status: d.payment_status } : null;
      if (!o?.link || o.link.startsWith("creating:") || o.method !== "razorpay_link" || o.payment_status === "paid") return;
      await orders.updateOne({ _id: orderId }, { $set: { razorpay_payment_link_url: null } });
      if (env.payments.online === "razorpay") await cancelPaymentLinkAtRazorpay(o.link);
    } catch (e) {
      console.error("[razorpay] cancel payment link failed", orderId, e);
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
