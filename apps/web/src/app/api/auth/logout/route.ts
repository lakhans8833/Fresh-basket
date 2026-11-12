import { cookies } from "next/headers";
import { json, route } from "@/lib/http";
import { DEV_COOKIE, getSession } from "@/lib/auth";
import { endAllSessions, findUser, issueSession, SESSION_COOKIE, sessionCookieOptions } from "@/lib/accounts";
import { RECOVERY_COOKIE } from "@/lib/tokens";

/**
 * Sign out. Default: this device only (other devices stay signed in).
 * `?scope=others`: every OTHER device is signed out and this one gets a fresh session.
 */
export const POST = route(async (req) => {
  const store = await cookies();
  const scope = new URL(req.url).searchParams.get("scope");
  if (scope === "others" || scope === "global") {
    const s = await getSession();
    if (s) {
      await endAllSessions(s.userId);
      const u = scope === "others" ? await findUser(s.userId) : null;
      if (u) {
        const token = await issueSession(u);
        store.set(SESSION_COOKIE, token, sessionCookieOptions(new URL(req.url).protocol === "https:"));
        return json({ ok: true, token });
      }
    }
  }
  store.delete(DEV_COOKIE);
  store.delete(SESSION_COOKIE);
  store.delete(RECOVERY_COOKIE); // a finished session is no longer "just recovered"
  return json({ ok: true });
});
