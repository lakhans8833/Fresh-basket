#!/usr/bin/env node
/**
 * R01 / B02–B05 — bring the live store data in MongoDB in line with the owner's business rules (spec §2).
 *
 * The wrong copy on the live site (PIN 120000, "Primary delivery area", "Sector 4", ₹499, "Open 24×7",
 * Night 8–11 PM, order by 6 PM) is NOT in the source code: it is rendered from three collections that are
 * edited in Admin → Settings / Delivery. This script fixes them safely:
 *
 *   node scripts/fix-business-data.mjs                         # DRY RUN (default): read-only report + plan
 *   node scripts/fix-business-data.mjs --backup=./backup-dir   # write an EJSON backup of the 3 collections
 *   node scripts/fix-business-data.mjs --apply --backup=./backup-dir [--areas=areas.json]
 *                                                              # backup first (required), then apply
 *   node scripts/fix-business-data.mjs --restore=./backup-dir/business-data-<time>
 *                                                              # ROLLBACK: put the 3 collections back exactly.
 *                                                              # Restore soon after: areas/slots added in Admin after
 *                                                              # the backup are removed by a restore.
 *
 * What --apply changes (nothing is deleted):
 *   store_settings.support_hours  → "7 AM – 10 PM IST"            (B05)
 *   store_settings.default_min_order → 9900 (₹99)                 (spec §2)
 *   delivery_slots: Morning 07:00–10:00, Afternoon 12:00–15:00, Evening 17:00–20:00, Night 20:00–22:30,
 *                   each closing 60 minutes before it starts (order by 6 AM / 11 AM / 4 PM / 7 PM). (B04)
 *                   Matched by label; a missing slot is created (capacity copied from an existing slot).
 *   delivery_areas: PIN 120000 → active:false (not a real Faridabad PIN; B02/B03).
 *   delivery_areas from --areas (OWNER-VERIFIED file only): upsert by PIN with area_name, city, fee,
 *                   free_above, min_order (paise). Without it, placeholder rows are only REPORTED.
 *
 * Needs MONGODB_URI (and optionally MONGODB_DB). Never prints the connection string or customer data.
 * The site caches settings for up to 5 minutes: changes show after that (or after a redeploy).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BSON, MongoClient } from "mongodb";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, "").split("=");
    return [k, v.length ? v.join("=") : true];
  }),
);

export const SUPPORT_HOURS = "7 AM – 10 PM IST";
export const MIN_ORDER = 9900;
export const SLOTS = [
  { label: "Morning", start_time: "07:00", end_time: "10:00", cutoff_minutes: 60, sort_order: 1 },
  { label: "Afternoon", start_time: "12:00", end_time: "15:00", cutoff_minutes: 60, sort_order: 2 },
  { label: "Evening", start_time: "17:00", end_time: "20:00", cutoff_minutes: 60, sort_order: 3 },
  { label: "Night", start_time: "20:00", end_time: "22:30", cutoff_minutes: 60, sort_order: 4 },
];
export const FAKE_PINS = ["120000"];
const PLACEHOLDER = /primary delivery area|sector 4\b/i;
const COLLECTIONS = ["store_settings", "delivery_areas", "delivery_slots"];

/** Validates the owner's areas file: [{ pincode, area_name, city, fee, free_above, min_order }] in paise. */
export function readAreasFile(file) {
  const list = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(list) || !list.length) throw new Error("--areas file must be a non-empty JSON array");
  for (const a of list) {
    if (!/^[1-9]\d{5}$/.test(String(a.pincode)) || FAKE_PINS.includes(String(a.pincode))) throw new Error(`invalid PIN ${a.pincode}`);
    if (!a.area_name?.trim() || PLACEHOLDER.test(a.area_name)) throw new Error(`area_name missing or placeholder for PIN ${a.pincode}`);
    for (const k of ["fee", "min_order"]) if (!Number.isInteger(a[k]) || a[k] < 0) throw new Error(`${k} must be whole paise for PIN ${a.pincode}`);
    if (a.free_above !== null && (!Number.isInteger(a.free_above) || a.free_above < 0)) throw new Error(`free_above must be paise or null for PIN ${a.pincode}`);
  }
  return list;
}

function report(label, rows) {
  console.log(`\n${label}`);
  if (!rows.length) console.log("  (none)");
  for (const r of rows) console.log(`  - ${r}`);
}

async function main() {
  const url = process.env.MONGODB_URI || process.env.MONGO_URL;
  if (!url) {
    console.error("MONGODB_URI is not set. Nothing was read or changed.");
    process.exit(2);
  }
  const dbName = process.env.MONGODB_DB || (/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(url)?.[1] ?? "freshbasket");
  const client = new MongoClient(url, { serverSelectionTimeoutMS: 15_000 });
  await client.connect();
  const db = client.db(dbName);
  try {
    if (args.restore) return await restore(db, String(args.restore));

    const settings = await db.collection("store_settings").findOne({ _id: "store" });
    const areas = await db.collection("delivery_areas").find({}).sort({ pincode: 1 }).toArray();
    const slots = await db.collection("delivery_slots").find({}).sort({ sort_order: 1 }).toArray();
    const ownerAreas = args.areas ? readAreasFile(String(args.areas)) : null;

    console.log(`Database "${dbName}" — ${args.apply ? "APPLY" : "DRY RUN (read-only)"}`);
    report("Store settings", [
      `support_hours: ${JSON.stringify(settings?.support_hours ?? null)} → ${JSON.stringify(SUPPORT_HOURS)}`,
      `default_min_order: ${settings?.default_min_order ?? null} → ${MIN_ORDER}`,
      `whatsapp: ${settings?.whatsapp ? "set" : "NOT SET (WhatsApp ordering off!)"}`,
      `upi_id: ${settings?.upi_id ? "set → WhatsApp form offers 'UPI before delivery'; clear it in Admin if only pay-on-delivery is wanted" : "not set"}`,
      `cod_enabled: ${settings?.cod_enabled}`,
    ]);
    report("Delivery areas (current)", areas.map((a) => `${a.pincode} ${a.area_name} / ${a.city} fee ${a.fee} free_above ${a.free_above} min ${a.min_order} ${a.active ? "active" : "inactive"}${FAKE_PINS.includes(a.pincode) ? "  ← FAKE PIN: will be deactivated" : ""}${PLACEHOLDER.test(a.area_name ?? "") ? "  ← PLACEHOLDER NAME: needs owner's real area (--areas)" : ""}${a.active && a.free_above !== null && a.free_above !== 19900 ? "  ← free_above ≠ ₹199" : ""}`));
    report("Delivery slots (current → target)", SLOTS.map((t) => {
      const cur = slots.find((s) => s.label?.toLowerCase() === t.label.toLowerCase());
      return cur
        ? `${t.label}: ${cur.start_time}–${cur.end_time} cutoff ${cur.cutoff_minutes}m ${cur.active ? "" : "(inactive) "}→ ${t.start_time}–${t.end_time} cutoff ${t.cutoff_minutes}m`
        : `${t.label}: MISSING → create ${t.start_time}–${t.end_time} cutoff ${t.cutoff_minutes}m`;
    }));
    const extra = slots.filter((s) => s.active && !SLOTS.some((t) => t.label.toLowerCase() === s.label?.toLowerCase()));
    if (extra.length) report("Other active slots (left unchanged — review in Admin → Delivery)", extra.map((s) => `${s.label} ${s.start_time}–${s.end_time}`));
    if (ownerAreas) report("Owner areas file (will be upserted by PIN)", ownerAreas.map((a) => `${a.pincode} ${a.area_name} / ${a.city} fee ${a.fee} free_above ${a.free_above} min ${a.min_order}`));

    if (args.backup) backup({ store_settings: settings ? [settings] : [], delivery_areas: areas, delivery_slots: slots }, String(args.backup));
    if (!args.apply) {
      console.log("\nDry run only — nothing changed. Re-run with --apply --backup=<dir> to apply.");
      return;
    }
    if (!args.backup) throw new Error("--apply requires --backup=<dir> (a backup is written before any change)");

    const now = new Date();
    await db.collection("store_settings").updateOne({ _id: "store" }, { $set: { support_hours: SUPPORT_HOURS, default_min_order: MIN_ORDER, updated_at: now } });
    const capacity = slots.find((s) => Number.isInteger(s.capacity))?.capacity ?? 40;
    for (const t of SLOTS) {
      const cur = slots.find((s) => s.label?.toLowerCase() === t.label.toLowerCase());
      if (cur) await db.collection("delivery_slots").updateOne({ _id: cur._id }, { $set: { ...t, active: true } });
      else await db.collection("delivery_slots").insertOne({ _id: randomUUID(), ...t, capacity, active: true });
    }
    const off = await db.collection("delivery_areas").updateMany({ pincode: { $in: FAKE_PINS } }, { $set: { active: false } });
    let upserts = 0;
    for (const a of ownerAreas ?? []) {
      const r = await db.collection("delivery_areas").updateOne(
        { pincode: String(a.pincode) },
        { $set: { area_name: a.area_name.trim(), city: (a.city ?? "Faridabad").trim(), fee: a.fee, free_above: a.free_above, min_order: a.min_order, active: true }, $setOnInsert: { _id: randomUUID() } },
        { upsert: true },
      );
      upserts += r.modifiedCount + r.upsertedCount;
    }
    console.log(`\nApplied: settings updated; ${SLOTS.length} slots set; ${off.modifiedCount} fake-PIN area(s) deactivated; ${upserts} owner area(s) written.`);
    console.log("Rollback: node scripts/fix-business-data.mjs --restore=" + args.backup);
  } finally {
    await client.close().catch(() => undefined);
  }
}

function backup(data, dir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = path.resolve(dir, `business-data-${stamp}`);
  mkdirSync(out, { recursive: true });
  for (const [name, docs] of Object.entries(data)) writeFileSync(path.join(out, `${name}.json`), BSON.EJSON.stringify(docs, undefined, 1, { relaxed: false }));
  console.log(`\nBackup written: ${out}`);
  args.backup = out;
}

async function restore(db, dir) {
  for (const name of COLLECTIONS) {
    const file = path.join(dir, `${name}.json`);
    if (!existsSync(file)) throw new Error(`missing ${file}`);
  }
  for (const name of COLLECTIONS) {
    const docs = BSON.EJSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8"), { relaxed: false });
    const ids = docs.map((d) => d._id);
    for (const d of docs) await db.collection(name).replaceOne({ _id: d._id }, d, { upsert: true });
    // Rows this script created (e.g. a new Night slot or owner area) are removed; nothing else is touched.
    const created = name === "store_settings" ? { deletedCount: 0 } : await db.collection(name).deleteMany({ _id: { $nin: ids } });
    console.log(`${name}: restored ${docs.length}, removed ${created.deletedCount} created after the backup`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error("[fix-business-data] failed:", e.message);
    process.exit(1);
  });
}
