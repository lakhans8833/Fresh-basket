import { z } from "zod";
import { cookies } from "next/headers";
import { forbidden, json, parseBody, rateLimit, clientIp, route } from "@/lib/http";
import { env } from "@/lib/env";
import { DEV_COOKIE, devCookieOptions, issueDevToken } from "@/lib/auth";
import { col } from "@/lib/db";
import { createUser, findUserByEmail } from "@/lib/accounts";

/**
 * DEVELOPMENT ONLY. Signs in by email without a password so the full flow can be
 * tested without a database login. Disabled whenever MongoDB accounts are configured and
 * in production builds (unless ALLOW_DEV_MODE=true is set deliberately).
 */
const schema = z.object({ email: z.email().max(160).transform((e) => e.toLowerCase()), name: z.string().trim().max(80).optional() });

export const POST = route(async (req) => {
  if (env.auth.mode !== "dev") throw forbidden("Development login is disabled.");
  await rateLimit(`devlogin:${clientIp(req)}`, 30, 60_000);
  const { email, name } = await parseBody(req, schema);
  const user = (await findUserByEmail(email)) ?? (await createUser({ email, passwordHash: null, confirmed: true, fullName: name ?? null }));
  // Sample admin of the dev sign-in page.
  if (email === "admin@freshbasket.local") await (await col("profiles")).updateOne({ _id: user._id }, { $set: { role: "admin" } });
  const token = issueDevToken(user._id);
  (await cookies()).set(DEV_COOKIE, token, devCookieOptions);
  const p = await (await col("profiles")).findOne({ _id: user._id });
  const profile = p ? { id: p._id, email: p.email, fullName: p.full_name, phone: p.phone, role: p.role } : null;
  // The token is also returned for the mobile app, which sends it as a Bearer token.
  return json({ profile, token });
});
