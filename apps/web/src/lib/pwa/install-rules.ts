/**
 * PWA install — pure rules (no DOM), shared by the install card, the footer button and the tests.
 *
 * Platform paths (spec §3):
 *  - "prompt"      Chrome / Edge / Samsung Internet / Android Chrome fired `beforeinstallprompt` → our button opens
 *                  the browser's own install dialog.
 *  - "ios-safari"  iPhone / iPad Safari: no install event exists → Share → Add to Home Screen steps.
 *  - "ios-other"   Chrome/Firefox/Edge on iOS: Add to Home Screen lives in their Share menu too (iOS 16.4+).
 *  - "in-app"      Instagram / Facebook / WhatsApp / LinkedIn / Snapchat in-app browsers → "Open in your browser".
 *  - "menu"        Desktop/Android browsers that can install but haven't fired the event yet → browser-menu steps.
 *  - "installed"   Running as the installed app (standalone) → never promote installing.
 */
export type InstallPath = "prompt" | "ios-safari" | "ios-other" | "in-app" | "menu" | "installed";

export function installPath(ua: string, opts: { standalone: boolean; canPrompt: boolean; maxTouchPoints?: number; platform?: string }): InstallPath {
  if (opts.standalone) return "installed";
  if (/FBAN|FBAV|FB_IAB|Instagram|WhatsApp|LinkedInApp|Snapchat|Line\//i.test(ua)) return "in-app";
  if (opts.canPrompt) return "prompt";
  // iPadOS 13+ reports itself as a Mac — a Mac with touch points is an iPad.
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (opts.maxTouchPoints ?? 0) > 1);
  if (ios) return /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua) ? "ios-other" : "ios-safari";
  return "menu";
}

/** Steps shown when the browser can't open its own install dialog. Accurate per platform, never a fake dialog. */
export function installSteps(path: InstallPath, ua = ""): { title: string; steps: string[] } {
  switch (path) {
    case "ios-safari":
      return { title: "Add to your iPhone home screen", steps: ["Tap the Share button (square with an arrow) in Safari.", "Scroll and tap “Add to Home Screen”.", "Tap “Add” — the Rams Fresh Basket icon appears on your home screen."] };
    case "ios-other":
      return { title: "Add to your home screen", steps: ["Tap the Share button in your browser’s address bar or menu.", "Tap “Add to Home Screen”.", "Tap “Add”. If you don’t see it, open ramsfreshbasket.com in Safari and add it from there."] };
    case "in-app":
      return { title: "Open in your browser first", steps: ["Tap the ⋯ or ⋮ menu at the top of this screen.", "Choose “Open in browser” (or “Open in Chrome / Safari”).", "Then use Install App from the website."] };
    case "menu":
      return /Firefox/i.test(ua) && !/Android/i.test(ua)
        ? { title: "Install isn’t available in this browser", steps: ["Desktop Firefox can’t install websites as apps.", "Open ramsfreshbasket.com in Chrome or Edge to install it — or keep shopping here, everything works the same."] }
        : { title: "Install from your browser menu", steps: ["Open your browser’s menu (⋮ or ⋯).", "Choose “Install app” or “Add to Home screen”.", "Confirm — Rams Fresh Basket opens like an app from your home screen."] };
    default:
      return { title: "", steps: [] };
  }
}

/** Versioned keys: bump the version to reset everyone's snooze after a big redesign. */
export const PROMO_SNOOZE_KEY = "rfb_install_promo_v1_snoozed_at";
export const PROMO_SESSION_KEY = "rfb_install_promo_v1_seen";
export const PAGEVIEW_SESSION_KEY = "rfb_pageviews_v1";
export const PROMO_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
export const PROMO_DELAY_MS = 10_000;

/** Pages where the card may appear (spec: homepage / shop / browsing — never cart, order, checkout, sign-in, account, admin). */
export function promoAllowedOn(pathname: string): boolean {
  if (/^\/(cart|order|orders|checkout|pay|login|auth|account|admin|reset-password|buy-again)(\/|$)/.test(pathname)) return false;
  return pathname === "/" || /^\/(shop|deals|in-season|categories|app|category\/[^/]+|product\/[^/]+)\/?$/.test(pathname);
}

export function snoozed(snoozedAt: number | null, now: number): boolean {
  return snoozedAt !== null && now - snoozedAt < PROMO_SNOOZE_MS;
}

/** Engagement gate: second page view in this session, or 10 s on the page (the timer is the caller's). */
export function engagedEnough(pageViews: number, msOnPage: number): boolean {
  return pageViews >= 2 || msOnPage >= PROMO_DELAY_MS;
}

/**
 * True when nothing must not be interrupted: no open dialog/sheet (PIN dialog, cart drawer, menus), no focused
 * text field (keyboard up, form in progress). The caller passes what it sees in the DOM.
 */
export function quietMoment(s: { openDialogs: number; typing: boolean; hidden: boolean }): boolean {
  return s.openDialogs === 0 && !s.typing && !s.hidden;
}
