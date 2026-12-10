import { badRequest, conflict, json, parseBody, rateLimit, route } from "@/lib/http";
import { requireAdmin } from "@/lib/auth";
import { col, isDuplicateKey } from "@/lib/db";
import { audienceCounts, sendPush, vapidPublicKey } from "@/lib/push";
import { campaignSchema, istDay, looksPersonal, withinSendWindow } from "@/lib/pwa/push-rules";

/** Admin only: audience size per category and whether push is configured. Endpoints/keys are never returned. */
export const GET = route(async () => {
  await requireAdmin();
  if (!vapidPublicKey()) return json({ configured: false, counts: { total: 0, offers: 0, arrivals: 0 }, recent: [] });
  const recent = await (await col("push_campaigns")).find({}, { projection: { _id: 0, category: 1, ist_day: 1, title: 1, audience: 1, delivered: 1, removed: 1, failed: 1, created_at: 1 } }).sort({ created_at: -1 }).limit(10).toArray();
  return json({ configured: true, counts: await audienceCounts(), recent });
});

/**
 * Admin only.
 *  - "preview": validates and returns the audience size (sends nothing).
 *  - "test":    sends to the signed-in admin's OWN subscribed devices only.
 *  - "campaign": sends to everyone opted into the category — needs confirm:true, 7 AM–10 PM IST, at most one per
 *               category per IST day, generic text (no phone numbers, PINs, order or payment details).
 */
export const POST = route(async (req) => {
  const admin = await requireAdmin();
  if (!vapidPublicKey()) throw badRequest("Push is not configured: add VAPID keys to the server environment.");
  await rateLimit(`admin-push:${admin.userId}`, 10, 60 * 60_000);
  const input = await parseBody(req, campaignSchema);
  if (looksPersonal(`${input.title} ${input.body}`)) throw badRequest("Keep lock-screen text generic — no phone numbers, PIN codes, order or payment details.");
  const payload = { title: input.title, body: input.body, url: input.url, tag: `rfb-${input.category}` };

  if (input.mode === "preview") return json({ audience: (await audienceCounts())[input.category] });
  if (input.mode === "test") return json({ mode: "test", ...(await sendPush({ userId: admin.userId }, payload)) });

  if (!input.confirm) throw badRequest("Tick the confirmation box to send to all subscribers.");
  const now = new Date();
  if (!withinSendWindow(now)) throw badRequest("Promotional notifications go out only between 7 AM and 10 PM IST.");
  const day = istDay(now);
  const campaigns = await col("push_campaigns");
  try {
    // Reserve today's slot for this category FIRST, so two clicks can never send twice.
    await campaigns.insertOne({ _id: `${input.category}:${day}`, category: input.category, ist_day: day, title: input.title, body: input.body, url: input.url, sent_by: admin.userId, created_at: now, audience: 0, delivered: 0, removed: 0, failed: 0 });
  } catch (e) {
    if (isDuplicateKey(e)) throw conflict(`A ${input.category} notification was already sent today. One per day keeps people subscribed.`);
    throw e;
  }
  let stats;
  try {
    stats = await sendPush({ category: input.category }, payload);
  } catch (e) {
    await campaigns.deleteOne({ _id: `${input.category}:${day}` }); // nothing went out: free today's slot again
    throw e;
  }
  await campaigns.updateOne({ _id: `${input.category}:${day}` }, { $set: stats });
  return json({ mode: "campaign", ...stats });
});
