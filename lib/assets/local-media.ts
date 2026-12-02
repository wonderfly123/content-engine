/**
 * Local media work for one file (moved to lib/ so the app's "tag again" and the importer share one implementation): sizes and length, a thumbnail, and the picture the AI looks at (one photo,
 * or a 3x2 contact sheet of six frames for a video). Uses ffmpeg/ffprobe for video and sharp for photos;
 * a HEIC photo is converted to JPEG first (macOS `sips`, else lib/assets/heic.ts). The originals are never changed.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import type { FileType } from "@/lib/library-import/paths";
import { convertHeicToJpeg } from "./heic";
import { frameTimes, planSheet, sheetShape, SHEET_FRAME_WIDTH, type SheetShape } from "./sheet";
import { THUMB_WIDTH, VIEW_WIDTH } from "./upload-rules";

const run = promisify(execFile);
const FRAME_WIDTH = SHEET_FRAME_WIDTH;
const FFMPEG_TIMEOUT_MS = 120_000;

export interface Prepared {
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /** Small JPEG for the library grid. */
  thumb: Buffer;
  /** The JPEG the AI looks at: the photo at 1280 px, or the contact sheet. */
  view: Buffer;
}

/** Width/height after the file's own rotation is applied (a phone video is stored sideways with a rotate flag). */
export function displayed(width: number, height: number, rotation: number): { width: number; height: number } {
  return Math.abs(rotation) % 180 === 90 ? { width: height, height: width } : { width, height };
}

interface ProbeJson {
  streams?: Array<{ width?: number; height?: number; side_data_list?: Array<{ rotation?: number }>; tags?: { rotate?: string } }>;
  format?: { duration?: string };
}

async function probeVideo(file: string): Promise<{ width: number; height: number; durationSec: number }> {
  const { stdout } = await run(
    "ffprobe",
    ["-v", "error", "-protocol_whitelist", "file,https,tcp,tls,crypto", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate:format=duration", "-of", "json", file],
    { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
  );
  const j = JSON.parse(stdout) as ProbeJson;
  const s = j.streams?.[0];
  const duration = Number(j.format?.duration);
  if (!s?.width || !s.height) throw new Error("no video stream");
  const rotation = Number(s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate ?? 0) || 0;
  const d = displayed(s.width, s.height, rotation);
  return { ...d, durationSec: Number.isFinite(duration) && duration > 0 ? duration : 0 };
}

async function extractFrame(src: string, t: number, out: string, width = FRAME_WIDTH): Promise<boolean> {
  try {
    // -ss before -i seeks fast; ffmpeg applies the file's rotation by itself.
    await run("ffmpeg", ["-v", "error", "-protocol_whitelist", "file,https,tcp,tls,crypto", "-y", "-ss", t.toFixed(2), "-i", src, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "3", out], { timeout: FFMPEG_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

/** Tiles frames left to right, top to bottom, into one JPEG (layout: lib/assets/sheet.ts). */
async function tile(frames: Buffer[], shape: SheetShape): Promise<Buffer> {
  const metas = await Promise.all(frames.map((f) => sharp(f).metadata()));
  const plan = planSheet(metas.map((m) => ({ width: m.width ?? 0, height: m.height ?? 0 })), shape.cellWidth, shape.columns);
  const composite = frames.map((input, i) => ({ input, left: plan.placements[i].left, top: plan.placements[i].top }));
  return sharp({ create: { width: plan.width, height: plan.height, channels: 3, background: "#000000" } }).composite(composite).jpeg({ quality: 80 }).toBuffer();
}

/** A video's pictures from a local path or an https link (ffmpeg reads the link with range requests: nothing is downloaded whole). */
export async function prepareVideo(file: string, tmp: string): Promise<Prepared> {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(file) && !file.startsWith("https://")) throw new Error("Only https links and local paths can be read.");
  await mkdir(tmp, { recursive: true });
  const probe = await probeVideo(file);
  const shape = sheetShape(probe.durationSec);
  const times = frameTimes(probe.durationSec, shape.frames);
  const frames: Buffer[] = [];
  for (let i = 0; i < times.length; i++) {
    const out = join(tmp, `f${i}.jpg`);
    if (await extractFrame(file, times[i], out, shape.cellWidth)) frames.push(await readFile(out));
  }
  if (frames.length === 0) {
    // Last resort for a clip whose length could not be read: its first frame.
    const out = join(tmp, "f0.jpg");
    if (await extractFrame(file, 0, out, shape.cellWidth)) frames.push(await readFile(out));
  }
  const base = { width: probe.width, height: probe.height, durationSec: probe.durationSec > 0 ? probe.durationSec : null };
  if (frames.length === 0) throw new Error("no frames could be read from the video");
  const middle = frames[Math.floor(frames.length / 2)];
  const thumb = await sharp(middle).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
  return { ...base, thumb, view: await tile(frames, shape) };
}

async function preparePhoto(file: string, type: FileType, tmp: string): Promise<Prepared> {
  let source = file;
  if (type.needsConversion) {
    // sharp's bundled decoder cannot read HEIC. macOS `sips` is quicker where it exists; the pure-JS converter
    // the app uses (lib/assets/heic.ts) is the same everywhere and the fallback when sips is missing or fails.
    const converted = join(tmp, "converted.jpg");
    const viaSips = process.platform === "darwin" && !process.env.VERCEL ? await run("sips", ["-s", "format", "jpeg", file, "--out", converted], { timeout: FFMPEG_TIMEOUT_MS }).then(() => true, () => false) : false;
    if (viaSips) source = converted;
    else {
      await writeFile(converted, await convertHeicToJpeg(await readFile(file)));
      source = converted;
    }
  }
  const meta = await sharp(source).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const w = (swap ? meta.height : meta.width) ?? null;
  const h = (swap ? meta.width : meta.height) ?? null;
  const thumb = await sharp(source).rotate().resize({ width: THUMB_WIDTH, withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 78 }).toBuffer();
  const view = await sharp(source).rotate().resize({ width: VIEW_WIDTH, withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 80 }).toBuffer();
  return { width: w, height: h, durationSec: null, thumb, view };
}

/** Everything local for one file. `tmp` is a folder this file may use and the caller removes. */
export async function prepareMedia(file: string, type: FileType, tmp: string): Promise<Prepared> {
  await mkdir(tmp, { recursive: true });
  return type.kind === "video" ? prepareVideo(file, tmp) : preparePhoto(file, type, tmp);
}

let ffmpegProbe: Promise<boolean> | null = null;

/** True when a local ffmpeg and ffprobe run and the app is not on Vercel (no binaries there). Checked once. */
export function ffmpegAvailable(env: Record<string, string | undefined> = process.env): Promise<boolean> {
  // TAGGING_FFMPEG=0 switches the local ffmpeg route off (the tests do).
  if (env.VERCEL || env.TAGGING_FFMPEG === "0") return Promise.resolve(false);
  ffmpegProbe ??= Promise.all([run("ffmpeg", ["-version"], { timeout: 10_000 }), run("ffprobe", ["-version"], { timeout: 10_000 })]).then(() => true, () => false);
  return ffmpegProbe;
}
