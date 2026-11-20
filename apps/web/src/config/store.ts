import { BRAND_NAME, normalizeWhatsAppNumber } from "@freshbasket/shared";

/** The public brand domain. Every canonical link, sitemap URL, Open Graph URL and JSON-LD URL uses it. */
export const PRODUCTION_SITE_URL = "https://ramsfreshbasket.com";

/**
 * The SEO base URL. NEXT_PUBLIC_SITE_URL / NEXT_PUBLIC_APP_URL can override it (staging, local), but a
 * `*.vercel.app` hosting address is never used in production: Google shows "Vercel" as the site name for
 * pages it indexes there, so canonicals must always point at the brand domain. Only SEO output reads this
 * (auth and payment links use env.appUrl).
 */
function resolveSiteUrl(): string {
  const fromEnv = [process.env.NEXT_PUBLIC_SITE_URL, process.env.NEXT_PUBLIC_APP_URL].map((v) => v?.trim()).find(Boolean);
  const isHostingAddress = (u: string) => {
    try {
      return new URL(u).hostname.endsWith(".vercel.app");
    } catch {
      return true; // not a valid URL: don't publish it
    }
  };
  if (process.env.NODE_ENV === "production") {
    return (fromEnv && !isHostingAddress(fromEnv) ? fromEnv : PRODUCTION_SITE_URL).replace(/\/+$/, "");
  }
  return (fromEnv || "http://localhost:3000").replace(/\/+$/, "");
}

/**
 * Public, build-time store configuration (safe for the browser — no secrets here).
 * NEXT_PUBLIC_* values are baked in at build time: rebuild after changing them.
 * Everything that changes day to day (store name, contact details, delivery fees,
 * minimum order, coupons, products) is managed in Admin instead.
 */
export const storeConfig = {
  /** Seller WhatsApp number in international format without +, spaces or hyphens, e.g. 919876543210. */
  whatsappNumber: normalizeWhatsAppNumber(process.env.NEXT_PUBLIC_WHATSAPP_NUMBER),
  serviceArea: process.env.NEXT_PUBLIC_SERVICE_AREA?.trim() || "Faridabad & nearby areas",
  defaultCity: process.env.NEXT_PUBLIC_DEFAULT_CITY?.trim() || "Faridabad",
  defaultState: process.env.NEXT_PUBLIC_DEFAULT_STATE?.trim() || "Haryana",
  // Production always resolves to the brand domain (never localhost or *.vercel.app) — see resolveSiteUrl.
  siteUrl: resolveSiteUrl(),
  /** The website name Google and social previews show (WebSite JSON-LD, og:site_name, application-name). */
  siteName: BRAND_NAME,
  secondaryTagline: "Fresh From Farm To Your Home",
  themeColor: "#0b6623",
  backgroundColor: "#fcfbf7",
};

/**
 * The WhatsApp number to use: the one saved in Admin → Settings (a 10-digit Indian mobile gets the 91
 * country code), or else NEXT_PUBLIC_WHATSAPP_NUMBER as a fallback — so a number changed in the admin
 * panel always takes effect.
 */
export function resolveWhatsAppNumber(adminWhatsapp: string | null | undefined): string | null {
  return normalizeWhatsAppNumber(adminWhatsapp) ?? storeConfig.whatsappNumber;
}
