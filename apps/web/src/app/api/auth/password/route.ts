import { cookies } from "next/headers";
import { z } from "zod";
import { json, parseBody, route } from "@/lib/http";
import { requireUser } from "@/lib/auth";
import { findUser, issueSession, SESSION_COOKIE, sessionCookieOptions, setPassword } from "@/lib/accounts";

const schema = z.object({ password: z.string().min(8).max(72) });

/**
 * Set a new password for the signed-in account (Profile → Change password, or after a reset link).
 * Every other device is signed out; this one gets a fresh session.
 */
export const POST = route(async (req) => {
  const s = await requireUser();
  const { password } = await parseBody(req, schema);
  await setPassword(s.userId, password, { endSessions: true });
  const u = (await findUser(s.userId))!;
  const token = await issueSession(u);
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions(new URL(req.url).protocol === "https:"));
  return json({ ok: true, token });
});
