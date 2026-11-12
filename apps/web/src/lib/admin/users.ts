import "server-only";
import type { Profile } from "@freshbasket/shared";
import { ciEquals, col, escapeRegex, isDuplicateKey, lockDoc, tx } from "../db";
import { badRequest, conflict, forbidden, notFound } from "../http";
import { confirmEmail, createRecoveryToken, endAllSessions, findUser, normEmail, scramblePassword, setPassword } from "../accounts";
import { sendAuthEmail } from "../auth-email";
import { emailCodesBySmtp } from "../env";
import { HttpError } from "../http";

export interface AdminUser {
  id: string;
  email: string | null;
  fullName: string | null;
  phone: string | null;
  role: Profile["role"];
  createdAt: string | null;
  emailConfirmedAt: string | null;
  lastSignInAt: string | null;
  orders: number;
}

/** Customers and staff with their sign-up / email-confirmation status. */
export async function adminListUsers(q?: string | null): Promise<AdminUser[]> {
  const users = await col("users");
  let filter: Record<string, unknown> = {};
  if (q && q.trim()) {
    const re = new RegExp(escapeRegex(q.trim()), "i");
    const byLogin = (await users.find({ email: re }, { projection: { _id: 1 } }).toArray()).map((u) => u._id);
    filter = { $or: [{ email: re }, { full_name: re }, { phone: re }, { _id: { $in: byLogin } }] };
  }
  const profiles = await (await col("profiles")).find(filter).toArray();
  const logins = new Map((await users.find({ _id: { $in: profiles.map((p) => p._id) } }).toArray()).map((u) => [u._id, u]));
  const counts = new Map(
    (await (await col("orders")).aggregate<{ _id: string; n: number }>([
      { $match: { user_id: { $in: profiles.map((p) => p._id) }, status: { $ne: "cancelled" } } },
      { $group: { _id: "$user_id", n: { $sum: 1 } } },
    ]).toArray()).map((c) => [c._id, c.n]),
  );
  const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
  const rank = (r: string) => (r === "admin" ? 0 : r === "staff" ? 1 : 2);
  return profiles
    .map((p) => {
      const u = logins.get(p._id);
      return {
        id: p._id, email: u?.email ?? p.email, fullName: p.full_name, phone: p.phone, role: p.role,
        createdAt: iso(u?.created_at), emailConfirmedAt: iso(u?.email_confirmed_at), lastSignInAt: iso(u?.last_sign_in_at), orders: counts.get(p._id) ?? 0,
      };
    })
    .sort((a, b) => rank(a.role) - rank(b.role) || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .slice(0, 300);
}

/** Owner accounts: ADMIN_EMAILS (the same list the deploy uses to bootstrap admins). */
function ownerEmails(): Set<string> {
  return new Set((process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
}

/**
 * Admins can't take over or lock out ANOTHER admin (change their sign-in email, create a reset link, set
 * their password, or demote them) unless the acting admin is a store owner: an account whose CONFIRMED
 * Supabase Auth email is listed in ADMIN_EMAILS. Otherwise one admin account (or a stolen admin session)
 * could take over the owner's account. Customers and staff can still be managed by any admin.
 */
export async function assertMayManageAccount(actorId: string, userId: string, what: string) {
  const target = await (await col("profiles")).findOne({ _id: userId }, { projection: { role: 1 } });
  if (!target || target.role !== "admin") return;
  const owners = ownerEmails();
  const actor = await findUser(actorId);
  if (actor?.email_confirmed_at && actor.email && owners.has(actor.email.toLowerCase())) return;
  throw forbidden(`Only the store owner can ${what} for another admin. Owner accounts are listed in ADMIN_EMAILS on the server.`);
}

/** Change a user's role. You can't change your own role, and the store always keeps one admin. */
export async function adminSetRole(actorId: string, userId: string, role: Profile["role"]) {
  if (actorId === userId) throw badRequest("You can't change your own role. Ask another admin.");
  if (role !== "admin") await assertMayManageAccount(actorId, userId, "change the role");
  return tx(async (t) => {
    const so = { session: t.session };
    const profiles = await col("profiles");
    // Lock the admin rows so two admins can't demote each other at the same moment.
    const admins = await profiles.find({ role: "admin" }, { ...so, projection: { _id: 1 } }).toArray();
    for (const a of admins) await lockDoc(t, "profiles", a._id);
    await lockDoc(t, "profiles", userId);
    const cur = await profiles.findOne({ _id: userId }, so);
    if (!cur) throw notFound("User not found.");
    if (cur.role === "admin" && role !== "admin" && admins.length <= 1) throw conflict("Keep at least one admin.");
    await profiles.updateOne({ _id: userId }, { $set: { role, updated_at: new Date() } }, so);
    return { id: userId, role };
  });
}

async function authUser(userId: string) {
  const u = await findUser(userId);
  if (!u) throw notFound("User not found.");
  return u;
}

/**
 * Mark a user's email as confirmed (e.g. they called the store and can't find the email).
 *
 * The password chosen at sign-up is REPLACED with a random one and existing sessions end: the store
 * can't know who typed that password. If someone else signed up with this address first, confirming it
 * would otherwise hand them the real owner's (now confirmed) account. The customer signs in with an
 * email code or "Forgot password" and can set their own password afterwards.
 */
export async function adminConfirmEmail(userId: string): Promise<{ id: string; emailConfirmedAt: string; passwordReset: boolean }> {
  const u = await authUser(userId);
  if (u.email_confirmed_at) return { id: userId, emailConfirmedAt: new Date(u.email_confirmed_at).toISOString(), passwordReset: false };
  const hadPassword = Boolean(u.password_hash);
  if (hadPassword) await scramblePassword(userId);
  const at = await confirmEmail(userId);
  return { id: userId, emailConfirmedAt: at.toISOString(), passwordReset: hadPassword };
}

/** Send the sign-up confirmation code again (needs SMTP). */
export async function adminResendConfirmation(userId: string): Promise<{ id: string; email: string }> {
  const u = await authUser(userId);
  if (!u.email) throw badRequest("This user has no email address.");
  if (u.email_confirmed_at) throw conflict("This email is already confirmed.");
  if (!emailCodesBySmtp()) throw new HttpError(503, "Email (SMTP) isn't set up on the server, so no email can be sent. Confirm the email here instead.");
  await sendAuthEmail("resend", u.email);
  return { id: userId, email: u.email };
}

/**
 * Edit a user's name, mobile and sign-in email (Admin → Users → Edit).
 * The email is the login: it is changed on the account and marked confirmed, because an admin is
 * vouching for it; the profile copy follows. Refused if another account already uses that address.
 */
export async function adminUpdateUser(
  actorId: string,
  userId: string,
  input: { fullName: string; phone: string | null; email: string },
): Promise<{ id: string; email: string; fullName: string; phone: string | null; emailConfirmedAt: string | null }> {
  const u = await authUser(userId);
  const email = normEmail(input.email);
  const emailChanged = (u.email ?? "").toLowerCase() !== email;
  const users = await col("users");
  if (emailChanged) {
    if (actorId === userId) throw badRequest("Change your own sign-in email from Your account → Profile.");
    await assertMayManageAccount(actorId, userId, "change the sign-in email");
    const taken = await users.findOne({ email: ciEquals(email), _id: { $ne: userId } }, { projection: { _id: 1 } });
    if (taken) throw conflict("Another account already uses that email.", undefined, "EMAIL_TAKEN");
    try {
      await users.updateOne({ _id: userId }, [{ $set: { email, email_confirmed_at: { $ifNull: ["$email_confirmed_at", new Date()] }, updated_at: new Date() } }]);
    } catch (e) {
      if (isDuplicateKey(e)) throw conflict("Another account already uses that email.", undefined, "EMAIL_TAKEN");
      throw e;
    }
  }
  const row = await (await col("profiles")).findOneAndUpdate(
    { _id: userId },
    { $set: { full_name: input.fullName.trim(), phone: input.phone, email, updated_at: new Date() } },
    { returnDocument: "after" },
  );
  if (!row) throw notFound("User not found.");
  const confirmed = (await findUser(userId))?.email_confirmed_at ?? null;
  return { id: userId, email: row.email ?? email, fullName: row.full_name ?? "", phone: row.phone, emailConfirmedAt: confirmed ? new Date(confirmed).toISOString() : null };
}

/**
 * A one-time password-reset link for a user who can't sign in (Admin → Users → Edit → Password).
 * It works on any phone or browser and doesn't depend on the email service: the admin sends it over
 * WhatsApp or copies it. It works once, for an hour.
 */
export async function adminCreateResetLink(actorId: string, userId: string, origin: string): Promise<{ id: string; email: string; link: string }> {
  if (actorId === userId) throw badRequest("Change your own password from Your account → Profile → Change password.");
  await assertMayManageAccount(actorId, userId, "create a password reset link");
  const u = await authUser(userId);
  if (!u.email) throw badRequest("This user has no email address.");
  const token = await createRecoveryToken(u.email);
  const link = `${origin}/auth/callback?token_hash=${encodeURIComponent(token)}&type=recovery&next=${encodeURIComponent("/reset-password")}`;
  return { id: userId, email: u.email, link };
}

/**
 * Set a new password for a user (Admin → Users → Edit → Password). The admin tells the person the
 * password; all their sessions end, so the old password and any signed-in device stop working.
 */
export async function adminSetPassword(actorId: string, userId: string, password: string): Promise<{ id: string }> {
  if (actorId === userId) throw badRequest("Change your own password from Your account → Profile → Change password.");
  await assertMayManageAccount(actorId, userId, "set the password");
  await authUser(userId);
  if (password.length < 8 || password.length > 72) throw badRequest("Use 8 to 72 characters.");
  await setPassword(userId, password, { endSessions: true });
  await endAllSessions(userId);
  return { id: userId };
}
