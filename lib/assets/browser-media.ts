/**
 * Browser-only: reads what the browser can tell about a file before it is filed, and makes the thumbnail and the
 * tagging picture of a photo. The browser decodes what the server cannot (a HEIC photo in Safari), applies the
 * file's rotation, and keeps a 40 MB camera original off the server's memory. Every function resolves to null when
 * the browser cannot read the file; the server then makes what it can, or records why not.
 */
import { frameTimes, planSheet, scaledHeight, sheetShape } from "./sheet";
import { fitWidth, THUMB_WIDTH, VIEW_WIDTH, type LandedFacts } from "./upload-rules";

export interface PhotoPictures extends LandedFacts {
  width: number;
  height: number;
  thumb: Blob;
  view: Blob | null;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", quality));
}

async function drawn(bitmap: ImageBitmap, maxWidth: number): Promise<HTMLCanvasElement> {
  const { width, height } = fitWidth(bitmap.width, bitmap.height, maxWidth);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No canvas.");
  ctx.fillStyle = "#ffffff"; // a transparent PNG becomes a JPEG on white, not black
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

/** The photo's displayed size, a 512 px thumbnail and (when asked) a 1280 px tagging picture. Null when the browser cannot decode it. */
export async function readPhoto(file: File, withView: boolean): Promise<PhotoPictures | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const thumb = await toJpeg(await drawn(bitmap, THUMB_WIDTH), 0.78);
      if (!thumb) return null;
      const view = withView ? await toJpeg(await drawn(bitmap, VIEW_WIDTH), 0.8) : null;
      return { width: bitmap.width, height: bitmap.height, thumb, view };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/** What the browser could read from a video: its facts, a thumbnail and the contact sheet (six frames, twelve for a video over 20 seconds) (either picture may be null). */
export interface VideoPictures extends LandedFacts {
  thumb: Blob | null;
  view: Blob | null;
}

const SEEK_TIMEOUT_MS = 6000;
const VIDEO_BUDGET_MS = 45_000;

function waitFor(el: HTMLVideoElement, ok: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      clearTimeout(timer);
      el.removeEventListener(ok, onOk);
      el.removeEventListener("error", onErr);
      resolve(v);
    };
    const onOk = () => done(true);
    const onErr = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    el.addEventListener(ok, onOk, { once: true });
    el.addEventListener("error", onErr, { once: true });
  });
}

/**
 * A video's displayed size and length, and its pictures: six frames (twelve over 20 seconds) at evenly spaced times (the first and last 5% of
 * the clip skipped), tiled into the same contact sheet the importer makes (lib/assets/sheet.ts), and a thumbnail from
 * a middle frame. Nothing here throws or blocks: a codec the browser cannot play gives null facts and no pictures,
 * a clip that plays but will not seek gives the facts alone.
 */
export async function readVideoPictures(file: File, metadataTimeoutMs = 10_000): Promise<VideoPictures | null> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  try {
    video.src = url;
    if (!(await waitFor(video, "loadedmetadata", metadataTimeoutMs))) return null;
    const facts: LandedFacts = { width: video.videoWidth, height: video.videoHeight, durationSec: Number.isFinite(video.duration) ? video.duration : null };
    if (!(video.videoWidth > 0) || !(video.videoHeight > 0)) return { ...facts, thumb: null, view: null };

    const started = Date.now();
    const shape = sheetShape(video.duration);
    const frames: HTMLCanvasElement[] = [];
    for (const t of frameTimes(video.duration, shape.frames, 0.05)) {
      if (Date.now() - started > VIDEO_BUDGET_MS) break;
      video.currentTime = t;
      if (!(await waitFor(video, "seeked", SEEK_TIMEOUT_MS))) continue;
      const { width, height } = { width: shape.cellWidth, height: scaledHeight(video.videoWidth, video.videoHeight, shape.cellWidth) };
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.drawImage(video, 0, 0, width, height);
      frames.push(canvas);
    }
    if (frames.length === 0) return { ...facts, thumb: null, view: null };

    const plan = planSheet(frames.map((f) => ({ width: f.width, height: f.height })), shape.cellWidth, shape.columns);
    const sheet = document.createElement("canvas");
    sheet.width = plan.width;
    sheet.height = plan.height;
    const sctx = sheet.getContext("2d");
    if (!sctx) return { ...facts, thumb: null, view: null };
    sctx.fillStyle = "#000000";
    sctx.fillRect(0, 0, plan.width, plan.height);
    frames.forEach((f, i) => sctx.drawImage(f, plan.placements[i].left, plan.placements[i].top, plan.placements[i].width, plan.placements[i].height));

    const middle = frames[Math.floor(frames.length / 2)];
    const tw = Math.min(THUMB_WIDTH, middle.width);
    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = tw;
    thumbCanvas.height = Math.max(1, Math.round((middle.height * tw) / middle.width));
    thumbCanvas.getContext("2d")?.drawImage(middle, 0, 0, thumbCanvas.width, thumbCanvas.height);
    return { ...facts, thumb: await toJpeg(thumbCanvas, 0.78), view: await toJpeg(sheet, 0.8) };
  } catch {
    return null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** PUT a small picture to its presigned URL. Resolves false (never throws) on failure: the server has a fallback. */
export async function putPicture(url: string, blob: Blob): Promise<boolean> {
  try {
    const res = await fetch(url, { method: "PUT", body: blob, headers: { "content-type": "image/jpeg" } });
    return res.ok;
  } catch {
    return false;
  }
}
