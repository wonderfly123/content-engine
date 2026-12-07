/**
 * The words a connector upload may send as SETTINGS instead of burning them into the video, for a cut sent with its
 * library clip list (lib/reels/upload-clips.ts): a suggested opening text with its timing, place, size and colour
 * (start_cut_upload or finish_cut_upload `hook`, `hook_seconds`, `hook_pos`, `hook_size`, `hook_color`, `hook_width`), and the caption
 * lines, each tied to a moment of a library video's own source (finish_cut_upload `captions`, `captions_style`).
 * The reviewer sees the text pre-selected and the captions drawn over the video; Accept burns them in (lib/reels/cloud-accept.ts).
 *
 * Checked here, at the boundary: lengths, ranges, no control characters, colours by palette name only, every caption's
 * asset one the clip list uses (so of this brand: the list was checked against the library), and both only with `clips`.
 * Every refusal is an AccessError with a plain sentence: the connector shows its message as is.
 */
import { z } from "zod";
import { AccessError } from "@/lib/auth/workspace";
import { CAPTION_CONTROL, CAPTION_MAX_CHARS, MAX_CAPTION_LINES, captionStyleOf, DEFAULT_CAPTION_STYLE, type CaptionLine, type CutCaptions } from "./captions";
import { HOOK_MAX_SECONDS, HOOK_MIN_SECONDS } from "./hook-placement";
import type { CloudClip, HookChoice } from "./stores/types";
import { HOUSE_PALETTE, TEXT_SIZE_MAX, TEXT_SIZE_MIN, TEXT_WIDTH_MAX, TEXT_WIDTH_MIN, type TextPalette } from "./text-style";

const refuse = (message: string) => new AccessError(403, message);
const COLOR_NAMES = HOUSE_PALETTE.colors.map((c) => c.name) as [string, ...string[]];
const colorSchema = (what: string) => z.enum(COLOR_NAMES, { message: `${what} must be one of ${COLOR_NAMES.join(", ")}.` });
const sizeSchema = (what: string) => z.number().min(TEXT_SIZE_MIN, `${what} is ${TEXT_SIZE_MIN} to ${TEXT_SIZE_MAX} (percent of the video's width; 7 is the usual opening text).`).max(TEXT_SIZE_MAX, `${what} is ${TEXT_SIZE_MIN} to ${TEXT_SIZE_MAX} (percent of the video's width; 7 is the usual opening text).`);
const widthSchema = (what: string) => {
  const message = `${what} is ${TEXT_WIDTH_MIN} to ${TEXT_WIDTH_MAX} (percent of the video's width the longest line may take; 88 is the usual).`;
  return z.number().min(TEXT_WIDTH_MIN, message).max(TEXT_WIDTH_MAX, message);
};
/** Control characters other than a line break. */
const HOOK_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/** The suggested opening text and its settings, as the connector takes them. */
export const uploadHookSchema = z.object({
  hook: z
    .string()
    .trim()
    .min(1, "hook is the opening text; leave it out for none.")
    .refine((v) => [...v].length <= 120, "Keep hook under 120 characters.")
    .refine((v) => !HOOK_CONTROL.test(v), "hook may only use line breaks (\\n), no other control characters."),
  hook_seconds: z.number().min(HOOK_MIN_SECONDS, `hook_seconds is ${HOOK_MIN_SECONDS} to ${HOOK_MAX_SECONDS}.`).max(HOOK_MAX_SECONDS, `hook_seconds is ${HOOK_MIN_SECONDS} to ${HOOK_MAX_SECONDS}.`).optional(),
  hook_pos: z
    .object({
      x: z.number().min(10, "hook_pos.x is 10 to 90 (percent of the width, the text's centre).").max(90, "hook_pos.x is 10 to 90 (percent of the width, the text's centre)."),
      y: z.number().min(5, "hook_pos.y is 5 to 95 (percent of the height, the text's centre).").max(95, "hook_pos.y is 5 to 95 (percent of the height, the text's centre)."),
    })
    .strict()
    .optional(),
  hook_size: sizeSchema("hook_size").optional(),
  hook_color: colorSchema("hook_color").optional(),
  hook_width: widthSchema("hook_width").optional(),
});
export type UploadHookInput = z.input<typeof uploadHookSchema>;

/** The opening text the uploader suggested, or null when `hook` was left out; settings without `hook` are refused. */
export function checkUploadHook(raw: Partial<Record<keyof UploadHookInput, unknown>>): HookChoice | null {
  const given = Object.entries(raw).filter(([, v]) => v !== undefined && v !== null);
  if (given.length === 0) return null;
  if (raw.hook === undefined || raw.hook === null) throw refuse("hook_seconds, hook_pos, hook_size, hook_color and hook_width go with hook (the opening text). Pass hook too, or leave them out.");
  const parsed = uploadHookSchema.safeParse(Object.fromEntries(given));
  if (!parsed.success) throw refuse(parsed.error.issues[0]?.message ?? "The opening text settings are not valid.");
  const d = parsed.data;
  return {
    value: d.hook,
    ...(d.hook_seconds !== undefined ? { seconds: d.hook_seconds } : {}),
    ...(d.hook_pos ? { pos: { x: d.hook_pos.x, y: d.hook_pos.y } } : {}),
    ...(d.hook_size !== undefined ? { size: d.hook_size } : {}),
    ...(d.hook_color !== undefined ? { color: d.hook_color } : {}),
    ...(d.hook_width !== undefined ? { width: d.hook_width } : {}),
  };
}

export const uploadCaptionSchema = z.object({
  asset_id: z.string().uuid("Each caption's asset_id must be the library asset id of the clip it is spoken in."),
  from: z.number().min(0, "A caption's from must be 0 or more (seconds into the asset).").max(86_400, "A caption's from is seconds into the asset."),
  to: z.number().positive("A caption's to must be after its from.").max(86_400, "A caption's to is seconds into the asset."),
  text: z.string(),
});
export const uploadCaptionsSchema = z.array(uploadCaptionSchema).min(1, "captions needs at least one line; leave it out for none.").max(MAX_CAPTION_LINES, `captions can hold at most ${MAX_CAPTION_LINES} lines.`);
export const uploadCaptionsStyleSchema = z
  .object({
    y: z.number().min(5, "captions_style.y is 5 to 95 (percent of the height).").max(95, "captions_style.y is 5 to 95 (percent of the height).").optional(),
    size: sizeSchema("captions_style.size").optional(),
    color: colorSchema("captions_style.color").optional(),
    width: widthSchema("captions_style.width").optional(),
  })
  .strict();
export type UploadCaptionInput = z.input<typeof uploadCaptionSchema>;

/**
 * The cut's captions from the upload, or the refusal. `list` is the checked clip list: every caption must name one of
 * its assets (another brand's asset, or one the cut does not use, gets the same answer). A style with no colour gets
 * the brand's default text colour (`palette.fallback`: yellow for a brand without one).
 */
export function checkUploadCaptions(raw: unknown, rawStyle: unknown, list: readonly CloudClip[], palette: TextPalette = HOUSE_PALETTE): CutCaptions {
  const parsed = uploadCaptionsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = typeof issue?.path[0] === "number" ? `Caption ${issue.path[0] + 1}: ` : "";
    throw refuse(`${at}${issue?.message ?? "The captions are not valid."}`);
  }
  const style = uploadCaptionsStyleSchema.safeParse(rawStyle ?? {});
  if (!style.success) throw refuse(style.error.issues[0]?.message ?? "captions_style is not valid.");
  const used = new Set(list.map((c) => c.assetId.toLowerCase()));
  const lines: CaptionLine[] = parsed.data.map((c, i) => {
    const at = `Caption ${i + 1}`;
    const text = c.text.trim();
    if ([...text].length < 1 || [...text].length > CAPTION_MAX_CHARS) throw refuse(`${at}: text must be 1 to ${CAPTION_MAX_CHARS} characters.`);
    if (CAPTION_CONTROL.test(text)) throw refuse(`${at}: text is one line, with no line breaks or other control characters.`);
    if (!(c.to > c.from)) throw refuse(`${at}: to must be after from (both in seconds into the asset).`);
    const assetId = c.asset_id.toLowerCase();
    if (!used.has(assetId)) throw refuse(`${at} names asset ${assetId}, which no clip of this cut uses. A caption belongs to the clip it is spoken in.`);
    return { assetId, from: c.from, to: c.to, text };
  });
  return { lines, on: true, style: captionStyleOf({ ...DEFAULT_CAPTION_STYLE, color: palette.fallback, ...style.data }, palette) };
}
