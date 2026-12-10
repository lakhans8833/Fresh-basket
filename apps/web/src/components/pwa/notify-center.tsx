"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Bell, BellOff, BellRing, CheckCircle2, Loader2, X } from "lucide-react";
import { openInstallCard, usePwaInstall } from "@/components/layout/install-app";
import { CATEGORY_LABEL, PUSH_CATEGORIES, type PushCategory } from "@/lib/pwa/push-rules";
import { promoAllowedOn } from "@/lib/pwa/install-rules";
import {
  currentSubscription,
  disablePush,
  enablePush,
  pushPermission,
  pushSupported,
  rememberCategories,
  savedCategories,
  updateCategories,
  type EnableResult,
} from "@/lib/pwa/push-client";

const NOTIFY_SNOOZE_KEY = "rfb_notify_card_v1_snoozed_at";
const NOTIFY_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function snoozedNotify() {
  try {
    return Date.now() - Number(localStorage.getItem(NOTIFY_SNOOZE_KEY) ?? 0) < NOTIFY_SNOOZE_MS;
  } catch {
    return false;
  }
}

function resultText(r: EnableResult): string {
  switch (r) {
    case "subscribed": return "You're in! We'll only send genuine offers and fresh arrivals, 7 AM–10 PM.";
    case "denied": return "Notifications are blocked for this site. To turn them on later, open your browser's site settings for ramsfreshbasket.com and allow Notifications.";
    case "dismissed": return "No problem — nothing was turned on.";
    case "unsupported": return "This browser can't receive notifications from websites.";
    default: return "Something went wrong. Please try again in a moment.";
  }
}

/**
 * Notifications (spec §2 + §4):
 * - A small NON-blocking card ("Fresh Mandi Updates") appears only after the app was installed or is running
 *   installed, never on page load of a normal visit, never with the install card, never twice in 7 days, and
 *   never once permission is granted or blocked. Permission is requested only when "Enable Notifications" is tapped.
 * - "Manage notifications" (footer) opens a panel to pick categories or turn notifications off.
 */
export function NotifyCenter({ publicKey }: { publicKey: string | null }) {
  const pwa = usePwaInstall();
  const pathname = usePathname() ?? "/";
  const [card, setCard] = useState(false);
  const [panel, setPanel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "info"; text: string } | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [cats, setCats] = useState<PushCategory[]>(["offers", "arrivals"]);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const configured = Boolean(publicKey);

  const refresh = useCallback(async () => {
    setCats(savedCategories());
    setSubscribed(Boolean(await currentSubscription()) && pushPermission() === "granted");
  }, []);

  // Offer the card: after a real install, or when running as the installed app.
  useEffect(() => {
    if (!configured) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offer = () => {
      if (!pushSupported() || pushPermission() !== "default" || snoozedNotify()) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.querySelector('[data-rfb-install]')) return; // never alongside the install card
        setCard(true);
      }, 1500);
    };
    window.addEventListener("rfb:offer-notify", offer);
    if (pwa.ready && pwa.installed && promoAllowedOn(pathname)) offer();
    return () => {
      clearTimeout(timer);
      window.removeEventListener("rfb:offer-notify", offer);
    };
  }, [configured, pwa.ready, pwa.installed, pathname]);

  useEffect(() => {
    const onOpen = () => {
      returnFocus.current = document.activeElement as HTMLElement | null;
      setMessage(null);
      setCard(false);
      setPanel(true);
      void refresh();
    };
    window.addEventListener("rfb:open-notify", onOpen);
    return () => window.removeEventListener("rfb:open-notify", onOpen);
  }, [refresh]);

  // Panel: Escape + focus trap + scroll lock.
  useEffect(() => {
    if (!panel) return;
    const el = panelRef.current;
    el?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return closePanel();
      if (e.key !== "Tab" || !el) return;
      const items = [...el.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href]')];
      const first = items[0], last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [panel]);

  function closePanel() {
    setPanel(false);
    requestAnimationFrame(() => returnFocus.current?.focus?.());
  }

  function notNow() {
    try {
      localStorage.setItem(NOTIFY_SNOOZE_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
    setCard(false);
  }

  async function enable(from: "card" | "panel") {
    if (!publicKey) return;
    setBusy(true);
    const r = await enablePush(publicKey, cats.length ? cats : ["offers", "arrivals"]);
    setBusy(false);
    if (r === "subscribed") rememberCategories(cats);
    setSubscribed(r === "subscribed");
    setMessage({ tone: r === "subscribed" ? "ok" : "info", text: resultText(r) });
    if (from === "card" && r !== "error") setTimeout(() => setCard(false), r === "subscribed" ? 3500 : 6000);
  }

  async function toggleCat(c: PushCategory) {
    const next = cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c];
    if (!next.length) return; // keep at least one; "Turn off" removes everything
    setCats(next);
    rememberCategories(next);
    if (subscribed) {
      setBusy(true);
      await updateCategories(next).catch(() => setMessage({ tone: "info", text: "Couldn't save — check your connection." }));
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    await disablePush();
    setBusy(false);
    setSubscribed(false);
    setMessage({ tone: "ok", text: "Notifications are off on this device." });
  }

  const perm = typeof window === "undefined" ? "unsupported" : pushPermission();
  const iosNeedsInstall = !pushSupported() && (pwa.path === "ios-safari" || pwa.path === "ios-other");

  return (
    <>
      {card ? (
        <section
          aria-labelledby="rfb-notify-title"
          // Phones: just under the top edge, so the cart bar, order button, WhatsApp button and tab bar stay visible.
          // Desktop: bottom-LEFT (the WhatsApp button is bottom-right).
          className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[65] rounded-3xl border border-line bg-white p-4 shadow-[var(--shadow-lift)] motion-safe:animate-[rfb-pop_240ms_cubic-bezier(0.2,0.8,0.2,1)] md:inset-x-auto md:bottom-6 md:left-6 md:top-auto md:w-[380px] md:motion-safe:animate-[rfb-rise_260ms_cubic-bezier(0.2,0.8,0.2,1)] print:hidden"
        >
          <div className="flex items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-lime-100 text-forest-800"><BellRing className="size-5" aria-hidden /></span>
            <div className="min-w-0 flex-1">
              <h2 id="rfb-notify-title" className="text-base font-semibold text-forest-900">Fresh Mandi Updates</h2>
              <p className="mt-0.5 text-sm leading-relaxed text-ink-soft">Get alerts for seasonal arrivals and today&apos;s real offers. Turn notifications off anytime.</p>
            </div>
            <button type="button" aria-label="Not now" onClick={notNow} className="-mr-1 -mt-1 grid size-11 shrink-0 place-items-center rounded-full text-muted hover:bg-sage-100"><X className="size-4" /></button>
          </div>
          {message ? (
            <p role="status" className={`mt-3 rounded-2xl p-3 text-sm ${message.tone === "ok" ? "bg-lime-50 text-forest-900" : "bg-sage-50 text-ink-soft"}`}>{message.text}</p>
          ) : (
            <div className="mt-3.5 flex items-center gap-2">
              <button type="button" disabled={busy} onClick={() => enable("card")} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-forest-800 px-4 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-60">
                {busy ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden /> : <Bell className="size-4" aria-hidden />} Enable Notifications
              </button>
              <button type="button" onClick={notNow} className="inline-flex h-11 items-center rounded-full px-4 text-sm font-semibold text-forest-800 hover:bg-sage-100">Not Now</button>
            </div>
          )}
          <button type="button" onClick={() => window.dispatchEvent(new Event("rfb:open-notify"))} className="mt-2 inline-flex min-h-11 items-center text-xs font-semibold text-forest-800 underline-offset-2 hover:underline">
            Manage notifications
          </button>
        </section>
      ) : null}

      {panel ? (
        <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-6 print:hidden">
          <button type="button" tabIndex={-1} aria-label="Close" onClick={closePanel} className="absolute inset-0 cursor-default bg-forest-950/45 motion-safe:animate-[rfb-fade_200ms_ease-out]" />
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="rfb-manage-title"
            className="relative w-full rounded-t-[28px] bg-ivory px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 shadow-[var(--shadow-lift)] motion-safe:animate-[rfb-sheet-up_260ms_cubic-bezier(0.2,0.8,0.2,1)] sm:max-w-[440px] sm:rounded-3xl sm:p-7 sm:motion-safe:animate-[rfb-pop_200ms_ease-out]"
          >
            <div className="flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-2xl bg-forest-800 text-white">{subscribed ? <BellRing className="size-5" aria-hidden /> : <BellOff className="size-5" aria-hidden />}</span>
              <div className="flex-1">
                <h2 id="rfb-manage-title" className="text-lg font-semibold text-forest-900">Manage notifications</h2>
                <p className="text-sm text-muted">{subscribed ? "On for this device" : perm === "denied" ? "Blocked in your browser" : "Off for this device"}</p>
              </div>
              <button type="button" aria-label="Close" onClick={closePanel} className="grid size-11 place-items-center rounded-full text-muted hover:bg-sage-100"><X className="size-5" /></button>
            </div>

            {!configured ? (
              <p className="mt-4 rounded-2xl bg-sage-50 p-3.5 text-sm text-ink-soft">Notifications aren&apos;t available yet. Check back soon.</p>
            ) : iosNeedsInstall ? (
              <div className="mt-4 rounded-2xl bg-sage-50 p-3.5 text-sm text-ink-soft">
                <p>On iPhone and iPad, notifications work after you add Rams Fresh Basket to your Home Screen (iOS 16.4 or later), then open it from there.</p>
                <button type="button" data-autofocus onClick={() => { closePanel(); openInstallCard(); }} className="mt-3 inline-flex h-11 items-center rounded-full bg-forest-800 px-5 font-semibold text-white">How to Install</button>
              </div>
            ) : !pushSupported() ? (
              <p className="mt-4 rounded-2xl bg-sage-50 p-3.5 text-sm text-ink-soft">This browser can&apos;t receive notifications from websites. Ordering works the same without them.</p>
            ) : (
              <>
                <fieldset className="mt-5" disabled={busy}>
                  <legend className="text-sm font-semibold text-ink">What would you like to hear about?</legend>
                  <div className="mt-2.5 space-y-2">
                    {PUSH_CATEGORIES.map((c) => (
                      <label key={c} className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-2xl border border-line bg-white px-4 py-2.5">
                        <span>
                          <span className="block text-[0.9375rem] font-medium text-ink">{CATEGORY_LABEL[c]}</span>
                          <span className="block text-xs text-muted">{c === "offers" ? "Today's genuine deals — at most one a day" : "When seasonal fruits & vegetables come in"}</span>
                        </span>
                        <input type="checkbox" checked={cats.includes(c)} onChange={() => toggleCat(c)} className="size-5 accent-forest-800" />
                      </label>
                    ))}
                    <div className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-dashed border-line px-4 py-2.5 text-muted">
                      <span><span className="block text-[0.9375rem] font-medium">Order Updates</span><span className="block text-xs">Coming soon — for now we update you on WhatsApp</span></span>
                    </div>
                  </div>
                </fieldset>
                {perm === "denied" ? (
                  <p className="mt-4 rounded-2xl bg-sage-50 p-3.5 text-sm text-ink-soft">{resultText("denied")}</p>
                ) : subscribed ? (
                  <button type="button" data-autofocus onClick={turnOff} disabled={busy} className="mt-5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full border border-line bg-white font-semibold text-ink hover:bg-sage-50 disabled:opacity-60">
                    <BellOff className="size-4" aria-hidden /> Turn off notifications
                  </button>
                ) : (
                  <button type="button" data-autofocus onClick={() => enable("panel")} disabled={busy} className="mt-5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-forest-800 font-semibold text-white hover:bg-forest-900 disabled:opacity-60">
                    {busy ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden /> : <Bell className="size-4" aria-hidden />} Enable Notifications
                  </button>
                )}
              </>
            )}
            {message ? (
              <p role="status" className="mt-3 flex items-start gap-2 text-sm text-ink-soft">
                {message.tone === "ok" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-leaf-600" aria-hidden /> : null}
                {message.text}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Footer link that opens the panel above. */
export function NotificationsFooterLink({ enabled }: { enabled: boolean }) {
  if (!enabled) return null;
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event("rfb:open-notify"))}
      className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-white/80 underline-offset-4 hover:text-lime-300 hover:underline"
    >
      <Bell className="size-4" aria-hidden /> Manage notifications
    </button>
  );
}
