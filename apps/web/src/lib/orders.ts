import "server-only";
import { MAX_ADDRESSES } from "./account";
import { createHash } from "node:crypto";
import {
  addDays, canCustomerCancel, istDateString, pincodeStateMessage, PREPAID_METHODS, stateMatchesPincode,
  type Order, type OrderAdjustment, type OrderStatus, type PaymentMethod, type PaymentStatus, type PlaceOrderInput, type WhatsAppOrderInput, NO_SLOT_LABEL, MAX_QTY_PER_LINE, formatINR } from "@freshbasket/shared";
import { col, isDuplicateKey, labelStockChange, lockKey, newId, tx, type Tx } from "./db";
import type { AddressDoc, OrderDoc } from "./schema";
import { addOrderEvent, cancelOrderTx, nextOrderNumber, releaseExpiredReservations, takeStock } from "./stock";
import { loadVariantRows } from "./quote";
import { CACHE_TAGS, invalidate } from "./cache";
import { env } from "./env";
import { conflict, badRequest, notFound, HttpError } from "./http";
import { buildQuote, quoteMessages } from "./quote";
import { lockAndCheckSlot } from "./delivery";
import { getSettings, supportedPaymentMethods, whatsappPaymentMethods } from "./settings";
import { retryFailedNotifications, scheduleOrderNotification } from "./notify/whatsapp";
import { cancelPaymentLinkFor } from "./payments/link-cancel";

export type OrderRow = OrderDoc;

/** Adds items, history and adjustments to order documents (three queries for any number of orders). */
export async function hydrateOrders(rows: OrderDoc[], t?: Tx): Promise<Order[]> {
  if (rows.length === 0) return [];
  const o = t ? { session: t.session } : undefined;
  const ids = rows.map((r) => r._id);
  const items = await (await col("order_items")).find({ order_id: { $in: ids } }, o).sort({ product_name: 1 }).toArray();
  const events = await (await col("order_events")).find({ order_id: { $in: ids } }, o).sort({ created_at: 1, _id: 1 }).toArray();
  const adjustments = await (await col("order_adjustments")).find({ order_id: { $in: ids } }, o).sort({ created_at: 1 }).toArray();
  return rows.map((r) => ({
    id: r._id,
    orderNumber: r.order_number,
    status: r.status as OrderStatus,
    paymentMethod: r.payment_method as PaymentMethod,
    paymentStatus: r.payment_status as PaymentStatus,
    subtotal: r.subtotal,
    discount: r.discount,
    couponCode: r.coupon_code,
    deliveryFee: r.delivery_fee,
    total: r.total,
    deliveryDate: r.delivery_date,
    slotLabel: r.slot_label,
    address: r.address,
    customerNote: r.customer_note,
    unavailableItems: r.unavailable_item_preference ?? null,
    reservationExpiresAt: r.reservation_expires_at ? r.reservation_expires_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    channel: r.channel ?? "web",
    upiReference: r.upi_reference ?? null,
    // The link is only useful while the order still waits for payment.
    paymentLinkUrl: r.payment_status === "pending" ? (r.razorpay_payment_link_url ?? null) : null,
    whatsappUpdates: Boolean(r.whatsapp_updates),
    items: items
      .filter((i) => i.order_id === r._id)
      .map((i) => ({
        id: i._id, variantId: i.variant_id, productId: i.product_id, productName: i.product_name, variantLabel: i.variant_label,
        unitPrice: i.unit_price, quantity: i.quantity, lineTotal: i.line_total, imageUrl: i.image_url,
      })),
    events: events
      .filter((e) => e.order_id === r._id)
      .map((e) => ({ status: e.status as OrderStatus, note: e.note, createdAt: e.created_at.toISOString() })),
    adjustments: adjustments
      .filter((a) => a.order_id === r._id)
      .map((a) => ({
        id: a._id, kind: a.kind, items: a.items as OrderAdjustment["items"], amount: a.amount, reason: a.reason, status: a.status,
        createdAt: a.created_at.toISOString(), doneAt: a.done_at ? a.done_at.toISOString() : null,
      })),
  }));
}

/* ------------------------------------------------------------------ */
/* Customer reads (own orders only)                                    */
/* ------------------------------------------------------------------ */

export async function listMyOrders(userId: string, limit = 50): Promise<Order[]> {
  const rows = await (await col("orders")).find({ user_id: userId }).sort({ created_at: -1 }).limit(limit).toArray();
  return hydrateOrders(rows);
}

export async function getMyOrder(userId: string, orderId: string): Promise<Order | null> {
  const r = await (await col("orders")).findOne({ _id: orderId, user_id: userId });
  if (!r) return null;
  const [o] = await hydrateOrders([r]);
  return o ?? null;
}

/** Privileged read used by the payment page when opened with a signed pay token. */
export async function getOrderById(orderId: string, t?: Tx): Promise<(Order & { userId: string | null; razorpayOrderId: string | null }) | null> {
  const r = await (await col("orders")).findOne({ _id: orderId }, t ? { session: t.session } : undefined);
  if (!r) return null;
  const [o] = await hydrateOrders([r], t);
  return o ? { ...o, userId: r.user_id, razorpayOrderId: r.razorpay_order_id } : null;
}

/* ------------------------------------------------------------------ */
/* Place order                                                         */
/* ------------------------------------------------------------------ */

type AddressSnapshot = Order["address"];

export class OrderRejected extends HttpError {
  constructor(message: string, public messages: Record<string, string>) {
    super(409, message, "ORDER_REJECTED", { messages });
  }
}

/** Before a checkout: give abandoned holds back, but never fail the shopper's order because of it. */
async function releaseExpiredQuietly(): Promise<void> {
  await releaseExpired().catch((e) => console.error("[orders] releasing expired holds failed", e instanceof Error ? e.message : e));
}

/** Write conflicts are retried by tx() itself; this keeps the old call sites unchanged. */
async function retryOnDeadlock<T>(fn: () => Promise<T>): Promise<T> {
  return fn();
}

export async function releaseExpired(): Promise<number> {
  const n = await releaseExpiredReservations("hold_expired");
  // Stock came back: drop the cached catalogue (this also runs from GET requests, e.g. Admin → Orders).
  if (n > 0) invalidate(CACHE_TAGS.catalog);
  return n;
}

/**
 * Release expired holds before showing stock or slots to shoppers, at most once a minute per server
 * instance. Otherwise an abandoned unpaid order keeps its items "out of stock" (and its slot place)
 * until someone places an order, an admin page loads, or the daily cron runs. Never throws.
 */
let lastRelease = 0;
let releasing: Promise<unknown> | null = null;
export async function releaseExpiredSoon(): Promise<void> {
  if (releasing) return void (await releasing.catch(() => undefined));
  if (Date.now() - lastRelease < 60_000) return;
  lastRelease = Date.now();
  releasing = Promise.all([
    releaseExpired().catch((e) => console.error("[orders] releasing expired holds failed", e instanceof Error ? e.message : e)),
    retryFailedNotifications(), // WhatsApp updates that failed earlier get another try
  ]);
  try {
    await releasing;
  } finally {
    releasing = null;
  }
}

/** How long stock is held for orders paid by UPI (checked by staff) or a payment link. */
export const MANUAL_PAYMENT_HOLD_MINUTES = 24 * 60;
/**
 * Guests (no account) get a shorter hold and at most 2 unpaid UPI/link orders per mobile number,
 * so nobody can block the shop's stock with fake unpaid orders. A payment confirmed after the hold
 * still re-reserves the stock (or is flagged for refund if it's gone).
 */
export const GUEST_PAYMENT_HOLD_MINUTES = 3 * 60;
/** Open (unpaid or unconfirmed) guest orders allowed per mobile number, so fake orders can't block stock. */
const GUEST_OPEN_LIMIT = 2;
/** WhatsApp cash orders the store hasn't confirmed within this time are cancelled and their stock released. */
export const CONFIRM_HOLD_MINUTES = 24 * 60;
/** Guests (no account, unverified mobile) get a shorter wait, so fake orders can't hold stock for long. */
export const GUEST_CONFIRM_HOLD_MINUTES = 12 * 60;
/** Most unconfirmed guest orders allowed shop-wide at once (stops a flood of fake orders with random numbers). */
const GUEST_UNCONFIRMED_SHOP_LIMIT = 40;

function holdMinutesFor(method: PaymentMethod): number | null {
  if (method === "cod") return null;
  if (method === "upi" || method === "razorpay_link") return MANUAL_PAYMENT_HOLD_MINUTES;
  return env.payments.reservationMinutes;
}

function orderFingerprint(parts: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

interface CoreOrder {
  userId: string | null;
  address: AddressSnapshot;
  items: PlaceOrderInput["items"];
  couponCode: string | null | undefined;
  paymentMethod: PaymentMethod;
  channel: "web" | "whatsapp";
  deliveryDate: string;
  customerNote: string | null | undefined;
  unavailableItems: "call" | "remove";
  idempotencyKey: string;
  fingerprint: string;
  whatsappUpdates: boolean;
  /** Locks and checks the delivery slot (after the stock rows are locked). null = no slot (WhatsApp orders). */
  slot: ((t: Tx) => Promise<{ id: string; label: string }>) | null;
  /** Taken before the transaction (a counter, like the old SQL sequence). */
  orderNumber: string;
  /** Override the stock hold for prepaid methods (minutes). */
  holdMinutes?: number;
  /** Cash-on-delivery orders that the store must confirm first (WhatsApp orders). Stock is still reserved. */
  needsConfirmation?: boolean;
  /** Total the customer was shown (paise); a different server total refuses the order (PRICE_CHANGED). */
  expectedTotal?: number;
}

/**
 * Inside a transaction: server-side quote with locked rows, guarded stock take, order + items +
 * coupon + history. Prepaid methods start as "pending_payment" (stock held), COD as "placed"
 * (or "pending_confirmation" for WhatsApp orders, until staff confirm them).
 */
async function insertOrder(t: Tx, o: CoreOrder): Promise<string> {
  const so = { session: t.session };
  const ctx = await buildQuote(
    { items: o.items, couponCode: o.couponCode, pincode: o.address.pincode },
    { userId: o.userId ?? undefined, t, lock: true, deliveryRequired: true },
  );
  if (!ctx.quote.ok) {
    throw new OrderRejected("Some items in your basket need attention.", quoteMessages(ctx.quote));
  }
  // Prices, delivery fees and coupons can change between the shopper's last quote and this moment (the
  // store edits vegetable prices daily). Never place an order at a total the customer didn't see.
  if (o.expectedTotal !== undefined && ctx.quote.total !== o.expectedTotal) {
    throw new HttpError(409, `The total changed to ${formatINR(ctx.quote.total)} (prices or delivery charges were updated). Please check your order and place it again.`, "PRICE_CHANGED", { total: ctx.quote.total, expectedTotal: o.expectedTotal });
  }
  const slot = o.slot ? await o.slot(t) : null;

  const prepaid = PREPAID_METHODS.includes(o.paymentMethod);
  const firstStatus = prepaid ? "pending_payment" : o.needsConfirmation ? "pending_confirmation" : "placed";
  const hold = o.needsConfirmation && !prepaid
    ? (o.userId ? CONFIRM_HOLD_MINUTES : GUEST_CONFIRM_HOLD_MINUTES)
    : o.holdMinutes !== undefined && o.paymentMethod !== "cod" ? o.holdMinutes : holdMinutesFor(o.paymentMethod);
  const now = new Date();
  const id = newId();
  const holdMinutes = prepaid || firstStatus === "pending_confirmation" ? hold : null;
  const doc: OrderDoc = {
    _id: id, order_number: o.orderNumber, user_id: o.userId, status: firstStatus, payment_method: o.paymentMethod,
    payment_status: prepaid ? "pending" : "cod_pending", subtotal: ctx.quote.subtotal, discount: ctx.quote.discount,
    coupon_id: ctx.couponId, coupon_code: ctx.quote.couponCode, delivery_fee: ctx.quote.deliveryFee, total: ctx.quote.total,
    delivery_date: o.deliveryDate, slot_id: slot?.id ?? null, slot_label: slot?.label ?? NO_SLOT_LABEL, address: o.address,
    customer_note: o.customerNote ?? null, idempotency_key: o.idempotencyKey,
    reservation_expires_at: holdMinutes !== null ? new Date(now.getTime() + holdMinutes * 60_000) : null,
    stock_released: false, razorpay_order_id: null, paid_at: null, cancelled_reason: null, created_at: now, updated_at: now,
    request_fingerprint: o.fingerprint, channel: o.channel, upi_reference: null, upi_reference_at: null,
    razorpay_payment_link_id: null, razorpay_payment_link_url: null, whatsapp_updates: o.whatsappUpdates,
    payment_prep_token: null, payment_prep_at: null, unavailable_item_preference: o.unavailableItems,
    owner_key: o.userId ?? "guest",
  };
  await (await col("orders")).insertOne(doc, so);
  labelStockChange(t, "order_placed", { orderId: id });

  const items = await col("order_items");
  for (const line of ctx.quote.lines) {
    const meta = ctx.variants.get(line.variantId)!;
    // Guarded take: from the product's total grams for weight packs, else from the pack itself.
    // Succeeds only if enough stock remains.
    if (!(await takeStock(t, line.variantId, line.quantity))) throw new OrderRejected("An item just went out of stock.", { [line.variantId]: "Out of stock." });
    await items.insertOne(
      {
        _id: newId(), order_id: id, product_id: meta.productId, variant_id: line.variantId, product_name: line.productName,
        variant_label: line.variantLabel, unit_price: line.unitPrice, quantity: line.quantity, line_total: line.lineTotal, image_url: meta.imageUrl,
      },
      so,
    );
  }

  if (ctx.couponId) {
    await (await col("coupon_redemptions")).insertOne({ _id: newId(), coupon_id: ctx.couponId, order_id: id, user_id: o.userId, created_at: now }, so);
    await (await col("coupons")).updateOne({ _id: ctx.couponId }, { $inc: { used_count: 1 } }, so);
  }

  if (o.userId) {
    // Fill the customer's profile name / mobile from their first order if they haven't set them yet.
    const profiles = await col("profiles");
    const p = await profiles.findOne({ _id: o.userId }, so);
    if (p) {
      const set: Record<string, string> = {};
      if (!p.full_name?.trim()) set.full_name = o.address.fullName;
      if (!p.phone?.trim()) set.phone = o.address.phone;
      if (Object.keys(set).length) await profiles.updateOne({ _id: o.userId }, { $set: { ...set, updated_at: now } }, so);
    }
  }

  const holdText = hold === null ? "" : hold >= 120 ? ` (stock held for ${Math.round(hold / 60)} hours)` : ` (stock held for ${hold} minutes)`;
  const note = !prepaid
    ? o.needsConfirmation
      ? "Order saved via WhatsApp — pay on delivery. Waiting for the store to confirm it."
      : `Order placed${o.channel === "whatsapp" ? " via WhatsApp" : ""} — pay on delivery`
    : o.paymentMethod === "upi"
      ? `Waiting for UPI payment — staff confirm it in the bank statement${holdText}`
      : `Waiting for payment${holdText}`;
  await addOrderEvent(t, id, firstStatus, note, "customer");
  return id;
}

const isIdempotencyConflict = (e: unknown) => isDuplicateKey(e, "orders_idempotency_key");
const recently = () => new Date(Date.now() - 2 * 60_000);

/**
 * Creates an order with server-computed totals and reserves stock atomically.
 * - Variant + coupon rows are locked FOR UPDATE; stock is decremented with a guarded UPDATE
 *   (and a CHECK constraint), so concurrent checkouts cannot oversell.
 * - The slot row is locked so slot capacity is enforced.
 * - (user_id, idempotency_key) is unique, so retries return the original order.
 */
/**
 * A retry (same idempotency key, or an identical resubmit) that matches an order which has since been
 * cancelled — e.g. starting the online payment failed — must not look like a successful order (the
 * client would clear the basket). It gets an explicit ORDER_CANCELLED conflict instead; the client
 * keeps the basket and makes a new idempotency key for the customer's next deliberate attempt.
 */
function rejectIfCancelled(r: { order: Order; created: boolean }) {
  if (!r.created && r.order.status === "cancelled") {
    throw new HttpError(409, `Order ${r.order.orderNumber} was cancelled. Your basket is unchanged — please place the order again.`, "ORDER_CANCELLED", {
      orderId: r.order.id,
      orderNumber: r.order.orderNumber,
    });
  }
  return r;
}

export async function placeOrder(userId: string, input: PlaceOrderInput): Promise<{ order: Order; created: boolean }> {
  return rejectIfCancelled(await retryOnDeadlock(() => placeOrderOnce(userId, input)));
}

async function placeOrderOnce(userId: string, input: PlaceOrderInput): Promise<{ order: Order; created: boolean }> {
  const settings = await getSettings();
  const methods = supportedPaymentMethods(settings);
  if (!methods.includes(input.paymentMethod)) {
    throw badRequest("That payment method isn't available right now.");
  }

  // Bound the delivery date to the configured window (IST).
  const today = istDateString(new Date());
  const lastDay = addDays(today, settings.slotDaysAhead - 1);
  if (input.deliveryDate < today || input.deliveryDate > lastDay) throw badRequest("Please choose a delivery date shown at checkout.");

  await releaseExpiredQuietly();

  const orders = await col("orders");
  const existing = await orders.findOne({ user_id: userId, idempotency_key: input.idempotencyKey }, { projection: { _id: 1 } });
  if (existing) return { order: (await getOrderById(existing._id))!, created: false };

  // What is being ordered — identical resubmits within 2 minutes return the first order.
  const fingerprint = orderFingerprint({
    items: [...input.items].map((i) => [i.variantId, i.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    addressId: input.addressId ?? null,
    address: input.address
      ? [input.address.fullName, input.address.phone, input.address.line1, input.address.line2 ?? "", input.address.pincode].map((x) => String(x).trim().toLowerCase())
      : null,
    slot: input.slotId,
    date: input.deliveryDate,
    pay: input.paymentMethod,
    coupon: (input.couponCode ?? "").trim().toUpperCase(),
  });

  const orderNumber = await nextOrderNumber();
  try {
    const result = await tx(async (t): Promise<{ id: string; created: boolean }> => {
      const so = { session: t.session };
      // One order placement at a time per customer, so two simultaneous submits can't both pass the check below.
      await lockKey(t, `place_order:${userId}`);
      const dup = await orders.findOne(
        { user_id: userId, $or: [{ idempotency_key: input.idempotencyKey }, { request_fingerprint: fingerprint, created_at: { $gt: recently() }, status: { $ne: "cancelled" } }] },
        { ...so, sort: { created_at: -1 }, projection: { _id: 1 } },
      );
      if (dup) return { id: dup._id, created: false };

      // Resolve the delivery address (saved address must belong to the user).
      let address: AddressSnapshot;
      if (input.addressId) {
        const a = await (await col("addresses")).findOne({ _id: input.addressId, user_id: userId }, so);
        if (!a) throw badRequest("Saved address not found.");
        if (!stateMatchesPincode(a.state, a.pincode)) {
          throw badRequest(`Your saved address "${a.label}" says ${a.state}, but ${pincodeStateMessage(a.pincode)} Edit the address in My addresses and try again.`);
        }
        address = { label: a.label, fullName: a.full_name, phone: a.phone, line1: a.line1, line2: a.line2, landmark: a.landmark, city: a.city, state: a.state, pincode: a.pincode };
      } else {
        const a = input.address!;
        address = { label: a.label, fullName: a.fullName, phone: a.phone, line1: a.line1, line2: a.line2 ?? null, landmark: a.landmark ?? null, city: a.city, state: a.state, pincode: a.pincode };
        const book = input.saveAddress ? await (await col("addresses")).find({ user_id: userId }, so).toArray() : [];
        // The address book is capped (MAX_ADDRESSES); the order itself never fails because of it.
        if (input.saveAddress && book.length < MAX_ADDRESSES) {
          const norm = (x: string | null | undefined) => String(x ?? "").trim().toLowerCase();
          // Don't save the same address twice (repeat orders to the same place).
          const same = book.some((x) => x.pincode === a.pincode && norm(x.line1) === norm(a.line1) && norm(x.line2) === norm(a.line2)
            && norm(x.full_name) === norm(a.fullName) && x.phone === a.phone);
          if (!same) {
            const doc: AddressDoc = {
              _id: newId(), user_id: userId, label: a.label, full_name: a.fullName, phone: a.phone, line1: a.line1, line2: a.line2 ?? null,
              landmark: a.landmark ?? null, city: a.city, state: a.state, pincode: a.pincode, is_default: book.length === 0, created_at: new Date(),
            };
            await (await col("addresses")).insertOne(doc, so);
          }
        }
      }

      const id = await insertOrder(t, {
        orderNumber,
        userId, address, items: input.items, couponCode: input.couponCode, paymentMethod: input.paymentMethod, channel: "web",
        deliveryDate: input.deliveryDate, customerNote: input.customerNote, unavailableItems: input.unavailableItems ?? "call",
        idempotencyKey: input.idempotencyKey, fingerprint, expectedTotal: input.expectedTotal,
        whatsappUpdates: Boolean(input.whatsappUpdates),
        slot: async (tt) => {
          const slot = await lockAndCheckSlot(tt, input.slotId, input.deliveryDate);
          if (!slot.ok) throw new OrderRejected(slot.reason, { _slot: slot.reason });
          return { id: input.slotId, label: `${slot.rule.label}, ${slot.rule.startTime}–${slot.rule.endTime}` };
        },
      });
      return { id, created: true };
    });
    const order = (await getOrderById(result.id))!;
    if (result.created && order.status === "placed") scheduleOrderNotification(order.id, "confirmed"); // COD: confirmed right away
    return { order, created: result.created };
  } catch (e) {
    // Concurrent retry with the same idempotency key.
    if (isIdempotencyConflict(e)) {
      const again = await orders.findOne({ user_id: userId, idempotency_key: input.idempotencyKey }, { projection: { _id: 1 } });
      if (again) return { order: (await getOrderById(again._id))!, created: false };
    }
    throw e;
  }
}

/**
 * "Order on WhatsApp": saves the order in the database first (server-side totals, stock reserved,
 * idempotent), so the WhatsApp message carries a real order ID and exact amounts. Works signed in
 * (the order appears in the account) or as a guest (tracked by a secret link).
 * Coupons need an account (per-customer limits can't be checked for guests).
 */
export async function placeWhatsAppOrder(userId: string | null, input: WhatsAppOrderInput): Promise<{ order: Order; created: boolean }> {
  return rejectIfCancelled(await retryOnDeadlock(() => placeWhatsAppOrderOnce(userId, input)));
}

async function placeWhatsAppOrderOnce(userId: string | null, input: WhatsAppOrderInput): Promise<{ order: Order; created: boolean }> {
  const settings = await getSettings();
  if (!whatsappPaymentMethods(settings).includes(input.paymentMethod)) {
    throw badRequest("That payment method isn't available right now.");
  }
  if (!userId && input.couponCode) throw badRequest("Sign in to use a coupon, or remove it to order as a guest.");
  const today = istDateString(new Date());
  const slotId = input.slotId ?? null;
  const deliveryDate = input.deliveryDate ?? today;
  if (slotId && (deliveryDate < today || deliveryDate > addDays(today, settings.slotDaysAhead - 1))) {
    throw new OrderRejected("That delivery date is no longer available. Please choose a date and time again.", { _slot: "Choose a delivery date and time again." });
  }
  await releaseExpiredQuietly();

  const cu = input.customer;
  const address: AddressSnapshot = {
    label: "WhatsApp", fullName: cu.name, phone: cu.phone, line1: cu.address, line2: cu.area || null, landmark: null,
    city: cu.city, state: "", pincode: cu.pincode,
  };
  const fingerprint = orderFingerprint({
    items: [...input.items].map((i) => [i.variantId, i.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    phone: cu.phone,
    address: [cu.address, cu.area, cu.pincode].map((x) => String(x ?? "").trim().toLowerCase()),
    pay: input.paymentMethod,
    coupon: (input.couponCode ?? "").trim().toUpperCase(),
    slot: slotId,
    date: slotId ? deliveryDate : null,
  });
  const owner = userId ?? `guest:${cu.phone}`;
  const orders = await col("orders");
  const findSame = (t?: Tx) =>
    orders.findOne(
      {
        ...(userId ? { user_id: userId } : { user_id: null, "address.phone": cu.phone }),
        $or: [{ idempotency_key: input.idempotencyKey }, { request_fingerprint: fingerprint, created_at: { $gt: recently() }, status: { $ne: "cancelled" } }],
      },
      { sort: { created_at: -1 }, projection: { _id: 1 }, ...(t ? { session: t.session } : {}) },
    );

  const orderNumber = await nextOrderNumber();
  try {
    const result = await tx(async (t): Promise<{ id: string; created: boolean }> => {
      const so = { session: t.session };
      // Serialise placements per customer (or per mobile number for guests).
      await lockKey(t, `place_order:${owner}`);
      const dup = await findSame(t);
      if (dup) return { id: dup._id, created: false };
      if (!userId) {
        // Unpaid or not-yet-confirmed guest orders hold stock; cap them per mobile number.
        const open = await orders.countDocuments({ user_id: null, status: { $in: ["pending_payment", "pending_confirmation"] }, "address.phone": cu.phone }, so);
        if (open >= GUEST_OPEN_LIMIT) {
          throw conflict("This mobile number already has orders waiting for the store to confirm. You can still order on the website (sign in and check out), or message us on WhatsApp about your earlier order.", undefined, "GUEST_OPEN_ORDERS");
        }
        // The per-number lock above doesn't serialise guests with DIFFERENT numbers: without this second
        // lock, a burst of guest orders could all read "39 open" and push the shop past its cap. Taken
        // only for guests, after the per-number lock (same order everywhere → no deadlock), and held to commit.
        await lockKey(t, "place_order:guest_shop_cap");
        // Unpaid UPI / payment-link guest orders hold stock too, so they count towards the shop-wide cap.
        const shop = await orders.countDocuments({ user_id: null, status: { $in: ["pending_payment", "pending_confirmation"] } }, so);
        if (shop >= GUEST_UNCONFIRMED_SHOP_LIMIT) {
          throw new HttpError(503, "We're getting a lot of orders right now. Please sign in to order, or try again in a little while.", "BUSY");
        }
      }
      const id = await insertOrder(t, {
        orderNumber,
        userId, address, items: input.items, couponCode: userId ? input.couponCode : null, paymentMethod: input.paymentMethod,
        channel: "whatsapp", deliveryDate, customerNote: cu.notes || null, unavailableItems: input.unavailableItems ?? "call",
        idempotencyKey: input.idempotencyKey, fingerprint, whatsappUpdates: Boolean(input.whatsappUpdates), expectedTotal: input.expectedTotal,
        // Cash on delivery: the store confirms it after the customer's WhatsApp message arrives.
        needsConfirmation: true,
        // Slot capacity is shared with website orders; without a slot the time is agreed on WhatsApp.
        slot: slotId
          ? async (tt) => {
              const slot = await lockAndCheckSlot(tt, slotId, deliveryDate);
              if (!slot.ok) throw new OrderRejected(slot.reason, { _slot: slot.reason });
              return { id: slotId, label: `${slot.rule.label}, ${slot.rule.startTime}–${slot.rule.endTime}` };
            }
          : null,
        holdMinutes: userId ? undefined : GUEST_PAYMENT_HOLD_MINUTES,
      });
      return { id, created: true };
    });
    const order = (await getOrderById(result.id))!;
    // WhatsApp COD orders wait in "pending_confirmation"; the "confirmed" update is sent when staff confirm.
    if (result.created && order.status === "placed") scheduleOrderNotification(order.id, "confirmed"); // COD: confirmed right away
    return { order, created: result.created };
  } catch (e) {
    if (isIdempotencyConflict(e)) {
      const again = await findSame();
      if (again) return { order: (await getOrderById(again._id))!, created: false };
      // Same retry key, but different details (e.g. another mobile number): a clear 409, not a raw 500.
      throw conflict("This order request was already used with different details. Please refresh the page and try again.");
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* Cancel / reorder                                                    */
/* ------------------------------------------------------------------ */

export async function cancelOrder(orderId: string, actor: string, reason: string) {
  await tx(async (t) => {
    labelStockChange(t, "order_cancelled", { orderId });
    await cancelOrderTx(t, orderId, actor, reason);
  });
  cancelPaymentLinkFor(orderId);
}

/**
 * Customer cancellation. Ownership and the "not packed yet" rule are checked under the order's row lock
 * in the same transaction as the cancellation, so staff packing it a moment earlier (or dispatching it)
 * can't be overridden. Staff cancellations keep their wider rules (adminUpdateOrderStatus).
 */
export async function customerCancel(userId: string, orderId: string) {
  await tx(async (t) => {
    const found = await (await col("orders")).findOne({ _id: orderId, user_id: userId }, { session: t.session });
    if (!found) throw notFound("Order not found.");
    const o = { status: found.status as OrderStatus, upi_claimed: found.payment_method === "upi" && found.upi_reference !== null && found.payment_status === "pending" };
    if (!canCustomerCancel(o.status)) throw conflict("This order can no longer be cancelled. Please contact support.");
    // The customer told us they paid (UTR sent): cancelling here would mark it "payment failed" and nobody
    // would check the bank. The store checks the payment and cancels with a refund if needed.
    if (o.upi_claimed) throw conflict("You've sent a UPI payment reference for this order, so the store needs to check it first. Please contact the store to cancel — they'll refund you if the money arrived.", undefined, "UPI_CLAIMED");
    labelStockChange(t, "order_cancelled", { orderId, actorId: userId });
    await cancelOrderTx(t, orderId, "customer", "Cancelled by customer");
  });
  cancelPaymentLinkFor(orderId);
  return getMyOrder(userId, orderId);
}

/**
 * "Buy again": the items of a past order, re-checked NOW — today's price, the product, its category and
 * the pack size must still be on sale, and quantities are capped to today's stock (weight products:
 * every pack size from the order shares the product's one total). Unavailable items and price changes
 * are reported so the customer sees them; nothing is added at an old price.
 */
export async function reorderItems(userId: string, orderId: string, cart: { variantId: string; quantity: number }[] = []) {
  const order = await getMyOrder(userId, orderId);
  if (!order) throw notFound("Order not found.");
  // What's already in the basket counts: same pack (the order tops it up, never adds on top of the
  // past quantity) and, for weight products, every other size drawing from the same total.
  const inCart = new Map<string, number>();
  for (const l of cart) inCart.set(l.variantId, (inCart.get(l.variantId) ?? 0) + l.quantity);
  const ids = [...new Set([...order.items.map((i) => i.variantId).filter((x): x is string => Boolean(x)), ...inCart.keys()])];
  const vrows = await loadVariantRows(ids);
  const slugs = new Map((await (await col("products")).find({ _id: { $in: [...new Set(vrows.map((v) => v.product_id))] } }, { projection: { slug: 1 } }).toArray()).map((p) => [p._id, p.slug]));
  const rows = vrows.map((v) => ({ ...v, active: v.active && v.product_active, slug: slugs.get(v.product_id) ?? "" }));
  const avail = new Map(rows.map((r) => [r.id, r]));
  const gramsLeft = new Map<string, number>();
  for (const r of rows) {
    const q = inCart.get(r.id) ?? 0;
    if (q > 0 && r.stock_grams !== null && r.grams) {
      gramsLeft.set(r.product_id, (gramsLeft.get(r.product_id) ?? r.stock_grams) - q * r.grams);
    }
  }
  const items: {
    variantId: string; productSlug: string; productName: string; variantLabel: string; imageUrl: string | null;
    /** How many to ADD to the basket now (on top of `inCart`). */
    quantity: number; requested: number; inCart: number; price: number; oldPrice: number;
  }[] = [];
  const skipped: { productName: string; variantLabel: string; reason: "unavailable" | "out_of_stock" }[] = [];
  for (const it of order.items) {
    const v = it.variantId ? avail.get(it.variantId) : undefined;
    if (!v || !v.active) {
      skipped.push({ productName: it.productName, variantLabel: it.variantLabel, reason: "unavailable" });
      continue;
    }
    const have = inCart.get(v.id) ?? 0;
    let canAdd = Math.max(0, v.stock - have);
    if (v.stock_grams !== null && v.grams) {
      const left = gramsLeft.get(v.product_id) ?? v.stock_grams;
      canAdd = Math.max(0, Math.floor(left / v.grams));
    }
    const add = Math.max(0, Math.min(it.quantity - have, canAdd, MAX_QTY_PER_LINE - have));
    if (add <= 0 && have === 0) {
      skipped.push({ productName: it.productName, variantLabel: it.variantLabel, reason: "out_of_stock" });
      continue;
    }
    if (v.stock_grams !== null && v.grams) gramsLeft.set(v.product_id, (gramsLeft.get(v.product_id) ?? v.stock_grams) - add * v.grams);
    inCart.set(v.id, have + add);
    items.push({
      variantId: v.id, productSlug: v.slug, productName: v.product_name, variantLabel: v.label, imageUrl: v.image_url,
      quantity: add, requested: it.quantity, inCart: have, price: v.price, oldPrice: it.unitPrice,
    });
  }
  return { items, skipped };
}
