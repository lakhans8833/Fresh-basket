import type { Metadata } from "next";
import { buildWhatsAppUrl, formatINR, HOME_RAIL, uniqueRails, type PromoBanner } from "@freshbasket/shared";
import { bestSavingPct, bestSellerIds, dealsFrom, listBuyAgain, listCategories, listProducts } from "@/lib/catalog";
import { listActiveBanners } from "@/lib/banners";
import { getSession } from "@/lib/auth";
import { listActiveDeliveryAreas, listActiveSlots } from "@/lib/delivery";
import { getSettings } from "@/lib/settings";
import { resolveWhatsAppNumber, storeConfig } from "@/config/store";
import { HeroCarousel, type HeroSlide } from "@/components/home/hero-carousel";
import { BuyAgainRail, CategoryGrid, ProductRail, WhatsAppBand } from "@/components/home/sections";
import { DeliveryCharges, faqJsonLd, HeroIntro, HomeFaq, homeFaqs, HowItWorks3, TrustStrip } from "@/components/home/home-extras";
import { PromoStrip } from "@/components/home/promo-strip";
import { buildStoreJsonLd, jsonLdString } from "@/lib/structured-data";
import { pageMetadata } from "@/lib/seo";

// Home: absolute title with the keyword first and the brand last, canonical "/", full OG set.
// B01: the description states the minimum order and free-delivery threshold read from Admin → Delivery
// (the same records checkout uses), never an unconditional "free home delivery".
export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings().catch(() => null);
  // Owner's SEO copy (11 Dec 2026). "Cash on delivery" is stated only while COD is switched on in Admin.
  const cod = settings?.codEnabled !== false;
  const meta = pageMetadata({
    title: `Fresh Fruits & Vegetables in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
    absoluteTitle: true,
    description: cod
      ? `Buy fresh fruits and vegetables online in ${storeConfig.defaultCity} from ${storeConfig.siteName}. Enjoy quality produce, doorstep delivery and cash on delivery. Order today!`
      : `Buy fresh fruits and vegetables online in ${storeConfig.defaultCity} from ${storeConfig.siteName}. Enjoy quality produce and doorstep delivery. Order today!`,
    path: "/",
  });
  return { ...meta, keywords: HOME_KEYWORDS };
}

/**
 * Owner's master keyword list. Meta keywords don't affect Google ranking; they are kept for other tools.
 * Left out on purpose: "Free vegetable delivery Faridabad" (delivery is free only from ₹199) and Sector 10
 * (not in the delivery area list) — keywords must not promise what the shop doesn't do.
 */
const HOME_KEYWORDS = [
  "Fresh fruits and vegetables online Faridabad", "Fresh vegetables online", "Online vegetables Faridabad", "Online fresh fruits",
  "Fresh vegetables near me", "Fresh fruits near me", "Fresh fruits and vegetables online", "Vegetable delivery Faridabad",
  "Fruit delivery Faridabad", "Online sabzi delivery Faridabad", "Buy vegetables online Faridabad", "Vegetable home delivery Faridabad",
  "Online vegetable shop Faridabad", "Fresh vegetables price list", "Online grocery Faridabad", "Cash on delivery vegetables",
  "Fresh vegetables Sector 7 Faridabad", "Vegetable delivery Sector 8 Faridabad", "Online fruits Sector 9 Faridabad",
  "Sabzi wala near me", "Fresh vegetable shop near me", "Online sabzi mandi Faridabad", "Faridabad vegetable market online",
  "Ghar par sabzi delivery Faridabad", "Fresh fruits home delivery near me", "Rams Fresh Basket",
];

const safe = <T,>(p: Promise<T>, fallback: T) => p.catch((e) => (console.error("[home]", e), fallback));

export default async function HomePage() {
  const settings = await getSettings();
  const session = await getSession().catch(() => null);
  // One catalogue read for the whole page (deals, price ranges, rails are all derived from it),
  // so the home page needs only a handful of database round trips.
  const [categories, all, bestIds, areas, slots, adminBanners, heroBanners, buyAgain] = await Promise.all([
    safe(listCategories(), []),
    safe(listProducts({}), []),
    safe(bestSellerIds(8), []),
    safe(listActiveDeliveryAreas(), []),
    safe(listActiveSlots(), []),
    safe(listActiveBanners(), []),
    safe(listActiveBanners(4, "hero"), []),
    session ? safe(listBuyAgain(session.userId, 8), { products: [], lastVariant: {} }) : Promise.resolve({ products: [], lastVariant: {} }),
  ]);
  const byId = new Map(all.map((p) => [p.id, p]));
  const bestSellers = bestIds.map((id) => byId.get(id)).filter((p): p is (typeof all)[number] => Boolean(p));
  const featured = all.filter((p) => p.featured).slice(0, 8);
  const seasonalAll = all.filter((p) => p.seasonal);
  const seasonal = seasonalAll;
  const seasonalCount = seasonalAll.length;
  const deals = dealsFrom(all);
  // Rows open on products a shopper can buy and see: in stock first, then with a photo (stable order otherwise).
  const browseFirst = <T extends { inStock: boolean; imageUrl: string | null }>(list: T[]) =>
    [...list].sort((a, b) => Number(b.inStock) - Number(a.inStock) || Number(Boolean(b.imageUrl)) - Number(Boolean(a.imageUrl)));
  // One rail per category, like the quick-commerce apps.
  const inCategory = (id: string) => browseFirst(all.filter((p) => p.categoryId === id));
  // Few best sellers yet (new store): fill the first row with featured, then other photographed products.
  const popular = bestSellers.length >= 6 ? null : [
    ...bestSellers,
    ...browseFirst([...featured, ...all.filter((p) => !p.featured)]).filter((p) => p.inStock && !bestSellers.some((b) => b.id === p.id)),
  ].filter((p, i, arr) => arr.findIndex((x) => x.id === p.id) === i);

  const leafy = categories.find((c) => /leaf|green/.test(c.slug));
  // Extra rails appear only when the store actually has these categories with products in them.
  const fruits = categories.find((c) => /fruit/.test(c.slug) && !/exotic/.test(c.slug) && (c.productCount ?? 0) > 0);
  const combos = categories.find((c) => /combo|value|pack/.test(c.slug) && (c.productCount ?? 0) > 0);
  const whatsapp = resolveWhatsAppNumber(settings.whatsapp);
  const area = storeConfig.serviceArea;

  // Offer banners: the ones set in Admin → Banners; if there are none, honest ones built from
  // what the store really has right now (real discounts, combos, seasonal products, WhatsApp).
  const autoBanners: PromoBanner[] = [];
  if (deals.length) {
    const top = Math.max(...deals.map(bestSavingPct));
    autoBanners.push({ id: "auto-deals", title: "Deals of the Day", subtitle: `Up to ${top}% off on ${deals.length} ${deals.length === 1 ? "item" : "items"}`, linkUrl: "/deals", theme: "amber", imageUrl: deals[0]?.imageUrl ?? "/images/site/banner-market.webp" });
  }
  if (combos) autoBanners.push({ id: "auto-combos", title: combos.name, subtitle: `${combos.productCount} ready-made ${combos.productCount === 1 ? "pack" : "packs"}`, linkUrl: `/category/${combos.slug}`, theme: "lime", imageUrl: combos.imageUrl ?? "/images/site/tile-all.webp" });
  if (seasonalCount > 0) autoBanners.push({ id: "auto-seasonal", title: "In Season Now", subtitle: `${seasonalCount} fresh seasonal ${seasonalCount === 1 ? "pick" : "picks"}`, linkUrl: "/in-season", theme: "green", imageUrl: "/images/site/tile-seasonal.webp" });
  if (fruits) autoBanners.push({ id: "auto-fruits", title: fruits.name, subtitle: `${fruits.productCount} ${fruits.productCount === 1 ? "item" : "items"} to choose from`, linkUrl: `/category/${fruits.slug}`, theme: "ivory", imageUrl: fruits.imageUrl ?? "/images/site/banner-roots.webp" });
  if (whatsapp && autoBanners.length < 4) autoBanners.push({ id: "auto-wa", title: "Order on WhatsApp", subtitle: "Fill your cart and send it to us in one tap", linkUrl: "/cart", theme: "green", imageUrl: "/images/site/hero-shopping-basket.webp" });
  const banners = adminBanners.length ? adminBanners : autoBanners.slice(0, 4);

  // Free delivery is promised in the hero only when every delivery area has the same amount set.
  const freeAboves = [...new Set(areas.map((a) => a.freeAbove))];
  const freeAbove = freeAboves.length === 1 ? freeAboves[0] : null;
  const pinCount = areas.length;

  const allSlides: HeroSlide[] = [
    {
      id: "fresh",
      badge: `Delivering in ${area}`,
      title: ["Fresh Vegetables", "Delivered to Your Home"],
      subtitle: settings.tagline || "Fresh Vegetables, Healthy Life",
      cta: { href: "/shop", label: "Shop Now" },
      secondary: leafy ? { href: `/category/${leafy.slug}`, label: leafy.name } : undefined,
      image: "/images/site/hero-veg-basket.webp",
      imageAlt: "A basket of fresh vegetables — limes, spring onions, ginger, chillies and greens",
      script: storeConfig.secondaryTagline,
    },
    // Slides added in Admin → Banners ("Home hero slider").
    ...heroBanners.map((b): HeroSlide => ({
      id: `banner-${b.id}`,
      badge: b.badge || storeConfig.serviceArea,
      title: [b.title, ""],
      subtitle: b.subtitle ?? "",
      cta: { href: b.linkUrl, label: b.ctaLabel || "Shop now" },
      image: b.imageUrl ?? "/images/site/banner-market.webp",
      imageAlt: "",
    })),
    ...(freeAbove != null && freeAbove > 0
      ? [{
          id: "free-delivery",
          badge: `${pinCount} delivery ${pinCount === 1 ? "area" : "areas"}`,
          title: ["Free Delivery", `on Orders of ${formatINR(freeAbove)}+`] as [string, string],
          subtitle: "Fill your basket and the delivery charge disappears at checkout.",
          cta: { href: "/shop", label: "Fill my basket" },
          secondary: { href: "/delivery-policy", label: "Delivery areas" },
          image: "/images/site/banner-market.webp",
          imageAlt: "Fresh vegetables at a market stall",
        } satisfies HeroSlide]
      : []),
    ...(whatsapp
      ? [{
          id: "whatsapp",
          badge: "Easy ordering",
          title: ["Order on WhatsApp", "in One Tap"] as [string, string],
          subtitle: "Fill your cart, add your address and send the order to us on WhatsApp.",
          cta: { href: "/shop", label: "Start shopping" },
          secondary: { href: "/order", label: "Order on WhatsApp" },
          image: "/images/site/hero-shopping-basket.webp",
          imageAlt: "A shopping basket filled with fresh vegetables",
        } satisfies HeroSlide]
      : []),
    {
      id: "weights",
      badge: "Your choice",
      title: ["Pick Your Pack Size", "& Delivery Slot"],
      subtitle: "Buy just what you need — 250 g, 500 g, 1 kg and more.",
      cta: { href: "/shop", label: "Start shopping" },
      image: "/images/site/banner-roots.webp",
      imageAlt: "Fresh root vegetables",
    },
  ];
  const slides = allSlides.slice(0, 7);

  // Product rows in page order; a product shows up only once on the page (the first row that wants it).
  const rails = uniqueRails([
    popular
      ? { id: "popular", title: "Popular picks", href: "/shop", products: popular, max: HOME_RAIL.popular }
      : { id: "best", title: "Best Sellers", href: "/shop", products: bestSellers, max: HOME_RAIL.popular },
    { id: "seasonal", title: "In Season Now — Freshest + Best Price This Week", href: "/in-season", products: browseFirst(seasonal), max: HOME_RAIL.seasonal, min: HOME_RAIL.minRow },
    { id: "deals", title: "Today's Deals", href: "/deals", products: browseFirst(deals), max: HOME_RAIL.deals, min: HOME_RAIL.minRow },
    ...categories
      .filter((c) => (c.productCount ?? 0) > 0)
      .map((c) => ({ id: `rail-${c.slug}`, title: c.name, href: `/category/${c.slug}`, products: inCategory(c.id), max: HOME_RAIL.category, min: HOME_RAIL.minRow })),
  ]);

  const faqs = homeFaqs({ areas, slots, defaultMinOrder: settings.defaultMinOrder, codEnabled: settings.codEnabled, upi: Boolean(settings.upiId) });

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(faqJsonLd(faqs)) }} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(
            buildStoreJsonLd(settings, { siteUrl: storeConfig.siteUrl, siteName: storeConfig.siteName, city: storeConfig.defaultCity, state: storeConfig.defaultState, areas }),
          ),
        }}
      />
      <h1 className="sr-only">Fresh Fruits &amp; Vegetables Online in {storeConfig.defaultCity}</h1>
      <HeroIntro whatsapp={whatsapp} storeName={settings.storeName} />
      <TrustStrip codEnabled={settings.codEnabled} />
      <HeroCarousel slides={slides} />
      <PromoStrip banners={banners.slice(0, 3)} />
      <BuyAgainRail products={buyAgain.products} lastVariant={buyAgain.lastVariant} />
      <CategoryGrid categories={categories} seasonalCount={seasonalCount} />
      {rails.map((r) => (
        <ProductRail key={r.id} id={r.id} title={r.title} href={r.href} products={r.products} />
      ))}
      <HowItWorks3 whatsapp={Boolean(whatsapp)} />
      <DeliveryCharges areas={areas} defaultMinOrder={settings.defaultMinOrder} />
      {/* Reviews: shown only once the owner adds real customer reviews — none are made up. */}
      <HomeFaq faqs={faqs} />
      {whatsapp ? <WhatsAppBand whatsappUrl={buildWhatsAppUrl(whatsapp, `Hi ${settings.storeName}, I'd like to place an order.`)} /> : null}
    </>
  );
}
