import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import type { Profile } from "@freshbasket/shared";
import { env } from "./env";
import { col, isConnectionError } from "./db";
import { forbidden, unauthorized } from "./http";
import { issueToken, readToken } from "./tokens";
import { setActor } from "./request-context";
import { SESSION_COOKIE, verifySession } from "./accounts";

export const DEV_COOKIE = "fb_dev_session";
/** Set by src/proxy.ts: the requested path + query (client values are stripped). */
export const PATH_HEADER = "x-fb-path";

/**
 * True when this request's session couldn't be checked because the database was unreachable (as
 * opposed to "no session"). /api/me turns it into a 503 so the browser keeps the session and offers
 * a retry instead of signing the customer or admin out.
 */
export async function authUnavailable(): Promise<boolean> {
  return (await sessionState()).unavailable;
}
const DEV_TTL = 60 * 60 * 24 * 7;

export interface Session {
  userId: string;
  profile: Profile;
}

export function issueDevToken(userId: string) {
  return issueToken("dev", { sub: userId }, DEV_TTL);
}
export const devCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: env.isProd,
  path: "/",
  maxAge: DEV_TTL,
};

/** The session token of this request: `Authorization: Bearer …` (mobile app) or the session cookie. */
async function sessionToken(cookieName: string): Promise<string | null> {
  const h = await headers();
  const bearer = h.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
  return bearer ?? (await cookies()).get(cookieName)?.value ?? null;
}

async function resolveUserId(): Promise<{ id: string; email: string | null } | null> {
  if (env.auth.mode === "dev") {
    const data = readToken<{ sub: string }>("dev", await sessionToken(DEV_COOKIE));
    return data ? { id: data.sub, email: null } : null;
  }
  if (env.auth.mode === "accounts") return verifySession(await sessionToken(SESSION_COOKIE));
  return null;
}

type ProfileRow = { id: string; email: string | null; full_name: string | null; phone: string | null; role: Profile["role"] };

/** The signed-in user and profile. Cached per request, so the layout and page share one lookup. */
export const getSession = cache(async (): Promise<Session | null> => (await sessionState()).session);

/** The session lookup, plus whether it failed because the database couldn't be reached. */
const sessionState = cache(async (): Promise<{ session: Session | null; unavailable: boolean }> => {
  try {
    return { session: await loadSession(await resolveUserId()), unavailable: false };
  } catch (e) {
    if (isConnectionError(e)) return { session: null, unavailable: true };
    throw e;
  }
});

async function loadSession(u: { id: string; email: string | null } | null): Promise<Session | null> {
  if (!u) return null;
  const profiles = await col("profiles");
  let doc = await profiles.findOne({ _id: u.id });
  if (!doc && u.email) {
    // A login without a profile (e.g. imported): create the customer profile.
    const now = new Date();
    doc = await profiles.findOneAndUpdate(
      { _id: u.id },
      { $setOnInsert: { email: u.email, full_name: null, phone: null, role: "customer", created_at: now, updated_at: now } },
      { upsert: true, returnDocument: "after" },
    );
  }
  if (!doc) return null;
  const row: ProfileRow = { id: doc._id, email: doc.email, full_name: doc.full_name, phone: doc.phone, role: doc.role };
  return {
    userId: row.id,
    profile: { id: row.id, email: row.email, fullName: row.full_name, phone: row.phone, role: row.role },
  };
}

export async function requireUser(): Promise<Session> {
  const s = await getSession();
  if (!s) throw unauthorized();
  return s;
}

/** Staff: orders + inventory. */
export async function requireStaff(): Promise<Session> {
  const s = await requireUser();
  if (s.profile.role !== "admin" && s.profile.role !== "staff") throw forbidden();
  setActor({ id: s.userId, email: s.profile.email, role: s.profile.role });
  return s;
}

/** Admin: everything, including catalogue, delivery, coupons and settings. */
export async function requireAdmin(): Promise<Session> {
  const s = await requireUser();
  if (s.profile.role !== "admin") throw forbidden();
  setActor({ id: s.userId, email: s.profile.email, role: s.profile.role });
  return s;
}
