import type { NextConfig } from "next";
// Content-Security-Policy (production builds only — `next dev` needs eval for hot reload). Scripts stay
// limited to this site + Razorpay Checkout; 'unsafe-inline' is needed for Next.js's inline bootstrap scripts
// and the product JSON-LD (no nonces, so pages can stay statically cached). Connections: this site,
// Razorpay, and the free reverse-geocoding API used by "Use my location". Photos are served by this
// site (/api/files); photos still at their old Supabase Storage address keep loading (img-src https:).
// FB-05: Cloudflare Turnstile on the email-code form, only when both keys are set (lib/turnstile.ts).
const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() && process.env.TURNSTILE_SECRET_KEY?.trim() ? process.env.TURNSTILE_SITE_KEY.trim() : "";
const turnstile = turnstileSiteKey ? " https://challenges.cloudflare.com" : "";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://*.razorpay.com${turnstile}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://*.razorpay.com https://api.bigdatacloud.net`,
  `frame-src 'self' https://*.razorpay.com${turnstile}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://*.razorpay.com",
  "frame-ancestors 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self), payment=(self \"https://checkout.razorpay.com\")" },
  ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy", value: csp }] : []),
];

const nextConfig: NextConfig = {
  transpilePackages: ["@freshbasket/shared"],
  env: {
    ...(turnstileSiteKey ? { NEXT_PUBLIC_TURNSTILE_SITE_KEY: turnstileSiteKey } : {}),
  },
  poweredByHeader: false,
  images: {
    // Serve photos as-is: the image optimiser is skipped to save server CPU.
        // Product photos are already small webp/jpg files, so skipping the optimiser costs little.
    unoptimized: true,
    // Photos not yet copied out of Supabase Storage (see scripts/import-from-supabase.mjs --copy-images).
    remotePatterns: [{ protocol: "https", hostname: "*.supabase.co", pathname: "/storage/v1/object/public/**" }],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async redirects() {
    return [
      {
        // R05: one host. www.ramsfreshbasket.com → https://ramsfreshbasket.com, same path and query, permanent (308),
        // in one hop. GSC saw both hosts (19% of crawl on www; /help picked the www canonical). If the host
        // (Vercel/Hostinger) already redirects www at the edge this rule is simply never reached.
        source: "/:path*",
        has: [{ type: "host", value: "www.ramsfreshbasket.com" }],
        destination: "https://ramsfreshbasket.com/:path*",
        permanent: true,
      },
      {
        // Old /shop?category=slug links → clean category URLs.
        source: "/shop",
        has: [{ type: "query", key: "category", value: "(?<cat>[a-z0-9-]{1,60})" }],
        destination: "/category/:cat",
        permanent: true,
      },
      // Shoppers type /orders (the order pages live at /orders/<id>); the list is under the account.
      { source: "/orders", destination: "/account/orders", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        // SEO: copies of the site on a Vercel hosting address (e.g. fresh-basket-veg.vercel.app) must not be
        // indexed — Google labels those results "Vercel". The brand domain is unaffected, and nothing is
        // redirected, so the mobile app and payment callbacks that use these hosts keep working.
        source: "/:path*",
        has: [{ type: "host", value: "(?<vercelhost>.+)\\.vercel\\.app" }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
