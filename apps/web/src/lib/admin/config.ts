import "server-only";
import type { z } from "zod";
import type { adminCouponSchema, adminDeliveryAreaSchema, adminSettingsSchema, adminSlotSchema } from "@freshbasket/shared";
import { col, newId } from "../db";
import { notFound } from "../http";
import type { StoreSettingsDoc } from "../schema";

async function save<K extends "delivery_areas" | "delivery_slots" | "coupons">(name: K, id: string | null, fields: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const c = (await col(name)) as unknown as import("mongodb").Collection<{ _id: string }>;
  if (id) {
    const r = await c.updateOne({ _id: id }, { $set: fields });
    if (!r.matchedCount) throw notFound();
    return { id };
  }
  const nid = newId();
  await c.insertOne({ _id: nid, ...fields, ...extra });
  return { id: nid };
}

/* Delivery areas */
export const adminListAreas = async () =>
  (await (await col("delivery_areas")).find({}).sort({ city: 1, pincode: 1 }).toArray()).map((a) => ({
    id: a._id, pincode: a.pincode, areaName: a.area_name, city: a.city, fee: a.fee, freeAbove: a.free_above, minOrder: a.min_order, active: a.active,
  }));

export async function adminSaveArea(id: string | null, d: z.output<typeof adminDeliveryAreaSchema>) {
  return save("delivery_areas", id, { pincode: d.pincode, area_name: d.areaName, city: d.city, fee: d.fee, free_above: d.freeAbove ?? null, min_order: d.minOrder, active: d.active });
}
export const adminDeleteArea = async (id: string) => (await col("delivery_areas")).deleteOne({ _id: id });

/* Slots */
const hhmm = (t: string) => t.slice(0, 5);
export const adminListSlots = async () =>
  (await (await col("delivery_slots")).find({}).sort({ sort_order: 1, start_time: 1 }).toArray()).map((s) => ({
    id: s._id, label: s.label, startTime: hhmm(s.start_time), endTime: hhmm(s.end_time), cutoffMinutes: s.cutoff_minutes,
    capacity: s.capacity, sortOrder: s.sort_order, active: s.active,
  }));

export async function adminSaveSlot(id: string | null, d: z.output<typeof adminSlotSchema>) {
  return save("delivery_slots", id, {
    label: d.label, start_time: hhmm(d.startTime).padStart(5, "0"), end_time: hhmm(d.endTime).padStart(5, "0"), cutoff_minutes: d.cutoffMinutes,
    capacity: d.capacity, sort_order: d.sortOrder, active: d.active,
  });
}
/** Slots referenced by orders are kept (orders store a label snapshot); we just deactivate. */
export async function adminDeleteSlot(id: string) {
  const n = await (await col("orders")).countDocuments({ slot_id: id });
  const slots = await col("delivery_slots");
  if (n > 0) return slots.updateOne({ _id: id }, { $set: { active: false } });
  return slots.deleteOne({ _id: id });
}

/* Coupons */
export const adminListCoupons = async () =>
  (await (await col("coupons")).find({}).sort({ created_at: -1 }).toArray()).map((c) => ({
    id: c._id, code: c.code, description: c.description, kind: c.kind, value: c.value, minOrder: c.min_order, maxDiscount: c.max_discount,
    startsAt: c.starts_at, endsAt: c.ends_at, usageLimit: c.usage_limit, perUserLimit: c.per_user_limit, firstOrderOnly: c.first_order_only,
    usedCount: c.used_count, active: c.active,
  }));

export async function adminSaveCoupon(id: string | null, d: z.output<typeof adminCouponSchema>) {
  return save(
    "coupons",
    id,
    {
      code: d.code, description: d.description ?? null, kind: d.kind, value: d.value, min_order: d.minOrder, max_discount: d.maxDiscount ?? null,
      starts_at: d.startsAt ? new Date(d.startsAt) : null, ends_at: d.endsAt ? new Date(d.endsAt) : null, usage_limit: d.usageLimit ?? null,
      per_user_limit: d.perUserLimit ?? null, active: d.active, first_order_only: d.firstOrderOnly ?? false,
    },
    { used_count: 0, created_at: new Date() },
  );
}
export async function adminDeleteCoupon(id: string) {
  const n = await (await col("orders")).countDocuments({ coupon_id: id });
  const coupons = await col("coupons");
  if (n > 0) return coupons.updateOne({ _id: id }, { $set: { active: false } });
  return coupons.deleteOne({ _id: id });
}

/* Settings */
export async function adminSaveSettings(d: z.output<typeof adminSettingsSchema>) {
  const set: Partial<StoreSettingsDoc> = {
    store_name: d.storeName, tagline: d.tagline, logo_url: d.logoUrl || null, support_phone: d.supportPhone || null, support_email: d.supportEmail || null,
    whatsapp: d.whatsapp || null, address: d.address || null, support_hours: d.supportHours || null, instagram_url: d.instagram,
    facebook_url: d.facebook, youtube_url: d.youtube, x_url: d.x, cod_enabled: d.codEnabled, default_min_order: d.defaultMinOrder,
    slot_days_ahead: d.slotDaysAhead, announcement: d.announcement || null, updated_at: new Date(),
  };
  // UPI details: only touched when the request includes them (older admin screens don't send them).
  const t = (x: string | null | undefined) => (x?.trim() ? x.trim() : null);
  if (d.upiId !== undefined) set.upi_id = t(d.upiId);
  if (d.upiPayeeName !== undefined) set.upi_payee_name = t(d.upiPayeeName);
  if (d.upiQrUrl !== undefined) set.upi_qr_url = t(d.upiQrUrl);
  if (d.legal) {
    const l = d.legal;
    Object.assign(set, {
      legal_name: t(l.name), legal_address: t(l.address), legal_registration: t(l.registration), grievance_officer: t(l.grievanceOfficer),
      grievance_email: t(l.grievanceEmail), legal_jurisdiction: t(l.jurisdiction), policies_updated: t(l.updated)?.slice(0, 10) ?? null,
    });
  }
  await (await col("store_settings")).updateOne({ _id: "store" }, { $set: set }, { upsert: true });
}

/* Messages & subscribers */
export const adminListMessages = async () =>
  (await (await col("support_messages")).find({}).sort({ created_at: -1 }).limit(200).toArray()).map((m) => ({
    id: m._id, name: m.name, email: m.email, phone: m.phone, orderNumber: m.order_number, message: m.message, status: m.status, createdAt: m.created_at,
  }));
export const adminSetMessageStatus = async (id: string, status: "open" | "closed") =>
  (await col("support_messages")).updateOne({ _id: id }, { $set: { status } });
export const adminSubscriberCount = async () => (await col("newsletter_subscribers")).countDocuments({});
