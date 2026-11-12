# Moving Rams Fresh Basket from Supabase to MongoDB

The web app (`apps/web`) now keeps **everything in MongoDB**: products, orders, stock, coupons,
settings, customer and staff accounts, and uploaded photos. Supabase is no longer needed to run the
site — only once more, as the source of the data copy below.

## What changed

| Before (Supabase) | Now (MongoDB) |
|---|---|
| Postgres tables | One collection per table, same field names (`lib/schema.ts`) |
| SQL functions & triggers (`take_stock`, `cancel_order`, `mark_order_paid`, …) | TypeScript in `lib/stock.ts`, run in MongoDB transactions |
| Row locks / advisory locks | `lockDoc` / `lockKey` in `lib/db.ts` (write conflicts serialise transactions) |
| Supabase Auth | `lib/accounts.ts`: bcrypt passwords, 6-digit email codes, reset links, signed session cookie (`fb_session`) |
| Supabase Storage | GridFS in the same database, served from `/api/files/…` |
| `supabase/migrations` run on build | `scripts/mongo-setup.mjs` (indexes, first-run seed, `ADMIN_EMAILS`) |

Existing passwords keep working (Supabase stored bcrypt hashes; they are copied as they are).
Google sign-in is switched off (email code or password instead). Everyone signs in once again after
the switch (sessions aren't copied).

The mobile app (`apps/mobile`) still talks to Supabase Auth directly and needs its own update before
it is used with this backend.

## Server setup (step by step)

1. **Atlas → Network Access**: add your server's public IP address.
2. **Atlas → Database Access**: use a database user with read/write on the database.
3. On the server, in the project folder (where `package.json` is), create `apps/web/.env.production`:

   ```env
   MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/freshbasket?retryWrites=true&w=majority
   NEXT_PUBLIC_APP_URL=https://ramsfreshbasket.com
   APP_SECRET=<openssl rand -hex 32>
   CRON_SECRET=<openssl rand -hex 32>
   ADMIN_EMAILS=owner@example.com
   SMTP_HOST=...
   SMTP_PORT=465
   SMTP_USER=...
   SMTP_PASS=...
   MAIL_FROM=Rams Fresh Basket <orders@example.com>
   ```

4. **Copy the live data from Supabase** (once, and again right before switching over):

   ```bash
   cd apps/web
   SUPABASE_DB_URL="postgresql://postgres.xxxx:DB_PASSWORD@aws-0-xx.pooler.supabase.com:5432/postgres" \
   MONGODB_URI="mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/freshbasket" \
   node scripts/import-from-supabase.mjs --copy-images
   ```

   It empties the shop collections in MongoDB, copies every table and login, moves photos from
   Supabase Storage into MongoDB, and prints a count check (`✓` per table).

   **Without Supabase credentials**, copy the public catalogue (categories, products, packs, prices,
   stock, photos, settings, delivery areas and slots) from the running website instead:

   ```bash
   SOURCE_URL=https://fresh-basket-veg.vercel.app AREA_PINCODES=121001,121003,121004,121005,121006 \
   MONGODB_URI="mongodb+srv://..." node scripts/import-catalogue-from-site.mjs
   ```

   Both scripts can be run again safely (upserts by original id; nothing is deleted or duplicated).

5. **Build and restart**:

   ```bash
   npm ci
   npm run build          # runs scripts/mongo-setup.mjs first (indexes, ADMIN_EMAILS)
   pm2 restart all --update-env
   ```

6. Check: `https://ramsfreshbasket.com/api/health` → `{"ok":true}`; sign in at `/admin/login`.

## Tests

`npm test -w apps/web` runs against a local MongoDB replica set
(`TEST_MONGODB_URI`, default `mongodb://127.0.0.1:27017/freshbasket_test?directConnection=true`).
`test/mongo-shop.integration.test.ts` covers orders, concurrent checkouts (no overselling), weight
stock, coupons, holds, late payments, webhooks, admin edits, accounts, codes and account deletion.
The old Postgres-specific integration tests were removed with the Postgres code.
