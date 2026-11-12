import { MongoClient } from "mongodb";
import { ensureIndexes } from "../scripts/mongo-indexes.mjs";

/** Start every run with an empty test database (collections + indexes created). */
export default async function setup() {
  const url = process.env.TEST_MONGODB_URI ?? "mongodb://127.0.0.1:27017/freshbasket_test?directConnection=true";
  const client = await MongoClient.connect(url);
  const db = client.db();
  await db.dropDatabase();
  await ensureIndexes(db);
  await client.close();
}
