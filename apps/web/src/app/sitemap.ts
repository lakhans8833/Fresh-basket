import type { MetadataRoute } from "next";
import { col } from "@/lib/db";
import { firstImages } from "@/lib/quote";
import { storeConfig } from "@/config/store";

export const dynamic = "force-dynamic";

const STATIC: { path: string; priority: number; changeFrequency: "daily" | "weekly" | "monthly" | "yearly" }[] = [
  { path: "/", priority: 1, changeFrequency: "daily" },
  { path: "/shop", priority: 0.9, changeFrequency: "daily" },
  { path: "/in-season", priority: 0.8, changeFrequency: "daily" },
  { path: "/categories", priority: 0.7, changeFrequency: "weekly" },
  { path: "/deals", priority: 0.7, changeFrequency: "daily" },
  { path: "/about", priority: 0.5, changeFrequency: "monthly" },
  { path: "/contact", priority: 0.5, changeFrequency: "monthly" },
  { path: "/help", priority: 0.4, changeFrequency: "monthly" },
  { path: "/delivery-policy", priority: 0.4, changeFrequency: "monthly" },
  { path: "/app", priority: 0.4, changeFrequency: "monthly" },
  { path: "/returns", priority: 0.2, changeFrequency: "yearly" },
  { path: "/privacy", priority: 0.2, changeFrequency: "yearly" },
  { path: "/terms", priority: 0.2, changeFrequency: "yearly" },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = storeConfig.siteUrl;
  const out: MetadataRoute.Sitemap = STATIC.map((s) => ({ url: `${base}${s.path}`, changeFrequency: s.changeFrequency, priority: s.priority }));
  try {
    const catDocs = await (await col("categories")).find({ active: true }).sort({ sort_order: 1 }).toArray();
    const activeCats = new Set(catDocs.map((c) => c._id));
    const withPacks = new Set(await (await col("product_variants")).distinct("product_id", { active: true }));
    const prods = (await (await col("products")).find({ active: true }).sort({ name: 1 }).toArray()).filter((p) => activeCats.has(p.category_id) && withPacks.has(p._id));
    // R07/R08: a category with no products on sale (e.g. /category/baby-vegetables) is noindex on its page, so it
    // is left out of the sitemap too — the sitemap lists only canonical, indexable URLs.
    const listed = new Set(prods.map((p) => p.category_id));
    const cats = catDocs.filter((c) => listed.has(c._id)).map((c) => ({ slug: c.slug }));
    const imgs = await firstImages(prods.map((p) => p._id));
    const products = prods.map((p) => ({ slug: p.slug, updated_at: p.updated_at, image: imgs.get(p._id) ?? null }));
    for (const c of cats) out.push({ url: `${base}/category/${c.slug}`, changeFrequency: "daily", priority: 0.8 });
    for (const p of products) {
      out.push({
        url: `${base}/product/${p.slug}`,
        lastModified: p.updated_at,
        changeFrequency: "daily",
        priority: 0.7,
        // B11: files under /images/dev/ are the live photos of several products (e.g. tomato) — the path alone is
        // not a defect, so they stay listed until replacements are uploaded.
        images: p.image ? [p.image.startsWith("http") ? p.image : `${base}${p.image}`] : undefined,
      });
    }
  } catch (e) {
    console.error("[sitemap] catalogue unavailable", e);
  }
  return out;
}
