import "server-only";
import { ObjectId } from "mongodb";
import { col, isDuplicateKey, labelStockChange, tx, type Tx } from "../db";
import { addOrderEvent, markOrderPaidTx } from "../stock";
import { scheduleOrderNotification } from "../notify/whatsapp";
import { CACHE_TAGS, invalidate } from "../cache";

const confirmedOnPayment = (orderId: string | null | undefined, result: string) => {
  // A late payment re-takes stock: drop the cached catalogue so the shop shows it right away.
  // (Date/slot of a late-paid order is validated inside mark_order_paid, in the same transaction.)
  if (result === "paid_late") invalidate(CACHE_TAGS.catalog);
  if (orderId && (result === "paid" || result === "paid_late")) scheduleOrderNotification(orderId, "confirmed");
};

export type PaymentProvider = "razorpay" | "mock";

export interface NormalisedPaymentEvent {
  provider: PaymentProvider;
  eventId: string; // unique per delivery (webhook event id)
  type: "payment.captured" | "payment.failed" | "other";
  rawType: string;
  providerOrderId: string | null;
  paymentId: string | null;
  amount: number | null;
  orderId?: string | null; // our order id when the provider echoes it
  /** payment_link.paid: the link id, our order number (reference_id) and what Razorpay says was paid. */
  paymentLink?: { id: string | null; referenceId: string | null; amountPaid: number | null; status: string | null } | null;
  currency?: string | null;
  paymentStatus?: string | null;
  payload: unknown;
}

export type ProcessResult =
  | "duplicate"
  | "ignored"
  | "order_not_found"
  | "failed_recorded"
  | "paid"
  | "already_processed"
  | "paid_late"
  | "refund_required"
  | "amount_mismatch"
  /** The payment id was already recorded for a different order: not applied (needs review). */
  | "payment_reused"
  /** A second, different payment for an order that was already paid: flagged for refund. */
  | "duplicate_payment";

/**
 * Single entry point for webhook-style payment events. Stores the event once
 * (duplicates return "duplicate"), then updates the order inside the same transaction.
 */
export async function processPaymentEvent(ev: NormalisedPaymentEvent): Promise<ProcessResult> {
  let paidOrder: string | null = null;
  let result: ProcessResult;
  try {
    result = await tx(async (t): Promise<ProcessResult> => {
      const so = { session: t.session };
      paidOrder = null;
      const events = await col("payment_events");
      if (await events.findOne({ provider: ev.provider, event_id: ev.eventId }, so)) return "duplicate";
      const eventRowId = new ObjectId();
      await events.insertOne(
        { _id: eventRowId, provider: ev.provider, event_id: ev.eventId, event_type: ev.rawType, payload: ev.payload, result: null, received_at: new Date() },
        so,
      );

      const finish = async (r: ProcessResult) => {
        await events.updateOne({ _id: eventRowId }, { $set: { result: r } }, so);
        return r;
      };

      if (ev.type === "other" || !ev.paymentId) return finish("ignored");

      const orders = await col("orders");
      let orderId: string | undefined;
      if (ev.paymentLink) {
        // Payment Link: the link must belong to one of our link orders, be fully paid in INR by a
        // captured payment, and the amounts must agree (markOrderPaid also checks the order total).
        const l = ev.paymentLink;
        if (l.status !== "paid" || ev.paymentStatus !== "captured" || (ev.currency && ev.currency !== "INR")) return finish("ignored");
        if (l.amountPaid === null || ev.amount === null || l.amountPaid !== ev.amount) return finish("amount_mismatch");
        const o = await orders.findOne(
          { payment_method: "razorpay_link", ...(l.id ? { razorpay_payment_link_id: l.id } : { order_number: l.referenceId ?? "" }) },
          { ...so, projection: { _id: 1 } },
        );
        orderId = o?._id;
      } else {
        // Checkout payment: the signature already proves the event is Razorpay's; also require the
        // payment itself to be a captured INR payment (defence in depth, as for payment links above).
        if (ev.type === "payment.captured" && ((ev.currency && ev.currency !== "INR") || (ev.paymentStatus && ev.paymentStatus !== "captured"))) {
          return finish("ignored");
        }
        const o = ev.orderId
          ? await orders.findOne({ _id: ev.orderId }, { ...so, projection: { _id: 1 } })
          : ev.providerOrderId ? await orders.findOne({ razorpay_order_id: ev.providerOrderId }, { ...so, projection: { _id: 1 } }) : null;
        orderId = o?._id;
      }
      if (!orderId) return finish("order_not_found");

      if (ev.type === "payment.failed") {
        const o = (await orders.findOne({ _id: orderId }, so))!;
        await addOrderEvent(t, orderId, o.status, `Payment attempt failed (${ev.paymentId}). Customer can retry until the reservation expires.`);
        return finish("failed_recorded");
      }

      labelStockChange(t, "late_payment", { orderId }); // only a late payment re-takes stock
      const r = await markOrderPaidTx(t, orderId, ev.provider, ev.providerOrderId, ev.paymentId, ev.amount ?? 0, "webhook");
      paidOrder = orderId;
      return finish(r as ProcessResult);
    });
  } catch (e) {
    // The same webhook delivered twice at the same moment: the other delivery recorded it.
    if (isDuplicateKey(e, "payment_events_provider_event_id_key")) return "duplicate";
    throw e;
  }
  confirmedOnPayment(paidOrder, result);
  return result;
}

/** Used by the client-side "verify" call after the server has independently confirmed the payment. */
type VerifiedPayment = { orderId: string; provider: PaymentProvider; providerOrderId: string; paymentId: string; amount: number };

/** markOrderPaid on an open transaction (the caller may already hold the order). Call afterPaymentApplied after commit. */
export async function applyVerifiedPayment(t: Tx, args: VerifiedPayment): Promise<ProcessResult> {
  labelStockChange(t, "late_payment", { orderId: args.orderId }); // only a late payment re-takes stock
  return (await markOrderPaidTx(t, args.orderId, args.provider, args.providerOrderId, args.paymentId, args.amount, "client_verify")) as ProcessResult;
}

/** Cache + customer notification once a payment has been committed. */
export const afterPaymentApplied = confirmedOnPayment;

export async function markPaidFromVerifiedPayment(args: VerifiedPayment): Promise<ProcessResult> {
  const run = () => tx((t) => applyVerifiedPayment(t, args));
  let result: ProcessResult;
  try {
    result = await run();
  } catch (e) {
    // The webhook recorded the same payment at the same moment: run again, it is now "already processed".
    if (!isDuplicateKey(e, "payments_provider_payment_id_key")) throw e;
    result = await run();
  }
  confirmedOnPayment(args.orderId, result);
  return result;
}

/** Normalise a Razorpay webhook body. */
export function normaliseRazorpayEvent(body: {
  event?: string;
  payload?: {
    payment?: { entity?: { id?: string; order_id?: string; amount?: number; status?: string; currency?: string } };
    order?: { entity?: { id?: string } };
    payment_link?: { entity?: { id?: string; reference_id?: string; amount_paid?: number; status?: string } };
  };
}, eventId: string): NormalisedPaymentEvent {
  const p = body.payload?.payment?.entity;
  const link = body.payload?.payment_link?.entity;
  const rawType = body.event ?? "unknown";
  const type =
    rawType === "payment.captured" || rawType === "order.paid" || rawType === "payment_link.paid"
      ? "payment.captured"
      : rawType === "payment.failed"
        ? "payment.failed"
        : "other";
  return {
    paymentLink: rawType === "payment_link.paid"
      ? { id: link?.id ?? null, referenceId: link?.reference_id ?? null, amountPaid: typeof link?.amount_paid === "number" ? link.amount_paid : null, status: link?.status ?? null }
      : null,
    currency: p?.currency ?? null,
    paymentStatus: p?.status ?? null,
    provider: "razorpay",
    eventId,
    type,
    rawType,
    providerOrderId: p?.order_id ?? body.payload?.order?.entity?.id ?? null,
    paymentId: p?.id ?? null,
    amount: typeof p?.amount === "number" ? p.amount : null,
    payload: body,
  };
}

