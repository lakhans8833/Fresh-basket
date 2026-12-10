
/**
 * Indexes of the MongoDB database (the unique ones enforce the same rules as the old SQL
 * constraints). Created by scripts/mongo-setup.mjs (runs before every build, and `npm run db:setup`); creating
 * an index that already exists is a no-op.
 */
/** @type {Record<string, import("mongodb").IndexDescription[]>} */
export const INDEXES = {
  users: [{ key: { email: 1 }, unique: true, name: "users_email_key" }],
  auth_codes: [
    { key: { email: 1, purpose: 1 }, name: "auth_codes_email_idx" },
    { key: { expires_at: 1 }, expireAfterSeconds: 3600, name: "auth_codes_ttl" },
  ],
  profiles: [{ key: { email: 1 }, name: "profiles_email_idx", collation: { locale: "en", strength: 2 } }, { key: { role: 1 }, name: "profiles_role_idx" }],
  categories: [{ key: { slug: 1 }, unique: true, name: "categories_slug_key" }],
  push_subscriptions: [
    { key: { status: 1, categories: 1 }, name: "push_subscriptions_audience_idx" },
    { key: { user_id: 1 }, name: "push_subscriptions_user_idx" },
  ],
  // _id = "<category>:<IST day>" already makes a second promotional send that day impossible.
  push_campaigns: [{ key: { created_at: -1 }, name: "push_campaigns_created_idx" }],
  products: [
    { key: { slug: 1 }, unique: true, name: "products_slug_key" },
    { key: { category_id: 1, active: 1 }, name: "products_category_idx" },
  ],
  product_images: [{ key: { product_id: 1, sort_order: 1 }, name: "product_images_product_idx" }],
  product_variants: [{ key: { product_id: 1, sort_order: 1 }, name: "product_variants_product_idx" }],
  addresses: [
    { key: { user_id: 1 }, name: "addresses_user_idx" },
    { key: { user_id: 1 }, unique: true, partialFilterExpression: { is_default: true }, name: "addresses_one_default" },
  ],
  delivery_areas: [{ key: { pincode: 1 }, unique: true, name: "delivery_areas_pincode_key" }],
  coupons: [{ key: { code: 1 }, unique: true, name: "coupons_code_key" }],
  orders: [
    { key: { order_number: 1 }, unique: true, name: "orders_order_number_key" },
    { key: { owner_key: 1, idempotency_key: 1 }, unique: true, name: "orders_idempotency_key" },
    { key: { razorpay_order_id: 1 }, unique: true, partialFilterExpression: { razorpay_order_id: { $type: "string" } }, name: "orders_razorpay_order_id_key" },
    { key: { razorpay_payment_link_id: 1 }, unique: true, partialFilterExpression: { razorpay_payment_link_id: { $type: "string" } }, name: "orders_razorpay_payment_link_id_key" },
    { key: { user_id: 1, created_at: -1 }, name: "orders_user_idx" },
    { key: { status: 1, created_at: -1 }, name: "orders_status_idx" },
    { key: { delivery_date: 1, slot_id: 1 }, name: "orders_slot_idx" },
    { key: { user_id: 1, request_fingerprint: 1, created_at: -1 }, name: "orders_user_fingerprint_idx" },
    { key: { reservation_expires_at: 1 }, name: "orders_expiry_idx" },
    { key: { coupon_id: 1 }, name: "orders_coupon_idx" },
    { key: { "address.phone": 1 }, name: "orders_phone_idx" },
  ],
  order_items: [
    { key: { order_id: 1 }, name: "order_items_order_idx" },
    { key: { variant_id: 1 }, name: "order_items_variant_idx" },
    { key: { product_id: 1 }, name: "order_items_product_idx" },
  ],
  order_events: [{ key: { order_id: 1, created_at: 1 }, name: "order_events_order_idx" }],
  coupon_redemptions: [
    { key: { order_id: 1 }, unique: true, name: "coupon_redemptions_order_id_key" },
    { key: { coupon_id: 1, user_id: 1 }, name: "coupon_redemptions_user_idx" },
  ],
  payments: [
    { key: { provider: 1, provider_payment_id: 1 }, unique: true, name: "payments_provider_payment_id_key" },
    { key: { order_id: 1 }, name: "payments_order_idx" },
  ],
  payment_events: [{ key: { provider: 1, event_id: 1 }, unique: true, name: "payment_events_provider_event_id_key" }],
  newsletter_subscribers: [{ key: { email_lower: 1 }, unique: true, name: "newsletter_email_uniq" }],
  promo_banners: [{ key: { placement: 1, sort_order: 1, created_at: 1 }, name: "promo_banners_placement_idx" }],
  product_reviews: [
    { key: { product_id: 1, user_id: 1 }, unique: true, name: "product_reviews_product_user_key" },
    { key: { product_id: 1, status: 1, created_at: -1 }, name: "product_reviews_product_idx" },
    { key: { status: 1, created_at: -1 }, name: "product_reviews_status_idx" },
  ],
  order_notifications: [{ key: { order_id: 1, channel: 1, event: 1 }, unique: true, name: "order_notifications_order_channel_event_key" }],
  rate_limits: [{ key: { reset_at: 1 }, expireAfterSeconds: 3600, name: "rate_limits_ttl" }],
  order_adjustments: [{ key: { order_id: 1, created_at: 1 }, name: "order_adjustments_order_idx" }],
  admin_request_log: [{ key: { created_at: 1 }, expireAfterSeconds: 7 * 24 * 3600, name: "admin_request_log_ttl" }],
  admin_audit_log: [{ key: { created_at: -1 }, name: "admin_audit_log_created_idx" }, { key: { actor_id: 1, created_at: -1 }, name: "admin_audit_log_actor_idx" }],
  stock_movements: [
    { key: { product_id: 1, created_at: -1 }, name: "stock_movements_product_idx" },
    { key: { created_at: -1 }, name: "stock_movements_created_idx" },
    { key: { order_id: 1 }, name: "stock_movements_order_idx" },
  ],
};

/** Creates the collections (transactions can't create them) and their indexes. */
/** @param {import("mongodb").Db} db */
export async function ensureIndexes(db) {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  const all = new Set([...Object.keys(INDEXES), "store_settings", "delivery_slots", "support_messages", "deleted_account_identities", "counters", "locks", "uploads.files", "uploads.chunks"]);
  for (const name of all) if (!existing.has(name)) await db.createCollection(name).catch(() => undefined);
  for (const [name, specs] of Object.entries(INDEXES)) {
    if (specs.length) await db.collection(name).createIndexes(specs);
  }
}
