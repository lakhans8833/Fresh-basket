import type { Metadata } from "next";
import { pageMetadata, withIndexing } from "@/lib/seo";
import { facetRedirectQuery, listingIndexing } from "@/lib/facets";
import { permanentRedirect } from "next/navigation";
import { listCategories } from "@/lib/catalog";
import { getSettings } from "@/lib/settings";
import { resolveWhatsAppNumber, storeConfig } from "@/config/store";
import { ShopView, parseShopFilters } from "@/components/product/shop-view";

type SP = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ searchParams }: { searchParams: SP }): Promise<Metadata> {
  const sp = await searchParams;
  const base = pageMetadata({
    title: `Seasonal Produce in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
    absoluteTitle: true,
    description: `Discover seasonal fruits and vegetables at ${storeConfig.siteName} in ${storeConfig.defaultCity}. Check current availability, select pack sizes and order for local home delivery.`,
    path: "/in-season",
  });
  // R06: sorted views canonicalise to /in-season; filtered views are noindex,follow (no canonical).
  return withIndexing(base, listingIndexing(sp, { seasonalIsPage: true }));
}

/** Seasonal produce (products marked "In season" in Admin → Products). Replaces /shop?seasonal=1. */
export default async function InSeasonPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const normalised = facetRedirectQuery(sp);
  if (normalised !== null) permanentRedirect(`/in-season${normalised ? `?${normalised}` : ""}`);
  const [categories, settings] = await Promise.all([listCategories(), getSettings()]);
  return <ShopView filters={{ ...parseShopFilters(sp, null), seasonal: true }} categories={categories} settings={settings} whatsapp={resolveWhatsAppNumber(settings.whatsapp)} />;
}
