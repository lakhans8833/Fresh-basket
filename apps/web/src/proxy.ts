import { safeNextPath } from "@/lib/safe-next";
import { canonicalRedirect } from "@/lib/canonical-host";
import { NextResponse, type NextRequest } from "next/server";
import { createSlugCache, slugRoute } from "@/lib/known-slugs";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Internal header with the requested path + query, so server layouts can build ?next= links. */
const PATH_HEADER = "x-fb-path";
// Server-to-server endpoints authenticated by signature/secret instead of cookies.
const ORIGIN_EXEMPT = ["/api/webhooks/", "/api/cron/"];

function allowedOrigins(req: NextRequest) {
  // Behind a reverse proxy Next sees its internal origin (e.g. http://localhost:3000); the browser's Origin is the
  // public host the proxy forwards. Custom headers can't be set cross-site without a (refused) preflight.
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
  const proto = (req.headers.get("x-forwarded-proto") ?? "https").split(",")[0].trim();
  const forwarded = host ? [`${proto}://${host}`] : [];
  return new Set([req.nextUrl.origin, ...forwarded, ...(process.env.EXTRA_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean)]);
}

/** CORS for explicitly allowed extra origins (e.g. Expo web during development). Bearer auth only — no cookies. */
function withCors(req: NextRequest, res: NextResponse) {
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin && allowedOrigins(req).has(origin)) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Vary", "Origin");
    res.headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type");
    res.headers.set("Access-Control-Max-Age", "600");
  }
  return res;
}

// FB-26: unknown product/category addresses answer a real 404 (see lib/known-slugs.ts). The list comes
// from this site's own cached /api/catalog/slugs; every failure means "can't tell" → the page renders.
let slugOrigin = "";
const knownSlug = createSlugCache(async () => {
  try {
    // Previews behind Vercel Authentication answer with a login page; Vercel's "Protection Bypass for
    // Automation" secret (if the owner turned it on) lets this server-to-itself request through.
    const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
    const res = await fetch(new URL("/api/catalog/slugs", slugOrigin), {
      signal: AbortSignal.timeout(2_000),
      cache: "no-store",
      headers: bypass ? { "x-vercel-protection-bypass": bypass } : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.headers.get("content-type")?.includes("application/json")) throw new Error(`HTTP ${res.status} but not JSON (a login/protection page?)`);
    return await res.json();
  } catch (e) {
    // Fail open (pages render as before), but say why — e.g. 401 on a preview behind Vercel Authentication.
    console.warn("[proxy] slug list unavailable, unknown-slug 404s off:", e instanceof Error ? e.message : "error");
    throw e;
  }
});

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // Production: pages answer only on the shop's own address (NEXT_PUBLIC_APP_URL); other hosts → 308.
  const canonical = canonicalRedirect(req.nextUrl, req.headers.get("host"), req.method, process.env.NEXT_PUBLIC_APP_URL, process.env.VERCEL_ENV);
  if (canonical) return NextResponse.redirect(canonical, 308);
  // An email link that failed (used twice / too old) or wasn't allowed to return to its page
  // arrives on any page with ?error_code=… — send it to the sign-in page, which explains what to do.
  // /auth/callback handles its own errors (it knows the link type and keeps `next`). Only the
  // validated `next` is carried over — never tokens, codes or token_hash values.
  const authError = req.nextUrl.searchParams.get("error_code");
  if (authError && req.method === "GET" && !pathname.startsWith("/api/") && pathname !== "/login" && pathname !== "/auth/callback") {
    const to = new URL("/login", req.url);
    to.search = "";
    to.hash = "";
    to.searchParams.set("error", /expired/i.test(authError) ? "expired" : "link");
    const next = req.nextUrl.searchParams.get("next");
    if (next) {
      const safe = safeNextPath(next, "");
      if (safe) to.searchParams.set("next", safe);
    }
    return NextResponse.redirect(to);
  }
  const slugPage = (req.method === "GET" || req.method === "HEAD") ? slugRoute(pathname) : null;
  if (slugPage) {
    slugOrigin = req.nextUrl.origin;
    if ((await knownSlug(slugPage.kind, slugPage.slug)) === false) {
      // Any address no route matches renders app/not-found.tsx (the shop's 404 page) with status 404.
      return NextResponse.rewrite(new URL("/_not-found-fb", req.url));
    }
  }
  if (pathname.startsWith("/api/") && req.method === "OPTIONS") {
    return withCors(req, new NextResponse(null, { status: 204 }));
  }

  // CSRF defence for cookie-authenticated API calls: browsers always send Origin on
  // cross-site POSTs; reject any that don't come from this site. Native mobile apps
  // send no Origin and authenticate with a Bearer token instead.
  if (pathname.startsWith("/api/") && MUTATING.has(req.method) && !ORIGIN_EXEMPT.some((p) => pathname.startsWith(p))) {
    const origin = req.headers.get("origin");
    if (origin && !allowedOrigins(req).has(origin)) {
      return NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 });
    }
  }

  // Sessions are signed cookies checked by the routes themselves (lib/auth.ts) — nothing to refresh here.
  const forwarded = new Headers(req.headers);
  forwarded.set(PATH_HEADER, pathname + req.nextUrl.search);
  return withCors(req, NextResponse.next({ request: { headers: forwarded } }));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|images/|icons/|uploads/|favicon.ico|sw.js|offline.html|og-image.jpg|manifest.webmanifest|robots.txt|sitemap.xml).*)"],
};
