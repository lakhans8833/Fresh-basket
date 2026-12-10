/**
 * Web Push — pure rules shared by the API routes, the admin composer, the service worker contract and tests.
 * No secrets here: the private VAPID key lives only in the server environment (lib/push.ts).
 */
import { z } from "zod";

/** Categories a customer can opt into. "orders" is NOT offered until order updates are tied to real orders. */
export const PUSH_CATEGORIES = ["offers", "arrivals"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<PushCategory, string> = { offers: "Offers", arrivals: "Fresh Arrivals" };

/**
 * Only real browser push services may be stored as endpoints — the server later POSTs to these URLs, so an
 * arbitrary URL would let anyone make the shop's server call any address (SSRF).
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9.-]+\.push\.apple\.com$/];

export function isPushEndpoint(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.port && !u.username && PUSH_HOSTS.some((h) => h.test(u.hostname)) && raw.length <= 1024;
  } catch {
    return false;
  }
}

const b64url = z.string().min(16).max(256).regex(/^[A-Za-z0-9_-]+=*$/, "Invalid key.");

export const subscribeSchema = z.object({
  endpoint: z.string().refine(isPushEndpoint, "Unsupported push service."),
  keys: z.object({ p256dh: b64url, auth: b64url }),
  categories: z.array(z.enum(PUSH_CATEGORIES)).min(1).max(PUSH_CATEGORIES.length),
});
export const unsubscribeSchema = z.object({ endpoint: z.string().refine(isPushEndpoint, "Unsupported push service.") });

/** Where a notification may open: a path on this site only (no "//host", no scheme, no backslashes). */
export const PUSH_LINKS = ["/", "/shop", "/in-season", "/deals", "/categories"] as const;
export function safePushPath(path: unknown): string {
  if (typeof path !== "string") return "/";
  if (!/^\/(?!\/)[A-Za-z0-9\-/_?=&.%]*$/.test(path) || path.includes("\\") || path.length > 200) return "/";
  return path;
}

export const campaignSchema = z.object({
  mode: z.enum(["test", "campaign", "preview"]),
  category: z.enum(PUSH_CATEGORIES),
  title: z.string().trim().min(3, "Add a title.").max(60, "Keep the title under 60 characters."),
  body: z.string().trim().min(3, "Add a message.").max(140, "Keep the message under 140 characters."),
  url: z.string().refine((p) => safePushPath(p) === p, "Link must be a page on this site, e.g. /shop."),
  confirm: z.boolean().optional(),
});

/** 7 AM – 10 PM IST, the shop's support hours (spec §4). */
export function withinSendWindow(now: Date): boolean {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 7 * 60 && mins < 22 * 60;
}

/** IST calendar day, e.g. "2026-12-11" — one promotional send per category per day. */
export function istDay(now: Date): string {
  return new Date(now.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Lock-screen text must stay generic: no phone numbers, addresses, order or payment details. */
export function looksPersonal(text: string): boolean {
  return /\b\d{10}\b|\+91|\bpin\s*\d|\b\d{6}\b|order\s*#?\s*[A-Z0-9-]{5,}|[a-z0-9._-]+@[a-z]/i.test(text);
}
