import "server-only";
import { BRAND_NAME } from "@freshbasket/shared";
import { createCode, createRecoveryToken, createUser, findUserByEmail, hashPassword, checkPasswordRules, normEmail } from "./accounts";
import { env } from "./env";
import { HttpError } from "./http";
import { sendMail } from "./mail";
import { getSettings } from "./settings";

/**
 * Account emails, sent by this app over SMTP. Codes and links are created in lib/accounts.ts (only
 * their hash is stored) and checked by /api/auth/verify and /auth/callback.
 *
 * - signin:   one-time code; a new email gets an account (like signInWithOtp with shouldCreateUser).
 * - signup:   creates an email + password account and emails the confirmation code.
 * - resend:   a fresh code for an account that isn't confirmed yet (or any existing account).
 * - recovery: a "set a new password" link to /auth/callback (token_hash, works on any device).
 */
export type AuthEmailAction = "signin" | "signup" | "resend" | "recovery";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function codeMail(store: string, to: string, code: string, intro: string) {
  const subject = `${code} is your ${store} code`;
  const text = `${intro}\n\nYour code: ${code}\n\nEnter it in the ${store} website or app. It works once and expires soon.\nIf you didn't ask for this, you can ignore this email.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#13231a">
<h2 style="color:#0b6623;margin:0 0 12px">${esc(store)}</h2>
<p style="margin:0 0 16px">${esc(intro)}</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:8px;margin:0 0 16px;color:#0b6623">${esc(code)}</p>
<p style="margin:0 0 8px;color:#3a4b40">Enter it in the ${esc(store)} website or app. It works once and expires soon.</p>
<p style="margin:0;color:#5f6d62;font-size:13px">If you didn't ask for this, you can ignore this email.</p>
</div>`;
  return { to, subject, text, html };
}

function linkMail(store: string, to: string, link: string) {
  const subject = `Set a new password for ${store}`;
  const text = `Someone (hopefully you) asked to set a new password for your ${store} account.\n\nOpen this link to choose a new password:\n${link}\n\nIt works once and expires soon. If you didn't ask for this, you can ignore this email.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#13231a">
<h2 style="color:#0b6623;margin:0 0 12px">${esc(store)}</h2>
<p style="margin:0 0 16px">Someone (hopefully you) asked to set a new password for your ${esc(store)} account.</p>
<p style="margin:0 0 16px"><a href="${esc(link)}" style="background:#15803d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Set a new password</a></p>
<p style="margin:0;color:#5f6d62;font-size:13px">It works once and expires soon. If you didn't ask for this, you can ignore this email.</p>
</div>`;
  return { to, subject, text, html };
}

export async function sendAuthEmail(action: AuthEmailAction, email: string, opts: { name?: string | null; password?: string | null } = {}) {
  const store = (await getSettings().catch(() => null))?.storeName ?? BRAND_NAME;
  const addr = normEmail(email);
  const name = opts.name?.trim() || null;

  if (action === "recovery") {
    // Same answer whether or not the account exists, so nobody can probe which emails are registered.
    if (!(await findUserByEmail(addr))) return;
    const token = await createRecoveryToken(addr);
    const link = `${env.appUrl}/auth/callback?token_hash=${encodeURIComponent(token)}&type=recovery&next=${encodeURIComponent("/reset-password")}`;
    await sendMail(linkMail(store, addr, link));
    return;
  }

  if (action === "signup") {
    if (!opts.password) throw new HttpError(400, "Choose a password.");
    checkPasswordRules(opts.password);
    const existing = await findUserByEmail(addr);
    if (existing?.email_confirmed_at) {
      throw new HttpError(409, "An account with this email already exists. Sign in instead, or use “Forgot password?”.", "EMAIL_EXISTS");
    }
    const hash = await hashPassword(opts.password);
    // A new address gets its (unconfirmed) account now; for an existing unconfirmed one, the password
    // chosen here only takes effect when the code from this email is entered.
    if (!existing) await createUser({ email: addr, passwordHash: hash, confirmed: false, fullName: name }).catch(() => undefined);
    const code = await createCode(addr, "signup", { password_hash: hash, full_name: name });
    await sendMail(codeMail(store, addr, code, `Welcome to ${store}! Confirm your email to finish creating your account.`));
    return;
  }

  // signin / resend: a one-time code. An email without an account gets one when the code is entered.
  const code = await createCode(addr, "signin", { full_name: name });
  await sendMail(
    codeMail(store, addr, code, action === "resend" ? "Here is a new code to confirm your email." : `Here is your code to sign in to ${store}.`),
  );
}
