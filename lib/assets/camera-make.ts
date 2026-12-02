/**
 * Reads the camera maker out of a file (see lib/assets/capture-source.ts for what it means). Videos: ffprobe's container
 * tags (works on a local path or an https link; ffprobe reads only what it needs). Photos: the start of the file, where
 * the EXIF block is (a local path, or a ranged read of a link). Never throws: null when nothing could be read.
 */
import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { promisify } from "node:util";
import { makeFromImageHead, makeFromTags } from "./capture-source";

const run = promisify(execFile);
const HEAD_BYTES = 1024 * 1024;
const PROBE_TIMEOUT_MS = 30_000;

/**
 * The maker in a video's container tags. `file` is a local path or an https link.
 * ffprobe is loaded here, not at the top of the file: its installer throws on import when the
 * platform's binary is not in the bundle (some Vercel functions), and many routes reach this file
 * through long import chains without ever probing a video (the connector, approving a cut).
 */
export async function makeFromVideo(file: string, ffprobePath?: string): Promise<string | null> {
  try {
    const bin = ffprobePath ?? (await import("@ffprobe-installer/ffprobe")).default.path;
    const { stdout } = await run(bin, ["-v", "error", "-protocol_whitelist", "file,https,tcp,tls,crypto", "-show_entries", "format_tags:stream_tags", "-of", "json", file], { timeout: PROBE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
    const j = JSON.parse(stdout) as { format?: { tags?: Record<string, unknown> }; streams?: Array<{ tags?: Record<string, unknown> }> };
    return makeFromTags(j.format?.tags, ...(j.streams ?? []).map((s) => s.tags));
  } catch {
    return null;
  }
}

/** The maker in a local photo's EXIF block. */
export async function makeFromPhotoFile(path: string): Promise<string | null> {
  try {
    const handle = await open(path, "r");
    try {
      const buf = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0);
      return makeFromImageHead(buf.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** The maker in a stored photo, by a ranged read of its (presigned) link: the first megabyte only. */
export async function makeFromPhotoUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { range: `bytes=0-${HEAD_BYTES - 1}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    return makeFromImageHead(Buffer.from(await res.arrayBuffer()).subarray(0, HEAD_BYTES));
  } catch {
    return null;
  }
}

/** The maker of a local file by its kind (video: ffprobe; anything else: the EXIF block). */
export const makeFromLocalFile = (path: string, kind: "image" | "video" | string): Promise<string | null> => (kind === "video" ? makeFromVideo(path) : makeFromPhotoFile(path));
