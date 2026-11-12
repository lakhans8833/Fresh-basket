import "server-only";
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { adminCategorySchema, AdminProductInput } from "@freshbasket/shared";
import { col, escapeRegex, isDuplicateKey, labelStockChange, lockDoc, newId, tx, type Tx } from "../db";
import { currentActor } from "../request-context";
import { badRequest, conflict, notFound } from "../http";
import { packGrams } from "@freshbasket/shared";
import { firstImages } from "../quote";
import { addStandardPackSizes, derivedPackStock, packLabelGrams, recordGramsChange, recordPackChange, refreshPackStock } from "../stock";
import type { VariantDoc } from "../schema";

export async function adminListCategories() {
  const cats = await (await col("categories")).find({}).sort({ sort_order: 1, name: 1 }).toArray();
  const counts = new Map((await (await col("products")).aggregate<{ _id: string; n: number }>([{ $group: { _id: "$category_id", n: { $sum: 1 } } }]).toArray()).map((c) => [c._id, c.n]));
  return cats.map((c) => ({ id: c._id, slug: c.slug, name: c.name, description: c.description, imageUrl: c.image_url, sortOrder: c.sort_order, active: c.active, productCount: counts.get(c._id) ?? 0 }));
}

export async function adminSaveCategory(id: string | null, d: z.output<typeof adminCategorySchema>) {
  const fields = { name: d.name, slug: d.slug, description: d.description ?? null, image_url: d.imageUrl ?? null, sort_order: d.sortOrder, active: d.active };
  const cats = await col("categories");
  if (id) {
    const r = await cats.updateOne({ _id: id }, { $set: fields });
    if (!r.matchedCount) throw notFound();
    return { id };
  }
  const newCat = newId();
  await cats.insertOne({ _id: newCat, ...fields, created_at: new Date() });
  return { id: newCat };
}

export async function adminDeleteCategory(id: string) {
  const n = await (await col("products")).countDocuments({ category_id: id });
  if (n > 0) throw conflict("Move or delete this category's products first. You can also just hide the category.");
  await (await col("categories")).deleteOne({ _id: id });
}

export async function adminListProducts(q?: string | null) {
  const products = await (await col("products")).find(q ? { name: new RegExp(escapeRegex(q), "i") } : {}).toArray();
  const cats = new Map((await (await col("categories")).find({}, { projection: { name: 1 } }).toArray()).map((c) => [c._id, c.name]));
  const ids = products.map((p) => p._id);
  const packs = await (await col("product_variants")).find({ product_id: { $in: ids } }).sort({ sort_order: 1 }).toArray();
  const imgs = await firstImages(ids);
  return products
    .filter((p) => cats.has(p.category_id))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((p) => ({
      id: p._id, slug: p.slug, name: p.name, active: p.active, featured: p.featured, seasonal: p.seasonal, categoryName: cats.get(p.category_id)!,
      stockGrams: p.stock_grams ?? null, imageUrl: imgs.get(p._id) ?? null,
      variants: packs.filter((v) => v.product_id === p._id).map((v) => ({ id: v._id, label: v.label, price: v.price, stock: v.stock, active: v.active })),
    }));
}

export async function adminGetProduct(id: string) {
  const p = await (await col("products")).findOne({ _id: id });
  if (!p) throw notFound();
  const images = (await (await col("product_images")).find({ product_id: id }).sort({ sort_order: 1 }).toArray()).map((i) => ({ url: i.url, alt: i.alt }));
  const packs = await (await col("product_variants")).find({ product_id: id }).sort({ sort_order: 1, price: 1 }).toArray();
  const ordered = new Set(await (await col("order_items")).distinct("variant_id", { variant_id: { $in: packs.map((v) => v._id) } }));
  const variants = packs.map((v) => ({ id: v._id, label: v.label, price: v.price, mrp: v.mrp, stock: v.stock, sortOrder: v.sort_order, active: v.active, note: v.note, hasOrders: ordered.has(v._id) }));
  return {
    id: p._id, slug: p.slug, name: p.name, categoryId: p.category_id, description: p.description, highlights: p.highlights, storageTips: p.storage_tips,
    shelfLife: p.shelf_life, origin: p.origin, nutrition: p.nutrition, seasonal: p.seasonal, featured: p.featured, active: p.active, stockGrams: p.stock_grams ?? null,
    images, variants,
  };
}

/**
 * Create or update a product with its images and weight variants in one transaction.
 * Variants referenced by past orders are deactivated rather than deleted.
 */
/** Same content → same hash, whatever the key order. */
function payloadHash(payload: unknown): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(stable)
      : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().filter((k) => k !== "requestId").map((k) => [k, stable((v as Record<string, unknown>)[k])]))
        : v;
  return createHash("sha256").update(JSON.stringify(stable(payload)) ?? "null").digest("hex");
}

/**
 * A save with this request id was already applied (browser retry): true → skip it. The same id with
 * DIFFERENT content is a different save (FB-38): refused with 409 rather than silently dropped.
 * Prunes old ids now and then.
 */
async function alreadyApplied(t: Tx, requestId: string | undefined, payload: unknown): Promise<boolean> {
  if (!requestId) return false;
  const hash = payloadHash(payload);
  const log = await col("admin_request_log");
  const prev = await log.findOne({ _id: requestId }, { session: t.session });
  if (!prev) {
    // Old ids are removed by a TTL index (lib/indexes.ts).
    await log.insertOne({ _id: requestId, created_at: new Date(), payload_hash: hash }, { session: t.session });
    return false;
  }
  if (prev.payload_hash && prev.payload_hash !== hash) {
    throw conflict("This save conflicts with an earlier one. Please reload the page and try again.", undefined, "REQUEST_ID_REUSED");
  }
  return true;
}

export async function adminSaveProduct(id: string | null, d: AdminProductInput) {
  try {
    return await saveProduct(id, d);
  } catch (e) {
    if (isDuplicateKey(e, "products_slug_key")) throw conflict("Another product already uses this web address (slug). Choose a different one.");
    throw e;
  }
}

async function saveProduct(id: string | null, d: AdminProductInput) {
  return tx(async (t) => {
    const so = { session: t.session };
    if (id && (await alreadyApplied(t, d.requestId, { product: id, d }))) return { id }; // the same save was applied before (retry)
    labelStockChange(t, "admin_edit", { actorId: currentActor()?.id });
    const products = await col("products");
    const variants = await col("product_variants");
    let productId = id;
    // Stock pool before this save (null = stock counted per pack), locked so a sale can't slip in between.
    if (id) await lockDoc(t, "products", id);
    const cur = id ? await products.findOne({ _id: id }, so) : null;
    if (id && !cur) throw notFound();
    const before = cur?.stock_grams ?? null;
    const switchingToPerPack = before !== null && d.stockGrams === null;
    const now = new Date();
    const fields = {
      name: d.name, slug: d.slug, category_id: d.categoryId, description: d.description ?? null, highlights: d.highlights,
      seasonal: d.seasonal, featured: d.featured, active: d.active, updated_at: now,
    };
    // Product information: only touch a field when the request includes it (older clients don't send these).
    const info: Record<string, string | null> = {};
    for (const [k, val] of [["storage_tips", d.storageTips], ["shelf_life", d.shelfLife], ["origin", d.origin], ["nutrition", d.nutrition]] as const) {
      if (val === undefined) continue;
      info[k] = val?.trim() ? val.trim() : null;
    }
    if (productId) {
      await products.updateOne({ _id: productId }, { $set: { ...fields, ...info } }, so);
    } else {
      productId = newId();
      await products.insertOne(
        { _id: productId, ...fields, storage_tips: null, shelf_life: null, origin: null, nutrition: null, ...info, stock_grams: null, created_at: now },
        so,
      );
    }
    const pid = productId;

    const images = await col("product_images");
    await images.deleteMany({ product_id: pid }, so);
    if (d.images.length) {
      await images.insertMany(d.images.map((img, i) => ({ _id: newId(), product_id: pid, url: img.url, alt: img.alt ?? null, sort_order: i })), so);
    }

    // Switching from "total stock in kg" to stock per pack: clear the total FIRST. While it is set, every
    // weight pack's stock is derived from it and the per-pack numbers typed in are ignored.
    if (d.stockGrams === null && before !== null) await products.updateOne({ _id: pid }, { $set: { stock_grams: null } }, so);
    const gramsNow = d.stockGrams === null ? null : before;

    const existing = new Map((await variants.find({ product_id: pid }, so).toArray()).map((v) => [v._id, v]));
    const keep: string[] = [];
    for (const [i, v] of d.variants.entries()) {
      const old = v.id ? existing.get(v.id) : undefined;
      if (old) {
        // Stock: apply only what the admin changed, on top of today's stock (sales meanwhile stay counted).
        // Price / MRP / on-off: a value the admin left as loaded keeps what the database has now, so a
        // change made meanwhile (Inventory, another admin) isn't silently undone.
        // Switching to per-pack stock: the numbers typed are the new stock as is.
        const stockLoaded = switchingToPerPack ? null : (v.stockLoaded ?? null);
        let stock = stockLoaded === null ? v.stock : Math.max(0, old.stock + (v.stock - stockLoaded));
        const derived = derivedPackStock(gramsNow, v.label);
        if (derived !== null) stock = derived;
        const next = {
          label: v.label,
          price: v.priceLoaded != null && v.price === v.priceLoaded ? old.price : v.price,
          mrp: v.mrpLoaded !== undefined && (v.mrp ?? null) === (v.mrpLoaded ?? null) ? old.mrp : (v.mrp ?? null),
          stock,
          sort_order: i,
          active: v.activeLoaded != null && v.active === v.activeLoaded ? old.active : v.active,
          note: v.note ?? null,
          updated_at: now,
        };
        await variants.updateOne({ _id: old._id }, { $set: next }, so);
        await recordPackChange(t, { stock_grams: gramsNow }, { ...old, label: v.label }, old.stock, stock);
        keep.push(old._id);
        continue;
      }
      const doc: VariantDoc = {
        _id: newId(), product_id: pid, label: v.label, price: v.price, mrp: v.mrp ?? null,
        stock: derivedPackStock(gramsNow, v.label) ?? v.stock, sort_order: i, active: v.active, updated_at: now, note: v.note ?? null,
      };
      await variants.insertOne(doc, so);
      await recordPackChange(t, { stock_grams: gramsNow }, doc, 0, doc.stock, "new pack");
      keep.push(doc._id);
    }
    // Removed variants: delete if never ordered, otherwise hide.
    const removed = [...existing.keys()].filter((x) => !keep.includes(x));
    if (removed.length) {
      const ordered = new Set(await (await col("order_items")).distinct("variant_id", { variant_id: { $in: removed } }, so));
      const del = removed.filter((x) => !ordered.has(x));
      if (del.length) await variants.deleteMany({ _id: { $in: del } }, so);
      const hide = removed.filter((x) => ordered.has(x));
      if (hide.length) await variants.updateMany({ _id: { $in: hide } }, { $set: { active: false, updated_at: now } }, so);
    }
    if (switchingToPerPack) {
      // The same kilos must not be sold several times: packs of a weight together may hold at most the
      // kilos that were in stock (each pack was showing its share of the SAME total).
      const grams = d.variants.reduce((sum, v) => sum + (v.active !== false ? (packGrams(v.label) ?? 0) * v.stock : 0), 0);
      if (grams > Number(before)) {
        throw badRequest(
          `Stock is now counted per pack. Enter how many of each pack you have — together they can't be more than the ${Number(before) / 1000} kg in stock. (Got new stock? Save this first, then add it.)`,
        );
      }
    }
    if (d.stockGrams != null) {
      // Only sizes on sale matter: a hidden size without a weight is kept for old orders, not sold.
      if (d.variants.some((v) => v.active !== false && packGrams(v.label) === null)) {
        throw badRequest("Total stock in kg only works when every option is a weight like “500 g” or “1 kg”.");
      }
      // Setting a total re-derives every weight pack's stock. With the total seen when the form opened,
      // only the change is applied, so grams sold meanwhile are not handed back.
      const loaded = d.stockGramsLoaded ?? null;
      const g = loaded === null || before === null ? d.stockGrams : Math.max(0, before + (d.stockGrams - loaded));
      await products.updateOne({ _id: pid }, { $set: { stock_grams: g } }, so);
      await recordGramsChange(t, pid, before, g, id ? "unlabelled" : "new product");
    }
    await refreshPackStock(t, pid);
    // What the database now holds can differ from the form (values kept from changes made meanwhile):
    // an MRP below today's price means nothing (same rule as Inventory), and an active product must keep a
    // pack on sale.
    await variants.updateMany({ product_id: pid, mrp: { $ne: null }, $expr: { $lt: ["$mrp", "$price"] } }, { $set: { mrp: null } }, so);
    const onSale = await variants.countDocuments({ product_id: pid, active: true }, so);
    if (d.active && onSale === 0) {
      throw conflict("Every pack size of this product is now switched off (one may have been switched off in Inventory meanwhile). Reload the page and keep at least one on sale.");
    }
    return { id: pid };
  });
}

export async function adminDeleteProduct(id: string) {
  // Locked like a checkout locks it: an order placed at the same moment either comes first (→ archived,
  // its lines keep their pack) or finds the product gone — never a deleted pack under a live order.
  return tx(async (t) => {
    const so = { session: t.session };
    await lockDoc(t, "products", id);
    const n = await (await col("order_items")).countDocuments({ product_id: id }, so);
    if (n > 0) {
      await (await col("products")).updateOne({ _id: id }, { $set: { active: false, updated_at: new Date() } }, so);
      return { archived: true };
    }
    await (await col("product_variants")).deleteMany({ product_id: id }, so);
    await (await col("product_images")).deleteMany({ product_id: id }, so);
    await (await col("product_reviews")).deleteMany({ product_id: id }, so);
    await (await col("products")).deleteOne({ _id: id }, so);
    return { archived: false };
  });
}

export async function adminInventory() {
  const products = new Map((await (await col("products")).find({}).toArray()).map((p) => [p._id, p]));
  const cats = new Map((await (await col("categories")).find({}, { projection: { name: 1 } }).toArray()).map((c) => [c._id, c.name]));
  const packs = await (await col("product_variants")).find({}).toArray();
  return packs
    .filter((v) => products.has(v.product_id) && cats.has(products.get(v.product_id)!.category_id))
    .map((v) => {
      const p = products.get(v.product_id)!;
      return {
        variantId: v._id, productId: p._id, productName: p.name, label: v.label, price: v.price, stock: v.stock, active: v.active,
        productActive: p.active, categoryName: cats.get(p.category_id)!, productStockGrams: p.stock_grams ?? null, packGrams: packLabelGrams(v.label),
        _sort: v.sort_order,
      };
    })
    .sort((a, b) => (a.productName < b.productName ? -1 : a.productName > b.productName ? 1 : a._sort - b._sort))
    .map(({ _sort, ...r }) => (void _sort, r));
}

export async function adminPatchInventory(
  updates: { variantId: string; price?: number; stock?: number; stockLoaded?: number; active?: boolean }[],
  products: { productId: string; stockGrams: number; stockGramsLoaded?: number }[] = [],
  requestId?: string,
) {
  return tx(async (t) => {
    const so = { session: t.session };
    if (await alreadyApplied(t, requestId, { updates, products })) return { updated: 0, alreadySaved: true }; // browser retry of a save that went through
    labelStockChange(t, "admin_edit", { actorId: currentActor()?.id });
    const pc = await col("products");
    const vc = await col("product_variants");
    const vs = new Map((await vc.find({ _id: { $in: updates.map((u) => u.variantId) } }, so).toArray()).map((v) => [v._id, v]));
    const touched = [...new Set([...products.map((p) => p.productId), ...[...vs.values()].map((v) => v.product_id)])].sort();
    for (const pid of touched) await lockDoc(t, "products", pid);
    for (const pr of [...products].sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0))) {
      // With the loaded total, apply only the change (orders placed while the table was open stay counted).
      const p = await pc.findOne({ _id: pr.productId }, so);
      if (!p || p.stock_grams === null) continue;
      const g = pr.stockGramsLoaded == null ? pr.stockGrams : Math.max(0, p.stock_grams + (pr.stockGrams - pr.stockGramsLoaded));
      await pc.updateOne({ _id: p._id }, { $set: { stock_grams: g, updated_at: new Date() } }, so);
      await recordGramsChange(t, p._id, p.stock_grams, g);
      await refreshPackStock(t, p._id);
    }
    for (const u of [...updates].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0))) {
      const v = await vc.findOne({ _id: u.variantId }, so);
      if (!v) continue;
      const p = await pc.findOne({ _id: v.product_id }, so);
      const set: Partial<VariantDoc> = { updated_at: new Date() };
      if (u.price !== undefined) {
        set.price = u.price;
        // a new price above the MRP: the MRP no longer means anything (the product form would refuse it)
        if (v.mrp !== null && v.mrp < u.price) set.mrp = null;
      }
      if (u.active !== undefined) set.active = u.active;
      // For stock-by-weight packs `stock` is derived from the product total, so a stock value sent here
      // is ignored for them (price / active still apply).
      const derived = derivedPackStock(p?.stock_grams, v.label);
      if (u.stock !== undefined && derived === null) {
        set.stock = u.stockLoaded == null ? u.stock : Math.max(0, v.stock + (u.stock - u.stockLoaded));
      }
      await vc.updateOne({ _id: v._id }, { $set: set }, so);
      if (set.stock !== undefined && p) await recordPackChange(t, p, v, v.stock, set.stock);
    }
    // Every pack of a product switched off here would leave an active product nobody can buy (and a
    // "not found" product page): refuse, as the product form does.
    const offProducts = [...new Set(updates.filter((u) => u.active === false).map((u) => vs.get(u.variantId)?.product_id).filter((x): x is string => Boolean(x)))];
    for (const pid of offProducts) {
      const p = await pc.findOne({ _id: pid }, so);
      if (p?.active && (await vc.countDocuments({ product_id: pid, active: true }, so)) === 0) {
        throw conflict(`Keep at least one pack size of ${p.name} on sale — or hide the whole product in Products.`);
      }
    }
    return { updated: updates.length + products.length };
  });
}

/**
 * Adds any missing 100 g / 250 g / 500 g / 1 kg sizes (one product, or all when null).
 * Prices are scaled from the product's own nearest existing size.
 */
export async function adminAddStandardSizes(productId: string | null) {
  return { added: await addStandardPackSizes(productId) };
}
