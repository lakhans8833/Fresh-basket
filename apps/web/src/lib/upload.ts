import "server-only";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { GridFSBucket, type GridFSFile } from "mongodb";
import { env } from "./env";
import { mongoDb } from "./db";
import { badRequest, HttpError } from "./http";

const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MAX_BYTES = 5 * 1024 * 1024;

function sniff(buf: Buffer): string | null {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}

export async function uploadsBucket(): Promise<GridFSBucket> {
  return new GridFSBucket(await mongoDb(), { bucketName: env.storage.bucket });
}

/** Save bytes in MongoDB (GridFS) under `name`; returns the public URL path (/api/files/<name>). */
export async function saveFile(name: string, buf: Buffer, contentType: string): Promise<string> {
  const bucket = await uploadsBucket();
  await new Promise<void>((resolve, reject) => {
    Readable.from(buf)
      .pipe(bucket.openUploadStream(name, { metadata: { contentType } }))
      .on("finish", () => resolve())
      .on("error", reject);
  });
  return `/api/files/${name}`;
}

/** Store an admin-uploaded product photo in MongoDB (GridFS). Served by /api/files/<name>. */
export async function storeImage(file: File): Promise<string> {
  if (file.size === 0) throw badRequest("The file is empty.");
  if (file.size > MAX_BYTES) throw badRequest("Images must be 5 MB or smaller.");
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniff(buf);
  if (!type) throw badRequest("Upload a JPEG, PNG or WebP image.");
  if (env.storage.mode !== "gridfs") throw new HttpError(503, "Image storage is not configured (set MONGODB_URI).");
  const name = `products/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${TYPES[type]}`;
  return saveFile(name, buf, type);
}

/** The newest stored file with this name, or null. */
export async function findFile(name: string): Promise<GridFSFile | null> {
  const bucket = await uploadsBucket();
  const [f] = await bucket.find({ filename: name }).sort({ uploadDate: -1 }).limit(1).toArray();
  return f ?? null;
}
