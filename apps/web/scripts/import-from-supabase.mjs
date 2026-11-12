#!/usr/bin/env node
/**
 * One-time copy of the shop's data from Supabase (Postgres) into MongoDB.
 *
 *   SUPABASE_DB_URL="postgresql://postgres.xxxx:PASSWORD@aws-0-....pooler.supabase.com:5432/postgres" \
 *   MONGODB_URI="mongodb+srv://USER:PASSWORD@cluster0.xxxx.mongodb.net/freshbasket" \
 *   node apps/web/scripts/import-from-supabase.mjs [--copy-images]
 *
 * - Every table becomes a collection with the same field names; uuid ids are kept, so links to orders,
 *   products and accounts keep working.
 * - Logins (Supabase auth.users) are copied with their password hashes (bcrypt): customers and staff
 *   sign in with the same email and password as before. Sessions are not copied (everyone signs in again).
 * - Safe to run more than once (e.g. again right before switching the live site over): every record is
 *   upserted by its original id, so nothing is duplicated and nothing in MongoDB is deleted.
 * - --copy-images also copies photos stored in Supabase Storage into MongoDB and updates their URLs.
 *
 * Reads only from Supabase; never changes anything there.
 */
import pg from "pg";
import { MongoClient, ObjectId, GridFSBucket } from "mongodb";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { ensureIndexes } from "./mongo-indexes.mjs";

const args = new Set(process.argv.slice(2));
const PG_URL = process.env.SUPABASE_DB_URL || process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL || process.env.DATABASE_URL;
const MONGO_URL = process.env.MONGODB_URI || process.env.MONGO_URL;
if (!PG_URL || !/^postgres/.test(PG_URL)) die("Set SUPABASE_DB_URL to the Supabase connection string (Supabase → Project Settings → Database).");
if (!MONGO_URL) die("Set MONGODB_URI to the MongoDB connection string.");

function die(msg) {
  console.error(`[import] ${msg}`);
  process.exit(1);
}

// Postgres types → plain JSON-friendly values: date → "YYYY-MM-DD", time → "HH:MM", bigint → number.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1083, (v) => v.slice(0, 5));
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

const [base, q = ""] = PG_URL.split("?");
const kept = q.split("&").filter((kv) => kv && !/^(sslmode|supa|pgbouncer)=/.test(kv));
const local = /localhost|127\.0\.0\.1/.test(PG_URL);
const pgc = new pg.Client({ connectionString: kept.length ? `${base}?${kept.join("&")}` : base, ssl: local ? undefined : { rejectUnauthorized: false } });

const dbName = process.env.MONGODB_DB || (/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(MONGO_URL)?.[1] ?? "freshbasket");
const mongo = new MongoClient(MONGO_URL);

async function rows(sql) {
  try {
    return (await pgc.query(sql)).rows;
  } catch (e) {
    if (e.code === "42P01" || e.code === "42703") return null; // table/column not in this database
    throw e;
  }
}

/** Upsert documents by _id (a re-run updates instead of duplicating). */
async function upsertAll(db, name, docs) {
  for (let i = 0; i < docs.length; i += 500) {
    const ops = docs.slice(i, i + 500).map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } }));
    if (ops.length) await db.collection(name).bulkWrite(ops, { ordered: false });
  }
}
/** Same Postgres serial id → same ObjectId on every run. */
const stableId = (table, id) => new ObjectId(createHash("sha256").update(`${table}:${id}`).digest("hex").slice(0, 24));

const uuidTables = [
  "profiles", "categories", "products", "product_images", "product_variants", "addresses", "delivery_areas", "delivery_slots",
  "coupons", "order_items", "coupon_redemptions", "payments", "support_messages", "promo_banners", "product_reviews",
  "order_adjustments", "admin_request_log",
];
const serialTables = ["order_events", "payment_events", "order_notifications", "admin_audit_log", "stock_movements"];

async function main() {
  await pgc.connect();
  await mongo.connect();
  const db = mongo.db(dbName);
  console.log(`[import] Supabase → MongoDB database "${dbName}"`);
  await ensureIndexes(db);

  // Logins (with their bcrypt password hashes).
  const users = await rows(`select id, lower(email) as email, encrypted_password, email_confirmed_at, banned_until, created_at, updated_at, last_sign_in_at
                              from auth.users where email is not null ${"and deleted_at is null"}`) ??
                await rows("select id, lower(email) as email, null as encrypted_password, now() as email_confirmed_at, null as banned_until, now() as created_at, now() as updated_at, null as last_sign_in_at from auth.users where email is not null");
  if (users?.length) {
    const seen = new Set();
    const docs = [];
    for (const u of users) {
      if (seen.has(u.email)) continue;
      seen.add(u.email);
      docs.push({
        _id: u.id, email: u.email, password_hash: u.encrypted_password || null, email_confirmed_at: u.email_confirmed_at,
        session_version: 1, banned_until: u.banned_until, created_at: u.created_at ?? new Date(), updated_at: u.updated_at ?? new Date(),
        last_sign_in_at: u.last_sign_in_at,
      });
    }
    // A login already in MongoDB keeps its session version (signed-in devices stay signed in).
    const have = new Map((await db.collection("users").find({ _id: { $in: docs.map((d) => d._id) } }, { projection: { session_version: 1 } }).toArray()).map((u) => [u._id, u.session_version]));
    await upsertAll(db, "users", docs.map((d) => ({ ...d, session_version: have.get(d._id) ?? 1 })));
  }
  console.log(`[import] users: ${users?.length ?? 0}`);

  for (const t of uuidTables) {
    const list = await rows(`select * from public.${t}`);
    if (!list) {
      console.log(`[import] ${t}: (not in this database)`);
      continue;
    }
    await upsertAll(db, t, list.map(({ id, ...r }) => ({ _id: id, ...r })));
    console.log(`[import] ${t}: ${list.length}`);
  }

  // Orders: owner_key backs the unique (owner, idempotency key) rule.
  const orders = (await rows("select * from public.orders")) ?? [];
  await upsertAll(db, "orders", orders.map(({ id, ...r }) => ({ _id: id, ...r, owner_key: r.user_id ?? "guest" })));
  console.log(`[import] orders: ${orders.length}`);

  // The order-number counter continues where Supabase's sequence was.
  const seq = await rows("select last_value from public.order_number_seq");
  const maxFromOrders = Math.max(0, ...orders.map((o) => Number(/-(\d+)$/.exec(o.order_number)?.[1] ?? 0)));
  await db.collection("counters").updateOne({ _id: "order_number" }, { $max: { seq: Math.max(Number(seq?.[0]?.last_value ?? 0), maxFromOrders) } }, { upsert: true });

  for (const t of serialTables) {
    const list = await rows(`select * from public.${t} order by 1`);
    if (!list) continue;
    await upsertAll(db, t, list.map(({ id, ...r }) => ({ _id: stableId(t, id), ...r })));
    console.log(`[import] ${t}: ${list.length}`);
  }

  const settings = (await rows("select * from public.store_settings limit 1"))?.[0];
  if (settings) {
    const { id, ...rest } = settings;
    void id;
    await db.collection("store_settings").replaceOne({ _id: "store" }, rest, { upsert: true });
  }
  const news = (await rows("select * from public.newsletter_subscribers")) ?? [];
  if (news.length) {
    const seen = new Set();
    const list = news.filter((n) => !seen.has(n.email.toLowerCase()) && seen.add(n.email.toLowerCase()));
    for (const { id, ...r } of list) {
      await db.collection("newsletter_subscribers").updateOne({ email_lower: r.email.toLowerCase() }, { $set: { ...r, email_lower: r.email.toLowerCase() }, $setOnInsert: { _id: id } }, { upsert: true });
    }
  }
  const deleted = (await rows("select * from public.deleted_account_identities")) ?? [];
  await upsertAll(db, "deleted_account_identities", deleted.map(({ identity, ...r }) => ({ _id: identity, ...r })));

  if (args.has("--copy-images")) await copyImages(db);

  // Sanity: counts must match.
  let ok = true;
  for (const t of ["products", "product_variants", "orders", "order_items", "profiles", "categories"]) {
    const a = (await rows(`select count(*)::int as n from public.${t}`))?.[0]?.n ?? 0;
    const b = await db.collection(t).countDocuments();
    if (a !== b) ok = false;
    console.log(`[import] check ${t}: Supabase ${a} → MongoDB ${b} ${a === b ? "✓" : "✗"}`);
  }
  console.log(ok ? "[import] done ✓" : "[import] finished with differences — see above");
}

/** Copy photos from Supabase Storage into MongoDB (GridFS) and point the records at the new URLs. */
async function copyImages(db) {
  const bucket = new GridFSBucket(db, { bucketName: process.env.UPLOADS_BUCKET || "uploads" });
  const moved = new Map();
  const move = async (url) => {
    if (!url || !/\/storage\/v1\/object\/public\//.test(url)) return url;
    if (moved.has(url)) return moved.get(url);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get("content-type") || "image/jpeg";
      const buf = Buffer.from(await res.arrayBuffer());
      const ext = (url.split("?")[0].match(/\.(jpe?g|png|webp|gif|svg)$/i)?.[1] ?? "jpg").toLowerCase();
      // Same source URL → same file name, so a re-run reuses the copy instead of storing it again.
      const name = `imported/${createHash("sha256").update(url).digest("hex").slice(0, 32)}.${ext}`;
      if (!(await bucket.find({ filename: name }).limit(1).toArray()).length) {
        await new Promise((resolve, reject) => Readable.from(buf).pipe(bucket.openUploadStream(name, { metadata: { contentType: type } })).on("finish", resolve).on("error", reject));
      }
      const local = `/api/files/${name}`;
      moved.set(url, local);
      return local;
    } catch (e) {
      console.warn(`[import] image kept at its old address (${e.message}): ${url}`);
      moved.set(url, url);
      return url;
    }
  };
  for (const [coll, fields] of [["product_images", ["url"]], ["categories", ["image_url"]], ["promo_banners", ["image_url"]], ["store_settings", ["logo_url", "upi_qr_url"]]]) {
    for (const d of await db.collection(coll).find({}).toArray()) {
      const set = {};
      for (const f of fields) {
        const v = await move(d[f]);
        if (v !== d[f]) set[f] = v;
      }
      if (Object.keys(set).length) await db.collection(coll).updateOne({ _id: d._id }, { $set: set });
    }
  }
  for (const d of await db.collection("order_items").find({ image_url: { $regex: "/storage/v1/object/public/" } }).toArray()) {
    await db.collection("order_items").updateOne({ _id: d._id }, { $set: { image_url: await move(d.image_url) } });
  }
  console.log(`[import] images copied: ${[...moved.values()].filter((v) => v.startsWith("/api/files/")).length}`);
}

main()
  .catch((e) => {
    console.error("[import] failed:", e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pgc.end().catch(() => undefined);
    await mongo.close().catch(() => undefined);
  });
