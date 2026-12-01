/**
 * HEIC/HEIF photos to JPEG on the server. sharp's prebuilt libvips has no HEVC decoder (it reads the container but
 * fails at "Support for this compression format has not been built in"), and Chromium cannot decode HEIC either, so
 * the pure-JS `heic-convert` (libheif as WASM) is the route that works on Vercel and locally. The stored original
 * stays HEIC: only the derived thumbnail and tagging picture come from the JPEG this makes.
 */
import convert from "heic-convert";

/** Above this the conversion is skipped: the decode holds the whole photo as pixels in memory. */
export const MAX_HEIC_BYTES = 60 * 1024 ** 2;

export const HEIC_TOO_LARGE = "This HEIC photo is over 60 MB, too large to convert for tagging. Export it as a JPEG, or add the tags by hand.";

const HEIC_EXTENSIONS = new Set(["heic", "heif"]);
const HEIC_MIMES = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);

/** True for a HEIC/HEIF photo by mime type or by file extension (any case). */
export function isHeicFile(file: { name?: string | null; mime?: string | null }): boolean {
  const mime = (file.mime ?? "").split(";")[0].trim().toLowerCase();
  if (HEIC_MIMES.has(mime)) return true;
  const name = (file.name ?? "").split(/[?#]/)[0];
  const dot = name.lastIndexOf(".");
  return dot !== -1 && HEIC_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export type HeicConverter = (input: { buffer: Buffer; format: "JPEG"; quality: number }) => Promise<ArrayBuffer | Uint8Array>;

/** The HEIC as a JPEG (rotation already applied by the decoder). Throws a plain-language Error when too large or unreadable. */
export async function convertHeicToJpeg(heic: Buffer, converter: HeicConverter = convert): Promise<Buffer> {
  if (heic.length > MAX_HEIC_BYTES) throw new Error(HEIC_TOO_LARGE);
  try {
    const out = await converter({ buffer: heic, format: "JPEG", quality: 0.9 });
    return out instanceof Uint8Array ? Buffer.from(out.buffer, out.byteOffset, out.byteLength) : Buffer.from(out);
  } catch {
    throw new Error("This HEIC photo could not be converted for tagging. Export it as a JPEG, or add the tags by hand.");
  }
}
