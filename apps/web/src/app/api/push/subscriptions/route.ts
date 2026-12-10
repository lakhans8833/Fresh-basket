import { badRequest, clientIp, json, parseBody, rateLimit, route } from "@/lib/http";
import { col } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { endpointId, vapidPublicKey } from "@/lib/push";
import { subscribeSchema, unsubscribeSchema } from "@/lib/pwa/push-rules";

/**
 * Save / update this device's push subscription (opt-in categories). Same-origin only: the proxy blocks
 * cross-site POST/DELETE to /api. The endpoint must be a real browser push service (SSRF guard), keys are
 * stored but never returned, and nothing personal is stored — a signed-in customer's id is linked only so the
 * admin can test-send to their own devices.
 */
export const POST = route(async (req) => {
  if (!vapidPublicKey()) throw badRequest("Notifications are not available.");
  await rateLimit(`push-sub:${clientIp(req)}`, 10, 60_000);
  await rateLimit("push-sub:shop-day", 5_000, 24 * 60 * 60_000);
  const { endpoint, keys, categories } = await parseBody(req, subscribeSchema);
  const session = await getSession().catch(() => null);
  const now = new Date();
  await (await col("push_subscriptions")).updateOne(
    { _id: endpointId(endpoint) },
    {
      $set: { endpoint, keys, categories: [...new Set(categories)].sort(), status: "active", last_seen_at: now, updated_at: now, fail_count: 0, ...(session ? { user_id: session.userId } : {}) },
      $setOnInsert: { consent_at: now, created_at: now, last_sent_at: null, ...(session ? {} : { user_id: null }) },
    },
    { upsert: true },
  );
  return json({ ok: true });
});

/** Turn off: removes this device's record (the browser has already unsubscribed itself). */
export const DELETE = route(async (req) => {
  await rateLimit(`push-unsub:${clientIp(req)}`, 20, 60_000);
  const { endpoint } = await parseBody(req, unsubscribeSchema);
  await (await col("push_subscriptions")).deleteOne({ _id: endpointId(endpoint) });
  return json({ ok: true });
});
