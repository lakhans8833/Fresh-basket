import "server-only";
import { col, lockDoc, newId, tx } from "./db";
import { conflict, forbidden, notFound } from "./http";

export type ReviewStatus = "pending" | "approved" | "hidden";

export interface PublicReview {
  id: string;
  rating: number;
  comment: string | null;
  /** First name only (or "Customer"), never the email or full name. */
  author: string;
  createdAt: string;
}

export interface ReviewSummary {
  /** Average of approved reviews, 1 decimal; null when there are none. */
  average: number | null;
  count: number;
  reviews: PublicReview[];
}

const firstName = (full: string | null) => full?.trim().split(/\s+/)[0]?.slice(0, 30) || "Customer";
const iso = (d: Date | string) => new Date(d).toISOString();

/** Approved reviews of a product (newest first) with the real average and count. */
export async function getProductReviews(productId: string, limit = 30): Promise<ReviewSummary> {
  const reviews = await col("product_reviews");
  const [agg, rows] = await Promise.all([
    reviews.aggregate<{ avg: number; n: number }>([{ $match: { product_id: productId, status: "approved" } }, { $group: { _id: null, avg: { $avg: "$rating" }, n: { $sum: 1 } } }]).toArray(),
    reviews.find({ product_id: productId, status: "approved" }).sort({ created_at: -1 }).limit(limit).toArray(),
  ]);
  const names = new Map((await (await col("profiles")).find({ _id: { $in: rows.map((r) => r.user_id) } }, { projection: { full_name: 1 } }).toArray()).map((p) => [p._id, p.full_name]));
  const count = agg[0]?.n ?? 0;
  return {
    average: count > 0 ? Math.round(agg[0]!.avg * 10) / 10 : null,
    count,
    // Reviews whose account was deleted are left out (as the old inner join did).
    reviews: rows.filter((r) => names.has(r.user_id)).map((r) => ({ id: r._id, rating: r.rating, comment: r.comment, author: firstName(names.get(r.user_id) ?? null), createdAt: iso(r.created_at) })),
  };
}

/** The customer's most recent DELIVERED order that contains this product, if any. */
async function deliveredOrderWith(userId: string, productId: string): Promise<{ id: string } | null> {
  const delivered = await (await col("orders")).find({ user_id: userId, status: "delivered" }, { projection: { _id: 1 } }).sort({ created_at: -1 }).toArray();
  if (!delivered.length) return null;
  const withIt = new Set((await (await col("order_items")).find({ order_id: { $in: delivered.map((o) => o._id) }, product_id: productId }, { projection: { order_id: 1 } }).toArray()).map((i) => i.order_id));
  const o = delivered.find((d) => withIt.has(d._id));
  return o ? { id: o._id } : null;
}

export interface ReviewEligibility {
  canReview: boolean;
  /** Why not, in plain words (shown to the customer). */
  reason: string | null;
  mine: { rating: number; comment: string | null; status: ReviewStatus } | null;
}

export async function reviewEligibility(userId: string, productId: string): Promise<ReviewEligibility> {
  const [order, mine] = await Promise.all([
    deliveredOrderWith(userId, productId),
    (await col("product_reviews")).findOne({ product_id: productId, user_id: userId }, { projection: { rating: 1, comment: 1, status: 1 } }),
  ]);
  return {
    canReview: Boolean(order),
    reason: order ? null : "You can review this after an order with it has been delivered to you.",
    mine: mine ? { rating: mine.rating, comment: mine.comment, status: mine.status } : null,
  };
}

/** Create or update the customer's review. Only after a delivered order; goes back to "pending" for approval. */
export async function submitReview(userId: string, productId: string, rating: number, comment: string | null) {
  const product = await (await col("products")).findOne({ _id: productId }, { projection: { _id: 1 } });
  if (!product) throw notFound("Product not found.");
  const order = await deliveredOrderWith(userId, productId);
  if (!order) throw forbidden("You can review this after an order with it has been delivered to you.");
  const reviews = await col("product_reviews");
  const text = comment?.trim() ? comment.trim() : null;
  const now = new Date();
  const cur = await reviews.findOne({ product_id: productId, user_id: userId });
  if (cur) {
    // A review the store hid stays hidden when edited (it doesn't re-enter the approval queue).
    const status = cur.status === "hidden" ? "hidden" : "pending";
    await reviews.updateOne({ _id: cur._id }, { $set: { rating, comment: text, order_id: order.id, status, updated_at: now } });
    return { id: cur._id, status };
  }
  const id = newId();
  try {
    await reviews.insertOne({ _id: id, product_id: productId, user_id: userId, order_id: order.id, rating, comment: text, status: "pending", created_at: now, updated_at: now });
  } catch (e) {
    // Two submits at once: the other one created it — update that one instead.
    const again = await reviews.findOne({ product_id: productId, user_id: userId });
    if (!again) throw e;
    const status = again.status === "hidden" ? "hidden" : "pending";
    await reviews.updateOne({ _id: again._id }, { $set: { rating, comment: text, order_id: order.id, status, updated_at: now } });
    return { id: again._id, status: status as ReviewStatus };
  }
  return { id, status: "pending" as ReviewStatus };
}

export interface AdminReview {
  id: string;
  rating: number;
  comment: string | null;
  status: ReviewStatus;
  createdAt: string;
  updatedAt: string;
  productName: string;
  productSlug: string;
  customerName: string | null;
  customerEmail: string | null;
  orderNumber: string | null;
}

export async function adminListReviews(status?: string | null): Promise<AdminReview[]> {
  const filter = status === "pending" || status === "approved" || status === "hidden" ? { status } : {};
  const rows = await (await col("product_reviews")).aggregate<{
    _id: string; rating: number; comment: string | null; status: ReviewStatus; created_at: Date; updated_at: Date; product_id: string; user_id: string; order_id: string;
  }>([
    { $match: filter },
    { $addFields: { _pending: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } } },
    { $sort: { _pending: -1, updated_at: -1 } },
    { $limit: 300 },
  ]).toArray();
  const products = new Map((await (await col("products")).find({ _id: { $in: rows.map((r) => r.product_id) } }, { projection: { name: 1, slug: 1 } }).toArray()).map((p) => [p._id, p]));
  const people = new Map((await (await col("profiles")).find({ _id: { $in: rows.map((r) => r.user_id) } }, { projection: { full_name: 1, email: 1 } }).toArray()).map((p) => [p._id, p]));
  const orders = new Map((await (await col("orders")).find({ _id: { $in: rows.map((r) => r.order_id) } }, { projection: { order_number: 1 } }).toArray()).map((o) => [o._id, o.order_number]));
  return rows
    .filter((r) => products.has(r.product_id) && people.has(r.user_id))
    .map((r) => ({
      id: r._id, rating: r.rating, comment: r.comment, status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
      productName: products.get(r.product_id)!.name, productSlug: products.get(r.product_id)!.slug,
      customerName: people.get(r.user_id)!.full_name, customerEmail: people.get(r.user_id)!.email, orderNumber: orders.get(r.order_id) ?? null,
    }));
}

export async function adminSetReviewStatus(id: string, status: ReviewStatus, seenUpdatedAt?: string) {
  return tx(async (t) => {
    const reviews = await col("product_reviews");
    await lockDoc(t, "product_reviews", id);
    const cur = await reviews.findOne({ _id: id }, { session: t.session });
    if (!cur) throw notFound("Review not found.");
    // Compare at millisecond precision (the admin page received an ISO string).
    if (seenUpdatedAt && cur.updated_at.getTime() !== new Date(seenUpdatedAt).getTime()) {
      throw conflict("The customer changed this review just now. Please read the new text and try again.");
    }
    const updatedAt = new Date();
    await reviews.updateOne({ _id: id }, { $set: { status, updated_at: updatedAt } }, { session: t.session });
    return { id, status, updatedAt: iso(updatedAt) };
  });
}

export async function pendingReviewCount(): Promise<number> {
  return (await col("product_reviews")).countDocuments({ status: "pending" });
}
