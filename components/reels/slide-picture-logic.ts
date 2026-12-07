/**
 * Pure decisions for adding, replacing and removing a carousel's pictures in the browser (the server's rules are in
 * lib/reels/slide-pictures.ts): which files may be sent, and where the crop's focus moves when the picture is dragged in
 * the framing step. A test can call these with plain values.
 */

/** Largest picture the reviewer may send (the server refuses bigger ones too). */
export const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif", webp: "image/webp" };
const ALLOWED = new Set(Object.values(TYPES));

/** The type a picture is sent as: the browser's own, or from the name's extension when the browser does not know it (HEIC in Chrome). Null when it is not one of JPEG, PNG, HEIC/HEIF or WebP. */
export function pictureType(file: { name: string; type: string }): string | null {
  const own = file.type.split(";")[0].trim().toLowerCase();
  if (ALLOWED.has(own)) return own;
  if (own && own !== "application/octet-stream") return null;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  return TYPES[ext] ?? null;
}

/** Why this file cannot be added, or null. */
export function pictureProblem(file: { name: string; type: string; size: number }): string | null {
  if (!pictureType(file)) return `${file.name} is not a JPEG, PNG, HEIC or WebP picture.`;
  if (file.size < 1) return `${file.name} is empty.`;
  if (file.size > MAX_PICTURE_BYTES) return `${file.name} is over 50 MB. Export it smaller.`;
  return null;
}

/** The files of a drop or a file picker, split into pictures to send and the sentences for the rest. */
export function splitPictures<T extends { name: string; type: string; size: number }>(files: readonly T[], room: number): { send: T[]; problems: string[] } {
  const send: T[] = [];
  const problems: string[] = [];
  for (const f of files) {
    const problem = pictureProblem(f);
    if (problem) problems.push(problem);
    else if (send.length >= room) problems.push(room <= 0 ? "A carousel has at most 10 pictures." : `Only ${room} more ${room === 1 ? "picture fits" : "pictures fit"} in a carousel of 10.`);
    else send.push(f);
  }
  return { send, problems: [...new Set(problems)] };
}

/** How far the picture overflows a frame it fills (scaled to cover, as the render does), in frame pixels. */
export function overflow(picture: { width: number; height: number }, frame: { width: number; height: number }): { x: number; y: number } {
  if (!(picture.width > 0) || !(picture.height > 0) || !(frame.width > 0) || !(frame.height > 0)) return { x: 0, y: 0 };
  const scale = Math.max(frame.width / picture.width, frame.height / picture.height);
  return { x: Math.max(0, picture.width * scale - frame.width), y: Math.max(0, picture.height * scale - frame.height) };
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * The focus after dragging the picture by (dx, dy) frame pixels: dragging right shows more of the left, so the focus
 * moves left. A side that does not overflow keeps the centre. The same as CSS object-position and the render's crop.
 */
export function dragFocus(focus: { x: number; y: number }, delta: { dx: number; dy: number }, over: { x: number; y: number }): { x: number; y: number } {
  return {
    x: over.x > 0 ? clamp01(focus.x - delta.dx / over.x) : 0.5,
    y: over.y > 0 ? clamp01(focus.y - delta.dy / over.y) : 0.5,
  };
}
