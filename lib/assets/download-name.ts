const MIME_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "image/webp": "webp",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
};

/** Turns text into a safe file name part: odd characters become spaces, spaces collapse. */
const clean = (text: string): string => text.replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim();

/** The last path segment (either slash style). */
const lastSegment = (path: string): string => path.split(/[\\/]/).pop() ?? "";

/** The 1-5 letter or digit extension of a path's file name, lower-cased, or null. */
const extOf = (path: string | null | undefined): string | null => {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(lastSegment(path ?? ""));
  return m ? m[1].toLowerCase() : null;
};

export interface AssetNameInput {
  label: string | null;
  sourcePath: string | null;
  storageKey: string;
  mimeType: string | null;
  kind: string;
  id: string;
}

/**
 * The name a downloaded asset is saved under: the original file name when we know it (bulk imports keep the path),
 * else the label, else `asset <id>`; plus the right extension. Plain ASCII, safe in a Content-Disposition header.
 */
export function assetDownloadName({ label, sourcePath, storageKey, mimeType, kind, id }: AssetNameInput): string {
  const ext =
    extOf(storageKey) ??
    extOf(sourcePath) ??
    (mimeType ? MIME_EXT[mimeType.toLowerCase()] : undefined) ??
    (kind === "video" ? "mp4" : kind === "audio" ? "mp3" : "jpg");
  const fallback = `asset ${id.slice(0, 8)}`;
  const file = sourcePath ? lastSegment(sourcePath) : "";
  const fileBase = extOf(file) ? file.replace(/\.[A-Za-z0-9]{1,5}$/, "") : file;
  const pick = (text: string): string => clean(text).slice(0, 80).replace(/[. ]+$/, "");
  const base = pick(fileBase) || pick(label ?? "") || fallback;
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
}
