import { contactSchema } from "@freshbasket/shared";
import { clientIp, json, parseBody, rateLimit, route } from "@/lib/http";
import { col, newId } from "@/lib/db";
import { getSession } from "@/lib/auth";

export const POST = route(async (req) => {
  await rateLimit(`contact:${clientIp(req)}`, 5, 10 * 60_000);
  await rateLimit("contact:shop-day", 300, 24 * 60 * 60_000); // keeps the inbox usable even if someone rotates networks
  const d = await parseBody(req, contactSchema);
  const s = await getSession();
  await (await col("support_messages")).insertOne({
    _id: newId(), user_id: s?.userId ?? null, name: d.name, email: d.email, phone: d.phone || null, order_number: d.orderNumber || null,
    message: d.message, status: "open", created_at: new Date(),
  });
  return json({ ok: true }, { status: 201 });
});
