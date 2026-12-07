/**
 * The words a picture upload may send as SETTINGS instead of burning them into the slides (start_carousel_upload
 * `slide_text`): at most one block per slide, with its place, size, box width and colour. Checked here, at the boundary,
 * with the same ranges as the video's opening text (lib/reels/upload-text.ts); whatever is left out takes the defaults
 * (centred, near the top, size 7, width 88, the brand's text colour). Every refusal is an AccessError with a plain
 * sentence: the connector shows its message as is.
 */
import { z } from "zod";
import { AccessError } from "@/lib/auth/workspace";
import { SLIDE_TEXT_CONTROL, SLIDE_TEXT_MAX_CHARS, cleanSlideWords, slideTextOf, type SlideTextBlock } from "./slide-text";
import { MAX_SLIDES, slideFile } from "./stores/types";
import { HOUSE_PALETTE, TEXT_SIZE_MAX, TEXT_SIZE_MIN, TEXT_WIDTH_MAX, TEXT_WIDTH_MIN, type TextPalette } from "./text-style";

const refuse = (message: string) => new AccessError(403, message);
const COLOR_NAMES = HOUSE_PALETTE.colors.map((c) => c.name) as [string, ...string[]];
const range = (what: string, lo: number, hi: number, about: string) => z.number().min(lo, `${what} is ${lo} to ${hi} (${about}).`).max(hi, `${what} is ${lo} to ${hi} (${about}).`);

export const slideTextItemSchema = z
  .object({
    slide: z.number().int("slide_text.slide is the slide's number, 1 for the first.").min(1, "slide_text.slide is the slide's number, 1 for the first.").max(MAX_SLIDES, `slide_text.slide is 1 to ${MAX_SLIDES}.`),
    text: z
      .string()
      .transform(cleanSlideWords)
      .refine((v) => v.length > 0, "slide_text.text is the words on the slide; leave the slide out for none.")
      .refine((v) => [...v].length <= SLIDE_TEXT_MAX_CHARS, `Keep each slide's text under ${SLIDE_TEXT_MAX_CHARS} characters.`)
      .refine((v) => !SLIDE_TEXT_CONTROL.test(v), "slide_text.text may only use line breaks (\\n), no other control characters."),
    x: range("slide_text.x", 10, 90, "percent of the picture's width, the text's centre").optional(),
    y: range("slide_text.y", 5, 95, "percent of the picture's height, the text's centre").optional(),
    size: range("slide_text.size", TEXT_SIZE_MIN, TEXT_SIZE_MAX, "percent of the picture's width; 7 is the usual").optional(),
    width: range("slide_text.width", TEXT_WIDTH_MIN, TEXT_WIDTH_MAX, "percent of the picture's width the longest line may take; 88 is the usual").optional(),
    color: z.enum(COLOR_NAMES, { message: `slide_text.color must be one of ${COLOR_NAMES.join(", ")}.` }).optional(),
  })
  .strict();

export const slideTextSchema = z.array(slideTextItemSchema, { message: "slide_text must be a list of { slide, text } blocks." }).max(MAX_SLIDES, `slide_text has at most ${MAX_SLIDES} blocks, one per slide.`);
export type SlideTextInput = z.input<typeof slideTextItemSchema>;

/** The blocks by slide file name, after checking each names a slide that is sent and none is named twice. */
export function slideTextMap(items: ReadonlyArray<z.output<typeof slideTextItemSchema>>, slideCount: number, palette: TextPalette = HOUSE_PALETTE): Record<string, SlideTextBlock> {
  const out: Record<string, SlideTextBlock> = {};
  for (const item of items) {
    if (item.slide > slideCount) throw refuse(`slide_text names slide ${item.slide}, but you are sending ${slideCount} ${slideCount === 1 ? "picture" : "pictures"}.`);
    const file = slideFile(item.slide - 1);
    if (out[file]) throw refuse(`slide_text has slide ${item.slide} twice. A slide takes one block of text.`);
    out[file] = slideTextOf(item, palette);
  }
  return out;
}
