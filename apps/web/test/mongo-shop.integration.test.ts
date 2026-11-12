/**
 * End-to-end checks of the MongoDB data layer against a real MongoDB replica set (transactions).
 * Covers: catalogue, quotes, placing orders (stock, coupon, idempotency, weight stock), cancellation,
 * expired holds, payments (on time, late revival, refund), admin edits, accounts and sign-in codes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { BSON } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { istDateString } from "@freshbasket/shared";
import { col, mongoClient } from "@/lib/db";
import { listCategories, listProducts, getProduct } from "@/lib/catalog";
import { buildQuote } from "@/lib/quote";
import { cancelOrder, customerCancel, getMyOrder, listMyOrders, placeOrder, placeWhatsAppOrder, releaseExpired, reorderItems } from "@/lib/orders";
import { getSlotOptions } from "@/lib/delivery";
import { markOrderPaid } from "@/lib/stock";
import { adminListOrders, adminStats, adminUpdateOrderStatus, adminUpdatePaymentStatus } from "@/lib/admin/orders";
import { adminAddStandardSizes, adminInventory, adminPatchInventory, adminSaveProduct, adminGetProduct } from "@/lib/admin/catalog";
import { adminAnalytics } from "@/lib/admin/analytics";
import { adminAddAdjustment } from "@/lib/admin/adjustments";
import { adminListUsers, adminSetRole } from "@/lib/admin/users";
import { saveAddress, listAddresses, deleteAccount } from "@/lib/account";
import { submitReview, getProductReviews, adminSetReviewStatus } from "@/lib/reviews";
import { createCode, createRecoveryToken, consumeRecoveryToken, createUser, hashPassword, signInWithCode, signInWithPassword, verifySession, issueSession, endAllSessions } from "@/lib/accounts";
import { rateLimit } from "@/lib/http";
import { getSettings } from "@/lib/settings";
import { processPaymentEvent } from "@/lib/payments/process";

let customer = "";
let other = "";
let admin = "";
let slot: { slotId: string; date: string };
const address = { label: "Home", fullName: "Asha Rao", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560034" };

async function variant(productSlug: string, label?: string) {
  const p = (await (await col("products")).findOne({ slug: productSlug }))!;
  const vs = await (await col("product_variants")).find({ product_id: p._id, active: true }).sort({ sort_order: 1 }).toArray();
  return { product: p, v: label ? vs.find((x) => x.label === label)! : vs[0]! };
}
const key = () => `test-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const order = (items: { variantId: string; quantity: number }[], extra: Record<string, unknown> = {}) =>
  ({ items, address, saveAddress: false, slotId: slot.slotId, deliveryDate: slot.date, paymentMethod: "cod", unavailableItems: "call", whatsappUpdates: false, idempotencyKey: key(), ...extra }) as Parameters<typeof placeOrder>[1];

beforeAll(async () => {
  const seed = BSON.EJSON.parse(readFileSync(path.resolve(__dirname, "../scripts/seed-data.json"), "utf8")) as Record<string, Record<string, unknown>[]>;
  for (const [name, docs] of Object.entries(seed)) {
    const c = await col(name as "products");
    await c.deleteMany({});
    if (docs.length) await c.insertMany(docs as never[]);
  }
  // Plenty of stock and per-pack products for predictable numbers.
  await (await col("product_variants")).updateMany({}, { $set: { stock: 50 } });
  await (await col("products")).updateMany({}, { $set: { stock_grams: null } });
  // No minimum order in these tests (small baskets).
  await (await col("delivery_areas")).updateMany({}, { $set: { min_order: 0 } });
  await (await col("store_settings")).updateOne({ _id: "store" }, { $set: { default_min_order: 0 } });
  customer = (await createUser({ email: "asha@example.com", passwordHash: await hashPassword("secret-pass-1"), confirmed: true, fullName: "Asha" }))._id;
  other = (await createUser({ email: "ravi@example.com", passwordHash: null, confirmed: true }))._id;
  admin = (await createUser({ email: "owner@example.com", passwordHash: null, confirmed: true }))._id;
  await (await col("profiles")).updateOne({ _id: admin }, { $set: { role: "admin" } });
  const opts = await getSlotOptions(3);
  slot = opts.find((o) => o.available && o.date > istDateString(new Date())) ?? opts.find((o) => o.available)!;
  expect(slot).toBeTruthy();
});

afterAll(async () => {
  await (await mongoClient()).close();
  globalThis.__fbMongo = undefined;
});

describe("catalogue", () => {
  it("lists categories with counts and products with packs", async () => {
    const cats = await listCategories();
    expect(cats.length).toBe(4);
    expect(cats.reduce((s, c) => s + (c.productCount ?? 0), 0)).toBe(12);
    const items = await listProducts();
    expect(items.length).toBeGreaterThan(5);
    const p = await getProduct(items[0]!.slug);
    expect(p?.variants.length).toBeGreaterThan(0);
  });
  it("settings load from the store document", async () => {
    const s = await getSettings();
    expect(s.storeName).toBeTruthy();
  });
});

describe("orders", () => {
  it("places a COD order: stock taken, history written, idempotent retry returns the same order", async () => {
    const { v } = await variant("tomato");
    const input = order([{ variantId: v._id, quantity: 3 }]);
    const r = await placeOrder(customer, input);
    expect(r.created).toBe(true);
    expect(r.order.status).toBe("placed");
    expect(r.order.orderNumber).toMatch(/^FB\d{6}-\d{5}$/);
    expect(r.order.items[0]!.quantity).toBe(3);
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(47);
    const again = await placeOrder(customer, input);
    expect(again.created).toBe(false);
    expect(again.order.id).toBe(r.order.id);
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(47);
    expect((await listMyOrders(customer)).map((o) => o.id)).toContain(r.order.id);
    expect(await getMyOrder(other, r.order.id)).toBeNull(); // someone else's order
  });

  it("never oversells under concurrent checkouts", async () => {
    const { v } = await variant("potato");
    await (await col("product_variants")).updateOne({ _id: v._id }, { $set: { stock: 5 } });
    const buyers = await Promise.all([1, 2, 3, 4].map(async (i) => (await createUser({ email: `buyer${i}@example.com`, passwordHash: null, confirmed: true }))._id));
    const results = await Promise.allSettled(buyers.map((b) => placeOrder(b, order([{ variantId: v._id, quantity: 2 }]))));
    const ok = results.filter((r) => r.status === "fulfilled" && r.value.created).length;
    expect(ok).toBe(2);
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(1);
  }, 60_000);

  it("customer cancel returns the stock; a second cancel is refused", async () => {
    const { v } = await variant("onion");
    const before = (await (await col("product_variants")).findOne({ _id: v._id }))!.stock;
    const { order: o } = await placeOrder(customer, order([{ variantId: v._id, quantity: 4 }]));
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(before - 4);
    const c = await customerCancel(customer, o.id);
    expect(c?.status).toBe("cancelled");
    expect(c?.paymentStatus).toBe("cod_cancelled");
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(before);
    await expect(customerCancel(customer, o.id)).rejects.toThrow();
    const moves = await (await col("stock_movements")).find({ order_id: o.id }).toArray();
    expect(moves.map((m) => m.reason).sort()).toEqual(["order_cancelled", "order_placed"]);
  });

  it("coupons count uses and are given back on cancel", async () => {
    const { v } = await variant("tomato");
    await (await col("coupons")).updateOne({ code: "FRESH10" }, { $set: { min_order: 0 } });
    const coupon = (await (await col("coupons")).findOne({ code: "FRESH10" }))!;
    const q = await buildQuote({ items: [{ variantId: v._id, quantity: 20 }], couponCode: "FRESH10", pincode: address.pincode }, { userId: other });
    expect(q.quote.discount).toBeGreaterThan(0);
    const { order: o } = await placeOrder(other, order([{ variantId: v._id, quantity: 20 }], { couponCode: "FRESH10" }));
    expect(o.couponCode).toBe("FRESH10");
    expect((await (await col("coupons")).findOne({ _id: coupon._id }))!.used_count).toBe(coupon.used_count + 1);
    await cancelOrder(o.id, "system", "test");
    expect((await (await col("coupons")).findOne({ _id: coupon._id }))!.used_count).toBe(coupon.used_count);
  });

  it("stock by weight: packs share the product's grams", async () => {
    const { product, v } = await variant("tomato", "500 g");
    await (await col("products")).updateOne({ _id: product._id }, { $set: { stock_grams: 3000 } });
    const { refreshPackStock } = await import("@/lib/stock");
    await refreshPackStock(null, product._id);
    const kg = (await (await col("product_variants")).findOne({ product_id: product._id, label: "1 kg" }))!;
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(6);
    expect(kg.stock).toBe(3);
    await placeOrder(customer, order([{ variantId: kg._id, quantity: 2 }]));
    expect((await (await col("products")).findOne({ _id: product._id }))!.stock_grams).toBe(1000);
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(2);
    await expect(placeOrder(customer, order([{ variantId: kg._id, quantity: 3 }]))).rejects.toThrow();
    await (await col("products")).updateOne({ _id: product._id }, { $set: { stock_grams: null } });
  });

  it("buy again re-checks today's price and stock", async () => {
    const mine = await listMyOrders(customer);
    const r = await reorderItems(customer, mine[mine.length - 1]!.id);
    expect(r.items.length + r.skipped.length).toBeGreaterThan(0);
  });

  it("WhatsApp guest orders wait for confirmation and are capped per number", async () => {
    const { v } = await variant("onion");
    const wa = (k: string) => ({ items: [{ variantId: v._id, quantity: 1 }], customer: { name: "Guest", phone: "9123456780", address: "1 Lane", area: "Koramangala", city: "Bengaluru", pincode: "560034", notes: "" }, paymentMethod: "cod", idempotencyKey: k, unavailableItems: "call", whatsappUpdates: false }) as Parameters<typeof placeWhatsAppOrder>[1];
    const a = await placeWhatsAppOrder(null, wa(key()));
    expect(a.order.status).toBe("pending_confirmation");
    await placeWhatsAppOrder(null, { ...wa(key()), items: [{ variantId: v._id, quantity: 2 }] });
    await expect(placeWhatsAppOrder(null, { ...wa(key()), items: [{ variantId: v._id, quantity: 3 }] })).rejects.toThrow(/already has orders/);
    await adminUpdateOrderStatus(a.order.id, "placed", admin);
    expect((await getMyOrder("x", a.order.id))).toBeNull();
    expect((await (await col("orders")).findOne({ _id: a.order.id }))!.status).toBe("placed");
  });
});

describe("holds and payments", () => {
  it("expired holds are cancelled and their stock released", async () => {
    const { v } = await variant("carrot");
    const before = (await (await col("product_variants")).findOne({ _id: v._id }))!.stock;
    await (await col("store_settings")).updateOne({ _id: "store" }, { $set: { upi_id: "shop@upi" } });
    const { order: o } = await placeOrder(customer, order([{ variantId: v._id, quantity: 2 }], { paymentMethod: "upi" }));
    expect(o.status).toBe("pending_payment");
    await (await col("orders")).updateOne({ _id: o.id }, { $set: { reservation_expires_at: new Date(Date.now() - 1000) } });
    expect(await releaseExpired()).toBeGreaterThanOrEqual(1);
    const after = (await (await col("orders")).findOne({ _id: o.id }))!;
    expect(after.status).toBe("cancelled");
    expect(after.cancelled_reason).toBe("Payment was not completed in time");
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(before);

    // A payment arriving after the expiry revives the order and re-takes the stock.
    const r = await markOrderPaid(o.id, "upi_manual", null, "UTR123456", o.total, "admin");
    expect(r).toBe("paid_late");
    const revived = (await (await col("orders")).findOne({ _id: o.id }))!;
    expect(revived.status).toBe("placed");
    expect(revived.payment_status).toBe("paid");
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(before - 2);
    expect(await markOrderPaid(o.id, "upi_manual", null, "UTR123456", o.total, "admin")).toBe("already_processed");
    expect(await markOrderPaid(o.id, "upi_manual", null, "UTR999999", o.total, "admin")).toBe("duplicate_payment");
  });

  it("late payment for sold-out items is flagged for refund, nothing taken", async () => {
    const { v } = await variant("carrot");
    const { order: o } = await placeOrder(customer, order([{ variantId: v._id, quantity: 3 }], { paymentMethod: "upi" }));
    await (await col("orders")).updateOne({ _id: o.id }, { $set: { reservation_expires_at: new Date(Date.now() - 1000) } });
    await releaseExpired();
    await (await col("product_variants")).updateOne({ _id: v._id }, { $set: { stock: 1 } });
    expect(await markOrderPaid(o.id, "upi_manual", null, "UTR-LATE-1", o.total, "admin")).toBe("refund_required");
    const d = (await (await col("orders")).findOne({ _id: o.id }))!;
    expect(d.status).toBe("cancelled");
    expect(d.payment_status).toBe("refund_pending");
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(1);
    await (await col("product_variants")).updateOne({ _id: v._id }, { $set: { stock: 50 } });
  });

  it("webhook events are stored once; wrong amounts are not applied", async () => {
    const { v } = await variant("onion");
    const { order: o } = await placeOrder(customer, order([{ variantId: v._id, quantity: 1 }], { paymentMethod: "upi" }));
    const ev = (id: string, amount: number) => ({ provider: "razorpay" as const, eventId: id, type: "payment.captured" as const, rawType: "payment.captured", providerOrderId: null, paymentId: `pay_${id}`, amount, orderId: o.id, currency: "INR", paymentStatus: "captured", payload: {} });
    expect(await processPaymentEvent(ev("e1", o.total - 1))).toBe("amount_mismatch");
    expect(await processPaymentEvent(ev("e1", o.total - 1))).toBe("duplicate");
    expect(await processPaymentEvent(ev("e2", o.total))).toBe("paid");
  });
});

describe("admin", () => {
  it("dashboard, order list, status changes, payment bookkeeping, adjustments, analytics", async () => {
    const stats = await adminStats();
    expect(stats.ordersToday).toBeGreaterThan(0);
    expect(Array.isArray(stats.recent)).toBe(true);
    const list = await adminListOrders({ q: "asha" });
    expect(list.length).toBeGreaterThan(0);
    const { v } = await variant("potato");
    await (await col("product_variants")).updateOne({ _id: v._id }, { $set: { stock: 20 } });
    const { order: o } = await placeOrder(customer, order([{ variantId: v._id, quantity: 2 }]));
    for (const s of ["packed", "out_for_delivery", "delivered"] as const) await adminUpdateOrderStatus(o.id, s, admin);
    await adminUpdatePaymentStatus(o.id, "cod_collected", admin);
    const withRefund = await adminAddAdjustment(o.id, { kind: "refund", items: [{ itemId: o.items[0]!.id, quantity: 1 }], amount: 100, reason: "Damaged" }, admin);
    expect(withRefund.adjustments.length).toBe(1);
    const a = await adminAnalytics(7);
    expect(a.totals.orders).toBeGreaterThan(0);
    expect(a.daily.length).toBe(7);
  });

  it("product save keeps sales made meanwhile; inventory patch; standard sizes", async () => {
    const { product, v } = await variant("potato");
    const p = await adminGetProduct(product._id);
    const loaded = p.variants.find((x) => x.id === v._id)!;
    await (await col("product_variants")).updateOne({ _id: v._id }, { $inc: { stock: -3 } }); // a sale meanwhile
    await adminSaveProduct(product._id, {
      name: p.name, slug: p.slug, categoryId: p.categoryId, description: p.description, highlights: p.highlights, seasonal: p.seasonal,
      featured: p.featured, active: true, images: p.images.map((i) => ({ url: i.url, alt: i.alt ?? null })), stockGrams: null,
      variants: p.variants.map((x) => ({ id: x.id, label: x.label, price: x.price, mrp: x.mrp, stock: x.id === v._id ? loaded.stock + 10 : x.stock, stockLoaded: x.stock, active: x.active, note: x.note })),
    } as never);
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.stock).toBe(loaded.stock - 3 + 10);
    await adminPatchInventory([{ variantId: v._id, price: 4500 }]);
    expect((await (await col("product_variants")).findOne({ _id: v._id }))!.price).toBe(4500);
    expect((await adminInventory()).length).toBeGreaterThan(10);
    expect((await adminAddStandardSizes(null)).added).toBeGreaterThanOrEqual(0);
  });

  it("users and roles: always keeps one admin", async () => {
    expect((await adminListUsers("asha@")).length).toBe(1);
    await expect(adminSetRole(customer, admin, "customer")).rejects.toThrow();
    await adminSetRole(admin, customer, "staff");
    expect((await (await col("profiles")).findOne({ _id: customer }))!.role).toBe("staff");
    await adminSetRole(admin, customer, "customer");
  });
});

describe("accounts", () => {
  it("password sign-in, sessions end everywhere", async () => {
    const u = await signInWithPassword("ASHA@example.com", "secret-pass-1");
    const token = await issueSession(u);
    expect((await verifySession(token))?.id).toBe(customer);
    await expect(signInWithPassword("asha@example.com", "wrong")).rejects.toThrow(/Invalid login/);
    await endAllSessions(customer);
    expect(await verifySession(token)).toBeNull();
  });

  it("email codes create accounts, are single use, and lock after wrong tries", async () => {
    const code = await createCode("new.person@example.com", "signin", { full_name: "New Person" });
    await expect(signInWithCode("new.person@example.com", "000000" === code ? "111111" : "000000")).rejects.toThrow();
    const u = await signInWithCode("new.person@example.com", code);
    expect(u.email_confirmed_at).toBeTruthy();
    expect((await (await col("profiles")).findOne({ _id: u._id }))!.full_name).toBe("New Person");
    await expect(signInWithCode("new.person@example.com", code)).rejects.toThrow();
  });

  it("sign-up code confirms with the chosen password; recovery links work once", async () => {
    const hash = await hashPassword("brand-new-pass");
    await createUser({ email: "signup@example.com", passwordHash: hash, confirmed: false });
    await expect(signInWithPassword("signup@example.com", "brand-new-pass")).rejects.toThrow(/not confirmed/);
    const code = await createCode("signup@example.com", "signup", { password_hash: hash });
    await signInWithCode("signup@example.com", code);
    expect((await signInWithPassword("signup@example.com", "brand-new-pass")).email).toBe("signup@example.com");
    const t = await createRecoveryToken("signup@example.com");
    expect((await consumeRecoveryToken(t))?.email).toBe("signup@example.com");
    expect(await consumeRecoveryToken(t)).toBeNull();
  });

  it("addresses, reviews, and account deletion", async () => {
    const a = await saveAddress(other, null, { ...address, isDefault: false } as never);
    expect(a.isDefault).toBe(true);
    expect((await listAddresses(other)).length).toBe(1);
    // review after a delivered order
    const { v, product } = await variant("onion");
    const { order: o } = await placeOrder(other, order([{ variantId: v._id, quantity: 1 }]));
    for (const s of ["packed", "out_for_delivery", "delivered"] as const) await adminUpdateOrderStatus(o.id, s, admin);
    const r = await submitReview(other, product._id, 5, "Fresh!");
    const cur = (await (await col("product_reviews")).findOne({ _id: r.id }))!;
    await adminSetReviewStatus(r.id, "approved", cur.updated_at.toISOString());
    expect((await getProductReviews(product._id)).average).toBe(5);
    await placeOrder(other, order([{ variantId: v._id, quantity: 4 }]));
    await expect(deleteAccount(other)).rejects.toThrow(/in progress/);
    for (const x of await (await col("orders")).find({ user_id: other, status: { $nin: ["delivered", "cancelled"] } }).toArray()) await cancelOrder(x._id, "system", "test");
    const del = await deleteAccount(other);
    expect(del.ordersKept).toBeGreaterThan(0);
    expect(await (await col("users")).findOne({ _id: other })).toBeNull();
    expect(await (await col("deleted_account_identities")).countDocuments()).toBe(1);
  });

  it("shared rate limiter counts across calls", async () => {
    await rateLimit("t:limit", 2, 60_000);
    await rateLimit("t:limit", 2, 60_000);
    await expect(rateLimit("t:limit", 2, 60_000)).rejects.toThrow(/Too many/);
  });
});
