import "server-only";
import { createHash, randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { ObjectId } from "mongodb";
import { col, isDuplicateKey, newId, tx } from "./db";
import { HttpError } from "./http";
import { issueToken, readToken, safeEqual } from "./tokens";
import type { AuthCodeDoc, UserDoc } from "./schema";

/**
 * Customer and staff accounts, stored in MongoDB (replaces Supabase Auth).
 * - users: email (lower-case, unique), bcrypt password hash, email confirmation, session version.
 * - auth_codes: one-time email codes and password-reset links (only their sha256 is stored).
 * - Sessions are signed tokens (APP_SECRET) carrying the user id and session version; bumping the
 *   version (sign out everywhere, password change) makes every older token invalid at once.
 * Passwords hashed by Supabase (bcrypt) keep working after the migration.
 */

export const SESSION_COOKIE = "fb_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const CODE_TTL_MS = 15 * 60_000;
const LINK_TTL_MS = 60 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
export const CODE_LENGTH = 6;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const normEmail = (e: string) => e.trim().toLowerCase();

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function checkPasswordRules(password: string) {
  if (password.length < 8) throw new HttpError(400, "Use at least 8 characters for the password.", "WEAK_PASSWORD");
  if (password.length > 72) throw new HttpError(400, "Use at most 72 characters for the password.", "WEAK_PASSWORD");
}

/* ------------------------------------------------------------------ */
/* Users                                                               */
/* ------------------------------------------------------------------ */

export async function findUserByEmail(email: string): Promise<UserDoc | null> {
  return (await col("users")).findOne({ email: normEmail(email) });
}

export async function findUser(id: string): Promise<UserDoc | null> {
  return (await col("users")).findOne({ _id: id });
}

/** Creates the login and its profile. Throws 409 EMAIL_EXISTS when the address is taken. */
export async function createUser(input: { email: string; passwordHash: string | null; confirmed: boolean; fullName?: string | null }): Promise<UserDoc> {
  const now = new Date();
  const user: UserDoc = {
    _id: newId(), email: normEmail(input.email), password_hash: input.passwordHash, email_confirmed_at: input.confirmed ? now : null,
    session_version: 1, banned_until: null, created_at: now, updated_at: now, last_sign_in_at: null,
  };
  try {
    await tx(async (t) => {
      await (await col("users")).insertOne(user, { session: t.session });
      await (await col("profiles")).updateOne(
        { _id: user._id },
        { $setOnInsert: { email: user.email, full_name: input.fullName?.trim() || null, phone: null, role: "customer", created_at: now, updated_at: now } },
        { upsert: true, session: t.session },
      );
    });
  } catch (e) {
    if (isDuplicateKey(e)) throw new HttpError(409, "An account with this email already exists. Sign in instead, or use “Forgot password?”.", "EMAIL_EXISTS");
    throw e;
  }
  return user;
}

export async function setPassword(userId: string, password: string, opts: { endSessions: boolean } = { endSessions: true }) {
  checkPasswordRules(password);
  const hash = await hashPassword(password);
  await (await col("users")).updateOne(
    { _id: userId },
    { $set: { password_hash: hash, updated_at: new Date() }, ...(opts.endSessions ? { $inc: { session_version: 1 } } : {}) },
  );
}

/** Replace the password with a random one nobody knows (and end sessions). */
export async function scramblePassword(userId: string) {
  await (await col("users")).updateOne(
    { _id: userId },
    { $set: { password_hash: await hashPassword(randomBytes(24).toString("base64url")), updated_at: new Date() }, $inc: { session_version: 1 } },
  );
}

/** Every session of the user ends (all devices). */
export async function endAllSessions(userId: string) {
  await (await col("users")).updateOne({ _id: userId }, { $inc: { session_version: 1 }, $set: { updated_at: new Date() } });
}

export async function confirmEmail(userId: string): Promise<Date> {
  const now = new Date();
  const u = await (await col("users")).findOneAndUpdate(
    { _id: userId },
    [{ $set: { email_confirmed_at: { $ifNull: ["$email_confirmed_at", now] }, updated_at: now } }],
    { returnDocument: "after" },
  );
  return u?.email_confirmed_at ?? now;
}

/** Email + password sign-in. Same message for a wrong email and a wrong password. */
export async function signInWithPassword(email: string, password: string): Promise<UserDoc> {
  const u = await findUserByEmail(email);
  const ok = u?.password_hash ? await bcrypt.compare(password, u.password_hash) : false;
  if (!u || !ok) throw new HttpError(400, "Invalid login credentials", "INVALID_CREDENTIALS");
  if (!u.email_confirmed_at) throw new HttpError(400, "Email not confirmed", "EMAIL_NOT_CONFIRMED");
  assertNotBanned(u);
  return u;
}

function assertNotBanned(u: UserDoc) {
  if (u.banned_until && u.banned_until > new Date()) throw new HttpError(403, "This account is blocked. Please contact the store.", "BANNED");
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

export async function issueSession(u: UserDoc): Promise<string> {
  await (await col("users")).updateOne({ _id: u._id }, { $set: { last_sign_in_at: new Date() } });
  return issueToken("sess", { sub: u._id, v: u.session_version }, SESSION_TTL_SECONDS);
}

export const sessionCookieOptions = (secure: boolean) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure,
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
});

/** The user a session token belongs to, or null (expired, signed out everywhere, deleted, banned). */
export async function verifySession(token: string | null | undefined): Promise<{ id: string; email: string } | null> {
  const data = readToken<{ sub: string; v: number }>("sess", token);
  if (!data) return null;
  const u = await findUser(data.sub);
  if (!u || u.session_version !== data.v) return null;
  if (u.banned_until && u.banned_until > new Date()) return null;
  return { id: u._id, email: u.email };
}

/* ------------------------------------------------------------------ */
/* One-time codes and links                                            */
/* ------------------------------------------------------------------ */

/**
 * A new 6-digit code for this email and purpose; earlier codes of the same purpose stop working.
 * `extra` carries what a sign-up applies when the code is confirmed (password hash, name).
 */
export async function createCode(email: string, purpose: "signin" | "signup", extra: Pick<AuthCodeDoc, "password_hash" | "full_name"> = {}): Promise<string> {
  const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
  const codes = await col("auth_codes");
  const addr = normEmail(email);
  await codes.deleteMany({ email: addr, purpose });
  const now = new Date();
  await codes.insertOne({ _id: new ObjectId(), email: addr, purpose, code_hash: sha(code), attempts: 0, expires_at: new Date(now.getTime() + CODE_TTL_MS), created_at: now, ...extra });
  return code;
}

/** Checks a code (any purpose that sends codes). Wrong codes count; after 5 wrong tries the code is dead. */
export async function consumeCode(email: string, code: string): Promise<AuthCodeDoc> {
  const codes = await col("auth_codes");
  const addr = normEmail(email);
  const live = await codes.find({ email: addr, purpose: { $in: ["signin", "signup"] }, expires_at: { $gt: new Date() } }).sort({ created_at: -1 }).toArray();
  const wanted = sha(code.replace(/\D/g, ""));
  const hit = live.find((c) => c.attempts < MAX_CODE_ATTEMPTS && safeEqual(c.code_hash, wanted));
  if (!hit) {
    if (live.length) await codes.updateMany({ _id: { $in: live.map((c) => c._id) } }, { $inc: { attempts: 1 } });
    throw new HttpError(400, "Token has expired or is invalid", "OTP_EXPIRED");
  }
  // Single use: whoever deletes it first wins (two parallel submits can't both sign in).
  const del = await codes.deleteOne({ _id: hit._id });
  if (del.deletedCount !== 1) throw new HttpError(400, "Token has expired or is invalid", "OTP_EXPIRED");
  return hit;
}

/** A password-reset link token for the account (works once, for an hour). */
export async function createRecoveryToken(email: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const codes = await col("auth_codes");
  const addr = normEmail(email);
  await codes.deleteMany({ email: addr, purpose: "recovery" });
  const now = new Date();
  await codes.insertOne({ _id: new ObjectId(), email: addr, purpose: "recovery", code_hash: sha(token), attempts: 0, expires_at: new Date(now.getTime() + LINK_TTL_MS), created_at: now });
  return token;
}

export async function consumeRecoveryToken(token: string): Promise<UserDoc | null> {
  const hit = await (await col("auth_codes")).findOneAndDelete({ purpose: "recovery", code_hash: sha(token), expires_at: { $gt: new Date() } });
  if (!hit) return null;
  return findUserByEmail(hit.email);
}

/**
 * Signs in with an emailed code. A new email gets an account (like Supabase's signInWithOtp); a
 * sign-up code confirms the account created with a password. Signing in with a code to an account
 * that was never confirmed replaces its password: someone else may have registered this address with
 * THEIR password, so only the inbox owner gets in (they can set a password later).
 */
export async function signInWithCode(email: string, code: string): Promise<UserDoc> {
  const used = await consumeCode(email, code);
  let u = await findUserByEmail(email);
  if (!u) {
    u = await createUser({ email, passwordHash: used.purpose === "signup" ? (used.password_hash ?? null) : null, confirmed: true, fullName: used.full_name ?? null }).catch(async (e) => {
      const again = await findUserByEmail(email);
      if (again) return again;
      throw e;
    });
  } else if (!u.email_confirmed_at) {
    if (used.purpose === "signup" && used.password_hash) {
      await (await col("users")).updateOne({ _id: u._id }, { $set: { password_hash: used.password_hash } });
    } else if (u.password_hash) {
      await scramblePassword(u._id);
    }
    await confirmEmail(u._id);
    u = (await findUser(u._id))!;
  }
  if (used.full_name) {
    await (await col("profiles")).updateOne({ _id: u._id, $or: [{ full_name: null }, { full_name: "" }] }, { $set: { full_name: used.full_name, updated_at: new Date() } });
  }
  assertNotBanned(u);
  return u;
}
