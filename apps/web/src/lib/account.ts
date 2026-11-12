import "server-only";
import { emailIdentity } from "./account-identity";
import type { Address, AddressInput } from "@freshbasket/shared";
import { col, lockDoc, newId, tx } from "./db";
import { conflict, forbidden, HttpError, notFound } from "./http";
import type { AddressDoc } from "./schema";

type Row = {
  id: string; label: string; full_name: string; phone: string; line1: string; line2: string | null; landmark: string | null;
  city: string; state: string; pincode: string; is_default: boolean;
};
const toAddress = (r: Row): Address => ({
  id: r.id, label: r.label, fullName: r.full_name, phone: r.phone, line1: r.line1, line2: r.line2, landmark: r.landmark,
  city: r.city, state: r.state, pincode: r.pincode, isDefault: r.is_default,
});

const addrRow = (d: AddressDoc): Row => ({ ...d, id: d._id });

// Every address query is scoped to the signed-in customer (user_id), so nobody can read or change
// another customer's addresses.
export const listAddresses = async (userId: string) =>
  (await (await col("addresses")).find({ user_id: userId }).sort({ is_default: -1, created_at: 1 }).toArray()).map(addrRow).map(toAddress);

/** Most saved addresses per customer (stops one account filling the database). */
export const MAX_ADDRESSES = 20;

export async function saveAddress(userId: string, id: string | null, a: AddressInput): Promise<Address> {
  return tx(async (t) => {
    const so = { session: t.session };
    const addresses = await col("addresses");
    const n = await addresses.countDocuments({ user_id: userId }, so);
    if (!id && n >= MAX_ADDRESSES) {
      throw new HttpError(400, `You can save up to ${MAX_ADDRESSES} addresses. Delete one you no longer use to add another.`, "TOO_MANY_ADDRESSES");
    }
    const makeDefault = a.isDefault || n === 0;
    if (makeDefault) await addresses.updateMany({ user_id: userId, is_default: true, ...(id ? { _id: { $ne: id } } : {}) }, { $set: { is_default: false } }, so);
    const fields = {
      label: a.label, full_name: a.fullName, phone: a.phone, line1: a.line1, line2: a.line2 ?? null, landmark: a.landmark ?? null,
      city: a.city, state: a.state, pincode: a.pincode,
    };
    let doc: AddressDoc | null;
    if (id) {
      doc = await addresses.findOneAndUpdate({ _id: id, user_id: userId }, { $set: makeDefault ? { ...fields, is_default: true } : fields }, { ...so, returnDocument: "after" });
    } else {
      doc = { _id: newId(), user_id: userId, ...fields, is_default: makeDefault, created_at: new Date() };
      await addresses.insertOne(doc, so);
    }
    if (!doc) throw notFound("Address not found.");
    return toAddress(addrRow(doc));
  });
}

export async function deleteAddress(userId: string, id: string) {
  return tx(async (t) => {
    const so = { session: t.session };
    const addresses = await col("addresses");
    const gone = await addresses.findOneAndDelete({ _id: id, user_id: userId }, so);
    if (!gone) throw notFound("Address not found.");
    if (gone.is_default) {
      const first = await addresses.findOne({ user_id: userId }, { ...so, sort: { created_at: 1 } });
      if (first) await addresses.updateOne({ _id: first._id }, { $set: { is_default: true } }, so);
    }
  });
}

export async function updateProfile(userId: string, d: { fullName: string; phone?: string | null }) {
  await (await col("profiles")).updateOne({ _id: userId }, { $set: { full_name: d.fullName, phone: d.phone ?? null, updated_at: new Date() } });
}

/** Orders that are still being handled: the account can't be deleted until they're finished. */
const openOrderFilter = (userId: string) => ({
  user_id: userId,
  $or: [{ status: { $in: ["pending_payment", "pending_confirmation", "placed", "packed", "out_for_delivery"] } }, { payment_status: "refund_pending" }],
});

/**
 * Self-service account deletion (Google Play requires it for apps with accounts).
 * Deletes the login and the profile, saved addresses, reviews and coupon history. Past orders are
 * kept for the store's accounts but no longer linked to anyone; support messages lose their link
 * too. Refused while an order is still open, and for staff/admin accounts (so the store can't lose
 * its last admin by accident).
 */
export async function deleteAccount(userId: string): Promise<{ ordersKept: number }> {
  return tx(async (t) => {
    const so = { session: t.session };
    await lockDoc(t, "profiles", userId);
    const p = await (await col("profiles")).findOne({ _id: userId }, so);
    if (p && p.role !== "customer") throw forbidden("Staff and admin accounts can't be deleted here. Ask the store owner to remove your access first.");
    const orders = await col("orders");
    const open = await orders.find(openOrderFilter(userId), { ...so, sort: { created_at: 1 }, projection: { order_number: 1 } }).toArray();
    if (open.length) {
      throw conflict(`You have an order in progress (${open.map((r) => r.order_number).join(", ")}). You can delete your account once it's delivered or cancelled.`, undefined, "OPEN_ORDERS");
    }
    // Coupon history that must outlive the account (first-order and per-customer coupons), keyed by a
    // hash of the email — so deleting the account and signing up again doesn't reset them.
    const user = await (await col("users")).findOne({ _id: userId }, so);
    const identity = emailIdentity(user?.email ?? p?.email);
    if (identity) {
      const hadOrders = (await orders.countDocuments({ user_id: userId, status: { $ne: "cancelled" } }, so)) > 0;
      const uses = await (await col("coupon_redemptions")).aggregate<{ _id: string; n: number }>([{ $match: { user_id: userId } }, { $group: { _id: "$coupon_id", n: { $sum: 1 } } }], so).toArray();
      const ids = await col("deleted_account_identities");
      const prev = await ids.findOne({ _id: identity }, so);
      const merged: Record<string, number> = { ...(prev?.coupon_uses ?? {}) };
      for (const u of uses) merged[u._id] = (merged[u._id] ?? 0) + u.n;
      await ids.updateOne(
        { _id: identity },
        { $set: { had_orders: Boolean(prev?.had_orders) || hadOrders, coupon_uses: merged, deleted_at: new Date() } },
        { ...so, upsert: true },
      );
    }
    // Past orders stay (the store's accounts) but belong to no one now.
    const detached = await orders.updateMany({ user_id: userId }, { $set: { user_id: null, owner_key: `deleted:${userId}`, updated_at: new Date() } }, so);
    await (await col("support_messages")).updateMany({ user_id: userId }, { $set: { user_id: null } }, so);
    await (await col("addresses")).deleteMany({ user_id: userId }, so);
    await (await col("product_reviews")).deleteMany({ user_id: userId }, so);
    await (await col("coupon_redemptions")).deleteMany({ user_id: userId }, so);
    await (await col("profiles")).deleteOne({ _id: userId }, so);
    await (await col("users")).deleteOne({ _id: userId }, so);
    return { ordersKept: detached.modifiedCount };
  });
}
