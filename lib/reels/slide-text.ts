/**
 * Words on a carousel or single picture post's slide, kept as settings instead of burned into the picture: each slide
 * may have one block of text, stored on the cut keyed by the slide's file name (`cut.slideText`, so it follows the
 * picture when the slides are reordered). The reviewer moves, resizes, recolours and retypes it on Review and edit;
 * Accept burns it into copies of the clean pictures in the cloud (lib/reels/picture-render.ts). The clean pictures stay
 * the source of truth, so text never compounds.
 *
 * Same look and ranges as the video's opening text (lib/reels/text-style.ts): size 3 to 14 percent of the width, box
 * width 30 to 95, centre x 10 to 90 and y 5 to 95 percent of the picture, a palette colour by name. Pure: the browser
 * imports this too.
 */
import { clampHookPos } from "./hook-placement";
import { DEFAULT_HOOK_SIZE, DEFAULT_TEXT_WIDTH, HOUSE_PALETTE, clampTextSize, clampTextWidth, isTextColor, type TextPalette } from "./text-style";

/** One slide's text: the words, the centre (percent of the picture), size and box width (percent of its width) and a palette colour name. */
export interface SlideTextBlock {
  text: string;
  x: number;
  y: number;
  size: number;
  width: number;
  color: string;
}

export const SLIDE_TEXT_MAX_CHARS = 120;
/** Where a slide's text goes when the uploader does not say: centred across, near the top. */
export const DEFAULT_SLIDE_TEXT_POS = { x: 50, y: 15 } as const;
/** The picture frame the render lays text out in: 1080 wide, 1350 tall for a 4:5 slide (videos use 1920). */
export const PICTURE_FRAME_WIDTH = 1080;
export const PICTURE_FRAME_HEIGHT = 1350;

/** Control characters other than a line break. */
export const SLIDE_TEXT_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/** The words as stored: "\r\n" becomes "\n", the ends trimmed. */
export const cleanSlideWords = (value: string): string => value.replace(/\r\n?/g, "\n").trim();

/** Why these words cannot be a slide's text, or null when they can (empty words mean no text, which is fine). */
export function slideWordsProblem(value: string): string | null {
  const words = cleanSlideWords(value);
  if ([...words].length > SLIDE_TEXT_MAX_CHARS) return `Keep the text under ${SLIDE_TEXT_MAX_CHARS} characters.`;
  if (SLIDE_TEXT_CONTROL.test(words)) return "The text may only use line breaks, no other control characters.";
  return null;
}

/**
 * A block from untrusted input (the browser): the words checked, the numbers clamped into range, the colour a palette
 * name. Null for empty words (no text on this slide). Throws a plain sentence for anything else wrong.
 */
export function parseSlideText(input: { text: string; x: number; y: number; size: number; width: number; color: string }, palette: TextPalette = HOUSE_PALETTE): SlideTextBlock | null {
  const problem = slideWordsProblem(input.text);
  if (problem) throw new Error(problem);
  const text = cleanSlideWords(input.text);
  if (!text) return null;
  if (!isTextColor(input.color, palette)) throw new Error("Pick one of the colours shown.");
  const pos = clampHookPos(input.x, input.y);
  return { text, x: pos.x, y: pos.y, size: clampTextSize(input.size, DEFAULT_HOOK_SIZE), width: clampTextWidth(input.width, DEFAULT_TEXT_WIDTH), color: input.color };
}

/** A block from the uploader's settings (already range-checked), with the defaults for whatever it left out. */
export function slideTextOf(input: { text: string; x?: number; y?: number; size?: number; width?: number; color?: string }, palette: TextPalette = HOUSE_PALETTE): SlideTextBlock {
  return {
    text: cleanSlideWords(input.text),
    x: input.x ?? DEFAULT_SLIDE_TEXT_POS.x,
    y: input.y ?? DEFAULT_SLIDE_TEXT_POS.y,
    size: input.size ?? DEFAULT_HOOK_SIZE,
    width: input.width ?? DEFAULT_TEXT_WIDTH,
    color: input.color ?? palette.fallback,
  };
}

/** Exactly the same words, place and look. */
export const sameSlideText = (a: SlideTextBlock | null | undefined, b: SlideTextBlock | null | undefined): boolean =>
  (!a && !b) || (Boolean(a) && Boolean(b) && a!.text === b!.text && a!.x === b!.x && a!.y === b!.y && a!.size === b!.size && a!.width === b!.width && a!.color === b!.color);

/** The output height for slides `width` x `height` drawn 1080 wide: an even number from 566 (1.91:1) to 1350 (4:5). */
export function pictureFrameHeight(slide: { width: number; height: number } | null | undefined): number {
  if (!slide || !(slide.width > 0) || !(slide.height > 0)) return PICTURE_FRAME_HEIGHT;
  const h = Math.round((PICTURE_FRAME_WIDTH * slide.height) / slide.width / 2) * 2;
  return Math.min(PICTURE_FRAME_HEIGHT, Math.max(566, h));
}
