import type { ObjectId } from "mongodb";

/**
 * Document shapes of the MongoDB collections. Field names are the column names of the former
 * Postgres tables (supabase/migrations), so the migration script copies rows 1:1.
 * - uuid primary keys → `_id: string`; bigint/serial ids → `_id: ObjectId`.
 * - timestamptz → Date; `date` → "YYYY-MM-DD" string; `time` → "HH:MM" string; jsonb → object.
 * - Money is in paise (integers), as before.
 */

type Uuid = string;
type Day = string;

export interface UserDoc {
  /** Same id as the old Supabase auth.users row (and profiles.id). */
  _id: Uuid;
  email: string;
  /** bcrypt hash (Supabase hashes migrate as-is), or null for code-only accounts. */
  password_hash: string | null;
  email_confirmed_at: Date | null;
  /** Bumped on sign-out-everywhere / password change: older session tokens stop working. */
  session_version: number;
  banned_until: Date | null;
  created_at: Date;
  updated_at: Date;
  last_sign_in_at: Date | null;
}

export interface AuthCodeDoc {
  _id: ObjectId;
  email: string;
  purpose: "signin" | "signup" | "recovery";
  /** sha256 of the code / link token. */
  code_hash: string;
  attempts: number;
  expires_at: Date;
  created_at: Date;
  /** For signup: the password hash and name chosen, applied when the code is confirmed. */
  password_hash?: string | null;
  full_name?: string | null;
}

export interface ProfileDoc {
  _id: Uuid; email: string | null; full_name: string | null; phone: string | null;
  role: "customer" | "staff" | "admin"; created_at: Date; updated_at: Date;
}

export interface StoreSettingsDoc {
  _id: "store";
  store_name: string; tagline: string; logo_url: string | null; support_phone: string | null; support_email: string | null;
  whatsapp: string | null; address: string | null; support_hours: string | null; instagram_url: string | null;
  facebook_url: string | null; youtube_url: string | null; x_url: string | null; cod_enabled: boolean;
  default_min_order: number; slot_days_ahead: number; announcement: string | null; updated_at: Date;
  upi_id: string | null; upi_payee_name: string | null; upi_qr_url: string | null;
  legal_name: string | null; legal_address: string | null; legal_registration: string | null;
  grievance_officer: string | null; grievance_email: string | null; legal_jurisdiction: string | null;
  policies_updated: Day | null;
}

export interface CategoryDoc {
  _id: Uuid; slug: string; name: string; description: string | null; image_url: string | null;
  sort_order: number; active: boolean; created_at: Date;
}

export interface ProductDoc {
  _id: Uuid; slug: string; name: string; category_id: Uuid; description: string | null; highlights: string[];
  seasonal: boolean; featured: boolean; active: boolean; created_at: Date; updated_at: Date;
  storage_tips: string | null; shelf_life: string | null; origin: string | null;
  /** Stock by weight: total grams shared by the product's weight packs; null = stock per pack. */
  stock_grams: number | null; nutrition: string | null;
}

export interface ProductImageDoc { _id: Uuid; product_id: Uuid; url: string; alt: string | null; sort_order: number }

export interface VariantDoc {
  _id: Uuid; product_id: Uuid; label: string; price: number; mrp: number | null; stock: number;
  sort_order: number; active: boolean; updated_at: Date; note: string | null;
}

export interface AddressDoc {
  _id: Uuid; user_id: Uuid; label: string; full_name: string; phone: string; line1: string; line2: string | null;
  landmark: string | null; city: string; state: string; pincode: string; is_default: boolean; created_at: Date;
}

export interface DeliveryAreaDoc {
  _id: Uuid; pincode: string; area_name: string; city: string; fee: number; free_above: number | null; min_order: number; active: boolean;
}

export interface DeliverySlotDoc {
  _id: Uuid; label: string; start_time: string; end_time: string; cutoff_minutes: number; capacity: number; sort_order: number; active: boolean;
}

export interface CouponDoc {
  _id: Uuid; code: string; description: string | null; kind: "percent" | "flat"; value: number; min_order: number;
  max_discount: number | null; starts_at: Date | null; ends_at: Date | null; usage_limit: number | null;
  per_user_limit: number | null; used_count: number; active: boolean; created_at: Date; first_order_only: boolean;
}

export interface OrderAddress {
  label?: string; fullName: string; phone: string; line1: string; line2: string | null; landmark: string | null;
  city: string; state: string; pincode: string;
}

export interface OrderDoc {
  _id: Uuid; order_number: string; user_id: Uuid | null; status: string; payment_method: string; payment_status: string;
  subtotal: number; discount: number; coupon_id: Uuid | null; coupon_code: string | null; delivery_fee: number; total: number;
  delivery_date: Day; slot_id: Uuid | null; slot_label: string; address: OrderAddress; customer_note: string | null;
  idempotency_key: string; reservation_expires_at: Date | null; stock_released: boolean; razorpay_order_id: string | null;
  paid_at: Date | null; cancelled_reason: string | null; created_at: Date; updated_at: Date; request_fingerprint: string | null;
  channel: "web" | "whatsapp"; upi_reference: string | null; upi_reference_at: Date | null;
  razorpay_payment_link_id: string | null; razorpay_payment_link_url: string | null; whatsapp_updates: boolean;
  payment_prep_token: string | null; payment_prep_at: Date | null; unavailable_item_preference: "call" | "remove" | null;
  /** user_id, or "guest" for guest orders — the unique (owner, idempotency_key) index replaces two partial SQL indexes. */
  owner_key: string;
}

export interface OrderItemDoc {
  _id: Uuid; order_id: Uuid; product_id: Uuid | null; variant_id: Uuid | null; product_name: string; variant_label: string;
  unit_price: number; quantity: number; line_total: number; image_url: string | null;
}

export interface OrderEventDoc { _id: ObjectId; order_id: Uuid; status: string; note: string | null; actor: string; created_at: Date }

export interface CouponRedemptionDoc { _id: Uuid; coupon_id: Uuid; order_id: Uuid; user_id: Uuid | null; created_at: Date }

export interface PaymentDoc {
  _id: Uuid; order_id: Uuid; provider: string; provider_order_id: string | null; provider_payment_id: string;
  amount: number; status: string; source: string; created_at: Date;
}

export interface PaymentEventDoc {
  _id: ObjectId; provider: string; event_id: string; event_type: string; payload: unknown; result: string | null; received_at: Date;
}

/** Web Push subscription (lib/push.ts). _id = sha256(endpoint). Endpoint + keys are confidential: never logged or listed. */
export interface PushSubscriptionDoc {
  _id: string; endpoint: string; keys: { p256dh: string; auth: string }; categories: string[];
  status: "active" | "revoked"; user_id: Uuid | null; consent_at: Date; created_at: Date; updated_at: Date;
  last_seen_at: Date; last_sent_at: Date | null; fail_count: number;
}
/** One row per promotional send (dedupe: one per category per IST day). */
export interface PushCampaignDoc {
  _id: string; category: string; ist_day: string; title: string; body: string; url: string; sent_by: Uuid;
  created_at: Date; audience: number; delivered: number; removed: number; failed: number;
}

export interface NewsletterDoc { _id: Uuid; email: string; email_lower: string; created_at: Date }

export interface SupportMessageDoc {
  _id: Uuid; user_id: Uuid | null; name: string; email: string; phone: string | null; order_number: string | null;
  message: string; status: string; created_at: Date;
}

export interface PromoBannerDoc {
  _id: Uuid; title: string; subtitle: string | null; image_url: string | null; link_url: string; theme: string; active: boolean;
  sort_order: number; starts_at: Date | null; ends_at: Date | null; created_at: Date; updated_at: Date;
  placement: string; badge: string | null; cta_label: string | null;
}

export interface ReviewDoc {
  _id: Uuid; product_id: Uuid; user_id: Uuid; order_id: Uuid; rating: number; comment: string | null;
  status: "pending" | "approved" | "hidden"; created_at: Date; updated_at: Date;
}

export interface OrderNotificationDoc {
  _id: ObjectId; order_id: Uuid; channel: string; event: string; status: string; recipient: string | null;
  provider_message_id: string | null; error: string | null; attempts: number; created_at: Date; updated_at: Date;
}

export interface RateLimitDoc { _id: string; hits: number; reset_at: Date }

export interface DeletedIdentityDoc { _id: string; had_orders: boolean; coupon_uses: Record<string, number>; deleted_at: Date }

export interface OrderAdjustmentDoc {
  _id: Uuid; order_id: Uuid; kind: "refund" | "replacement"; items: unknown; amount: number; reason: string;
  status: "pending" | "done"; created_by: string; created_at: Date; done_by: string | null; done_at: Date | null;
}

export interface AdminRequestLogDoc { _id: Uuid; created_at: Date; payload_hash: string | null }

export interface AdminAuditDoc {
  _id: ObjectId; created_at: Date; actor_id: Uuid | null; actor_email: string | null; actor_role: string | null;
  method: string; path: string; status: number; details: unknown;
}

export interface StockMovementDoc {
  _id: ObjectId; created_at: Date; product_id: Uuid; variant_id: Uuid | null; unit: "packs" | "grams";
  before: number; after: number; change: number; reason: string | null; actor_id: Uuid | null; order_id: Uuid | null;
}

export interface CounterDoc { _id: string; seq: number }
export interface LockDoc { _id: string; n: number; at: Date }

export interface Collections {
  users: UserDoc;
  auth_codes: AuthCodeDoc;
  profiles: ProfileDoc;
  store_settings: StoreSettingsDoc;
  categories: CategoryDoc;
  products: ProductDoc;
  product_images: ProductImageDoc;
  product_variants: VariantDoc;
  addresses: AddressDoc;
  delivery_areas: DeliveryAreaDoc;
  delivery_slots: DeliverySlotDoc;
  coupons: CouponDoc;
  orders: OrderDoc;
  order_items: OrderItemDoc;
  order_events: OrderEventDoc;
  coupon_redemptions: CouponRedemptionDoc;
  payments: PaymentDoc;
  payment_events: PaymentEventDoc;
  newsletter_subscribers: NewsletterDoc;
  push_subscriptions: PushSubscriptionDoc;
  push_campaigns: PushCampaignDoc;
  support_messages: SupportMessageDoc;
  promo_banners: PromoBannerDoc;
  product_reviews: ReviewDoc;
  order_notifications: OrderNotificationDoc;
  rate_limits: RateLimitDoc;
  deleted_account_identities: DeletedIdentityDoc;
  order_adjustments: OrderAdjustmentDoc;
  admin_request_log: AdminRequestLogDoc;
  admin_audit_log: AdminAuditDoc;
  stock_movements: StockMovementDoc;
  counters: CounterDoc;
  locks: LockDoc;
}
