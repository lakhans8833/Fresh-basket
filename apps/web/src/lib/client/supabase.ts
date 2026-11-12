"use client";

/**
 * Browser sign-in client. It keeps the small part of the Supabase Auth client API the sign-in forms
 * use (signInWithPassword, verifyOtp, updateUser, …) but talks to this store's own /api/auth/*
 * routes, which keep accounts in MongoDB. Every method resolves to `{ data, error }` like before.
 */

type AuthError = { message: string; code?: string; status?: number };
type Result<T = unknown> = { data: T; error: AuthError | null };

async function call<T = unknown>(path: string, body?: unknown): Promise<Result<T | null>> {
  try {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string } & T;
    if (!res.ok) {
      const code = data?.code === "RATE_LIMITED" ? "over_request_rate_limit" : data?.code === "OTP_EXPIRED" ? "otp_expired" : data?.code?.toLowerCase();
      return { data: null, error: { message: data?.error || `Request failed (${res.status})`, code, status: res.status } };
    }
    return { data, error: null };
  } catch (e) {
    return { data: null, error: { message: (e as Error).message || "Network error", status: 0 } };
  }
}

const listeners = new Set<(event: "SIGNED_IN" | "SIGNED_OUT", session: { user: { id: string } } | null) => void>();

export interface BrowserAuthClient {
  auth: {
    signInWithPassword(p: { email: string; password: string }): Promise<Result>;
    verifyOtp(p: { email: string; token: string; type?: string }): Promise<Result>;
    signInWithOtp(p: { email: string; options?: { data?: { full_name?: string }; [k: string]: unknown } }): Promise<Result>;
    signUp(p: { email: string; password: string; options?: { data?: { full_name?: string }; [k: string]: unknown } }): Promise<Result<{ user: { identities: unknown[] } | null; session: object | null }>>;
    resend(p: { type: string; email: string; options?: Record<string, unknown> }): Promise<Result>;
    resetPasswordForEmail(email: string, opts?: unknown): Promise<Result>;
    updateUser(p: { password: string }): Promise<Result>;
    signOut(p?: { scope?: "local" | "others" | "global" }): Promise<Result>;
    signInWithOAuth(p: unknown): Promise<Result>;
    onAuthStateChange(cb: (event: "SIGNED_IN" | "SIGNED_OUT", session: { user: { id: string } } | null) => void): { data: { subscription: { unsubscribe(): void } } };
  };
}

const client: BrowserAuthClient = {
  auth: {
    signInWithPassword: (p) => call("/api/auth/login", p),
    verifyOtp: (p) => call("/api/auth/verify", { email: p.email, token: p.token }),
    signInWithOtp: (p) => call("/api/auth/email", { action: "signin", email: p.email, name: p.options?.data?.full_name ?? null }),
    signUp: async (p) => {
      const r = await call<{ session?: boolean }>("/api/auth/email", { action: "signup", email: p.email, password: p.password, name: p.options?.data?.full_name ?? null });
      // session: true → the store has no email service, so the account was created and signed in at once.
      return { data: r.error ? { user: null, session: null } : { user: { identities: [{}] }, session: r.data?.session ? {} : null }, error: r.error };
    },
    resend: (p) => call("/api/auth/email", { action: "resend", email: p.email }),
    resetPasswordForEmail: (email) => call("/api/auth/email", { action: "recovery", email }),
    updateUser: (p) => call("/api/auth/password", { password: p.password }),
    signOut: async (p) => {
      const r = await call(`/api/auth/logout${p?.scope && p.scope !== "local" ? `?scope=${p.scope}` : ""}`);
      if (!p?.scope || p.scope === "local") for (const l of listeners) l("SIGNED_OUT", null);
      return r;
    },
    signInWithOAuth: async () => ({ data: null, error: { message: "Google sign-in isn't available on this store. Please use an email code or password." } }),
    onAuthStateChange: (cb) => {
      listeners.add(cb);
      return { data: { subscription: { unsubscribe: () => void listeners.delete(cb) } } };
    },
  },
};

/** The browser sign-in client (always available; the server says if accounts aren't configured). */
export function getBrowserSupabase(): BrowserAuthClient {
  return client;
}
