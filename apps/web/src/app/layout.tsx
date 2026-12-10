import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/fraunces";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import "@fontsource-variable/caveat";
import "./globals.css";
import { getSession } from "@/lib/auth";
import { CartProvider } from "@/components/cart/cart-context";
import { SessionProvider } from "@/components/account/session-context";
import { AutoLocation } from "@/components/layout/auto-location";
import { ToastProvider } from "@/components/ui/toast";
import { PwaRegister } from "@/components/layout/pwa-register";
import { storeConfig } from "@/config/store";
import { DEFAULT_OG_IMAGE } from "@/lib/seo";

// Prices, stock and settings are live data: render on every request.
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  // The website name is fixed to the brand (storeConfig.siteName = "Rams Fresh Basket") for every SEO signal,
  // so Google never has to guess it. Pages override title/description/canonical via lib/seo.ts.
  const site = storeConfig.siteName;
  const defaultTitle = `Fresh Fruits & Vegetables in ${storeConfig.defaultCity} | ${site}`;
  // B01: no unconditional "free home delivery" — the threshold lives in Admin → Delivery and is stated where it's known.
  const description = `Order fresh fruits and vegetables online from ${site} in ${storeConfig.serviceArea}. Choose a delivery slot, order on WhatsApp and pay on delivery.`;
  return {
    metadataBase: new URL(storeConfig.siteUrl),
    title: { default: defaultTitle, template: `%s | ${site}` },
    description,
    applicationName: site,
    openGraph: {
      type: "website",
      siteName: site,
      locale: "en_IN",
      title: defaultTitle,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
    twitter: { card: "summary_large_image", title: defaultTitle, description, images: [DEFAULT_OG_IMAGE.url] },
    appleWebApp: { capable: true, title: site.split(" ").slice(-2).join(" "), statusBarStyle: "default" },
    formatDetection: { telephone: false },
    icons: {
      icon: [{ url: "/favicon.ico", sizes: "any" }, { url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" }],
      apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
    },
  };
}

export const viewport: Viewport = {
  themeColor: storeConfig.themeColor,
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession().catch(() => null);
  return (
    <html lang="en-IN">
      <body className="min-h-dvh">
        <a href="#main" className="sr-only z-50 rounded-full bg-forest-900 px-4 py-2 text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4">
          Skip to content
        </a>
        <SessionProvider initial={session?.profile ?? null}>
          <CartProvider>
            <ToastProvider>
              {children}
              <AutoLocation />
            </ToastProvider>
          </CartProvider>
        </SessionProvider>
        <PwaRegister />
      </body>
    </html>
  );
}
