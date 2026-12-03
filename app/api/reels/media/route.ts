import { createReadStream, promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { guard, requireLocalReels, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { resolveInCuts, resolveInJob } from "@/lib/reels/store";
import { uploadedMediaUrl } from "@/lib/reels/stores/cloud";
import { MEDIA_FILES, type MediaFile } from "@/lib/reels/stores/types";
import { StorageNotConfiguredError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "audio/webm", ".m4a": "audio/mp4", ".wav": "audio/wav", ".jpg": "image/jpeg" };

/**
 * An uploaded cut's video (`ref`, and `file` = preview or final): a redirect to a link to R2 that works for a
 * few minutes, made for this request. The storage key itself never comes from or goes to the browser.
 */
async function uploadedMedia(ref: string, file: string): Promise<Response> {
  const access = await requireOwned(schema.reelCuts, ref);
  if (!(MEDIA_FILES as readonly string[]).includes(file)) return new Response("bad request", { status: 400 });
  let url: string | null;
  try {
    url = await uploadedMediaUrl(access, ref, file as MediaFile);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
    throw err;
  }
  if (!url) return new Response("not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}

/** Streams a local review file (with Range support so the player can seek). */
export const GET = guard(async (req: NextRequest): Promise<Response> => {
  const ref = req.nextUrl.searchParams.get("ref");
  if (ref !== null) return uploadedMedia(ref, req.nextUrl.searchParams.get("file") ?? "");
  await requireLocalReels();
  const job = req.nextUrl.searchParams.get("job") ?? "";
  const file = req.nextUrl.searchParams.get("file") ?? "";
  // footage=1 serves a clip's source file from the job folder (video only), for the clip editor.
  const footage = req.nextUrl.searchParams.get("footage") === "1";
  let full: string;
  try {
    full = footage ? resolveInJob(job, file) : resolveInCuts(job, file);
  } catch {
    return new Response("bad path", { status: 400 });
  }
  const ext = full.slice(full.lastIndexOf(".")).toLowerCase();
  // Phone footage is .MOV; browsers are happier playing it when it is labelled as mp4.
  const type = footage ? (ext === ".mov" || ext === ".mp4" || ext === ".m4v" ? "video/mp4" : undefined) : TYPES[ext];
  const stat = await fs.stat(full).catch(() => null);
  if (!type || !stat?.isFile()) return new Response("not found", { status: 404 });

  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  let start = 0;
  let end = stat.size - 1;
  if (range) {
    if (range[1]) start = Number(range[1]);
    if (range[2]) end = Math.min(Number(range[2]), end);
    if (!range[1] && range[2]) { start = Math.max(stat.size - Number(range[2]), 0); end = stat.size - 1; }
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
  }
  // Players abort range requests constantly while seeking; stop reading the file when they do
  // instead of pushing into a stream the browser has already closed.
  const disk = createReadStream(full, { start, end });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      disk.on("data", (chunk) => {
        try {
          controller.enqueue(chunk as Uint8Array);
        } catch {
          disk.destroy();
        }
      });
      disk.on("end", () => {
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      });
      disk.on("error", (err) => {
        try {
          controller.error(err);
        } catch {
          // already closed by the client
        }
      });
    },
    cancel() {
      disk.destroy();
    },
  });
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${stat.size}` } : {}),
    },
  });
});
