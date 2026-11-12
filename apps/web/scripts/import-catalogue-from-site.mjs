#!/usr/bin/env node
/**
 * Copies the PUBLIC shop catalogue of a running Fresh Basket website into MongoDB — without any
 * database access to the old site (no Supabase credentials needed):
 *   categories, products (description, highlights, product information, photos), packs with price /
 *   MRP / stock, stock by weight, store settings, delivery areas and delivery slots.
 * Photos stored in Supabase Storage are copied into MongoDB (GridFS) so nothing depends on Supabase.
 *
 *   SOURCE_URL=https://fresh-basket-veg.vercel.app \
 *   MONGODB_URI="mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/freshbasket" \
 *   node apps/web/scripts/import-catalogue-from-site.mjs
 *
 * Safe to run more than once: records are upserted by their original id (no duplicates), nothing is
 * deleted. NOT copied (not public): orders, customer accounts, coupons, hidden products, the support
 * phone number — use import-from-supabase.mjs for a full copy, or re-enter them in Admin.
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { GridFSBucket, MongoClient } from "mongodb";
import { ensureIndexes } from "./mongo-indexes.mjs";

const SOURCE = (process.env.SOURCE_URL || "https://fresh-basket-veg.vercel.app").replace(/\/$/, "");
const MONGO_URL = process.env.MONGODB_URI || process.env.MONGO_URL;
const AREA_PINCODES = (process.env.AREA_PINCODES || "").split(",").map((s) => s.trim()).filter(Boolean);
if (!MONGO_URL) {
  console.error("[catalogue] Set MONGODB_URI.");
  process.exit(1);
}
const dbName = process.env.MONGODB_DB || (/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(MONGO_URL)?.[1] ?? "freshbasket");

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${SOURCE}${path}`, { headers: { accept: "application/json" } });
    if (res.ok) return res.json();
    if (attempt >= 4 || (res.status !== 429 && res.status < 500)) throw new Error(`${path}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
}

const packGrams = (label) => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(kg|g)\s*$/i.exec(label ?? "");
  if (!m) return null;
  const g = Math.round(Number(m[1]) * (m[2].toLowerCase() === "kg" ? 1000 : 1));
  return g > 0 ? g : null;
};

async function main() {
  const client = await MongoClient.connect(MONGO_URL, { serverSelectionTimeoutMS: 20_000 });
  const db = client.db(dbName);
  await ensureIndexes(db);
  const now = new Date();
  const bucket = new GridFSBucket(db, { bucketName: process.env.UPLOADS_BUCKET || "uploads" });

  // Photos in Supabase Storage → GridFS (same file name each run, so re-runs reuse the copy).
  const copied = new Map();
  async function photo(url) {
    if (!url || !/\/storage\/v1\/object\/public\//.test(url)) return url;
    if (copied.has(url)) return copied.get(url);
    const ext = (url.split("?")[0].match(/\.(jpe?g|png|webp)$/i)?.[1] ?? "jpg").toLowerCase();
    const name = `imported/${createHash("sha256").update(url).digest("hex").slice(0, 32)}.${ext}`;
    const local = `/api/files/${name}`;
    try {
      if (!(await bucket.find({ filename: name }).limit(1).toArray()).length) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const type = res.headers.get("content-type") || (ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg");
        await new Promise((resolve, reject) => Readable.from(buf).pipe(bucket.openUploadStream(name, { metadata: { contentType: type } })).on("finish", resolve).on("error", reject));
      }
      copied.set(url, local);
      return local;
    } catch (e) {
      console.warn(`[catalogue] photo kept at its old address (${e.message}): ${url}`);
      copied.set(url, url);
      return url;
    }
  }

  // Store settings (only fields the site shows publicly; the rest keeps any value already saved).
  const { settings: s } = await get("/api/settings");
  await db.collection("store_settings").updateOne(
    { _id: "store" },
    {
      $set: {
        store_name: s.storeName, tagline: s.tagline, logo_url: await photo(s.logoUrl), support_email: s.supportEmail, whatsapp: s.whatsapp,
        address: s.address, support_hours: s.supportHours, instagram_url: s.social?.instagram ?? null, facebook_url: s.social?.facebook ?? null,
        youtube_url: s.social?.youtube ?? null, x_url: s.social?.x ?? null, cod_enabled: s.codEnabled, default_min_order: s.defaultMinOrder,
        slot_days_ahead: s.slotDaysAhead, announcement: s.announcement, upi_id: s.upiId, upi_payee_name: s.upiPayeeName, upi_qr_url: await photo(s.upiQrUrl),
        legal_name: s.legal?.name ?? null, legal_address: s.legal?.address ?? null, legal_registration: s.legal?.registration ?? null,
        grievance_officer: s.legal?.grievanceOfficer ?? null, grievance_email: s.legal?.grievanceEmail ?? null, legal_jurisdiction: s.legal?.jurisdiction ?? null,
        policies_updated: s.legal?.updated ?? null, updated_at: now,
      },
      $setOnInsert: { support_phone: null },
    },
    { upsert: true },
  );
  console.log("[catalogue] store settings ✓");

  // Categories.
  const { categories } = await get("/api/categories");
  for (const c of categories) {
    await db.collection("categories").updateOne(
      { _id: c.id },
      { $set: { slug: c.slug, name: c.name, description: c.description, image_url: await photo(c.imageUrl), sort_order: c.sortOrder, active: true }, $setOnInsert: { created_at: now } },
      { upsert: true },
    );
  }
  console.log(`[catalogue] categories: ${categories.length}`);

  // Products with full details, photos and packs.
  const { products } = await get("/api/products");
  let packs = 0;
  let photos = 0;
  for (const summary of products) {
    const { product: p } = await get(`/api/products/${encodeURIComponent(summary.slug)}`);
    await db.collection("products").updateOne(
      { _id: p.id },
      {
        $set: {
          slug: p.slug, name: p.name, category_id: p.categoryId, description: p.description, highlights: p.highlights ?? [], seasonal: p.seasonal,
          featured: p.featured, active: true, storage_tips: p.storageTips, shelf_life: p.shelfLife, origin: p.origin, nutrition: p.nutrition,
          stock_grams: p.stockGrams ?? null, updated_at: now,
        },
        $setOnInsert: { created_at: now },
      },
      { upsert: true },
    );
    for (const [i, img] of (p.images ?? []).entries()) {
      await db.collection("product_images").updateOne(
        { _id: img.id },
        { $set: { product_id: p.id, url: await photo(img.url), alt: img.alt, sort_order: i } },
        { upsert: true },
      );
      photos += 1;
    }
    for (const [i, v] of p.variants.entries()) {
      // Weight packs of a stock-by-weight product show stock derived from the product's grams.
      const g = packGrams(v.label);
      const stock = p.stockGrams != null && g ? Math.floor(p.stockGrams / g) : v.stock;
      await db.collection("product_variants").updateOne(
        { _id: v.id },
        { $set: { product_id: p.id, label: v.label, price: v.price, mrp: v.mrp, stock, sort_order: i, active: v.active, note: v.note ?? null, updated_at: now } },
        { upsert: true },
      );
      packs += 1;
    }
  }
  console.log(`[catalogue] products: ${products.length}, packs: ${packs}, photos: ${photos}`);

  // Delivery slots (time of day; capacity/cut-off aren't public — sensible defaults, edit in Admin).
  const { slots } = await get("/api/delivery/slots");
  const seen = new Map();
  for (const o of slots) if (!seen.has(o.slotId)) seen.set(o.slotId, o);
  let order = 0;
  for (const o of [...seen.values()].sort((a, b) => a.startTime.localeCompare(b.startTime))) {
    await db.collection("delivery_slots").updateOne(
      { _id: o.slotId },
      { $set: { label: o.label, start_time: o.startTime, end_time: o.endTime, sort_order: order++, active: true }, $setOnInsert: { cutoff_minutes: 60, capacity: 30 } },
      { upsert: true },
    );
  }
  console.log(`[catalogue] delivery slots: ${seen.size}`);

  // Delivery areas: looked up per PIN code (AREA_PINCODES, comma-separated).
  let areas = 0;
  for (const pin of AREA_PINCODES) {
    const r = await get(`/api/delivery/check?pincode=${encodeURIComponent(pin)}`);
    if (!r.serviceable || !r.area) {
      console.warn(`[catalogue] PIN ${pin}: not served by the source site — skipped`);
      continue;
    }
    const a = r.area;
    await db.collection("delivery_areas").updateOne(
      { pincode: a.pincode },
      { $set: { area_name: a.areaName, city: a.city, fee: a.fee, free_above: a.freeAbove, min_order: a.areaMinOrder ?? a.minOrder, active: true }, $setOnInsert: { _id: a.id } },
      { upsert: true },
    );
    areas += 1;
  }
  console.log(`[catalogue] delivery areas: ${areas}`);

  // Verification: what MongoDB now holds vs. what the site shows.
  const activeProducts = await db.collection("products").countDocuments({ _id: { $in: products.map((p) => p.id) }, active: true });
  const activePacks = await db.collection("product_variants").countDocuments({ product_id: { $in: products.map((p) => p.id) }, active: true });
  const cats = await db.collection("categories").countDocuments({ _id: { $in: categories.map((c) => c.id) } });
  const ok = activeProducts === products.length && cats === categories.length && activePacks >= packs;
  console.log(`[catalogue] check: products ${activeProducts}/${products.length}, categories ${cats}/${categories.length}, packs ${activePacks}/${packs} ${ok ? "✓" : "✗"}`);
  console.log(`[catalogue] photos copied out of Supabase: ${[...copied.values()].filter((v) => v.startsWith("/api/files/")).length}`);
  await client.close();
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error("[catalogue] failed:", e.message);
  process.exitCode = 1;
});
