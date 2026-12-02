/**
 * The video contact sheet: six frames tiled 3 across and 2 down, left to right, top to bottom, each scaled to
 * 400 px wide. A video longer than 20 seconds (a finished edit, a long take) gets twelve frames, 4 across and 3 down,
 * each 360 px wide, so the picture stays under the model's size limit. The bulk importer (ffmpeg,
 * lib/assets/local-media.ts), the browser uploader (lib/assets/browser-media.ts) and the Modal worker
 * (workers/optimize/app.py) follow this one layout, so the tagger's instruction ("frames, in order left to right, top
 * to bottom") holds for any of them. Pure: no browser and no server imports.
 */
export const SHEET_COLUMNS = 3;
export const SHEET_FRAMES = 6;
export const SHEET_FRAME_WIDTH = 400;
export const SHEET_COLUMNS_LONG = 4;
export const SHEET_FRAMES_LONG = 12;
export const SHEET_FRAME_WIDTH_LONG = 360;
/** A video longer than this many seconds (whole seconds, as stored) gets the twelve-frame sheet. */
export const LONG_VIDEO_SECONDS = 20;

export interface SheetShape {
  frames: number;
  columns: number;
  cellWidth: number;
}

/** How many frames, in how many columns and how wide, for a video of this length. Unknown length gets the short sheet. */
export function sheetShape(durationSec: number | null | undefined): SheetShape {
  const long = typeof durationSec === "number" && Number.isFinite(durationSec) && Math.round(durationSec) > LONG_VIDEO_SECONDS;
  return long ? { frames: SHEET_FRAMES_LONG, columns: SHEET_COLUMNS_LONG, cellWidth: SHEET_FRAME_WIDTH_LONG } : { frames: SHEET_FRAMES, columns: SHEET_COLUMNS, cellWidth: SHEET_FRAME_WIDTH };
}

/**
 * Seconds into a clip for each of `n` frames: the middle of `n` equal slices, never past the end. `inset` keeps the
 * first and last fraction of the clip out of the picture (0.05 = skip the first and last 5%, where clips fade in
 * and out or start on a black frame).
 */
export function frameTimes(durationSec: number, n: number, inset = 0): number[] {
  if (!(durationSec > 0.2)) return [0];
  const from = durationSec * inset;
  const span = durationSec * (1 - 2 * inset);
  return Array.from({ length: n }, (_, i) => Math.min(durationSec - 0.1, from + ((i + 0.5) / n) * span));
}

export interface Placement {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SheetPlan {
  width: number;
  height: number;
  placements: Placement[];
}

/** A frame's height when scaled to the cell width (at least 1 px). */
export const scaledHeight = (width: number, height: number, cellWidth = SHEET_FRAME_WIDTH): number => Math.max(1, Math.round((height * cellWidth) / width));

/**
 * Where each frame goes on the sheet: columns of `cellWidth`, rows as tall as the tallest frame, frames in order
 * left to right, top to bottom. `sizes` are the frames' own sizes (any scale); throws on none or a size of 0.
 */
export function planSheet(sizes: ReadonlyArray<{ width: number; height: number }>, cellWidth = SHEET_FRAME_WIDTH, columns = SHEET_COLUMNS): SheetPlan {
  if (sizes.length === 0) throw new RangeError("a sheet needs at least one frame");
  const heights = sizes.map((s) => {
    if (!(s.width > 0) || !(s.height > 0)) throw new RangeError("a frame has no size");
    return scaledHeight(s.width, s.height, cellWidth);
  });
  const cellH = Math.max(...heights);
  const cols = Math.min(columns, sizes.length);
  const rows = Math.ceil(sizes.length / cols);
  return {
    width: cols * cellWidth,
    height: rows * cellH,
    placements: heights.map((h, i) => ({ left: (i % cols) * cellWidth, top: Math.floor(i / cols) * cellH + Math.floor((cellH - h) / 2), width: cellWidth, height: h })),
  };
}
