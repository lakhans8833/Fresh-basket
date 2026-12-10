"use client";

import { useSyncExternalStore } from "react";
import { Download, Smartphone } from "lucide-react";
import { installPath, type InstallPath } from "@/lib/pwa/install-rules";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/*
 * One shared install state for the whole page. Chrome/Edge/Android fire `beforeinstallprompt` once and the
 * saved event can be used only once, so the install card and the footer button share it. The event lives in
 * memory only — never serialised. Only `appinstalled` or a standalone launch counts as "installed".
 */
type InstallState = { canPrompt: boolean; installed: boolean; path: InstallPath | null; ready: boolean };
let deferred: BeforeInstallPromptEvent | null = null;
let state: InstallState = { canPrompt: false, installed: false, path: null, ready: false };
const listeners = new Set<() => void>();
const SERVER_STATE: InstallState = { canPrompt: false, installed: false, path: null, ready: false };

function standaloneNow() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

function recompute(next: Partial<InstallState> = {}) {
  const merged = { ...state, ...next };
  const installed = merged.installed || standaloneNow();
  state = {
    ...merged,
    installed,
    ready: true,
    path: installPath(navigator.userAgent, { standalone: installed, canPrompt: merged.canPrompt, maxTouchPoints: navigator.maxTouchPoints }),
  };
  listeners.forEach((l) => l());
}

// Listen as soon as this module loads (before React hydrates): Chrome can fire the install prompt early on
// repeat visits, and an event fired before a listener exists is lost.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // we show our own card; the browser's dialog opens only from a tap on Install App
    deferred = e as BeforeInstallPromptEvent;
    recompute({ canPrompt: true });
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    try {
      localStorage.setItem("rfb_app_installed_v1", String(Date.now()));
    } catch {
      /* storage blocked */
    }
    recompute({ installed: true, canPrompt: false });
    window.dispatchEvent(new Event("rfb:installed"));
  });
  window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", () => recompute());
}

function subscribe(l: () => void) {
  listeners.add(l);
  if (!state.ready) recompute();
  return () => listeners.delete(l);
}

export type PromptOutcome = "accepted" | "dismissed" | "unavailable" | "error";

export function usePwaInstall() {
  const s = useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
  /** Must be called from a tap. Uses the saved event once; "accepted" is the user's choice, not proof of install. */
  async function promptInstall(): Promise<PromptOutcome> {
    const e = deferred;
    if (!e) return "unavailable";
    deferred = null;
    recompute({ canPrompt: false });
    try {
      await e.prompt();
      const choice = await e.userChoice;
      return choice.outcome;
    } catch {
      return "error"; // event expired or already used — the card falls back to menu instructions
    }
  }
  return { ...s, promptInstall };
}

/** Opens the single install card (the coordinator in install-promo.tsx) — e.g. from the footer. */
export function openInstallCard() {
  window.dispatchEvent(new Event("rfb:open-install"));
}

/** Small, always-available footer entry: "Install App" (native dialog possible) or "How to Install". */
export function InstallAppButton() {
  const pwa = usePwaInstall();
  if (!pwa.ready || pwa.installed) return null;
  const native = pwa.path === "prompt";
  return (
    <div className="mt-6">
      <button
        type="button"
        onClick={openInstallCard}
        className="inline-flex h-11 items-center gap-2 rounded-full bg-lime-300 px-5 text-sm font-semibold text-forest-900 transition-colors hover:bg-lime-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-300"
      >
        {native ? <Download className="size-4" aria-hidden /> : <Smartphone className="size-4" aria-hidden />}
        {native ? "Install App" : "How to Install"}
      </button>
    </div>
  );
}
