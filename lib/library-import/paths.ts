/**
 * Reading a local folder of event footage safely and sorting its files: which folders are events, which
 * files are photos or videos, and that nothing is ever read outside the folder that was named. Pure.
 */
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface EventFolder {
  /** "YYYY-MM" */
  month: string;
  /** The rest of the folder name, as written: "Bloomingdale's - Activation". */
  name: string;
}

/** `2026-05 Bloomingdale's - Activation` becomes { month: "2026-05", name: "Bloomingdale's - Activation" }. Null if not an event folder. */
export function parseEventFolder(folder: string): EventFolder | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])[\s_]+(.+)$/.exec(folder.normalize("NFC").trim());
  if (!m) return null;
  const name = m[3].replace(/\s+/g, " ").trim();
  return name ? { month: `${m[1]}-${m[2]}`, name } : null;
}

export type FileKind = "image" | "video";
export interface FileType {
  kind: FileKind;
  mime: string;
  ext: string;
  /** Browsers and the AI cannot read this as is; it is converted to JPEG for viewing and tagging. */
  needsConversion: boolean;
}

const TYPES: Record<string, Omit<FileType, "ext">> = {
  jpg: { kind: "image", mime: "image/jpeg", needsConversion: false },
  jpeg: { kind: "image", mime: "image/jpeg", needsConversion: false },
  png: { kind: "image", mime: "image/png", needsConversion: false },
  webp: { kind: "image", mime: "image/webp", needsConversion: false },
  svg: { kind: "image", mime: "image/svg+xml", needsConversion: false },
  heic: { kind: "image", mime: "image/heic", needsConversion: true },
  heif: { kind: "image", mime: "image/heif", needsConversion: true },
  mov: { kind: "video", mime: "video/quicktime", needsConversion: false },
  mp4: { kind: "video", mime: "video/mp4", needsConversion: false },
  m4v: { kind: "video", mime: "video/x-m4v", needsConversion: false },
};

export type Classified = { type: FileType } | { skip: string };

/** What a file is, or why it is left out (hidden files, spreadsheets, audio, documents, archives). */
export function classifyFile(fileName: string): Classified {
  if (fileName.startsWith(".")) return { skip: "hidden file" };
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  const t = TYPES[ext];
  if (!t) return { skip: ext ? `.${ext} is not a photo or video` : "no file extension" };
  return { type: { ...t, ext } };
}

/** True when a folder or file name is a dot-name (.DS_Store, .trash, .staging-...). */
export const isHidden = (name: string): boolean => name.startsWith(".");

/** The absolute path of `rel` inside `root`, or an error when it would leave it (.., absolute paths, NUL). */
export function resolveInside(root: string, rel: string): string {
  if (rel.includes("\0")) throw new Error("A path contains a NUL character.");
  if (isAbsolute(rel)) throw new Error("A path inside the folder must be relative.");
  const base = resolve(root);
  const abs = resolve(base, rel);
  const back = relative(base, abs);
  if (back === "" || back.startsWith("..") || isAbsolute(back)) throw new Error("A path points outside the import folder.");
  return abs;
}

/** The `/`-separated path of `abs` relative to `root` (how a file is recorded), or an error when it is outside. */
export function relativeInside(root: string, abs: string): string {
  const base = resolve(root);
  const back = relative(base, resolve(abs));
  if (back === "" || back.startsWith("..") || isAbsolute(back)) throw new Error("A path points outside the import folder.");
  return back.split(sep).join("/").normalize("NFC");
}

/** The same asset id every time for one brand and one imported path: re-running overwrites, never duplicates. */
export function deterministicAssetId(brandId: string, sourcePath: string): string {
  const h = createHash("sha256").update(`library-import\0${brandId.toLowerCase()}\0${sourcePath.normalize("NFC")}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50; // version 5 layout
  h[8] = (h[8] & 0x3f) | 0x80; // variant
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}
