/**
 * Local helpers for scripts/people-backfill.ts: fetch a small picture to a file, read single frames from a video
 * through its short-lived link with ffmpeg (seeking, never downloading the whole file), run the Python matcher, and a
 * small concurrency pool. Nothing here touches the database.
 */
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/** The long side of a frame handed to the matcher. */
export const FRAME_LONG_SIDE = 1280;
const FFMPEG_TIMEOUT_MS = 60_000;
const MAX_PICTURE_BYTES = 40 * 1024 * 1024;

/** Runs `fn` over `items` with at most `limit` at once; results in input order. `fn` should not throw (it is caught). */
export async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Saves the picture at `url` to `file`. False (never throws) when it is missing, too big or not a picture. */
export async function fetchPicture(url: string, file: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return false;
    const type = res.headers.get("content-type") ?? "";
    if (type && !/^image\/|^application\/octet-stream|^binary\//i.test(type)) return false;
    const size = Number(res.headers.get("content-length") ?? 0);
    if (size > MAX_PICTURE_BYTES) return false;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length === 0 || body.length > MAX_PICTURE_BYTES) return false;
    await writeFile(file, body);
    return true;
  } catch {
    return false;
  }
}

/** The clip's length in seconds through ffprobe, or null. */
export async function probeDuration(url: string): Promise<number | null> {
  try {
    const { stdout } = await execFileP("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", url], { timeout: FFMPEG_TIMEOUT_MS });
    const n = Number.parseFloat(stdout.trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * One frame at `t` seconds as a JPEG about FRAME_LONG_SIDE on its long side. `-ss` before `-i` seeks with range
 * requests, so only the data around that moment is read. ffmpeg applies the clip's rotation. False when it fails.
 */
export async function grabFrame(url: string, t: number, file: string): Promise<boolean> {
  const side = FRAME_LONG_SIDE;
  const scale = `scale='if(gte(iw,ih),min(${side},iw),-2)':'if(gte(iw,ih),-2,min(${side},ih))'`;
  try {
    await execFileP(
      "ffmpeg",
      ["-nostdin", "-hide_banner", "-loglevel", "error", "-ss", t.toFixed(3), "-i", url, "-frames:v", "1", "-vf", scale, "-q:v", "3", "-y", file],
      { timeout: FFMPEG_TIMEOUT_MS },
    );
    return true;
  } catch {
    return false;
  }
}

/** True when ffmpeg and ffprobe both run. */
export async function haveFfmpeg(): Promise<boolean> {
  try {
    await Promise.all([execFileP("ffmpeg", ["-version"], { timeout: 10_000 }), execFileP("ffprobe", ["-version"], { timeout: 10_000 })]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs the matcher on a job file and answers its raw JSON text. Throws with the matcher's own message when it refuses
 * (bad job, model files that fail the hash check, OpenCV missing).
 */
export async function runMatcher(python: string, script: string, modelsDir: string, jobFile: string, outFile: string): Promise<void> {
  try {
    await execFileP(python, [script, "run", "--models-dir", modelsDir, "--job", jobFile, "--out", outFile], { timeout: 60 * 60_000, maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    const e = err as { code?: number; stderr?: string; message: string };
    const last = (e.stderr ?? "").trim().split("\n").slice(-3).join(" ");
    throw new Error(`The matcher stopped${e.code !== undefined ? ` (exit ${e.code})` : ""}: ${last || e.message}`);
  }
}
