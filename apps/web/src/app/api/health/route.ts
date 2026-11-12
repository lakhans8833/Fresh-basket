import { NextResponse } from "next/server";
import { col, mongoDb } from "@/lib/db";
import { env } from "@/lib/env";
import { getSession } from "@/lib/auth";

/**
 * Setup check: tells you what is configured and whether the database is reachable and set up.
 * Never returns secret values — only whether they are set. Anyone gets just "ok"; the details
 * (database messages, what's configured) are shown to admins only.
 */
export async function GET() {
  let database: { ok: boolean; message: string; source: string };
  const source = process.env.MONGODB_URI ? "MONGODB_URI" : process.env.MONGO_URL ? "MONGO_URL" : env.mongoConfigured ? "DATABASE_URL" : "not set (using localhost default)";
  const timing = { functionRegion: process.env.VERCEL_REGION ?? "local", databaseHost: "", queryMs: 0 };
  try {
    timing.databaseHost = env.mongoUrl.replace(/^mongodb(\+srv)?:\/\/([^@]*@)?/, "").split(/[/?]/)[0] ?? "";
  } catch {
    /* ignore */
  }
  try {
    const t = Date.now();
    await (await mongoDb()).command({ ping: 1 });
    timing.queryMs = Date.now() - t;
    const [products, settings] = await Promise.all([(await col("products")).countDocuments({}), (await col("store_settings")).countDocuments({})]);
    database = {
      ok: true,
      source,
      message: settings === 0
        ? "Connected, but the database is empty — run `npm run db:setup -w apps/web` (or the Supabase import), or save settings in Admin."
        : `Connected. ${products} products.`,
    };
  } catch (e) {
    const err = e as { name?: string; message?: string; code?: number };
    const msg =
      /Authentication failed|bad auth/i.test(err.message ?? "") ? "Database user or password is wrong — check MONGODB_URI."
      : /ECONNREFUSED|127\.0\.0\.1|localhost/.test(err.message ?? "") && !env.mongoConfigured ? "Cannot reach the database — MONGODB_URI is not set for this environment."
      : /Server selection timed out|ENOTFOUND|querySrv/i.test(err.message ?? "") ? "Cannot reach MongoDB — check MONGODB_URI and Atlas → Network Access (allow this server's IP address)."
      : `Database error (${err.name ?? "unknown"}): ${(err.message ?? "").slice(0, 160)}`;
    database = { ok: false, source, message: msg };
  }

  const session = await getSession().catch(() => null);
  if (session?.profile.role !== "admin") {
    return NextResponse.json({ ok: database.ok }, { status: database.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(
    {
      database,
      regions: timing,
      auth: env.auth.mode,
      storage: env.storage.mode,
      emailCodes: Boolean(env.smtp.host && env.smtp.user && env.smtp.pass),
      onlinePayments: env.payments.online ?? "off (Cash on delivery only)",
      appSecretSet: Boolean(process.env.APP_SECRET),
      appSecretDerived: !process.env.APP_SECRET && Boolean(env.appSecret),
      appUrl: env.appUrl,
      cronSecretSet: Boolean(env.cronSecret),
    },
    { status: database.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
