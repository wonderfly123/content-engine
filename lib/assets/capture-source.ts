/**
 * What a file was shot on, from the camera maker the file itself records: Apple is an iPhone, a known camera maker is
 * a pro camera, anything else says nothing (the caller then falls back to the folder rule or "unknown"). Pure.
 *
 * Reading the maker out of a file lives in lib/assets/camera-make.ts (ffprobe for videos, the EXIF block for photos).
 */
import type { CaptureSource } from "./vocab";

/** First word of the maker, lower case. A maker written "Canon Inc." or "NIKON CORPORATION" counts as "canon" / "nikon". */
const PRO_MAKERS = new Set([
  "sony", "canon", "nikon", "fujifilm", "fuji", "panasonic", "blackmagic", "red", "dji", "gopro", "olympus", "om", "leica",
  "hasselblad", "arri", "sigma", "pentax", "ricoh", "insta360", "jvc", "kinefinity", "phase",
]);

const firstWord = (make: string): string => make.trim().toLowerCase().split(/[^a-z0-9]+/).find(Boolean) ?? "";

/** The source a camera maker implies, or null when the maker is unknown or empty. */
export function sourceForMake(make: string | null | undefined): Exclude<CaptureSource, "unknown"> | null {
  if (!make) return null;
  const word = firstWord(make);
  if (word === "apple") return "iphone";
  return PRO_MAKERS.has(word) ? "pro_camera" : null;
}

/** The maker in container tags (ffprobe's format and stream tags): Apple writes "com.apple.quicktime.make", others "make". */
export function makeFromTags(...tagSets: Array<Record<string, unknown> | undefined>): string | null {
  for (const tags of tagSets) {
    if (!tags) continue;
    for (const [key, value] of Object.entries(tags)) {
      const k = key.toLowerCase();
      if ((k === "com.apple.quicktime.make" || k === "make" || k.endsWith(".make")) && typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

const MAKE_TAG = 0x010f;

/** The Make (EXIF tag 0x010F) of the TIFF block that starts at `at`, or null. */
function makeAt(buf: Buffer, at: number): string | null {
  if (at < 0 || at + 8 > buf.length) return null;
  const little = buf.toString("latin1", at, at + 2) === "II";
  if (!little && buf.toString("latin1", at, at + 2) !== "MM") return null;
  const u16 = (o: number) => (little ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o: number) => (little ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  if (u16(at + 2) !== 42) return null;
  const ifd = at + u32(at + 4);
  if (ifd + 2 > buf.length) return null;
  const count = Math.min(u16(ifd), 200);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > buf.length) return null;
    if (u16(e) !== MAKE_TAG || u16(e + 2) !== 2) continue;
    const len = u32(e + 4);
    const start = len <= 4 ? e + 8 : at + u32(e + 8);
    if (start < 0 || start + Math.min(len, 1) > buf.length) return null;
    const text = buf.toString("latin1", start, Math.min(start + len, buf.length)).split("\0")[0].trim();
    return text || null;
  }
  return null;
}

/**
 * The camera maker in the start of a photo file: JPEG (an "Exif" block) or HEIC (the Exif item, a bare TIFF header).
 * `head` is the first megabyte or so; the maker sits near the start of both.
 */
export function makeFromImageHead(head: Buffer): string | null {
  const marker = head.indexOf("Exif\0\0", 0, "latin1");
  if (marker >= 0) {
    const hit = makeAt(head, marker + 6);
    if (hit) return hit;
  }
  // HEIC: find the TIFF header itself (byte order mark, 42), a few candidates at most.
  let from = 0;
  for (let tries = 0; tries < 8; tries++) {
    const le = head.indexOf(Buffer.from([0x49, 0x49, 0x2a, 0x00]), from);
    const be = head.indexOf(Buffer.from([0x4d, 0x4d, 0x00, 0x2a]), from);
    const next = [le, be].filter((i) => i >= 0).sort((a, b) => a - b)[0];
    if (next === undefined) return null;
    const hit = makeAt(head, next);
    if (hit) return hit;
    from = next + 1;
  }
  return null;
}
