"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Image from "next/image";
import { CheckCircle2, Download, Leaf, Loader2, Share, ShoppingBasket, Smartphone, X } from "lucide-react";
import { usePwaInstall } from "@/components/layout/install-app";
import { WhatsAppIcon } from "@/components/ui/whatsapp-icon";
import {
  engagedEnough,
  installSteps,
  PAGEVIEW_SESSION_KEY,
  PROMO_SESSION_KEY,
  PROMO_SNOOZE_KEY,
  promoAllowedOn,
  quietMoment,
  snoozed,
} from "@/lib/pwa/install-rules";

type View = "install" | "steps" | "pending" | "done";

const store = {
  get(k: string, session = false): string | null {
    try {
      return (session ? sessionStorage : localStorage).getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string, session = false) {
    try {
      (session ? sessionStorage : localStorage).setItem(k, v);
    } catch {
      /* private mode: the in-memory flag below still stops repeats this visit */
    }
  },
};
let shownThisVisit = false;

/** Counts open dialogs/sheets that belong to the page (PIN dialog, cart drawer, menus) — not this card. */
function pageIsQuiet() {
  const openDialogs =
    document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]:not([data-rfb-install]), [role="alertdialog"]').length +
    (document.getElementById("rfb-notify-title") ? 1 : 0); // never stack on the notification card
  const a = document.activeElement as HTMLElement | null;
  const typing = !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable);
  return quietMoment({ openDialogs, typing, hidden: document.visibilityState !== "visible" });
}

/**
 * The single install card (spec §2–§3): one coordinator for the whole site.
 * - Appears by itself only on browsing pages, once per visit, after 10 s or on the 2nd page view, only when
 *   the browser can really install (native dialog or iPhone/iPad Add to Home Screen), never over a dialog,
 *   a focused form, the cart, the order form or sign-in. "Maybe Later" snoozes it for 7 days.
 * - Opens any time from the footer ("Install App" / "How to Install").
 */
export function InstallPromo() {
  const pwa = usePwaInstall();
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("install");
  const [manual, setManual] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const show = useCallback((byUser: boolean) => {
    returnFocus.current = document.activeElement as HTMLElement | null;
    setManual(byUser);
    setView("install");
    setOpen(true);
    shownThisVisit = true;
    store.set(PROMO_SESSION_KEY, "1", true);
  }, []);

  const close = useCallback(
    (snooze: boolean) => {
      setOpen(false);
      if (snooze && !manual) store.set(PROMO_SNOOZE_KEY, String(Date.now()));
      requestAnimationFrame(() => returnFocus.current?.focus?.());
    },
    [manual],
  );

  // Page-view counter for the engagement rule (per browser tab session).
  useEffect(() => {
    const n = Number(store.get(PAGEVIEW_SESSION_KEY, true) ?? 0) + 1;
    store.set(PAGEVIEW_SESSION_KEY, String(n), true);
  }, [pathname]);

  // Automatic appearance.
  useEffect(() => {
    if (!pwa.ready || pwa.installed || open) return;
    const autoPath = pwa.path === "prompt" || pwa.path === "ios-safari" || pwa.path === "ios-other";
    if (!autoPath || !promoAllowedOn(pathname)) return;
    if (shownThisVisit || store.get(PROMO_SESSION_KEY, true)) return;
    if (snoozed(Number(store.get(PROMO_SNOOZE_KEY)) || null, Date.now())) return;
    const started = Date.now();
    const t = setInterval(() => {
      const views = Number(store.get(PAGEVIEW_SESSION_KEY, true) ?? 1);
      if (engagedEnough(views, Date.now() - started) && pageIsQuiet()) {
        clearInterval(t);
        show(false);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [pwa.ready, pwa.installed, pwa.path, pathname, open, show]);

  // Footer entry, and the real install event.
  useEffect(() => {
    const onOpen = () => show(true);
    const onInstalled = () => {
      setView("done");
      setOpen(true);
    };
    window.addEventListener("rfb:open-install", onOpen);
    window.addEventListener("rfb:installed", onInstalled);
    return () => {
      window.removeEventListener("rfb:open-install", onOpen);
      window.removeEventListener("rfb:installed", onInstalled);
    };
  }, [show]);

  // Modal behaviour: Escape, focus trap, background scroll lock (restored on close).
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    panel?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(view === "install");
      }
      if (e.key !== "Tab" || !panel) return;
      const items = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
      if (!items.length) return;
      const first = items[0]!, last = items[items.length - 1]!;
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
      document.body.style.overflow = prevOverflow;
    };
  }, [open, view, close]);

  if (!open) return null;

  const native = pwa.path === "prompt";
  const steps = installSteps(pwa.path ?? "menu", typeof navigator === "undefined" ? "" : navigator.userAgent);

  async function onInstall() {
    if (!native) return setView("steps");
    const outcome = await pwa.promptInstall();
    if (outcome === "accepted") setView("pending"); // the browser is installing; `appinstalled` confirms it
    else if (outcome === "dismissed") close(true);
    else setView("steps"); // event expired / unavailable → accurate menu instructions, never a dead button
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-6 print:hidden">
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={() => close(view === "install")}
        className="absolute inset-0 cursor-default bg-forest-950/45 backdrop-blur-[2px] motion-safe:animate-[rfb-fade_200ms_ease-out]"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rfb-install-title"
        aria-describedby="rfb-install-desc"
        data-rfb-install
        className="relative w-full overflow-hidden rounded-t-[28px] bg-ivory shadow-[0_-12px_40px_-12px_rgb(5_46_20/0.35)] motion-safe:animate-[rfb-sheet-up_280ms_cubic-bezier(0.2,0.8,0.2,1)] sm:max-w-[720px] sm:rounded-3xl sm:shadow-[var(--shadow-lift)] sm:motion-safe:animate-[rfb-pop_220ms_cubic-bezier(0.2,0.8,0.2,1)]"
      >
        {/* Brand strip */}
        <div className="relative flex items-center gap-3 bg-forest-800 px-5 py-3 text-white sm:px-7">
          <span aria-hidden className="mx-auto mb-1 block h-1 w-10 rounded-full bg-white/35 sm:hidden absolute left-1/2 top-1.5 -translate-x-1/2" />
          <p className="mt-1 text-[0.6875rem] font-semibold uppercase tracking-[0.16em] text-lime-200 sm:mt-0">Rams Fresh Basket • Install our app</p>
          <button
            type="button"
            onClick={() => close(view === "install")}
            aria-label="Close"
            className="ml-auto grid size-11 shrink-0 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-lime-300"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="grid sm:grid-cols-[1fr_236px]">
          <div className="px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 sm:px-7 sm:pb-7 sm:pt-6">
            {view === "install" ? (
              <>
                <div className="flex items-center gap-3.5">
                  <Image src="/icons/icon-192.png" alt="" width={56} height={56} className="size-14 shrink-0 rounded-2xl shadow-[var(--shadow-card)] ring-1 ring-line" />
                  <h2 id="rfb-install-title" className="text-[1.375rem] font-semibold leading-tight text-forest-900 sm:text-[1.625rem]">
                    Faridabad Ki Mandi, Ab Aapke Phone Mein!
                  </h2>
                </div>
                <p id="rfb-install-desc" className="mt-3 text-[0.9375rem] leading-relaxed text-ink-soft">
                  Install Rams Fresh Basket on your home screen and shop fresh fruits &amp; vegetables in just one tap.
                </p>
                <ul className="mt-4 space-y-2.5">
                  {[
                    { icon: <ShoppingBasket className="size-4" aria-hidden />, text: "One-tap access to your basket" },
                    { icon: <Leaf className="size-4" aria-hidden />, text: "Browse fresh seasonal arrivals" },
                    { icon: <WhatsAppIcon className="size-4" />, text: "Order easily on WhatsApp" },
                  ].map((b) => (
                    <li key={b.text} className="flex items-center gap-3 text-[0.9375rem] font-medium text-ink">
                      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-lime-100 text-forest-800">{b.icon}</span>
                      {b.text}
                    </li>
                  ))}
                </ul>
                <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
                  <button
                    type="button"
                    data-autofocus
                    onClick={onInstall}
                    className="inline-flex h-12 w-full shrink-0 items-center justify-center gap-2 rounded-full bg-forest-800 sm:w-auto sm:flex-1 px-6 text-base font-semibold text-white shadow-[0_8px_20px_-10px_rgb(11_102_35/0.8)] transition-colors hover:bg-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800"
                  >
                    {native ? <Download className="size-5" aria-hidden /> : <Smartphone className="size-5" aria-hidden />}
                    {native ? "Install App" : pwa.path === "ios-safari" || pwa.path === "ios-other" ? "Add to Home Screen" : "How to Install"}
                  </button>
                  <button
                    type="button"
                    onClick={() => close(true)}
                    className="inline-flex h-12 items-center justify-center rounded-full px-6 text-base font-semibold text-forest-800 transition-colors hover:bg-sage-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800 sm:flex-none"
                  >
                    Maybe Later
                  </button>
                </div>
                <p className="mt-3.5 text-xs leading-relaxed text-muted">
                  Free to install. No Play Store download needed. Internet required to browse current prices and order.
                </p>
              </>
            ) : null}

            {view === "steps" ? (
              <>
                <h2 id="rfb-install-title" className="text-xl font-semibold text-forest-900">{steps.title}</h2>
                <p id="rfb-install-desc" className="sr-only">Steps to add Rams Fresh Basket to your home screen.</p>
                <ol className="mt-4 space-y-3">
                  {steps.steps.map((s, i) => (
                    <li key={s} className="flex gap-3 text-[0.9375rem] leading-snug text-ink">
                      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-forest-800 text-sm font-bold text-white">{i + 1}</span>
                      <span className="pt-0.5">
                        {s}
                        {i === 0 && pwa.path === "ios-safari" ? <Share className="ml-1.5 inline size-4 -translate-y-0.5 text-forest-800" aria-label="(Share icon)" /> : null}
                      </span>
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  data-autofocus
                  onClick={() => close(!manual)}
                  className="mt-6 inline-flex h-12 w-full items-center justify-center rounded-full bg-forest-800 px-6 text-base font-semibold text-white hover:bg-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800 sm:w-auto"
                >
                  Got it
                </button>
              </>
            ) : null}

            {view === "pending" ? (
              <div role="status" className="py-2">
                <Loader2 className="size-8 text-forest-800 motion-safe:animate-spin" aria-hidden />
                <h2 id="rfb-install-title" className="mt-3 text-xl font-semibold text-forest-900">Adding to your home screen…</h2>
                <p id="rfb-install-desc" className="mt-2 text-[0.9375rem] text-ink-soft">Your browser is installing Rams Fresh Basket. You can keep shopping — we&apos;ll confirm here once it&apos;s done.</p>
                <button type="button" data-autofocus onClick={() => close(false)} className="mt-5 inline-flex h-11 items-center rounded-full px-5 font-semibold text-forest-800 hover:bg-sage-100">Continue shopping</button>
              </div>
            ) : null}

            {view === "done" ? (
              <div role="status" className="py-2">
                <CheckCircle2 className="size-9 text-leaf-600" aria-hidden />
                <h2 id="rfb-install-title" className="mt-3 text-xl font-semibold text-forest-900">Installed — see you on your home screen</h2>
                <p id="rfb-install-desc" className="mt-2 text-[0.9375rem] text-ink-soft">Open Rams Fresh Basket from your home screen or app list any time. Prices and stock are always live, so you&apos;ll need internet to order.</p>
                <button type="button" data-autofocus onClick={() => { close(false); window.dispatchEvent(new Event("rfb:offer-notify")); }} className="mt-5 inline-flex h-12 items-center rounded-full bg-forest-800 px-6 font-semibold text-white hover:bg-forest-900">Done</button>
              </div>
            ) : null}
          </div>

          {/* Original illustration: the app on a phone home screen (desktop only — the sheet stays compact on phones). */}
          <div aria-hidden className="relative hidden items-center justify-center bg-gradient-to-b from-lime-100 via-sage-100 to-lime-200 sm:flex">
            <PhoneArt />
          </div>
        </div>
      </div>
    </div>
  );
}

function PhoneArt() {
  return (
    <svg viewBox="0 0 200 300" className="h-[260px] w-auto drop-shadow-[0_18px_24px_rgb(5_46_20/0.22)]">
      <rect x="38" y="16" width="124" height="252" rx="22" fill="#0a4a1c" />
      <rect x="45" y="30" width="110" height="224" rx="14" fill="#fcfbf7" />
      <rect x="84" y="22" width="32" height="4" rx="2" fill="#4cc36e" opacity=".6" />
      {/* home-screen grid with the app icon highlighted */}
      {[0, 1, 2].map((r) =>
        [0, 1, 2].map((c) => {
          const x = 55 + c * 33, y = 44 + r * 36;
          const hero = r === 1 && c === 1;
          return hero ? (
            <g key={`${r}${c}`}>
              <rect x={x - 3} y={y - 3} width="30" height="30" rx="9" fill="#a7d769" />
              <rect x={x} y={y} width="24" height="24" rx="7" fill="#0b6623" />
              <path d={`M${x + 6} ${y + 11}h12l-2 8h-8z`} fill="#fcfbf7" />
              <circle cx={x + 9} cy={y + 9} r="2.4" fill="#e4452e" />
              <circle cx={x + 13} cy={y + 8} r="2.4" fill="#a7d769" />
              <circle cx={x + 16.5} cy={y + 9.5} r="2.2" fill="#f2b632" />
            </g>
          ) : (
            <rect key={`${r}${c}`} x={x} y={y} width="24" height="24" rx="7" fill="#d6e5ce" />
          );
        }),
      )}
      <text x="100" y="166" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#0a4a1c" fontFamily="Poppins, Inter, sans-serif">Rams Fresh</text>
      {/* basket card */}
      <rect x="55" y="180" width="90" height="56" rx="10" fill="#e5f3d2" />
      <circle cx="74" cy="200" r="7" fill="#e4452e" />
      <circle cx="90" cy="197" r="7" fill="#22b455" />
      <circle cx="105" cy="201" r="6" fill="#f2b632" />
      <rect x="63" y="214" width="48" height="5" rx="2.5" fill="#0b6623" opacity=".75" />
      <rect x="63" y="223" width="30" height="5" rx="2.5" fill="#0b6623" opacity=".35" />
      <circle cx="131" cy="221" r="8" fill="#25d366" />
      <path d="M127.5 221.5l2.4 2.4 4.6-5" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" />
    </svg>
  );
}
