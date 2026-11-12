import { cookies } from "next/headers";
import { z } from "zod";
import { clientIp, forbidden, json, parseBody, rateLimit, route } from "@/lib/http";
import { env } from "@/lib/env";
import { issueSession, normEmail, SESSION_COOKIE, sessionCookieOptions, signInWithPassword } from "@/lib/accounts";
import { emailLimitKey } from "@/lib/limit-keys";

const schema = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) });

/** Email + password sign-in. Sets the session cookie; the token is also returned for the mobile app (Bearer). */
export const POST = route(async (req) => {
  if (env.auth.mode !== "accounts") throw forbidden("Sign-in isn't set up on this website.");
  const { email, password } = await parseBody(req, schema);
  const ip = clientIp(req);
  await rateLimit(`login:ip:${ip}`, 20, 10 * 60_000);
  await rateLimit(`login:to:${emailLimitKey(email)}`, 10, 10 * 60_000);
  const user = await signInWithPassword(normEmail(email), password);
  const token = await issueSession(user);
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions(new URL(req.url).protocol === "https:"));
  return json({ ok: true, token });
});
