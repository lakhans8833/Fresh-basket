import type { Metadata } from "next";
import { pageMetadata, withIndexing } from "@/lib/seo";
import { facetRedirectQuery, listingIndexing } from "@/lib/facets";
import { notFound, permanentRedirect } from "next/navigation";
import { listCategories } from "@/lib/catalog";
import { getSettings } from "@/lib/settings";
import { resolveWhatsAppNumber, storeConfig } from "@/config/store";
import { ShopView, parseShopFilters } from "@/components/product/shop-view";

type Params = Promise<{ slug: string }>;
type SP = Promise<Record<string, string | string[] | undefined>>;

async function findCategory(slug: string) {
  return (await listCategories()).find((c) => c.slug === slug) ?? null;
}

export async function generateMetadata({ params, searchParams }: { params: Params; searchParams: SP }): Promise<Metadata> {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const c = await findCategory(slug);
  if (!c) return { title: "Category not found", robots: { index: false } };
  // "Fresh Fruits" must not become "Buy Fresh Fresh Fruits".
  const kw = c.name.replace(/^fresh\s+/i, "");
  const meta = pageMetadata({
    // Target keyword per category: "Buy fresh <category> online Faridabad" (owner's keyword plan, 11 Dec 2026).
    title: `Buy Fresh ${kw} Online in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
    absoluteTitle: true,
    description: `Buy fresh ${kw.toLowerCase()} online in ${storeConfig.defaultCity} from ${storeConfig.siteName}. Check today's prices and pack sizes, order on WhatsApp and get doorstep delivery.`,
    path: `/category/${c.slug}`,
    images: c.imageUrl ? [{ url: c.imageUrl, alt: c.name }] : undefined,
  });
  // R06/R07: filtered views and categories with no products on sale are not indexed.
  return withIndexing(meta, listingIndexing(sp, { productCount: c.productCount ?? 0 }));
}

export default async function CategoryPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { slug } = await params;
  const [categories, settings] = await Promise.all([listCategories(), getSettings()]);
  const category = categories.find((c) => c.slug === slug);
  if (!category) notFound();
  const sp = await searchParams;
  // R06: one URL per filter combination — reordered/repeated/unknown filter values redirect (308) to it.
  const normalised = facetRedirectQuery(sp);
  if (normalised !== null) permanentRedirect(`/category/${category.slug}${normalised ? `?${normalised}` : ""}`);
  return (
    <ShopView
      filters={parseShopFilters(sp, category)}
      categories={categories}
      settings={settings}
      whatsapp={resolveWhatsAppNumber(settings.whatsapp)}
    />
  );
}
