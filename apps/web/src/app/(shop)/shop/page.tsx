import type { Metadata } from "next";
import { pageMetadata, withIndexing } from "@/lib/seo";
import { facetRedirectQuery, listingIndexing } from "@/lib/facets";
import { rupees } from "@/lib/delivery-facts";
import { loadDeliveryFacts } from "@/lib/delivery-facts-server";
import { permanentRedirect } from "next/navigation";
import { listCategories } from "@/lib/catalog";
import { getSettings } from "@/lib/settings";
import { resolveWhatsAppNumber, storeConfig } from "@/config/store";
import { ShopView, parseShopFilters } from "@/components/product/shop-view";

type SP = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ searchParams }: { searchParams: SP }): Promise<Metadata> {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 60) : null;
  const facts = q ? null : await loadDeliveryFacts();
  const min = facts && facts.minOrder > 0 ? ` Minimum order ${rupees(facts.minOrder)};` : "";
  const base = pageMetadata({
    title: q ? `Search: ${q} | ${storeConfig.siteName}` : `Shop Fresh Produce in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
    absoluteTitle: true,
    description: `Shop fresh fruits and vegetables in ${storeConfig.defaultCity} with flexible pack sizes at ${storeConfig.siteName}.${min} order on WhatsApp and pay on delivery.`.replace(". order", ". Order"),
    path: "/shop",
  });
  return withIndexing(base, listingIndexing(sp));
}

export default async function ShopPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  // Old-style /shop?category=slug links move to the clean /category/slug URL.
  if (typeof sp.category === "string" && /^[a-z0-9-]{1,60}$/.test(sp.category)) {
    const rest = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (k !== "category" && typeof v === "string") rest.set(k, v);
    permanentRedirect(`/category/${sp.category}${rest.size ? `?${rest}` : ""}`);
  }
  // Old /shop?seasonal=1 links move to the real In-season page.
  if (sp.seasonal === "1") {
    const rest = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (k !== "seasonal" && typeof v === "string") rest.set(k, v);
    permanentRedirect(`/in-season${rest.size ? `?${rest}` : ""}`);
  }
  const normalised = facetRedirectQuery(sp);
  if (normalised !== null) permanentRedirect(`/shop${normalised ? `?${normalised}` : ""}`);
  const [categories, settings] = await Promise.all([listCategories(), getSettings()]);
  return <ShopView filters={parseShopFilters(sp, null)} categories={categories} settings={settings} whatsapp={resolveWhatsAppNumber(settings.whatsapp)} />;
}
