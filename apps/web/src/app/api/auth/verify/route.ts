import { cookies } from "next/headers";
import { z } from "zod";
import { clientIp, forbidden, json, parseBody, rateLimit, route } from "@/lib/http";
import { env } from "@/lib/env";
import { issueSession, normEmail, SESSION_COOKIE, sessionCookieOptions, signInWithCode } from "@/lib/accounts";
import { emailLimitKey } from "@/lib/limit-keys";

const schema = z.object({ email: z.string().trim().toLowerCase().email().max(254), token: z.string().trim().min(4).max(12) });

/** Sign in (or confirm a new account) with the code from the email. */
export const POST = route(async (req) => {
  if (env.auth.mode !== "accounts") throw forbidden("Sign-in isn't set up on this website.");
  const { email, token: code } = await parseBody(req, schema);
  await rateLimit(`verify:ip:${clientIp(req)}`, 30, 10 * 60_000);
  await rateLimit(`verify:to:${emailLimitKey(email)}`, 10, 10 * 60_000);
  const user = await signInWithCode(normEmail(email), code);
  const token = await issueSession(user);
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions(new URL(req.url).protocol === "https:"));
  return json({ ok: true, token });
});
