import { newsletterSchema } from "@freshbasket/shared";
import { clientIp, json, parseBody, rateLimit, route } from "@/lib/http";
import { col, newId } from "@/lib/db";

export const POST = route(async (req) => {
  await rateLimit(`newsletter:${clientIp(req)}`, 5, 60_000);
  await rateLimit("newsletter:shop-day", 500, 24 * 60 * 60_000);
  const { email } = await parseBody(req, newsletterSchema);
  const lower = email.trim().toLowerCase();
  await (await col("newsletter_subscribers"))
    .updateOne({ email_lower: lower }, { $setOnInsert: { _id: newId(), email: lower, email_lower: lower, created_at: new Date() } }, { upsert: true })
    .catch(() => undefined); // a duplicate at the same moment is fine
  // Same response whether or not the email already existed (no list enumeration).
  return json({ ok: true });
});
