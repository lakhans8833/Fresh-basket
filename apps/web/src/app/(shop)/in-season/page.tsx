import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { listCategories } from "@/lib/catalog";
import { getSettings } from "@/lib/settings";
import { resolveWhatsAppNumber, storeConfig } from "@/config/store";
import { ShopView, parseShopFilters } from "@/components/product/shop-view";

type SP = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ searchParams }: { searchParams: SP }): Promise<Metadata> {
  const sp = await searchParams;
  const base = pageMetadata({
    title: `In Season Now — Freshest & Best Price This Week | ${storeConfig.siteName}`,
    absoluteTitle: true,
    description: `Fruits and vegetables in season in North India right now — freshest and best priced this week. Home delivery in ${storeConfig.serviceArea}.`,
    path: "/in-season",
  });
  // Sorted / filtered views point Google at the main page.
  return { ...base, robots: Object.keys(sp).length ? { index: false, follow: true } : undefined };
}

/** Seasonal produce (products marked "In season" in Admin → Products). Replaces /shop?seasonal=1. */
export default async function InSeasonPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const [categories, settings] = await Promise.all([listCategories(), getSettings()]);
  return <ShopView filters={{ ...parseShopFilters(sp, null), seasonal: true }} categories={categories} settings={settings} whatsapp={resolveWhatsAppNumber(settings.whatsapp)} />;
}
