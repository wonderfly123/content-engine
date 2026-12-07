/**
 * How a block of on-screen words is wrapped into lines, for the browser preview. A copy of the wrapping in the render
 * worker (workers/render/src/text.ts: the Worker folder is its own package, so the app does not import from it);
 * workers/render/test/text.test.ts runs both against the same texts at every size and fails if they ever wrap
 * differently. With the same lines, the preview breaks lines exactly where the burned-in video does.
 *
 * Words are measured with Helvetica Bold's advance widths (Nimbus Sans Bold, the font the render image ships, has the
 * same metrics) in a 1080 px wide frame, and wrapped greedily at the block's line width (88% of the frame unless the
 * reviewer narrowed or widened the box, 30 to 95%); "\n" is a hard break. Pure: no node imports, bundled for the browser.
 */

export const TEXT_FRAME_WIDTH = 1080;
export const TEXT_FRAME_HEIGHT = 1920;
/** The widest a line may be, in percent of the frame width: 88 unless set, 30 to 95 when set (the render worker's range). */
export const TEXT_DEFAULT_WIDTH_PCT = 88;
export const TEXT_MIN_WIDTH_PCT = 30;
export const TEXT_MAX_WIDTH_PCT = 95;
/** A whole pixel line width for a width in percent of the frame width (88% of 1080 is 950.4: 950). */
export const widthPxOf = (widthPct: number): number => Math.round((TEXT_FRAME_WIDTH * widthPct) / 100);
/** max-width 88% of the frame, when the block does not say. */
export const TEXT_MAX_WIDTH_PX = widthPxOf(TEXT_DEFAULT_WIDTH_PCT);

/** A whole pixel size for a size in percent of the frame width (7% of 1080 is 75.6: 76). */
export const fontPxOf = (sizePct: number): number => Math.round((TEXT_FRAME_WIDTH * sizePct) / 100);
/** line-height 1.25. */
export const linePxOf = (fontPx: number): number => Math.round(fontPx * 1.25);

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

/** Pixels the string takes at `fontPx` in the 1080 px frame. */
export const textWidth = (s: string, fontPx: number): number => ([...s].reduce((sum, ch) => sum + advance(ch), 0) * fontPx) / 1000;

/**
 * The lines of the block: hard breaks at "\n", then greedy wrapping of each paragraph at the words to `maxWidthPx` (88%
 * of the width by default). A word wider than the line stays alone on its line. Runs of spaces collapse; an empty
 * paragraph is one empty line.
 */
export function wrapText(value: string, fontPx: number, maxWidthPx: number = TEXT_MAX_WIDTH_PX): string[] {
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

/**
 * What the overlay draws for a block at `sizePct` wrapped to `widthPct`: the wrapped lines, the font size, line height
 * and box width in container width units (1cqw is 1% of the frame width).
 */
export function previewLayout(value: string, sizePct: number, widthPct: number = TEXT_DEFAULT_WIDTH_PCT): { lines: string[]; fontCqw: number; lineCqw: number; widthCqw: number } {
  const fontPx = fontPxOf(sizePct);
  const widthPx = widthPxOf(widthPct);
  return { lines: wrapText(value, fontPx, widthPx), fontCqw: (fontPx / TEXT_FRAME_WIDTH) * 100, lineCqw: (linePxOf(fontPx) / TEXT_FRAME_WIDTH) * 100, widthCqw: (widthPx / TEXT_FRAME_WIDTH) * 100 };
}
