import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { storeConfig } from "@/config/store";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Leaf } from "lucide-react";
import { listCategories } from "@/lib/catalog";

export const metadata: Metadata = pageMetadata({
  title: `Fruit & Vegetable Categories | ${storeConfig.siteName} ${storeConfig.defaultCity}`,
  absoluteTitle: true,
  description: `Browse fruits, everyday vegetables, leafy greens and other available categories at ${storeConfig.siteName} in ${storeConfig.defaultCity}. Choose your packs and order on WhatsApp.`,
  path: "/categories",
});

export default async function CategoriesPage() {
  const categories = await listCategories();
  const tiles = [
    { href: "/shop", name: "All products", sub: "Everything in stock today", image: "/images/site/tile-all.webp" },
    ...categories.map((c) => ({ href: `/category/${c.slug}`, name: c.name, sub: `${c.productCount ?? 0} products`, image: c.imageUrl })),
    { href: "/in-season", name: "In season now", sub: "Seasonal picks", image: "/images/site/tile-seasonal.webp" },
  ];
  return (
    <div className="container-page pt-8 md:pt-12">
      <h1 className="text-[2.2rem] font-semibold text-forest-900 md:text-5xl">Categories</h1>
      {/* B10: a short intro and a labelled main section; each tile's name is its heading (the photo beside it is decorative, alt=""). */}
      <p className="mt-2 max-w-2xl text-ink-soft">Fresh fruits and vegetables for home delivery in {storeConfig.defaultCity}, grouped the way you shop. Pick a category to see today&apos;s packs and prices.</p>
      <section aria-labelledby="all-categories">
      <h2 id="all-categories" className="sr-only">All categories</h2>
      <ul className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map((t) => (
          <li key={t.href}>
            <Link href={t.href} className="group flex items-center gap-4 rounded-[var(--radius-card)] border border-line bg-white p-3 transition hover:shadow-[var(--shadow-card)]">
              <span className="relative size-20 shrink-0 overflow-hidden rounded-2xl border border-line bg-white">
                {t.image ? <Image src={t.image} alt="" fill sizes="80px" className="object-contain" /> : <Leaf className="m-6 size-8 text-leaf-500" />}
              </span>
              <div className="flex-1">
                <h3 className="block font-sans text-lg font-semibold text-ink">{t.name}</h3>
                <span className="text-sm text-muted">{t.sub}</span>
              </div>
              <ArrowRight className="mr-2 size-5 text-forest-700 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      </section>
    </div>
  );
}
