/**
 * Pure rules for people in a brand's footage, shared by the People page and the server (no server imports here).
 */

export const MAX_PERSON_PHOTO_BYTES = 10 * 1024 * 1024;

const IMAGE_TYPES = /^image\/(jpeg|png|webp|gif|heic|heif|avif)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|avif)$/i;

/** Whether a file looks like a photo the server can read: an image type, or an image extension when the browser gave no type. */
export function isPersonPhotoFile(file: { name: string; type?: string | null }): boolean {
  const type = (file.type ?? "").trim();
  if (type) return IMAGE_TYPES.test(type) || (type === "application/octet-stream" && IMAGE_EXT.test(file.name));
  return IMAGE_EXT.test(file.name);
}

export interface PhotoRefusal {
  status: 413 | 415;
  message: string;
}

/** Why a photo is refused before upload, or null when it may go up. */
export function photoRefusal(file: { name: string; type?: string | null; size: number }): PhotoRefusal | null {
  if (!isPersonPhotoFile(file)) return { status: 415, message: `${file.name} isn't a photo. Use a JPEG, PNG, WebP or HEIC.` };
  if (file.size > MAX_PERSON_PHOTO_BYTES) return { status: 413, message: `${file.name} is over 10 MB. Pick a smaller photo.` };
  return null;
}

/** Up to two initials for a card with no photo: "Jordan Millhausen" is "JM", "jordan" is "J", "" is "?". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = Array.from(words[0])[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? "") : "";
  return (first + last).toUpperCase();
}
