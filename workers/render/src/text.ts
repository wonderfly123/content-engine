/**
 * The opening text: how a block of text is wrapped and where its lines sit, and the drawtext filters that burn it into a
 * shot. Pure, no Cloudflare or Node imports (vitest runs it as is, the container runs it with Node's type stripping).
 *
 * The look matches the browser preview, which is CSS: font-size 7% of the frame width, line-height 1.25, max width 88% of
 * the frame, `white-space: pre-line`, centred on (x%, y%). drawtext does not wrap, so the words are wrapped here with
 * Helvetica Bold's advance widths (Nimbus Sans Bold, the font the image ships, has the same metrics), and each line is
 * drawn by its own drawtext so it is centred on x. Text reaches ffmpeg only through `textfile=`: a line's text is never
 * part of a filter string. Only options of ffmpeg 5.1 (Debian bookworm) are used.
 */
import type { RenderText } from "./contract.ts";

/** The frame the text is laid out in (plan.ts WIDTH and HEIGHT; a test keeps them equal). */
export const TEXT_FRAME_WIDTH = 1080;
export const TEXT_FRAME_HEIGHT = 1920;
/** 7% of 1080 is 75.6; a whole pixel size keeps drawtext's size and the wrap table exact. */
export const TEXT_FONT_PX = 76;
/** line-height 1.25. */
export const TEXT_LINE_PX = 95;
/** From the top of a CSS line box to its baseline for a Helvetica-metric bold sans (half-leading plus ascent). */
export const TEXT_BASELINE_PX = 74;
/** max-width 88% of the frame. */
export const TEXT_MAX_WIDTH_PX = Math.round(TEXT_FRAME_WIDTH * 0.88);
export const TEXT_COLOR = "0xE3A838";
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
const EXTRA: Record<string, number> = { "‘": 278, "’": 278, "“": 500, "”": 500, "–": 556, "—": 1000, "…": 1000, " ": 278 };

function advance(ch: string): number {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code >= 32 && code <= 126) return ADVANCE[code - 32];
  if (EXTRA[ch] !== undefined) return EXTRA[ch];
  // An accented letter is as wide as its base letter.
  const base = ch.normalize("NFD")[0];
  if (base && base !== ch && base.length === 1 && base.charCodeAt(0) >= 32 && base.charCodeAt(0) <= 126) return ADVANCE[base.charCodeAt(0) - 32];
  return DEFAULT_ADVANCE;
}

/** Pixels the string takes at TEXT_FONT_PX. */
export const textWidth = (s: string): number => ([...s].reduce((sum, ch) => sum + advance(ch), 0) * TEXT_FONT_PX) / 1000;

/**
 * The lines of the block, as the preview wraps `white-space: pre-line` text: hard breaks at "\n", then greedy wrapping of
 * each paragraph at the words to TEXT_MAX_WIDTH_PX. A word wider than the line stays alone on its line. Runs of spaces
 * collapse; an empty paragraph is one empty line (it keeps its height, nothing is drawn for it).
 */
export function wrapText(value: string): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    const words = paragraph.split(/[ \t]+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      if (textWidth(`${line} ${word}`) <= TEXT_MAX_WIDTH_PX) line = `${line} ${word}`;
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
  /** Seconds into the cut the text stays, capped to the cut's length. */
  until: number;
}

/** Where every line goes: the block of wrapped lines is centred vertically on y%, baselines TEXT_LINE_PX apart. */
export function layoutText(text: RenderText, cutSeconds: number): TextLayout {
  const wrapped = wrapText(text.value);
  const top = (text.y / 100) * TEXT_FRAME_HEIGHT - (wrapped.length * TEXT_LINE_PX) / 2;
  const lines: TextLine[] = [];
  wrapped.forEach((t, i) => {
    if (t !== "") lines.push({ text: t, baseline: Math.round(top + i * TEXT_LINE_PX + TEXT_BASELINE_PX) });
  });
  return { lines, cx: Math.round((text.x / 100) * TEXT_FRAME_WIDTH), until: Math.min(text.seconds, cutSeconds) };
}

/** What shotArgs needs for one shot: the layout, the file holding each line's text, the font, and where the shot starts. */
export interface ShotText {
  layout: TextLayout;
  /** One file per layout line, in order; the file holds exactly that line, no trailing newline. */
  files: string[];
  fontFile: string;
  /** Seconds into the cut where the shot starts. */
  shotStart: number;
}

/** A value for a quoted filter option: single quotes around it, quotes and backslashes escaped. */
const quoted = (v: string): string => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "'\\''")}'`;

/**
 * The drawtext filters of one shot, joined with commas, or "" when the text is over before the shot starts. `y` is the
 * baseline minus the line's own ascent (ffmpeg 5.1 puts `y` at the top of the rendered glyphs, `ascent` is their height above
 * the baseline), so baselines are even whatever glyphs a line has. `enable` is in the shot's own time, the text window
 * moved back by the shot's start.
 */
export function drawtextFilters(t: ShotText): string {
  const end = t.layout.until - t.shotStart;
  if (!(end > 0)) return "";
  return t.layout.lines
    .map((line, i) =>
      [
        `drawtext=fontfile=${quoted(t.fontFile)}`, `textfile=${quoted(t.files[i])}`, "expansion=none", `fontsize=${TEXT_FONT_PX}`, `fontcolor=${TEXT_COLOR}`,
        `x=${t.layout.cx}-text_w/2`, `y=${line.baseline}-ascent`, `enable='lt(t,${end.toFixed(3)})'`,
      ].join(":"),
    )
    .join(",");
}
