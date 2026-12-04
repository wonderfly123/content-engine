/**
 * A video's displayed size from ffprobe's JSON (-show_streams), rotation applied. This is a copy of `displayedSizeOf`
 * in workers/frames/src/plan.ts (the Worker folder is its own package, so the app does not import from it);
 * workers/frames/test/plan.test.ts runs both against the same cases.
 */

/** The largest side the app accepts for a recorded size (also the frames callback's bound). */
export const MAX_PIXELS = 32768;

export const validPixels = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_PIXELS;

interface ProbedVideoStream {
  codec_type?: unknown;
  width?: unknown;
  height?: unknown;
  side_data_list?: Array<{ rotation?: unknown }>;
  tags?: { rotate?: unknown };
}

/** The first video stream's width and height, swapped for a 90 or 270 degree rotation; null when unknown. */
export function displayedSizeOf(probe: unknown): { width: number; height: number } | null {
  const streams = (probe as { streams?: unknown } | null)?.streams;
  if (!Array.isArray(streams)) return null;
  const s = (streams as ProbedVideoStream[]).find((x) => x && x.codec_type === "video" && validPixels(x.width) && validPixels(x.height));
  if (!s) return null;
  const width = s.width as number;
  const height = s.height as number;
  const fromMatrix = s.side_data_list?.find((d) => d && d.rotation !== undefined)?.rotation;
  const rotation = Number(fromMatrix ?? s.tags?.rotate ?? 0);
  const turns = Number.isFinite(rotation) ? ((Math.round(rotation) % 360) + 360) % 360 : 0;
  return turns === 90 || turns === 270 ? { width: height, height: width } : { width, height };
}
