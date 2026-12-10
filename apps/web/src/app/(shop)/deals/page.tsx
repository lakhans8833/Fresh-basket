import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { BadgePercent, Tag } from "lucide-react";
import { listDeals } from "@/lib/catalog";
import { storeConfig } from "@/config/store";
import { PageBanner } from "@/components/layout/page-banner";
import { ProductCard } from "@/components/product/product-card";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";

export const metadata: Metadata = pageMetadata({
  title: `Fruit & Vegetable Deals in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
  absoluteTitle: true,
  description: `Explore current fruit and vegetable offers at ${storeConfig.siteName} in ${storeConfig.defaultCity}. Check available packs and prices, order on WhatsApp and pay on delivery.`,
  path: "/deals",
});

/** Real deals only: 25%+ below the MRP set in Admin, or combo packs — top 15. Nothing here is made up. */
export default async function DealsPage() {
  // Like the home page, show an empty state instead of an error page if the catalogue can't be read.
  const deals = await listDeals().catch((e) => (console.error("[deals]", e), []));
  return (
    <>
      <PageBanner title="Today's Deals" subtitle="Prices updated at 7 AM daily. Tomorrow's mandi price may change." icon={<BadgePercent className="size-7" aria-hidden />} script={storeConfig.secondaryTagline} />
      <div className="container-page pb-12 pt-6 md:pt-8">
        {deals.length === 0 ? (
          <EmptyState icon={<Tag className="size-7" />} title="No offers right now" action={<ButtonLink href="/shop">Shop all products</ButtonLink>}>
            Check back soon — offers appear here as soon as they&apos;re added.
          </EmptyState>
        ) : (
          <>
            <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-forest-800 px-3.5 py-1.5 text-sm font-semibold text-white">
              <Tag className="size-4" aria-hidden /> {deals.length} {deals.length === 1 ? "item" : "items"}
            </p>
            <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {/* sr-only, so it takes no grid cell; keeps headings in order (h1 → h2 → product h3). */}
              <h2 className="sr-only">Products</h2>
              {deals.map((p, i) => <ProductCard key={p.id} product={p} priority={i < 4} />)}
            </div>
          </>
        )}
      </div>
    </>
  );
}
