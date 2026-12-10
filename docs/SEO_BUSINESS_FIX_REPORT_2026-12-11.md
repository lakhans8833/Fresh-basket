# Rams Fresh Basket: SEO and business-rules repair report (11 Dec 2026)

Branch: `fix/seo-business-rules-dec2026` (base `11fd014`, PR #46 merge). Spec: *Rams-Fresh-Basket-Claude-AI-Fix-Prompt.md*.
**Nothing was deployed or committed, and nothing was written to the production database, Search Console or hosting.**

## 1. The main finding
The wrong live copy (PIN **120000**, "**Primary delivery area**", "**Sector 4**", **₹499** free threshold,
"**Open 24×7**", Night **8–11 PM**, order by **6 PM**) is **not in the source code**. It is rendered from MongoDB
(`store_settings`, `delivery_areas`, `delivery_slots`), which is edited in Admin → Settings / Delivery. The code already
uses one source of truth (server-side quote in integer paise, `packages/shared/src/pricing.ts`). So:
- **Code fixes** are in this branch.
- **Data fixes** use a new backup → dry-run → apply → restore script: `apps/web/scripts/fix-business-data.mjs`.
  The owner can also make the same changes by hand in Admin.

## 2. Checklist

| ID | Status | Files | What changed / evidence | Test |
|---|---|---|---|---|
| B01 / §14 | **Code done** | `app/layout.tsx`, `app/(shop)/page.tsx`, `lib/delivery-facts*.ts` | Removed the unconditional "free home delivery" claim. The home description is built from the delivery areas; once the data is fixed it is exactly the §14 replacement (153 chars). While areas still disagree it reads "Min order ₹99. Cash or UPI payment on delivery." with no free claim. Title, canonical, lang and the single H1 are unchanged. The 6 truthful meta keywords are kept; only "Free vegetable delivery" was dropped. | unit: exact §14 text ✅ |
| B02/B03 | **Pending: data** | `scripts/fix-business-data.mjs` | `--apply` deactivates PIN 120000 (does not delete it). Placeholder area names are reported and are fixed only from an owner-verified `--areas` file. The script rejects 120000 and placeholder names. | script guards ✅; not run on a DB |
| B04 | **Pending: data** | same script | Slots set to Morning 07–10, Afternoon 12–15, Evening 17–20, Night 20:00–22:30, each closing 60 min before start (6 AM / 11 AM / 4 PM / 7 PM). The policy page, FAQ, FAQ JSON-LD and slot picker all read these slots. | T05 unit: closes at 19:00 IST ✅ |
| B05 | **Pending: data** | same script | `support_hours` → "7 AM – 10 PM IST". The footer, contact page and help/contact metadata all read it. | — |
| B06 | **Code done** | `cart-view.tsx`, `cart-drawer.tsx`, `whatsapp-order-view.tsx`, `checkout/page.tsx`, `help/page.tsx` | Once a WhatsApp number is set, WhatsApp is the only order CTA. "Proceed to Checkout" and "Order on the website instead" are removed, and `/checkout` redirects to `/order` (no sign-in). The cart is kept, and the server still re-quotes the order, checks the minimum and checks slot cut-offs. If no WhatsApp number is set, the old checkout still works so the shop is never left unable to take orders. Cart links to Delivery / Returns / Help. | typecheck/build ✅; browser test pending |
| B07 | **Code done** | `help/page.tsx` | The refund answer now uses the spec copy (COD/UPI on delivery). The cancel answer now points to WhatsApp. | — |
| B08 | **Partly done; photo pending** | `product/[slug]/page.tsx`, `sitemap.ts` | A product with no photo no longer emits Product JSON-LD with an empty `image`, which removes the invalid merchant item. No stand-in picture is used. The real Chana Sprouts photo is **blocked on the owner**: upload it in Admin → Products. | — |
| B09 | **Code done** | `hero-carousel.tsx`, `location-dialog.tsx` | Fixed "WhatsAppin" and "Size&" (a space now sits between the two title parts). The dialog renders only when open, so there is 1 heading/id instead of 3 hidden duplicates. | build ✅ |
| B10 | **Code done** | `categories/page.tsx` | Added an intro, a labelled section and a heading per tile. The empty ALT on tile photos is intentional: they are decorative and the link text names the category. | — |
| B11 | **No code change (on purpose)** | — | The live check showed `/images/dev/*` files are the *real* photos of 7 products (e.g. tomato's Product image). They stay in the sitemap and schema until replacements are uploaded. | live ✅ |
| B12 | **Code done** | `product-card.tsx` | ADD is now 36 px tall with a hit area extended to ≈44 px. The quantity stepper has a hit area extended to ≈44 px with the same look. | real 360–430 px device test pending |
| R03 | **Already correct** | `pricing.ts` | Integer paise. The free threshold is inclusive (`>=`) after discount. Schema price = default pack. | T01/T02 unit ✅ |
| R05 | **Code done** | `next.config.ts`, `proxy.ts` | www → `https://ramsfreshbasket.com` with a single 308, keeping path and query (covers both Host and X-Forwarded-Host; GET/HEAD only). | local server: `/help?x=1` → 308 to apex ✅ |
| R06 | **Code done** | `lib/facets.ts`, `shop-view.tsx`, `shop`, `category`, `in-season` pages | Filter links are `rel=nofollow` and use canonical bucket order. Reordered, repeated or `+`-decoded filters get a 308 to one URL. Sort-only views keep their canonical. Narrowing filters, search and empty lists get `noindex,follow` with **no** canonical (no contradictory signals). | unit on GSC example URLs ✅ |
| R07 | **Code done** | category page, `sitemap.ts` | A category with 0 products is noindex and left out of the sitemap. Unknown slugs already returned a real 404 (proxy + `notFound`). | unit ✅ |
| R08 | **Code done** | `robots.ts`, `sitemap.ts` | Added `Allow: /api/files/products/` so Google can fetch product photos (the rest of `/api/` stays blocked). | local robots.txt ✅ |
| §9 metadata | **Code done** | all listed routes | Spec titles/descriptions applied. Product template is "[Name] in Faridabad \| Rams Fresh Basket" (price removed so a snippet never shows a stale price). Contact/help/policy numbers come from Settings/areas. | — |
| §10 schema | **Code done** | `structured-data.ts`, product page | Store founder (Ram Autar) added; product `@id`/`url` added; BreadcrumbList added. No ratings, address or shipping/returns markup was invented. | unit ✅ |
| R09, T16 | **Pending: owner** | — | Search Console inspection and validation after release, with the owner's permission. | — |
| P2 perf | **Pending** | — | No Lighthouse run (no browser or live DB here). `images.unoptimized: true` is a deliberate earlier CPU trade-off and was not changed. | — |

## 3. Verification run here
- `npm run typecheck` ✅ · `eslint` ✅ · `npm run build` ✅ (the Next build printed a **security advisory for Next 16.4.2**; not upgraded here).
- Unit tests: shared **58/58** (55 before), web **45/45** (32 before). The new tests are in `test/seo-fixes-dec2026.test.ts` and `packages/shared/test/business-rules-dec2026.test.ts`.
  `vitest.unit.config.ts` runs the web unit tests without MongoDB.
- **Not run:** `mongo-shop.integration.test.ts` (needs a MongoDB; none could be started in this workspace). Also not run: page rendering against real data, mobile screenshots and Lighthouse. **Run these on staging.**

## 3b. Live site check — https://ramsfreshbasket.com (11 Dec 2026, 02:00 IST, before any deploy)
Server: `nginx/1.28.3 (Ubuntu)` (Hostinger VPS, not Vercel). Opened in a browser tab, 24 URLs fetched, desktop + 375 px mobile.

| Finding on live site | Evidence | Fixed by |
|---|---|---|
| Fake PIN / placeholder areas | Delivery table: `121006 Primary delivery area ₹10 ₹199 ₹99` and `120000 Sector 4 … ₹25 ₹499 ₹99`; home: "We deliver to Primary delivery area, Sector 4 & nearby"; FAQ JSON-LD "PIN 121006, 120000" | data script (pending approval) |
| Wrong Night slot | `Night 8 PM – 11 PM, 6 PM the same day`; FAQ JSON-LD "Night 8 PM–11 PM" | data script |
| Support hours | Footer "Open 24×7, every day" on all 24 pages | data script |
| Free-delivery claim | Home description = the old 156-char text, also on 404/checkout/order pages (layout default) | code ✅ |
| Old checkout | `/checkout` 200; help says "At checkout you sign in…", "paid for online" | code ✅ |
| Chana Sprouts | Product JSON-LD `"image": []`, price 88.00 INR, "photo coming soon" | code ✅ (schema) + photo pending |
| Prices consistent | Tomato JSON-LD 19.00 INR for 500 g; chana 88.00 for 500 g | already correct |
| Filter URLs | `/category/leafy-greens?off=25+,10-25` → 200, canonical clean, no noindex | code ✅ |
| Empty category | `/category/baby-vegetables` → 200, indexable, in sitemap (95 URLs: 72 products, 11 categories) | code ✅ |
| **New: unknown product = 200** | `/product/does-not-exist-xyz` → **200** ("Product not found", noindex). `/api/catalog/slugs` works from outside, so the proxy's own lookup is failing on the server | code ✅ `proxy.ts` now asks over loopback (127.0.0.1:PORT, or `SLUG_ORIGIN`). **Verify on staging** |
| `/$` | 404 ✅ | — |
| robots.txt | Blocks all of `/api/`, including product photos | code ✅ |
| Headings | "Order on WhatsAppin One Tap", "Pick Your Pack Size& Delivery Slot", 2× "Where should we deliver?" | code ✅ |
| ADD button | 76×32 px at 375 px; no horizontal overflow; WhatsApp floater and bottom nav don't overlap | code ✅ (≈44 px hit area) |
| **New: hidden duplicate page in DOM** | After load the home DOM has a hidden streaming container `#S:2` holding a full second copy (2 H1, 46 H2, 178 images, 20 duplicate ids); the raw HTML has 1 H1. Reproduced on reload. Cause not confirmed: likely a Next 16.4.2 / React streaming reveal problem | **pending:** retest after the Next.js security upgrade on staging |
| Unverified claims | Home badges "Same-Day Delivery", "No Handling Fee. No Surge.", "Replacement if Not Fresh"; banner "WELCOME50 / FRESH10"; FAQ "photo within 6 hours" | owner to confirm |
| Performance (lab, one load) | HTML 558 KB raw / 62 KB compressed, TTFB ≈0.65 s, DOMContentLoaded ≈2.4 s, CLS 0.004 | not a Lighthouse score |
| **T03 live: fake PIN accepted** | Order form: PIN 120000 → "Delivery charges ₹25" (accepted). 121006 → "Primary delivery area: ₹10, free above ₹199". 110001 → honest "We don't deliver to this PIN code yet. Ask us on WhatsApp" | data script |
| Slot picker | Order form shows "Night 8 PM – 11 PM"; payment shows only "Cash or UPI on delivery" ✅ | data script |
| **New: minimum order on the order form** | ₹73 cart reached the WhatsApp form; "Review order" gave only "Some items in your cart need attention" | code ✅ now says "Minimum order is ₹99. Add ₹26 more to your cart." |
| Online-payment copy on order form | "Online and UPI payments show as Payment pending" while only pay-on-delivery is offered | code ✅ (text follows enabled methods) |
| Cart drawer | Both "Order on WhatsApp" and "Proceed to checkout" | code ✅ |
| MRP / discounts | Chana: every pack 21–22% off (MRP ₹114 for 500 g); most cards show % OFF | owner to confirm MRPs are real |
| Category tile images | "Cuts & Sprouts" tile uses a garlic photo; "Baby Vegetables" tile links to an empty category | owner/admin |
| www / http redirect | Could not test from the browser (site CSP blocks it) | test with `curl -I` on staging |

## 4. Data fix: how to run it (owner approval needed)
```
cd apps/web
MONGODB_URI=… node scripts/fix-business-data.mjs                              # 1. read-only report
MONGODB_URI=… node scripts/fix-business-data.mjs --backup=../../backups        # 2. backup only
MONGODB_URI=… node scripts/fix-business-data.mjs --apply --backup=../../backups --areas=areas.json   # 3. apply
MONGODB_URI=… node scripts/fix-business-data.mjs --restore=../../backups/business-data-<time>       # rollback
```
`areas.json` (owner-verified only, amounts in paise):
`[{"pincode":"121006","area_name":"<real area>","city":"Faridabad","fee":1000,"free_above":19900,"min_order":9900}]`.
Changes appear within 5 minutes (settings cache) or right after a redeploy. Take an Atlas snapshot as well.

## 5. Needed from the owner
1. Real PIN → area name → fee (₹10–₹25) list. Confirm ₹199 is inclusive and applies after discount.
2. Whether UPI-before-delivery should be offered. If `upi_id` is set, the WhatsApp form offers it; the spec says pay on delivery only.
3. A genuine Chana Sprouts photo, plus real photos to replace `/images/dev/*`.
4. Return/replacement terms. The current "photo within 6 hours" and "same day" wording on Returns/FAQ is unverified and was left unchanged.
5. Approval for staging, production deploy, the data script, and Search Console actions.

## 6. Rollback (code)
Revert the branch / redeploy the previous build. No migrations or schema changes are in this branch.
