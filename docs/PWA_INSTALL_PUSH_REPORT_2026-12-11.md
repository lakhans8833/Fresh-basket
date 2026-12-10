# Rams Fresh Basket: PWA install card and web push report (11 Dec 2026)

Branch `fix/seo-business-rules-dec2026` (same branch as the SEO fixes). **Not committed, not deployed, no push sent to any real customer.**

## What already existed (kept, not duplicated)
- `app/manifest.ts`: id `/`, start_url `/?source=pwa`, standalone, icons 192/512/maskable. **Unchanged** (app identity kept).
- `public/sw.js`, registered once by `PwaRegister`. It caches static files only and never caches pages, prices, cart, checkout or the API, and it has an offline page. **Extended** with push handlers and bumped from v2 to v3 (old caches are cleared on activate). No second worker was added.
- `install-app.tsx` install store (event captured early, single use). **Upgraded.** The old 14-day phone banner was replaced by the new card.

## Changed / new files
| File | Purpose |
|---|---|
| `src/lib/pwa/install-rules.ts` | Platform path (native / iPhone Safari / iOS other / in-app / browser menu / installed), steps text, when the card may appear |
| `src/components/layout/install-app.tsx` | Shared install state; `prompt()` only from a tap and used once; handles errors; listens for `appinstalled` and standalone mode; footer button shows "Install App" or "How to Install" |
| `src/components/pwa/install-promo.tsx` | **The install card.** A bottom sheet on phones and a centred card with an original phone illustration on desktop. Exact spec copy. Has focus trap, Escape, focus restore, scroll lock and a reduced-motion setting |
| `src/components/pwa/notify-center.tsx` | Non-blocking "Fresh Mandi Updates" card and "Manage notifications" panel (Offers / Fresh Arrivals; Order Updates shown as "coming soon" and not offered) |
| `src/lib/pwa/push-client.ts` | Feature detection; asks permission only from a tap; reuses `getSubscription()`; turns notifications off on the device and on the server |
| `src/lib/pwa/push-rules.ts` | Push-service host allowlist (SSRF guard), body validation, same-site links only, 7 AM–10 PM IST window, IST day, check for personal text |
| `src/lib/push.ts` | VAPID sender (`web-push`). Deletes endpoints that return 404/410 and revokes a subscription after 5 failures. No retry loops |
| `src/app/api/push/subscriptions/route.ts` | POST saves a subscription, DELETE removes it. Rate-limited and same-origin only. Keys are never returned |
| `src/app/api/admin/push/route.ts` + `src/app/admin/(panel)/notifications/page.tsx` + `src/components/admin/push-composer.tsx` | Admin only. Shows a preview, sends a test to **your own** devices only, and sends a campaign only after confirming. One per category per IST day, 7 AM–10 PM only |
| `src/lib/schema.ts`, `scripts/mongo-indexes.mjs` | `push_subscriptions` and `push_campaigns` collections plus indexes |
| `public/sw.js` | `push` (validated payload, app icon, tag) and `notificationclick` (opens or focuses only a page of this site) |
| `src/app/(shop)/layout.tsx`, `site-footer.tsx`, `admin-shell.tsx`, `globals.css`, `.env.example` | Mounts the card and panel, adds the footer entries, the admin nav item, 4 small keyframes, and documents the VAPID variables |
| `test/pwa-dec2026.test.ts` | 10 tests covering the rules above |

## When the install card appears
- **On its own:** only on browsing pages (home, shop, category, product, deals, in-season). It shows once per visit, after 10 s or on the 2nd page view, and only when the browser can really install: the native dialog is available, or it is iPhone/iPad Safari or iOS Chrome. It waits while another dialog is open, a text field is focused or the tab is hidden. "Maybe Later", X, Escape or a backdrop tap snoozes it for **7 days** (versioned key `rfb_install_promo_v1_snoozed_at`).
- **Never:** on cart, order, checkout, pay, sign-in, account or admin pages, or when the site is already installed or running standalone.
- **Always available:** the footer shows "Install App" (native dialog) or "How to Install" (steps). Opening it by hand never snoozes it.
- **After install:** "accepted" shows *"Adding to your home screen…"*, not success. Only the browser's `appinstalled` event shows *"Installed"*, then offers the notification card.

## Notifications
Permission is asked only when someone taps **Enable Notifications**. The prompt is never shown on page load, never together with the install card, and not again once permission is granted or blocked. If it is blocked, the panel explains how to re-allow it in the browser's site settings. On iPhone, the panel explains that notifications need the Home Screen app (iOS 16.4+). Without `VAPID_*` keys on the server, all push UI stays hidden.

## Test results (PASS / FAIL / NOT TESTED)
| ID | Result | Evidence |
|---|---|---|
| PWA-01 Android Chrome native | **PASS (simulated)** | Desktop Chrome with a simulated `beforeinstallprompt`: the card shows **Install App**. The real native dialog is **NOT TESTED** (needs a real device and HTTPS) |
| PWA-02 Desktop Chrome/Edge | PASS (layout) / NOT TESTED (native dialog) | Screenshot 1. Without the event, nothing auto-shows and the footer says "How to Install" |
| PWA-03 iPhone Safari | **PASS** | iPhone UA: the button reads "Add to Home Screen" and opens 3 correct steps (screenshots 2–3). It auto-showed on the home page |
| PWA-04 Installed / standalone | PASS (unit) | `installPath` returns "installed", so no card or footer button |
| PWA-05 Close / snooze | **PASS** | After "Maybe Later" the snooze is set and `/shop` showed no card after 12 s. Escape closed the card and scrolling was restored |
| PWA-06 In-app browser | PASS (unit) | Instagram and WhatsApp UAs get "Open in your browser first" |
| PWA-07 Cart / PIN modal / form | **PASS** | `/cart` showed no card after 12 s. The quiet-moment rule is unit-tested |
| PWA-08 Manifest / icons / SW | Partly | The manifest is unchanged and there is one worker; `sw.js` serves the push handlers. Icon dimensions and the Lighthouse installability check are **NOT TESTED** |
| PWA-09 Offline | Unchanged | The existing offline page; pages and prices are never cached |
| PUSH-01 Prompt only on click | PASS (code + UI) | Shown in screenshot 4. Not on a real device |
| PUSH-02 Deny | PASS (code) | No subscription; panel shows guidance |
| PUSH-03 One subscription | PASS (code) | `getSubscription()` first; upsert by sha256(endpoint). DB write **NOT TESTED** (no database here) |
| PUSH-04/05 Real notification + tap | **NOT TESTED** | Needs production keys, HTTPS and a real phone. The SW URL guard was tested: `//evil.com`, `https://evil.com` and `javascript:` all open `/` |
| PUSH-06 Unsubscribe / expired | PASS (code) | DELETE route; 404/410 endpoints are deleted on send |
| PUSH-08 Abuse | **PASS** | Local server: bad endpoint → 400, cross-site → 403, admin send while signed out → 401 |
| QA-01 360/390/430 px + desktop | **PASS** | Sheet uses the full width, sits at the bottom, no horizontal scroll, every button ≥ 44 px, focus starts on the primary button |
| QA-02 build / type / lint / tests | **PASS** | Build ✅ typecheck ✅ lint ✅; web 55/55 (+2 checks), shared 58/58 |
| QA-03 SW update keeps cart | PASS (design) | The cart lives in localStorage, which the SW never touches; the v3 activate deletes only `rafb-*` caches |

## Deep check (11 Dec 2026, 03:40 IST): 6 bugs found and fixed
1. **The install card could open on top of the "Manage notifications" panel**, because the panel carried the install card's marker. Fixed; verified that no card appeared over the open panel after 12 s.
2. **The notification card covered the cart bar and WhatsApp button on phones.** It now sits under the top edge on phones and at the bottom-left on desktop. Verified with 2 items in the cart: no overlap with the cart bar or tab bar.
3. **Desktop browsers without the native dialog showed "Add to Home Screen".** They now show **"How to Install"**. "Add to Home Screen" is used on iPhone/iPad only.
4. **A failed campaign send used up the day's one send.** The slot is now freed if nothing went out.
5. **"UPI" in a promo was wrongly blocked as personal data.** Fixed; email addresses are still blocked.
6. **Tapping a notification could take over an open Admin tab.** It now prefers a shop tab and falls back to a new window if navigation fails.

Also verified in the browser: keyboard focus stays inside the card (Tab cycles through its buttons), Escape returns focus to the footer button, a hand-opened card never snoozes, and there were no hydration or page errors.

## To go live (needs your approval)
1. Run `npx web-push generate-vapid-keys` **once**. Put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT=mailto:ramsfreshbasket@gmail.com` in the Hostinger server environment, never in git, and restart.
2. Deploy to staging and test on a real Android phone (Chrome) and an iPhone (Safari, then Home Screen).
3. Sign in to Admin on your phone, enable notifications, then use Admin → Notifications → **Send test to my devices**.
4. Send real campaigns only with genuine offers or arrivals: at most 1 per category per day, 7 AM–10 PM.
