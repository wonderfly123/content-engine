/**
 * Captions: the words people say on camera, one line per phrase, each tied to a moment of a library video's SOURCE
 * (`assetId`, `from`..`to` in that video's own seconds), never to the cut's timeline. Where a line shows in a cut is
 * worked out from the cut's shots every time, by `captionWindows` alone: the preview over the player, the clip editor
 * and the render job all call it. So moving, trimming, splitting, duplicating or deleting a shot needs no caption
 * bookkeeping at all. Pure: no node imports, bundled for the browser.
 *
 * A line shows while a shot of its asset plays a part of the source that overlaps it: timeline time = shot start +
 * (source time - shot.in) / shot.speed, clipped to the shot. A shot starts where the render puts it: after the frames
 * of the shots before it (round(dur / speed * 30), at least 1, as workers/render/src/plan.ts counts them). A line cut
 * by a trim shows only for the part left, and not at all when less than 0.3 s is left. Only shots at speed 0.5 to 2
 * show captions (faster or slower, the words no longer match anyone's mouth).
 */
import { DEFAULT_TEXT_COLOR, DEFAULT_TEXT_WIDTH, HOUSE_PALETTE, clampTextSize, clampTextWidth, colorName, type TextPalette } from "./text-style";

export interface CaptionLine {
  /** The library video the words are spoken in (lowercase id). */
  assetId: string;
  /** Seconds into that video's source. */
  from: number;
  to: number;
  /** The words; empty when the reviewer cleared the line (then it does not show). */
  text: string;
}

/** One look for every line of the cut. */
export interface CaptionStyle {
  /** Centre of each line's block, as a percentage of the frame height. */
  y: number;
  /** Font size, percent of the frame width. */
  size: number;
  /** A palette colour name (lib/reels/text-style.ts). */
  color: string;
  /** The box's width (the longest line), percent of the frame width; 88 when never set. */
  width: number;
}

/** A cut's captions as stored (`cut.captions`, jsonb). */
export interface CutCaptions {
  lines: CaptionLine[];
  /** Off: none are shown or burned in, but the lines are kept. */
  on: boolean;
  style: CaptionStyle;
}

/** What the mapping needs of a shot. */
export interface CaptionShot {
  assetId: string;
  in: number;
  dur: number;
  speed: number;
}

/** Where line number `line` shows in the cut, in seconds of the cut's timeline. */
export interface CaptionWindow {
  line: number;
  from: number;
  to: number;
}

/** The captions a video has (or should have) burned in: each line's words and window in the cut, and the style. */
export interface ResolvedCaptions {
  lines: Array<{ from: number; to: number; text: string }>;
  y: number;
  size: number;
  color: string;
  /** Percent of the frame width; absent on captions burned before the width could be set (they were wrapped at 88). */
  width?: number;
}

export const MAX_CAPTION_LINES = 200;
export const CAPTION_MAX_CHARS = 200;
/** A window shorter than this (a line mostly trimmed away) is dropped. */
export const CAPTION_MIN_SECONDS = 0.3;
export const CAPTION_MIN_SPEED = 0.5;
export const CAPTION_MAX_SPEED = 2;
/** The most windows one render job takes (the worker's limit): lines repeated by duplicated shots count once each. */
export const MAX_JOB_CAPTION_LINES = 400;
export const CAPTION_Y_RANGE = [5, 95] as const;
export const DEFAULT_CAPTION_STYLE: CaptionStyle = { y: 70, size: 6, color: DEFAULT_TEXT_COLOR, width: DEFAULT_TEXT_WIDTH };

const FPS = 30;
const ms = (n: number) => Math.round(n * 1000) / 1000;
const shotFrames = (dur: number, speed: number) => Math.max(1, Math.round((dur / speed) * FPS));

/** Any control character: a caption line is one paragraph. */
export const CAPTION_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Clip-editor clips (`file` is the asset id) as caption shots. */
export const shotsOfClips = (clips: ReadonlyArray<{ file: string; in: number; dur: number; speed: number }>): CaptionShot[] =>
  clips.map((c) => ({ assetId: c.file, in: c.in, dur: c.dur, speed: c.speed }));

/**
 * Every window in which a line shows, in time order (then by line). Two shots of the same asset each show the lines of
 * the part they play; a line overlapped by no shot has no window.
 */
export function captionWindows(lines: ReadonlyArray<Pick<CaptionLine, "assetId" | "from" | "to">>, shots: readonly CaptionShot[]): CaptionWindow[] {
  const out: CaptionWindow[] = [];
  let frames = 0;
  for (const shot of shots) {
    const start = frames / FPS;
    frames += shotFrames(shot.dur, shot.speed);
    const end = frames / FPS;
    if (!(shot.speed >= CAPTION_MIN_SPEED && shot.speed <= CAPTION_MAX_SPEED)) continue;
    const asset = shot.assetId.toLowerCase();
    lines.forEach((line, i) => {
      if (line.assetId.toLowerCase() !== asset) return;
      const a = Math.max(line.from, shot.in);
      const b = Math.min(line.to, shot.in + shot.dur);
      if (!(b > a)) return;
      const from = Math.max(start, start + (a - shot.in) / shot.speed);
      const to = Math.min(end, start + (b - shot.in) / shot.speed);
      if (to - from >= CAPTION_MIN_SECONDS - 1e-9) out.push({ line: i, from: ms(from), to: ms(to) });
    });
  }
  return out.sort((x, y) => x.from - y.from || x.line - y.line);
}

/** The line shown at `t` seconds into the cut (the latest to start, if two overlap), or null. */
export function windowAt(windows: readonly CaptionWindow[], t: number): CaptionWindow | null {
  let hit: CaptionWindow | null = null;
  for (const w of windows) if (t >= w.from && t < w.to) hit = w;
  return hit;
}

/** The lines in the order they first play; lines no shot plays now come last, in their own order. */
export function playOrder(count: number, windows: readonly CaptionWindow[]): { line: number; at: number | null }[] {
  const first = new Map<number, number>();
  for (const w of windows) if (!first.has(w.line)) first.set(w.line, w.from);
  const played = [...first].map(([line, at]) => ({ line, at }));
  const rest = Array.from({ length: count }, (_, line) => line).filter((l) => !first.has(l)).map((line) => ({ line, at: null }));
  return [...played, ...rest];
}

/** The captions' y kept within 5..95 and rounded to 0.1. */
export const clampCaptionY = (y: number): number => Math.round(Math.min(CAPTION_Y_RANGE[1], Math.max(CAPTION_Y_RANGE[0], y)) * 10) / 10;

/** A stored style made safe: y within 5..95, a size 3..14, a palette colour, a width 30..95 (defaults for anything missing). */
export function captionStyleOf(style: Partial<CaptionStyle> | undefined, palette: TextPalette = HOUSE_PALETTE): CaptionStyle {
  const y = typeof style?.y === "number" && Number.isFinite(style.y) ? style.y : DEFAULT_CAPTION_STYLE.y;
  return {
    y: clampCaptionY(y),
    size: clampTextSize(style?.size, DEFAULT_CAPTION_STYLE.size),
    color: colorName(style?.color, palette),
    width: clampTextWidth(style?.width),
  };
}

/**
 * What a video of these shots shows: null when the cut has no captions, they are off, or no line with words shows
 * anywhere. At most MAX_JOB_CAPTION_LINES windows, the earliest.
 */
export function resolveCaptions(captions: CutCaptions | undefined | null, shots: readonly CaptionShot[], palette: TextPalette = HOUSE_PALETTE): ResolvedCaptions | null {
  if (!captions?.on || !captions.lines.length) return null;
  const lines = captionWindows(captions.lines, shots)
    .map((w) => ({ from: w.from, to: w.to, text: captions.lines[w.line].text.trim() }))
    .filter((l) => l.text !== "")
    .slice(0, MAX_JOB_CAPTION_LINES);
  if (lines.length === 0) return null;
  return { lines, ...captionStyleOf(captions.style, palette) };
}

/** The same captions (both none, or the same lines, windows and style). */
export function sameCaptions(a: ResolvedCaptions | null | undefined, b: ResolvedCaptions | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return (
    a.y === b.y && a.size === b.size && a.color === b.color && (a.width ?? DEFAULT_TEXT_WIDTH) === (b.width ?? DEFAULT_TEXT_WIDTH) && a.lines.length === b.lines.length &&
    a.lines.every((l, i) => l.text === b.lines[i].text && ms(l.from) === ms(b.lines[i].from) && ms(l.to) === ms(b.lines[i].to))
  );
}
