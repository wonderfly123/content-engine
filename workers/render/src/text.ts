/**
 * The opening text and the captions: how a block of text is wrapped and where its lines sit, and the drawtext filters
 * that burn it into a shot. Pure, no Cloudflare or Node imports (vitest runs it as is, the container runs it with Node's
 * type stripping).
 *
 * The look matches the browser preview (components/reels/text-block.tsx): font size a percentage of the frame width
 * (7% by default: 76 px), line height 1.25, at most `widthPct` of the frame wide (88% by default), centred on (x%, y%). drawtext does not wrap,
 * so the words are wrapped here with Helvetica Bold's advance widths (Nimbus Sans Bold, the font the image ships, has
 * the same metrics), and each line is drawn by its own drawtext so it is centred on x. The app wraps the preview with a
 * copy of the same table (lib/reels/text-layout.ts; test/text.test.ts pins both to the same output). Text reaches ffmpeg
 * only through `textfile=`: a line's text is never part of a filter string. Only options of ffmpeg 5.1 (Debian bookworm)
 * are used.
 */
import type { RenderCaptionLine, RenderCaptions, RenderText } from "./contract.ts";

/** The frame the text is laid out in (plan.ts WIDTH and HEIGHT; a test keeps them equal). */
export const TEXT_FRAME_WIDTH = 1080;
export const TEXT_FRAME_HEIGHT = 1920;
/** A 4:5 picture (src/pictures.ts): the same 1080 width, so sizes in percent of the width are the same pixels; y is a share of this height. */
export const PICTURE_FRAME_HEIGHT = 1350;
/** The opening text's size when the job does not say: 7% of the width. */
export const TEXT_DEFAULT_SIZE_PCT = 7;
/** Sizes a job may ask for, as a percentage of the frame width. */
export const TEXT_MIN_SIZE_PCT = 3;
export const TEXT_MAX_SIZE_PCT = 14;
/** The house yellow, the colour when the job does not say. */
export const TEXT_DEFAULT_COLOR = "#E3A838";
/** Captions when the job does not say: centred at 70% of the height, 6% of the width, house yellow. */
export const CAPTION_DEFAULT_Y = 70;
export const CAPTION_DEFAULT_SIZE_PCT = 6;
/** The widest a line may be, as a percentage of the frame width: 88 when the job does not say, 30 to 95 when it does. */
export const TEXT_DEFAULT_WIDTH_PCT = 88;
export const TEXT_MIN_WIDTH_PCT = 30;
export const TEXT_MAX_WIDTH_PCT = 95;

/** A whole pixel size for a size in percent of the frame width (7% of 1080 is 75.6: 76). */
export const fontPxOf = (sizePct: number): number => Math.round((TEXT_FRAME_WIDTH * sizePct) / 100);
/** line-height 1.25. */
export const linePxOf = (fontPx: number): number => Math.round(fontPx * 1.25);
/** From the top of a CSS line box to its baseline for a Helvetica-metric bold sans (half-leading plus ascent): 74 px at 76 px. */
export const baselinePxOf = (fontPx: number): number => Math.round((fontPx * 74) / 76);

export const TEXT_FONT_PX = fontPxOf(TEXT_DEFAULT_SIZE_PCT);
export const TEXT_LINE_PX = linePxOf(TEXT_FONT_PX);
export const TEXT_BASELINE_PX = baselinePxOf(TEXT_FONT_PX);
/** A whole pixel line width for a width in percent of the frame width (88% of 1080 is 950.4: 950). */
export const widthPxOf = (widthPct: number): number => Math.round((TEXT_FRAME_WIDTH * widthPct) / 100);
/** max-width 88% of the frame, when the job does not say. */
export const TEXT_MAX_WIDTH_PX = widthPxOf(TEXT_DEFAULT_WIDTH_PCT);
/** drawtext's form of a #RRGGBB colour. */
export const drawtextColor = (hex: string): string => `0x${hex.replace(/^#/, "").toUpperCase()}`;
export const TEXT_COLOR = drawtextColor(TEXT_DEFAULT_COLOR);
/** Advance width used for a character the table does not have. */
const DEFAULT_ADVANCE = 600;

/** Helvetica-Bold advance widths per 1000 em for ASCII 32 to 126 (the standard AFM). */
const ADVANCE = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, // space ! " # $ % & ' ( ) * + , - . /
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, // 0-9 : ; < = > ?
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, // @ A-O
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, // P-Z [ \ ] ^ _
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, // ` a-o
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, // p-z { | } ~
];

/** A few typographic characters outside ASCII. */
const EXTRA: Record<string, number> = { "‘": 278, "’": 278, "“": 500, "”": 500, "–": 556, "—": 1000, "…": 1000, " ": 278 };

function advance(ch: string): number {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code >= 32 && code <= 126) return ADVANCE[code - 32];
  if (EXTRA[ch] !== undefined) return EXTRA[ch];
  // An accented letter is as wide as its base letter.
  const base = ch.normalize("NFD")[0];
  if (base && base !== ch && base.length === 1 && base.charCodeAt(0) >= 32 && base.charCodeAt(0) <= 126) return ADVANCE[base.charCodeAt(0) - 32];
  return DEFAULT_ADVANCE;
}

/** Pixels the string takes at `fontPx` (default: the opening text's default size). */
export const textWidth = (s: string, fontPx: number = TEXT_FONT_PX): number => ([...s].reduce((sum, ch) => sum + advance(ch), 0) * fontPx) / 1000;

/**
 * The lines of the block, as the preview wraps `white-space: pre-line` text: hard breaks at "\n", then greedy wrapping of
 * each paragraph at the words to `maxWidthPx` (TEXT_MAX_WIDTH_PX, 88%, by default). A word wider than the line stays alone
 * on its line. Runs of spaces collapse; an empty paragraph is one empty line (it keeps its height, nothing is drawn for it).
 */
export function wrapText(value: string, fontPx: number = TEXT_FONT_PX, maxWidthPx: number = TEXT_MAX_WIDTH_PX): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    const words = paragraph.split(/[ \t]+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      if (textWidth(`${line} ${word}`, fontPx) <= maxWidthPx) line = `${line} ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

export interface TextLine {
  text: string;
  /** Pixel row of the baseline. */
  baseline: number;
}

export interface TextLayout {
  /** The lines to draw (empty lines are left out), top to bottom, each with its baseline. */
  lines: TextLine[];
  /** Pixel column the lines are centred on. */
  cx: number;
  /** Seconds into the cut the block appears (0 for the opening text). */
  from: number;
  /** Seconds into the cut it goes, capped to the cut's length. */
  until: number;
  fontPx: number;
  /** drawtext colour, 0xRRGGBB. */
  color: string;
}

/** A block of text to place: the words, its centre in percent of the frame, size and line width in percent of the width and #RRGGBB colour. */
interface Block {
  value: string;
  x: number;
  y: number;
  sizePct?: number;
  widthPct?: number;
  color?: string;
}

/** The wrapped lines of a block centred vertically on y% of a frame `frameHeight` tall (the video's 1920 unless said), baselines one line height apart. */
function place(b: Block, from: number, until: number, frameHeight: number = TEXT_FRAME_HEIGHT): TextLayout {
  const fontPx = fontPxOf(b.sizePct ?? TEXT_DEFAULT_SIZE_PCT);
  const linePx = linePxOf(fontPx);
  const wrapped = wrapText(b.value, fontPx, widthPxOf(b.widthPct ?? TEXT_DEFAULT_WIDTH_PCT));
  const top = (b.y / 100) * frameHeight - (wrapped.length * linePx) / 2;
  const lines: TextLine[] = [];
  wrapped.forEach((t, i) => {
    if (t !== "") lines.push({ text: t, baseline: Math.round(top + i * linePx + baselinePxOf(fontPx)) });
  });
  return { lines, cx: Math.round((b.x / 100) * TEXT_FRAME_WIDTH), from, until, fontPx, color: drawtextColor(b.color ?? TEXT_DEFAULT_COLOR) };
}

/** Where every line of the opening text goes: shown from 0 until `seconds` (capped to the cut). Size, width and colour default to the house look. */
export function layoutText(text: Pick<RenderText, "value" | "seconds" | "x" | "y"> & Partial<Pick<RenderText, "sizePct" | "widthPct" | "color">>, cutSeconds: number): TextLayout {
  return place(text, 0, Math.min(text.seconds, cutSeconds));
}

/** One caption line: centred on the frame's width at the captions' y, shown for its window (capped to the cut). */
export function layoutCaption(line: RenderCaptionLine, style: Pick<RenderCaptions, "y" | "sizePct" | "color"> & Partial<Pick<RenderCaptions, "widthPct">>, cutSeconds: number): TextLayout {
  return place({ value: line.text, x: 50, y: style.y, sizePct: style.sizePct, widthPct: style.widthPct, color: style.color }, line.from, Math.min(line.to, cutSeconds));
}

/**
 * The text on a still picture 1080 wide and `frameHeight` tall (1350 for 4:5): laid out exactly as the opening text,
 * centred on (x%, y%) of the picture. A still has one frame at t = 0, so the block shows from 0 to 1.
 */
export function layoutPictureText(text: Pick<RenderText, "value" | "x" | "y"> & Partial<Pick<RenderText, "sizePct" | "widthPct" | "color">>, frameHeight: number = PICTURE_FRAME_HEIGHT): TextLayout {
  return place(text, 0, 1, frameHeight);
}

/** What shotArgs needs for one block in one shot: the layout, the file holding each line's text, the font, and where the shot sits. */
export interface ShotText {
  layout: TextLayout;
  /** One file per layout line, in order; the file holds exactly that line, no trailing newline. */
  files: string[];
  fontFile: string;
  /** Seconds into the cut where the shot starts. */
  shotStart: number;
  /** Seconds the shot lasts; when given, a block that starts after the shot is left out. */
  shotSeconds?: number;
}

/** A value for a quoted filter option: single quotes around it, quotes and backslashes escaped. */
const quoted = (v: string): string => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "'\\''")}'`;

/**
 * The drawtext filters of one block in one shot, joined with commas, or "" when the block is not on screen during the
 * shot. `y` is the baseline minus the line's own ascent (ffmpeg 5.1 puts `y` at the top of the rendered glyphs, `ascent`
 * is their height above the baseline), so baselines are even whatever glyphs a line has. `enable` is in the shot's own
 * time, the block's window moved back by the shot's start.
 */
export function drawtextFilters(t: ShotText): string {
  const start = t.layout.from - t.shotStart;
  const end = t.layout.until - t.shotStart;
  if (!(end > 0) || !(end > start)) return "";
  if (t.shotSeconds !== undefined && !(start < t.shotSeconds)) return "";
  const enable = start <= 0 ? `lt(t,${end.toFixed(3)})` : `gte(t,${start.toFixed(3)})*lt(t,${end.toFixed(3)})`;
  return t.layout.lines
    .map((line, i) =>
      [
        `drawtext=fontfile=${quoted(t.fontFile)}`, `textfile=${quoted(t.files[i])}`, "expansion=none", `fontsize=${t.layout.fontPx}`, `fontcolor=${t.layout.color}`,
        `x=${t.layout.cx}-text_w/2`, `y=${line.baseline}-ascent`, `enable='${enable}'`,
      ].join(":"),
    )
    .join(",");
}
