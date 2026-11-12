#!/usr/bin/env node
/**
 * Prepares the MongoDB database. Runs before `next build` (and as `npm run db:setup`):
 * - creates the collections and indexes (scripts/mongo-indexes.mjs) — safe to run any number of times;
 * - on an EMPTY database, loads the store settings and the sample catalogue (scripts/seed-data.json),
 *   unless SEED_SAMPLE_DATA=false. To bring over a live shop from Supabase use import-from-supabase.mjs;
 * - promotes ADMIN_EMAILS accounts to admin (only logins whose email is confirmed).
 *
 * Skipped when MONGODB_URI isn't set, or with SKIP_DB_SETUP=true.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BSON, MongoClient } from "mongodb";
import { ensureIndexes } from "./mongo-indexes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.MONGODB_URI || process.env.MONGO_URL || (/^mongodb/.test(process.env.DATABASE_URL ?? "") ? process.env.DATABASE_URL : undefined);

if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production" && process.env.MIGRATE_PREVIEW !== "true") {
  console.log(`[db-setup] skipped on Vercel ${process.env.VERCEL_ENV} build`);
  process.exit(0);
}
if (process.env.SKIP_DB_SETUP === "true" || !url) {
  console.log(`[db-setup] skipped (${url ? "SKIP_DB_SETUP=true" : "MONGODB_URI is not set"})`);
  process.exit(0);
}

const dbName = process.env.MONGODB_DB || (/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(url)?.[1] ?? "freshbasket");
const client = new MongoClient(url, { serverSelectionTimeoutMS: 15_000 });

try {
  await client.connect();
  const db = client.db(dbName);
  await ensureIndexes(db);
  console.log(`[db-setup] indexes ready (database "${dbName}")`);

  if ((await db.collection("store_settings").countDocuments()) === 0 && (await db.collection("products").countDocuments()) === 0) {
    const seed = BSON.EJSON.parse(readFileSync(path.join(here, "seed-data.json"), "utf8"));
    const sample = process.env.SEED_SAMPLE_DATA !== "false";
    for (const [name, docs] of Object.entries(seed)) {
      if (!sample && name !== "store_settings" && name !== "delivery_slots") continue;
      if (docs.length) await db.collection(name).insertMany(docs);
    }
    console.log(`[db-setup] empty database: loaded ${sample ? "store settings and the sample catalogue" : "store settings"}`);
  }

  const wanted = (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (wanted.length) {
    const now = new Date();
    const confirmed = await db.collection("users").find({ email: { $in: wanted }, email_confirmed_at: { $ne: null }, $or: [{ banned_until: null }, { banned_until: { $lt: now } }] }).toArray();
    const r = await db.collection("profiles").updateMany({ _id: { $in: confirmed.map((u) => u._id) }, role: { $ne: "admin" } }, { $set: { role: "admin", updated_at: now } });
    const waiting = wanted.filter((e) => !confirmed.some((u) => u.email === e));
    console.log(`[db-setup] ADMIN_EMAILS: ${r.modifiedCount} promoted${waiting.length ? `; waiting for sign-up/confirmation: ${waiting.join(", ")}` : ""}`);
  }
} catch (e) {
  console.error("[db-setup] failed:", e.message);
  console.error("[db-setup] Check MONGODB_URI and Atlas → Network Access (this server's IP address must be allowed).");
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}
