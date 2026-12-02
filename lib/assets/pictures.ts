/**
 * Server-side thumbnail and tagging picture for a still image already in R2, used only when the browser did not
 * put them there (it normally does). sharp reads JPEG, PNG, WebP and SVG; it cannot read HEIC (the bundled decoder has
 * no HEVC), so a HEIC is converted to JPEG first (lib/assets/heic.ts) and the pictures are made from that.
 */
import sharp from "sharp";
import { presignGet, presignPut } from "@/lib/storage/r2";
import { convertHeicToJpeg, isHeicFile, MAX_HEIC_BYTES } from "./heic";
import { MAX_SERVER_PICTURE_BYTES, THUMB_WIDTH, VIEW_WIDTH } from "./upload-rules";

export interface MadePictures {
  thumb: Buffer;
  view: Buffer;
  /** Displayed size (the file's rotation applied). */
  width: number;
  height: number;
}

/** The object's bytes, through a short-lived link. */
export async function readOriginal(key: string): Promise<Buffer> {
  const res = await fetch(presignGet(key, 300), { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Could not read the stored file (HTTP ${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

export async function makePictures(original: Buffer): Promise<MadePictures> {
  const meta = await sharp(original).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const width = (swap ? meta.height : meta.width) ?? 0;
  const height = (swap ? meta.width : meta.height) ?? 0;
  const jpeg = (w: number, q: number) => sharp(original).rotate().resize({ width: w, withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: q }).toBuffer();
  const [thumb, view] = await Promise.all([jpeg(THUMB_WIDTH, 78), jpeg(VIEW_WIDTH, 80)]);
  return { thumb, view, width, height };
}

/** Puts a small JPEG at a key; false (never throws) when R2 refuses. */
export async function writePicture(key: string, body: Buffer): Promise<boolean> {
  try {
    const res = await fetch(presignPut(key, 600), { method: "PUT", body: body as unknown as BodyInit, headers: { "content-type": "image/jpeg" }, signal: AbortSignal.timeout(60_000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** The largest original the server will make pictures from: HEIC has its own, higher limit (it is converted, not just resized). */
export const maxPictureBytes = (file: { name?: string | null; mime?: string | null }): number => (isHeicFile(file) ? MAX_HEIC_BYTES : MAX_SERVER_PICTURE_BYTES);

/** Thumbnail and tagging picture of any stored photo: a HEIC goes through JPEG first, everything else straight to sharp. */
export async function makeStillPictures(original: Buffer, file: { name?: string | null; mime?: string | null }): Promise<MadePictures> {
  return makePictures(isHeicFile(file) ? await convertHeicToJpeg(original) : original);
}
