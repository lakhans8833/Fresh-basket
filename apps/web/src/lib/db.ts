import "server-only";
import { randomUUID } from "node:crypto";
import { MongoClient, MongoServerError, type ClientSession, type Collection, type Db, type Document } from "mongodb";
import { env } from "./env";
import type { Collections } from "./schema";

/**
 * MongoDB access (replaces the earlier Postgres/Supabase pool).
 *
 * Every table of the old schema is one collection with the SAME field names (snake_case), so the
 * mapping code and the data migration stay simple. Rows with a uuid primary key keep it as `_id`
 * (a string); log tables (order_events, stock_movements, …) use an ObjectId `_id`.
 *
 * Multi-document changes (placing an order, cancelling, payments) run in a transaction (`tx`).
 * MongoDB Atlas is always a replica set, so transactions are available there. Where the old code
 * locked a row (`select … for update`) or took an advisory lock, `lockDoc` / `lockKey` write to the
 * document inside the transaction: two transactions writing the same document conflict, and the
 * driver retries the later one — the same serialisation the row lock gave.
 */

declare global {
  var __fbMongo: Promise<MongoClient> | undefined;
}

function connect(): Promise<MongoClient> {
  const client = new MongoClient(env.mongoUrl, {
    // A small pool per server process; Atlas free/shared tiers allow ~500 connections in all.
    maxPoolSize: Number(process.env.DB_POOL_MAX ?? 10),
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 10_000,
    retryWrites: true,
    retryReads: true,
  });
  return client.connect();
}

export function mongoClient(): Promise<MongoClient> {
  if (!globalThis.__fbMongo) {
    globalThis.__fbMongo = connect().catch((e) => {
      // Don't cache a failed connection: the next request tries again.
      globalThis.__fbMongo = undefined;
      throw e;
    });
  }
  return globalThis.__fbMongo;
}

export async function mongoDb(): Promise<Db> {
  return (await mongoClient()).db(env.mongoDbName);
}

/** A typed collection of the app's database (see lib/schema.ts). */
export async function col<K extends keyof Collections>(name: K): Promise<Collection<Collections[K]>> {
  return (await mongoDb()).collection<Collections[K]>(name);
}

/** New uuid for documents that used a uuid primary key in Postgres. */
export const newId = (): string => randomUUID();

/** Errors that mean the connection itself broke (not a problem with the query or the data). */
export function isConnectionError(e: unknown): boolean {
  const err = e as { name?: string; message?: string } | null;
  if (!err) return false;
  return /MongoNetwork|MongoServerSelection|MongoTopologyClosed|MongoNotConnected|PoolClearedError/.test(err.name ?? "")
    || /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|connection .* closed|Server selection timed out/i.test(err.message ?? "");
}

/** A unique index was violated (duplicate key). `index` narrows it to one index name. */
export function isDuplicateKey(e: unknown, index?: string): boolean {
  if (!(e instanceof MongoServerError) || e.code !== 11000) return false;
  return index ? String(e.message).includes(index) : true;
}

/** Reasons recorded in stock_movements. */
export type StockReason =
  | "order_placed" | "order_cancelled" | "hold_expired" | "late_payment" | "order_adjustment" | "admin_edit" | "payment_start_failed";

/** An open transaction. `stock` labels the stock changes made in it (for the stock movement history). */
export interface Tx {
  session: ClientSession;
  stock: { reason: StockReason | null; orderId: string | null; actorId: string | null };
}

/** Thrown inside tx() to make MongoDB retry the transaction (used by lock helpers). */
const TX_OPTIONS = {
  readConcern: { level: "snapshot" as const },
  writeConcern: { w: "majority" as const },
  readPreference: "primary" as const,
};

/**
 * Runs fn in a transaction. MongoDB retries the whole function on a transient error or a write
 * conflict (two transactions touched the same document), so fn must only change the database —
 * send emails / notifications after tx() returns.
 */
export async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  const client = await mongoClient();
  const session = client.startSession();
  try {
    let out!: T;
    await session.withTransaction(async () => {
      const t: Tx = { session, stock: { reason: null, orderId: null, actorId: null } };
      out = await fn(t);
    }, TX_OPTIONS);
    return out;
  } finally {
    await session.endSession();
  }
}

/**
 * Serialise transactions on a name (replaces pg_advisory_xact_lock): both write the same lock
 * document, so the second one hits a write conflict and is retried after the first commits.
 */
export async function lockKey(t: Tx, key: string): Promise<void> {
  const locks = await col("locks");
  await locks.updateOne({ _id: key }, { $inc: { n: 1 }, $set: { at: new Date() } }, { upsert: true, session: t.session });
}

/** Lock one document for the rest of the transaction (replaces `select … for update`). */
export async function lockDoc<K extends keyof Collections>(t: Tx, name: K, id: string): Promise<void> {
  const c = (await mongoDb()).collection(name);
  await c.updateOne({ _id: id } as Document, { $inc: { _lock: 1 } }, { session: t.session });
}

/**
 * Label the stock changes made in this transaction for the stock movement history.
 * Must be called inside tx(). Changes made without a label are still recorded ("unlabelled").
 */
export function labelStockChange(t: Tx, reason: StockReason, ids: { orderId?: string | null; actorId?: string | null } = {}) {
  t.stock = { reason, orderId: ids.orderId ?? null, actorId: ids.actorId ?? null };
}

/** Strip Mongo's `_id` into `id` (uuid documents), so rows look like the old SQL rows. */
export function row<T extends { _id: unknown }>(d: T): Omit<T, "_id" | "_lock"> & { id: T["_id"] } {
  const { _id, _lock, ...rest } = d as T & { _lock?: unknown };
  void _lock;
  return { id: _id, ...rest } as Omit<T, "_id" | "_lock"> & { id: T["_id"] };
}

/** Escape user text for use inside a RegExp (case-insensitive exact matches on email etc.). */
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Case-insensitive exact match (replaces `lower(x) = lower($1)`). */
export const ciEquals = (s: string) => new RegExp(`^${escapeRegex(s)}$`, "i");
