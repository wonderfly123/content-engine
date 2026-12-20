import { createReadStream, promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { resolveInCuts, resolveInJob } from "@/lib/reels/store";
import { webCopyLink } from "@/lib/assets/web-copy";
import { assetIdsOf, hasCloudClips, playbackAudioKey } from "@/lib/reels/cloud-clips";
import { MEDIA_LINK_SECONDS, getUploadedRow, isPictureFile, uploadedMediaUrl, type ReelCutRow } from "@/lib/reels/stores/cloud";
import { capabilityOf, readsLocalReels } from "@/lib/reels/stores/local-files";
import { COVER_PHOTO_FILE, MEDIA_FILES, PLAYBACK_AUDIO, type MediaFile, type PlaybackAudio } from "@/lib/reels/stores/types";
import { downloadName } from "@/lib/reels/download-name";
import { coverPhotoViewUrl } from "@/lib/reels/cover-photo";
import { StorageNotConfiguredError, presignGet } from "@/lib/storage/r2";

/** A video cut's cover photo (`file=cover-photo`): a redirect to a short link to its library thumbnail. 404 when it has none. */
async function coverPhoto(row: ReelCutRow): Promise<Response> {
  let url: string | null;
  try {
    url = await coverPhotoViewUrl({ workspaceId: row.workspaceId, brandId: row.brandId }, row.cut, MEDIA_LINK_SECONDS);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
    throw err;
  }
  if (!url) return new Response("not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "audio/webm", ".m4a": "audio/mp4", ".wav": "audio/wav", ".jpg": "image/jpeg" };

/** A redirect to a link to R2 that works for a few minutes, made for this request. The storage key never comes from or goes to the browser. */
async function cloudMedia(access: Parameters<typeof uploadedMediaUrl>[0], ref: string, file: string, clean = false, downloadAs?: string): Promise<Response> {
  let url: string | null;
  try {
    url = await uploadedMediaUrl(access, ref, file, { clean, downloadAs });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
    throw err;
  }
  if (!url) return new Response("not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}

/**
 * One shot's footage for the clip editor of a cut with cloud clips: a redirect to a short link to the web copy of a
 * library video the cut uses (`file` = its asset id). 404 for any other asset, or while the copy is not ready.
 */
async function cloudFootage(row: ReelCutRow, assetId: string): Promise<Response> {
  const id = assetId.toLowerCase();
  if (!assetIdsOf(row.cut).includes(id)) return new Response("not found", { status: 404 });
  let url: string | null;
  try {
    url = await webCopyLink(id, { workspaceId: row.workspaceId, brandId: row.brandId }, MEDIA_LINK_SECONDS);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
    throw err;
  }
  if (!url) return new Response("not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}

/**
 * The sound of the live preview of a cut with cloud clips (`file` = audio or voice): a redirect to a short link to the
 * file a render would play, chosen from the row's own keys (lib/reels/cloud-clips.ts playbackAudioKey). 404 when the cut
 * has none (no cloud clips, or no voice-over).
 */
function cloudSound(row: ReelCutRow, which: PlaybackAudio): Response {
  const key = playbackAudioKey(row.cut, which, new Date());
  if (!key) return new Response("not found", { status: 404 });
  let url: string;
  try {
    url = presignGet(key, MEDIA_LINK_SECONDS);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
    throw err;
  }
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}

/**
 * A cut's video (`ref`, and `file` = preview or final). When the cut's local files are on this server the local
 * file is streamed (with Range support so the player can seek); otherwise a redirect to a short R2 link.
 * `footage=1&file=<path>` serves a clip's source file from the job folder, for the clip editor; that needs the
 * cut's local files. For a cut with cloud clips, `footage=1&file=<asset id>` redirects to that library video's web copy
 * instead (cloudFootage). `file=audio` and `file=voice` give a cloud-clips cut's sound for its live preview (cloudSound).
 * A picture piece's `file=slide-NN.jpg` is the slide with its text burned in when it has a copy, else as uploaded;
 * `clean=1` always gives it as uploaded.
 * `download=1` (a cut's own video or a picture file, never footage) answers with an attachment named from the row's title and
 * version (lib/reels/download-name.ts), so the browser saves it; the name never comes from the request. Any other file is 400.
 */
export const GET = guard(async (req: NextRequest): Promise<Response> => {
  const ref = req.nextUrl.searchParams.get("ref");
  const access = await requireOwned(schema.reelCuts, ref);
  const file = req.nextUrl.searchParams.get("file") ?? "";
  const footage = req.nextUrl.searchParams.get("footage") === "1";
  const download = req.nextUrl.searchParams.get("download") === "1";
  if (!footage && file === COVER_PHOTO_FILE) {
    if (download) return new Response("bad request", { status: 400 });
    const row = await getUploadedRow(access, ref as string);
    return row ? coverPhoto(row) : new Response("not found", { status: 404 });
  }
  const picture = !footage && isPictureFile(file);
  const sound = !footage && (PLAYBACK_AUDIO as readonly string[]).includes(file);
  if (!footage && !picture && !sound && !(MEDIA_FILES as readonly string[]).includes(file)) return new Response("bad request", { status: 400 });
  if (download && (footage || sound || !(picture || (MEDIA_FILES as readonly string[]).includes(file)))) return new Response("bad request", { status: 400 });
  const row = await getUploadedRow(access, ref as string);
  if (!row) return new Response("not found", { status: 404 });
  const downloadAs = download ? downloadName({ title: row.cut.title, version: row.version, file }) : undefined;
  // A picture of a picture piece is only ever served from the key stored on the row (a picture name on a video row is 404).
  // `clean=1`: a slide as uploaded, without the text burned into its copy (Review and edit draws the text over it).
  if (picture) return cloudMedia(access, row.id, file, req.nextUrl.searchParams.get("clean") === "1", downloadAs);
  if (sound) return cloudSound(row, file as PlaybackAudio);
  if (footage && hasCloudClips(row.cut)) return cloudFootage(row, file);
  // A cut's video with a current copy in R2 plays from there, even where its local files are on this server:
  // streaming from the footage drive through the app is much slower, and the review page loads many at once.
  if (!footage && row.cut[file as MediaFile] && !row.cut.cloudStale?.[file as MediaFile]) return cloudMedia(access, row.id, file as MediaFile, false, downloadAs);
  const cap = await capabilityOf(row, await readsLocalReels());
  if (!cap.local) return footage ? new Response("not found", { status: 404 }) : cloudMedia(access, row.id, file as MediaFile, false, downloadAs);

  const relative = footage ? file : row.cut.local?.[file as MediaFile];
  let full: string;
  try {
    if (!relative) throw new Error("no local file");
    full = footage ? resolveInJob(row.job, relative) : resolveInCuts(row.job, relative);
  } catch {
    return footage ? new Response("bad path", { status: 400 }) : cloudMedia(access, row.id, file as MediaFile, false, downloadAs);
  }
  const ext = full.slice(full.lastIndexOf(".")).toLowerCase();
  // Phone footage is .MOV; browsers are happier playing it when it is labelled as mp4.
  const type = footage ? (ext === ".mov" || ext === ".mp4" || ext === ".m4v" ? "video/mp4" : undefined) : TYPES[ext];
  const stat = await fs.stat(full).catch(() => null);
  if (!type || !stat?.isFile()) return footage ? new Response("not found", { status: 404 }) : cloudMedia(access, row.id, file as MediaFile, false, downloadAs);
  return streamFile(full, stat.size, type, req.headers.get("range"), downloadAs);
});

function streamFile(full: string, size: number, type: string, rangeHeader: string | null, downloadAs?: string): Response {
  const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader ?? "");
  let start = 0;
  let end = size - 1;
  if (range) {
    if (range[1]) start = Number(range[1]);
    if (range[2]) end = Math.min(Number(range[2]), end);
    if (!range[1] && range[2]) { start = Math.max(size - Number(range[2]), 0); end = size - 1; }
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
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
      ...(downloadAs ? { "Content-Disposition": `attachment; filename="${downloadAs}"` } : {}),
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}
