/**
 * Rules for uploads into the Assets library, shared by the upload routes and the browser uploader
 * (no server imports here). Files go to the private R2 bucket in parts (the chat clip uploader's multipart
 * flow, lib/media/upload-client.ts), so size limits are about sense, not about the transport.
 */
import { MAX_FILE_BYTES } from "@/lib/media/rules";
import type { AssetKind } from "@/lib/db/enums";

/** A video up to 10 GB (the chat uploader's limit). */
export const MAX_VIDEO_BYTES = MAX_FILE_BYTES;
/** A photo, graphic, logo or audio file up to 500 MB (camera originals, layered exports); the old 8 MB / 50 MB caps came from Blob. */
export const MAX_STILL_BYTES = 500 * 1024 ** 2;
/** The server makes a missing thumbnail or tagging picture itself only for originals up to this size. */
export const MAX_SERVER_PICTURE_BYTES = 40 * 1024 ** 2;

export const THUMB_WIDTH = 512;
export const VIEW_WIDTH = 1280;

interface TypeInfo {
  kinds: readonly AssetKind[];
  mime: string;
}
const TYPES: Record<string, TypeInfo> = {
  mov: { kinds: ["video"], mime: "video/quicktime" },
  mp4: { kinds: ["video"], mime: "video/mp4" },
  m4v: { kinds: ["video"], mime: "video/x-m4v" },
  webm: { kinds: ["video"], mime: "video/webm" },
  jpg: { kinds: ["image", "graphic", "logo"], mime: "image/jpeg" },
  jpeg: { kinds: ["image", "graphic", "logo"], mime: "image/jpeg" },
  png: { kinds: ["image", "graphic", "logo"], mime: "image/png" },
  webp: { kinds: ["image", "graphic", "logo"], mime: "image/webp" },
  heic: { kinds: ["image", "graphic", "logo"], mime: "image/heic" },
  heif: { kinds: ["image", "graphic", "logo"], mime: "image/heif" },
  svg: { kinds: ["graphic", "logo"], mime: "image/svg+xml" },
  mp3: { kinds: ["audio"], mime: "audio/mpeg" },
  m4a: { kinds: ["audio"], mime: "audio/mp4" },
  wav: { kinds: ["audio"], mime: "audio/wav" },
};

export const extensionOf = (filename: string): string => {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
};

/** What the file is by its name (the browser's type is often empty for .heic and .mov). Null when not an allowed type. */
export function fileTypeOf(filename: string): TypeInfo | null {
  return TYPES[extensionOf(filename)] ?? null;
}

export const isHeic = (filename: string): boolean => ["heic", "heif"].includes(extensionOf(filename));

/** The kind a file is filed as: what the person chose when it fits the file, else video, audio or image by its type. */
export function resolveKind(filename: string, chosen?: AssetKind | null): { kind: AssetKind; mime: string } | { error: string } {
  const t = fileTypeOf(filename);
  if (!t) return { error: `${filename} is not a type the library takes (photos: jpg, png, webp, heic; video: mov, mp4, m4v, webm; logos and graphics: also svg; audio: mp3, m4a, wav).` };
  if (chosen && chosen !== t.kinds[0]) {
    if (!t.kinds.includes(chosen)) return { error: `${filename} cannot be filed as ${chosen}.` };
    return { kind: chosen, mime: t.mime };
  }
  return { kind: t.kinds[0], mime: t.mime };
}

/** The size limit for a kind. */
export const maxBytesFor = (kind: AssetKind): number => (kind === "video" ? MAX_VIDEO_BYTES : MAX_STILL_BYTES);

/** True for kinds the AI tags: photos, graphics and video. Logos (brand files) and audio are not. */
export const isTaggedKind = (kind: AssetKind): boolean => kind === "image" || kind === "graphic" || kind === "video";

/** True for kinds that have a thumbnail and a tagging picture made from the file itself (not by the frames worker). */
export const hasStillPictures = (kind: AssetKind): boolean => kind === "image" || kind === "graphic" || kind === "logo";

/** The title a file gets until the AI names it: its name without the extension, spaces for separators. */
export function labelFromFilename(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return (base || "Untitled").slice(0, 120);
}

/** A size scaled down to `maxWidth` wide, never up; both sides at least 1. */
export function fitWidth(width: number, height: number, maxWidth: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) throw new RangeError("size must be positive");
  if (width <= maxWidth) return { width: Math.round(width), height: Math.round(height) };
  return { width: maxWidth, height: Math.max(1, Math.round((height * maxWidth) / width)) };
}

export interface LandedFacts {
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
}

/** Sizes and length the browser read from the file: kept only when they are sane numbers. */
export function cleanFacts(f: LandedFacts): { width: number | null; height: number | null; durationSec: number | null } {
  const dim = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 1 && n <= 100_000 ? Math.round(n) : null);
  const dur = typeof f.durationSec === "number" && Number.isFinite(f.durationSec) && f.durationSec > 0 && f.durationSec <= 86_400 ? Math.round(f.durationSec) : null;
  const w = dim(f.width);
  const h = dim(f.height);
  return w && h ? { width: w, height: h, durationSec: dur } : { width: null, height: null, durationSec: dur };
}

/** True for kinds whose thumbnail and tagging picture the browser makes and puts in R2: stills, and video (a contact sheet of six frames). */
export const makesBrowserPictures = (kind: AssetKind): boolean => hasStillPictures(kind) || kind === "video";

/** The message stored when a photo could not be read for tagging. */
export const UNREADABLE_PICTURE = "This photo could not be read for tagging. Upload a JPEG, or add the tags by hand.";
