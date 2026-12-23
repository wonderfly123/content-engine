/**
 * The words that are IN an uploaded video's picture, so Accept renders again only when the reviewer changed something.
 * Two ways in: a cloud preview rendered with them (its meta.json keeps them, lib/builder/cloud-jobs.ts, read back by
 * lib/builder/job-state.ts), or a video uploaded with `words_in_video` (finish_cut_upload). What finish records is what
 * lib/reels/cloud-accept.ts acceptPlan compares against: `hookBurned`, `clips.burned`, `clips.burnedCaptions`. Pure.
 */
import { z } from "zod";
import { captionStyleOf, resolveCaptions, type CutCaptions, type ResolvedCaptions } from "./captions";
import { cutText, textStyleOf } from "./cloud-clips";
import { clampHookPos, clampHookSeconds, DEFAULT_HOOK_PLACEMENT } from "./hook-placement";
import type { CloudClip, CutText, HookChoice } from "./stores/types";
import { HOUSE_PALETTE, hookStyleOf, type TextPalette } from "./text-style";

/** What a cloud render put in its video, and the captions as they were given (the cut's settings when finish sends none). */
export interface BurnedWords {
  text: CutText | null;
  /** The captions as burned (cut-timeline windows and style); null when none show. */
  captions: ResolvedCaptions | null;
  /** The caption lines in asset seconds, with their style; null when the render was given none. */
  source: CutCaptions | null;
}

/** The words of the uploader's own video, kept with the original so "Back to the original cut" restores them. */
export interface OriginalWords {
  hookBurned?: string;
  burned?: CutText;
  burnedCaptions?: ResolvedCaptions;
}

/** What the browser is told is in the current video (lib/reels/stores/cloud.ts toView). */
export interface VideoWordsView {
  /** The opening text in the video's picture, or null. */
  burnedText?: CutText | null;
  /** The captions in the video's picture, or null. */
  burnedCaptions?: ResolvedCaptions | null;
  /** A shot has a colour grade, which playing from the library footage does not show. */
  graded?: boolean;
}

const colorName = z.enum(HOUSE_PALETTE.colors.map((c) => c.name) as [string, ...string[]]);
const captionStyle = { y: z.number(), size: z.number(), color: colorName, width: z.number() };
const line = z.object({ from: z.number(), to: z.number(), text: z.string() });

/** The words as meta.json keeps them: every number spelled out, the colour by name. */
export const burnedWordsSchema = z.object({
  text: z.object({ value: z.string().min(1).max(500), seconds: z.number(), x: z.number(), y: z.number(), size: z.number(), color: colorName, width: z.number() }).nullable(),
  captions: z.object({ lines: z.array(line), ...captionStyle }).nullable(),
  source: z.object({ lines: z.array(line.extend({ assetId: z.string() })), on: z.boolean(), style: z.object(captionStyle) }).nullable(),
});

/** The meta.json form of the words. */
export function storedWords(words: BurnedWords): z.input<typeof burnedWordsSchema> {
  const t = words.text;
  const c = words.captions;
  return {
    text: t ? { value: t.value, seconds: t.seconds, x: t.x, y: t.y, ...textStyleOf(t) } : null,
    captions: c ? { lines: c.lines, y: c.y, size: c.size, color: c.color, width: captionStyleOf({ width: c.width }).width } : null,
    source: words.source,
  };
}

/** The words read back from meta.json, the text in the same sparse form a cloud render records (cutText). */
export function parsedWords(stored: z.output<typeof burnedWordsSchema>): BurnedWords {
  const t = stored.text;
  return { text: t ? cutText(t.value, t, t) : null, captions: stored.captions, source: stored.source };
}

/** A suggested opening text as a render burns it: the same clamps, defaults and palette as Accept and the preview. */
export function hookText(hook: HookChoice, seconds: number, palette: TextPalette): CutText {
  const placement = {
    seconds: clampHookSeconds(hook.seconds ?? DEFAULT_HOOK_PLACEMENT.seconds, seconds),
    ...clampHookPos(hook.pos?.x ?? DEFAULT_HOOK_PLACEMENT.x, hook.pos?.y ?? DEFAULT_HOOK_PLACEMENT.y),
  };
  return cutText(hook.value, placement, hookStyleOf({ hookSize: hook.size, hookColor: hook.color, hookWidth: hook.width }, palette));
}

/** A burned text as the settings of a cut: everything spelled out, so a later change of the brand's colour changes nothing. */
function choiceOf(text: CutText): HookChoice {
  return { value: text.value, seconds: text.seconds, pos: { x: text.x, y: text.y }, ...textStyleOf(text) };
}

/** What finish was sent: the render's words fill whatever it did not say. */
export const hookChoiceWith = (given: HookChoice | null, burned: CutText | null | undefined): HookChoice | null =>
  burned ? { ...choiceOf(burned), ...given } : given;

export interface FinishWords {
  /** The cut's opening text settings, or null for none. */
  hook: HookChoice | null;
  /** The opening text in the video's picture, or null. */
  text: CutText | null;
  /** The captions in the video's picture, or null. */
  captions: ResolvedCaptions | null;
}

/**
 * The opening text of a finished upload: its settings and what is in the picture. `render` is a cloud render's record
 * (null for none); `inVideo` says an uploaded video already has exactly `given` and `captions` in it. The burned text's
 * length is capped to the cut's, as Accept caps the reviewer's.
 */
export function finishWords(input: {
  given: HookChoice | null;
  render: BurnedWords | null;
  inVideo: boolean;
  captions: CutCaptions | null;
  list: readonly CloudClip[] | null;
  seconds: number;
  palette: TextPalette;
}): FinishWords {
  const { given, render, inVideo, captions, list, seconds, palette } = input;
  if (render) {
    const text = render.text ? { ...render.text, seconds: clampHookSeconds(render.text.seconds, seconds) } : null;
    return { hook: hookChoiceWith(given, text), text, captions: render.captions };
  }
  if (!inVideo) return { hook: given, text: null, captions: null };
  const text = given ? hookText(given, seconds, palette) : null;
  return { hook: text ? choiceOf(text) : null, text, captions: list ? resolveCaptions(captions, list, palette) : null };
}
