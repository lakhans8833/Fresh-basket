import type { Metadata } from "next";
import { storeConfig } from "@/config/store";

/**
 * Per-page SEO metadata: a self-referencing canonical, a unique title + description, and a complete
 * Open Graph / Twitter set. Next.js merges metadata SHALLOWLY, so a page that sets `openGraph` replaces the
 * root layout's whole object — that's why siteName, type, locale and url are repeated here for every page
 * (otherwise og:site_name silently disappears on product and category pages).
 */
export const DEFAULT_OG_IMAGE = { url: "/og-image.jpg", width: 1200, height: 630, alt: `${storeConfig.siteName} — fresh fruits and vegetables` };

type OgImage = { url: string; width?: number; height?: number; alt?: string };

export function pageMetadata(opts: {
  /** Page title; the root template appends " | Rams Fresh Basket" unless `absoluteTitle` is set. */
  title: string;
  absoluteTitle?: boolean;
  description: string;
  /** Path on the brand domain, e.g. "/about". Used for the canonical link and og:url. */
  path: string;
  images?: OgImage[];
}): Metadata {
  const fullTitle = opts.absoluteTitle ? opts.title : `${opts.title} | ${storeConfig.siteName}`;
  const images = opts.images?.length ? opts.images : [DEFAULT_OG_IMAGE];
  return {
    title: opts.absoluteTitle ? { absolute: opts.title } : opts.title,
    description: opts.description,
    alternates: { canonical: opts.path },
    openGraph: {
      type: "website",
      siteName: storeConfig.siteName,
      locale: "en_IN",
      url: opts.path,
      title: fullTitle,
      description: opts.description,
      images,
    },
    twitter: { card: "summary_large_image", title: fullTitle, description: opts.description, images: images.map((i) => i.url) },
  };
}

/** Shortens text to `max` characters at a word boundary (for meta descriptions). */
export function clip(text: string, max = 160): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).replace(/[\s,.;:—-]+$/, "")}…`;
}

/**
 * R06/R07: a listing that must not be indexed gets `noindex, follow` and NO canonical link — a canonical to
 * another URL plus noindex would be contradictory signals. Indexable views keep their clean self-canonical.
 */
export function withIndexing(meta: Metadata, mode: "index" | "noindex"): Metadata {
  if (mode === "index") return meta;
  const { alternates: _drop, ...rest } = meta;
  void _drop;
  return { ...rest, robots: { index: false, follow: true } };
}
