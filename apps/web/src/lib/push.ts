import "server-only";
import { createHash } from "node:crypto";
import webpush from "web-push";
import { col } from "./db";
import { safePushPath, type PushCategory } from "./pwa/push-rules";

/**
 * Web Push sender (VAPID). Keys come from the server environment ONLY:
 *   VAPID_PUBLIC_KEY   (also sent to browsers — public by design)
 *   VAPID_PRIVATE_KEY  (secret — never sent to the browser, never committed)
 *   VAPID_SUBJECT      e.g. "mailto:ramsfreshbasket@gmail.com"
 * Generate once with `npx web-push generate-vapid-keys` and do not rotate casually (rotating drops every subscriber).
 * Without keys the whole feature stays hidden.
 */
export function vapidPublicKey(): string | null {
  const k = process.env.VAPID_PUBLIC_KEY?.trim();
  return k && process.env.VAPID_PRIVATE_KEY?.trim() ? k : null;
}

let configured = false;
function configure(): boolean {
  const pub = process.env.VAPID_PUBLIC_KEY?.trim(), priv = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!pub || !priv) return false;
  if (!configured) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT?.trim() || "mailto:ramsfreshbasket@gmail.com", pub, priv);
    configured = true;
  }
  return true;
}

export const endpointId = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");

export interface PushPayload { title: string; body: string; url: string; tag?: string }

export interface SendStats { audience: number; delivered: number; removed: number; failed: number }

/**
 * Sends to every ACTIVE subscription matching `filter`, a few at a time. Expired endpoints (404/410) are deleted;
 * other failures are counted and a subscription that keeps failing (5×) is revoked. One attempt per send — a
 * campaign is never retried in a loop.
 */
export async function sendPush(filter: { category?: PushCategory; userId?: string }, payload: PushPayload): Promise<SendStats> {
  if (!configure()) throw new Error("Push is not configured (VAPID keys missing).");
  const subs = await col("push_subscriptions");
  const q: Record<string, unknown> = { status: "active" };
  if (filter.category) q.categories = filter.category;
  if (filter.userId) q.user_id = filter.userId;
  const list = await subs.find(q, { projection: { endpoint: 1, keys: 1 } }).toArray();
  const body = JSON.stringify({ title: payload.title, body: payload.body, url: safePushPath(payload.url), tag: payload.tag ?? "rfb" });
  const stats: SendStats = { audience: list.length, delivered: 0, removed: 0, failed: 0 };
  const now = new Date();

  for (let i = 0; i < list.length; i += 20) {
    await Promise.all(
      list.slice(i, i + 20).map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, body, { TTL: 6 * 60 * 60, urgency: "normal", timeout: 10_000 });
          stats.delivered++;
          await subs.updateOne({ _id: s._id }, { $set: { last_sent_at: now, fail_count: 0 } });
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) {
            stats.removed++;
            await subs.deleteOne({ _id: s._id });
          } else {
            stats.failed++;
            const r = await subs.findOneAndUpdate({ _id: s._id }, { $inc: { fail_count: 1 } }, { returnDocument: "after" });
            if ((r?.fail_count ?? 0) >= 5) await subs.updateOne({ _id: s._id }, { $set: { status: "revoked", updated_at: now } });
          }
        }
      }),
    );
  }
  return stats;
}

export async function audienceCounts(): Promise<Record<PushCategory | "total", number>> {
  const subs = await col("push_subscriptions");
  const [total, offers, arrivals] = await Promise.all([
    subs.countDocuments({ status: "active" }),
    subs.countDocuments({ status: "active", categories: "offers" }),
    subs.countDocuments({ status: "active", categories: "arrivals" }),
  ]);
  return { total, offers, arrivals };
}
