import { Readable } from "node:stream";
import { findFile, uploadsBucket } from "@/lib/upload";

/**
 * Uploaded photos (stored in MongoDB GridFS). Public, like the old storage bucket: file names are
 * random. Cached for a year by browsers and CDNs (a new upload always gets a new name).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ name: string[] }> }) {
  const name = (await ctx.params).name.join("/");
  if (!/^[\w\-./]+$/.test(name) || name.includes("..")) return new Response("Not found", { status: 404 });
  const file = await findFile(name).catch(() => null);
  if (!file) return new Response("Not found", { status: 404 });
  const stream = (await uploadsBucket()).openDownloadStream(file._id);
  const type = (file.metadata as { contentType?: string } | undefined)?.contentType ?? "application/octet-stream";
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "content-type": type,
      "content-length": String(file.length),
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
