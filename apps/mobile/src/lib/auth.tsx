import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Profile } from "@shared/types";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { api, ApiError, setAuthHandlers } from "./api";
import { secureStorage } from "./storage";
import { supabaseSessionStore } from "./session-storage";

/**
 * Accounts live in the store's own database (MongoDB Atlas), reached only through the website's API —
 * the app never talks to the database directly. "accounts": email + password / emailed codes;
 * "dev": development server sign-in with just an email.
 */
export type AuthMode = "dev" | "accounts" | "unconfigured";

interface AuthConfigResponse {
  mode: AuthMode;
  /** "app": the store emails sign-in / sign-up codes (POST /api/auth/email); "none": email isn't set up (password only). */
  emailCodes?: "app" | "none";
}

interface AuthState {
  /** null until /api/auth/config has loaded (or failed) */
  mode: AuthMode | null;
  configError: string | null;
  ready: boolean;
  profile: Profile | null;
  signedIn: boolean;
  /** True when the store can email sign-in codes; otherwise only password sign-in is offered. */
  emailCodes: boolean;
  devLogin(email: string, name?: string): Promise<void>;
  signInWithPassword(email: string, password: string): Promise<void>;
  signUpWithPassword(email: string, password: string, name?: string): Promise<{ needsConfirmation: boolean }>;
  /** Passwordless: emails a one-time code (a new customer gets an account on the first code). */
  sendEmailCode(email: string, name?: string): Promise<void>;
  /** Checks the emailed code. "email" = code sign-in, "signup" = confirm a new password account. */
  /** `password`: the one typed at sign-up — set again after the code is confirmed (see below). */
  verifyEmailCode(email: string, code: string, kind: "email" | "signup", password?: string): Promise<void>;
  resendSignupCode(email: string): Promise<void>;
  /** Google sign-in is not offered by the store's own accounts (kept so screens can hide the button). */
  googleEnabled: boolean;
  signInWithGoogle(): Promise<boolean>;
  /** Old Google-redirect links (freshbasket://auth-callback): nothing to exchange any more. */
  completeOAuthRedirect(code: string): Promise<void>;
  signOut(): Promise<void>;
  refreshProfile(): Promise<Profile | null>;
  setProfile(p: Profile): void;
  retryConfig(): void;
}

const DEV_TOKEN_KEY = "fb.devToken";
/** The store's session token (Keychain / Keystore on phones), sent as `Authorization: Bearer`. */
const SESSION_TOKEN_KEY = "fb.sessionToken";
const PROFILE_CACHE_KEY = "fb.profile";

/** Sessions left by the earlier Supabase build ("sb-<project>-auth-token"): removed once, they no longer work. */
async function removeOldSupabaseSessions() {
  const keys = await AsyncStorage.getAllKeys().catch(() => [] as readonly string[]);
  for (const k of keys.filter((k) => /^sb-.+-auth-token$/.test(k))) await supabaseSessionStore.removeItem(k).catch(() => undefined);
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<AuthMode | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const configErrorRef = useRef<string | null>(null);
  configErrorRef.current = configError;
  const [ready, setReady] = useState(false);
  const [profile, setProfileState] = useState<Profile | null>(null);
  const [emailCodes, setEmailCodes] = useState(false);
  // The last profile we loaded is kept on the phone, so a signed-in customer doesn't look signed out
  // just because the store couldn't be reached when the app opened.
  const setProfile = useCallback((p: Profile | null) => {
    setProfileState(p);
    void (p ? AsyncStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(p)) : AsyncStorage.removeItem(PROFILE_CACHE_KEY)).catch(() => undefined);
  }, []);
  const profileStale = useRef(false);
  const [configAttempt, setConfigAttempt] = useState(0);

  const token = useRef<string | null>(null);
  const modeRef = useRef<AuthMode | null>(null);
  const tokenKey = () => (modeRef.current === "dev" ? DEV_TOKEN_KEY : SESSION_TOKEN_KEY);

  const getToken = useCallback(async (): Promise<string | null> => token.current, []);

  const saveToken = useCallback(async (t: string) => {
    token.current = t;
    await secureStorage.set(tokenKey(), t);
  }, []);

  const clearLocal = useCallback(async () => {
    token.current = null;
    await secureStorage.remove(DEV_TOKEN_KEY);
    await secureStorage.remove(SESSION_TOKEN_KEY);
    setProfile(null);
  }, [setProfile]);

  /** Show the account last loaded on this phone (marked to be checked again when the app is back online). */
  const loadCachedProfile = useCallback(async (): Promise<Profile | null> => {
    const cached = await AsyncStorage.getItem(PROFILE_CACHE_KEY).catch(() => null);
    if (!cached) return null;
    try {
      const p = JSON.parse(cached) as Profile;
      profileStale.current = true;
      setProfileState(p);
      return p;
    } catch {
      return null;
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!token.current) {
      setProfile(null);
      return null;
    }
    try {
      const { profile } = await api<{ profile: Profile | null }>("/api/me");
      profileStale.current = false;
      // The server no longer knows this token (expired / signed out everywhere): forget it here too.
      if (!profile) {
        await clearLocal();
        return null;
      }
      setProfile(profile);
      return profile;
    } catch (e) {
      // Signed out on the server (401) → signed out here too (the 401 handler clears it). A network or
      // server error → keep showing the account we last loaded and try again when the app comes back.
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return null;
      return loadCachedProfile();
    }
  }, [setProfile, loadCachedProfile, clearLocal]);

  // Back in the app after a failed start (no network): load the account / store settings again.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (st) => {
      if (st !== "active") return;
      if (profileStale.current) void refreshProfile();
      if (configErrorRef.current) setConfigAttempt((n) => n + 1);
    });
    return () => sub.remove();
  }, [refreshProfile]);

  useEffect(() => {
    // Token rejected by the server (expired, or "sign out everywhere"): drop it on this phone.
    setAuthHandlers(getToken, () => void clearLocal());
  }, [getToken, clearLocal]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setConfigError(null);
      // The saved token is read before the network, so an offline start still knows who is signed in.
      if (!token.current) {
        token.current = (await secureStorage.get(SESSION_TOKEN_KEY)) ?? (await secureStorage.get(DEV_TOKEN_KEY));
      }
      try {
        const cfg = await api<AuthConfigResponse>("/api/auth/config", { auth: false });
        if (cancelled) return;
        modeRef.current = cfg.mode;
        setEmailCodes(cfg.emailCodes === "app");
        setMode(cfg.mode);
        void removeOldSupabaseSessions();
        await refreshProfile();
      } catch (e) {
        if (!cancelled) {
          setConfigError(e instanceof Error ? e.message : "Could not reach the store.");
          // Offline at start: still show the account last used here; it's checked when the app is back.
          if (token.current) await loadCachedProfile();
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [configAttempt, refreshProfile, loadCachedProfile]);

  const signedInWith = useCallback(
    async (t: string) => {
      await saveToken(t);
      const p = await refreshProfile();
      if (!p) throw new Error("Signed in, but could not load your profile. Please try again.");
    },
    [saveToken, refreshProfile],
  );

  const devLogin = useCallback(
    async (email: string, name?: string) => {
      const res = await api<{ profile: Profile; token: string }>("/api/auth/dev-login", {
        method: "POST",
        body: { email: email.trim(), ...(name ? { name } : {}) },
        auth: false,
      });
      await saveToken(res.token);
      setProfile(res.profile);
    },
    [saveToken, setProfile],
  );

  const signInWithPassword = useCallback(
    async (email: string, password: string) => {
      const res = await api<{ token: string }>("/api/auth/login", { method: "POST", body: { email: email.trim().toLowerCase(), password }, auth: false });
      await signedInWith(res.token);
    },
    [signedInWith],
  );

  const signUpWithPassword = useCallback(
    async (email: string, password: string, name?: string) => {
      // With email set up the store sends a confirmation code; without it the account is ready at once.
      const res = await api<{ sent: boolean; token?: string }>("/api/auth/email", {
        method: "POST",
        body: { action: "signup", email: email.trim().toLowerCase(), password, name: name ?? null },
        auth: false,
      });
      if (res.token) {
        await signedInWith(res.token);
        return { needsConfirmation: false };
      }
      return { needsConfirmation: true };
    },
    [signedInWith],
  );

  const sendEmailCode = useCallback(async (email: string, name?: string) => {
    await api("/api/auth/email", { method: "POST", body: { action: "signin", email: email.trim().toLowerCase(), name: name ?? null }, auth: false });
  }, []);

  const verifyEmailCode = useCallback(
    async (email: string, code: string, kind: "email" | "signup", password?: string) => {
      const res = await api<{ token: string }>("/api/auth/verify", { method: "POST", body: { email: email.trim().toLowerCase(), token: code.trim() }, auth: false });
      await saveToken(res.token);
      // Whoever proves the inbox owns the account (same as the website): if the address had an older,
      // unconfirmed sign-up — maybe by someone else — set the password typed now; this also ends every
      // other session of the account and returns a fresh one for this phone.
      if (kind === "signup" && password && password.length >= 8) {
        const set = await api<{ token: string }>("/api/auth/password", { method: "POST", body: { password } }).catch(() => null);
        if (set?.token) await saveToken(set.token);
      }
      const p = await refreshProfile();
      if (!p) throw new Error("Signed in, but could not load your profile. Please try again.");
    },
    [saveToken, refreshProfile],
  );

  const resendSignupCode = useCallback(async (email: string) => {
    await api("/api/auth/email", { method: "POST", body: { action: "resend", email: email.trim().toLowerCase() }, auth: false });
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    throw new Error("Google sign-in isn't available. Please use your email.");
  }, []);

  const completeOAuthRedirect = useCallback(async () => undefined, []);

  const signOut = useCallback(async () => {
    // Ends this phone's session on the server too (best effort: offline, the token is still removed here).
    if (token.current) await api("/api/auth/logout", { method: "POST", timeoutMs: 8000 }).catch(() => undefined);
    await clearLocal();
  }, [clearLocal]);

  const value = useMemo<AuthState>(
    () => ({
      mode,
      configError,
      ready,
      profile,
      signedIn: profile !== null,
      emailCodes,
      devLogin,
      signInWithPassword,
      signUpWithPassword,
      sendEmailCode,
      verifyEmailCode,
      resendSignupCode,
      googleEnabled: false,
      signInWithGoogle,
      completeOAuthRedirect,
      signOut,
      refreshProfile,
      setProfile,
      retryConfig: () => setConfigAttempt((n) => n + 1),
    }),
    [mode, configError, ready, profile, emailCodes, devLogin, signInWithPassword, signUpWithPassword, sendEmailCode, verifyEmailCode, resendSignupCode, signInWithGoogle, completeOAuthRedirect, signOut, refreshProfile, setProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
