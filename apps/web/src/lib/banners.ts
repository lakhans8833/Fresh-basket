import "server-only";
import type { AdminBannerInput, PromoBanner } from "@freshbasket/shared";
import { col, newId } from "./db";
import type { PromoBannerDoc } from "./schema";
import { notFound } from "./http";

type Row = {
  id: string; title: string; subtitle: string | null; image_url: string | null; link_url: string;
  theme: PromoBanner["theme"]; active: boolean; sort_order: number; starts_at: Date | null; ends_at: Date | null;
  placement?: "strip" | "hero"; badge?: string | null; cta_label?: string | null;
};

const toBanner = (r: Row): PromoBanner => ({
  id: r.id, title: r.title, subtitle: r.subtitle, imageUrl: r.image_url, linkUrl: r.link_url, theme: r.theme,
  placement: r.placement ?? "strip", badge: r.badge ?? null, ctaLabel: r.cta_label ?? null,
});

const liveNow = (now = new Date()) => ({
  active: true,
  $and: [{ $or: [{ starts_at: null }, { starts_at: { $lte: now } }] }, { $or: [{ ends_at: null }, { ends_at: { $gt: now } }] }],
});
const toRow = (d: PromoBannerDoc): Row => ({ ...d, id: d._id, theme: d.theme as PromoBanner["theme"], placement: d.placement as Row["placement"] });

/** Banners customers should see right now (active and inside their optional date window). */
export async function listActiveBanners(limit = 8, placement: "strip" | "hero" = "strip"): Promise<PromoBanner[]> {
  const rows = await (await col("promo_banners")).find({ ...liveNow(), placement }).sort({ sort_order: 1, created_at: 1 }).limit(limit).toArray();
  return rows.map(toRow).map(toBanner);
}

export type AdminBanner = PromoBanner & { active: boolean; sortOrder: number; startsAt: string | null; endsAt: string | null; live: boolean };

export async function adminListBanners(): Promise<AdminBanner[]> {
  const now = new Date();
  const rows = await (await col("promo_banners")).find({}).sort({ sort_order: 1, created_at: 1 }).toArray();
  return rows.map((d) => {
    const r = toRow(d);
    const live = r.active && (!r.starts_at || r.starts_at <= now) && (!r.ends_at || r.ends_at > now);
    return {
      ...toBanner(r), active: r.active, sortOrder: r.sort_order, live,
      startsAt: r.starts_at ? r.starts_at.toISOString() : null, endsAt: r.ends_at ? r.ends_at.toISOString() : null,
    };
  });
}

export async function adminSaveBanner(id: string | null, b: AdminBannerInput) {
  const now = new Date();
  const fields = {
    title: b.title, subtitle: b.subtitle ?? null, image_url: b.imageUrl ?? null, link_url: b.linkUrl, theme: b.theme, active: b.active,
    sort_order: b.sortOrder, starts_at: b.startsAt ? new Date(b.startsAt) : null, ends_at: b.endsAt ? new Date(b.endsAt) : null,
    placement: b.placement ?? "strip", badge: b.badge?.trim() || null, cta_label: b.ctaLabel?.trim() || null, updated_at: now,
  };
  const banners = await col("promo_banners");
  if (id) {
    const r = await banners.updateOne({ _id: id }, { $set: fields });
    if (!r.matchedCount) throw notFound("Banner not found.");
    return { id };
  }
  const newBanner = newId();
  await banners.insertOne({ _id: newBanner, ...fields, created_at: now });
  return { id: newBanner };
}

export async function adminDeleteBanner(id: string) {
  const r = await (await col("promo_banners")).deleteOne({ _id: id });
  if (!r.deletedCount) throw notFound("Banner not found.");
}
