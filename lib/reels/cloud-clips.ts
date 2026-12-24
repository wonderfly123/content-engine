/**
 * Pure rules for cuts whose shots are library assets (`cut.clips`, lib/reels/stores/types.ts CloudClips): the clip
 * editor's `Clip` (whose `file` carries the asset id) to and from the stored shape, when a render in flight counts as
 * failed, and the row after a render lands or a revert. No database, no storage: lib/reels/cloud-render.ts does that.
 *
 * A render may also burn in opening text, captions and play a voice-over (`render.text` / `render.captions` /
 * `render.voice`). Whatever it carried becomes the cut's `clips.burned` / `clips.burnedCaptions` / `clips.voice` when it
 * lands; one started by Accept (`render.accept`) also sets the cut's opening text and mode and moves it to Final review.
 */
import { ACCEPT_NOT_FINISHED, finishing, landedQueue, pendingQueue, queueStalled } from "./accept-queue";
import type { OriginalWords } from "./burned-words";
import { resolveCaptions, sameCaptions, type ResolvedCaptions } from "./captions";
import { totalSeconds, type Clip } from "./clips";
import { clampHookSeconds, placementOf, samePlacement, type HookPlacement } from "./hook-placement";
import { DEFAULT_HOOK_STYLE, hookStyleOf, isDefaultHookStyle, sameHookStyle, type HookStyle, type TextPalette } from "./text-style";
import { inFirstReview } from "./stores/refusals";
import type { CloudClip, CloudRender, CutText, CutVersion, CutVoice, PlaybackAudio, QueuedAccept, UploadedCut } from "./stores/types";

/** A render still in flight after this long counts as failed (cleared on the next save; shown as failed on read). */
export const RENDER_TIMEOUT_MS = 30 * 60 * 1000;
export const RENDER_TOO_LONG = "Your edit took too long to render.";
export const RENDERING_NOW = "Your edit is still rendering. Wait for it to finish, then try again.";
export const ACCEPT_ALREADY_IN = "Your accept is already in. The cut moves to Final review when the new video is ready.";

const round = (n: number) => Math.round(n * 1000) / 1000;

export const toClip = (c: CloudClip): Clip => ({
  file: c.assetId,
  in: c.in,
  dur: c.dur,
  speed: c.speed,
  ...(c.cropX === undefined ? {} : { cropX: c.cropX }),
  ...(c.sound ? { sound: true } : {}),
});

export const fromClip = (c: Clip): CloudClip => ({
  assetId: c.file.toLowerCase(),
  in: round(c.in),
  dur: round(c.dur),
  speed: round(c.speed),
  ...(c.cropX === undefined || c.cropX === null ? {} : { cropX: round(c.cropX) }),
  ...(c.sound ? { sound: true } : {}),
});

const key = (c: CloudClip) => [c.assetId.toLowerCase(), round(c.in), round(c.dur), round(c.speed), c.cropX === undefined ? "" : round(c.cropX), c.sound ? 1 : 0, c.lut ?? ""].join("|");

/** The same shots in the same order (to the millisecond). */
export function sameClips(a: readonly CloudClip[], b: readonly CloudClip[]): boolean {
  return a.length === b.length && a.every((c, i) => key(c) === key(b[i]));
}

/** Seconds the declared video length may differ from the shots' timeline: rounding per shot plus a little drift. */
export const timelineTolerance = (clipCount: number, seconds: number): number => 0.5 + clipCount / 30 + 0.02 * seconds;

/** Whether the shots add up to the video's length, within the tolerance. */
export function timelineMatches(clips: readonly CloudClip[], seconds: number): boolean {
  return Math.abs(totalSeconds(clips.map(toClip)) - seconds) <= timelineTolerance(clips.length, seconds);
}

/** The cut has a cloud clip list: Edit clips and notes pinned to clips work on it from the library. */
export const hasCloudClips = (cut: Pick<UploadedCut, "clips">): boolean => Boolean(cut.clips?.list?.length);

/** The render in flight that still counts (less than 30 minutes old), or null. */
export function liveRender(cut: Pick<UploadedCut, "clips">, now: Date): CloudRender | null {
  const r = cut.clips?.render;
  if (!r) return null;
  const at = Date.parse(r.requestedAt);
  return Number.isFinite(at) && now.getTime() - at < RENDER_TIMEOUT_MS ? r : null;
}

/** The accept queued on the cut that still counts (lib/reels/accept-queue.ts), or null. */
export const queuedAccept = (cut: Pick<UploadedCut, "clips">, now: Date): QueuedAccept | null => pendingQueue(cut.clips?.queuedAccept, liveRender(cut, now), now);

/** The cut was accepted and is being finished in the background: an accepted render in flight, or a queued accept. */
export const acceptFinishing = (cut: Pick<UploadedCut, "clips">, now: Date): boolean => finishing(liveRender(cut, now), cut.clips?.queuedAccept, now);

/** A render was recorded but is older than 30 minutes: it counts as failed. */
export const renderTimedOut = (cut: Pick<UploadedCut, "clips">, now: Date): boolean => Boolean(cut.clips?.render) && !liveRender(cut, now);

/** The look of burned or wanted text: the defaults (7, yellow, 88 wide) for whatever it does not say. */
export const textStyleOf = (t: Pick<CutText, "size" | "color" | "width">): HookStyle => hookStyleOf({ hookSize: t.size, hookColor: t.color, hookWidth: t.width });

/** Opening text to burn: the words, placement and look, the look only stored where it is not the default. */
export function cutText(value: string, placement: HookPlacement, style: HookStyle = DEFAULT_HOOK_STYLE): CutText {
  const text: CutText = { value, seconds: placement.seconds, x: placement.x, y: placement.y };
  if (style.size !== DEFAULT_HOOK_STYLE.size) text.size = style.size;
  if (style.color !== DEFAULT_HOOK_STYLE.color) text.color = style.color;
  if (style.width !== DEFAULT_HOOK_STYLE.width) text.width = style.width;
  return text;
}

/**
 * The opening text in the cut's current video, as far as the app knows: what a cloud render burned in (`clips.burned`),
 * else `hookBurned` at the stored placement in the house look (the only look the editor's own renders have), else none.
 */
export function burnedTextOf(cut: Pick<UploadedCut, "clips" | "hookBurned" | "hookSeconds" | "hookPos" | "seconds">): CutText | null {
  if (cut.clips?.burned) return cut.clips.burned;
  if (!cut.hookBurned) return null;
  return { value: cut.hookBurned, ...placementOf(cut, cut.seconds) };
}

/** Whether the text wanted on the video (null for none) differs from what is in it: other words, or the same words moved, timed, sized, coloured or wrapped to another width. */
export function textDiffers(wanted: CutText | null, burned: CutText | null): boolean {
  if ((wanted?.value ?? "") !== (burned?.value ?? "")) return true;
  return Boolean(wanted && burned && (!samePlacement(wanted, burned) || !sameHookStyle(textStyleOf(wanted), textStyleOf(burned))));
}

/** Whether burned text has a look other than the house one (an older render service would draw it wrong). */
export const styledText = (t: CutText | null | undefined): boolean => Boolean(t) && !isDefaultHookStyle(textStyleOf(t!));

/**
 * What a clip edit renders besides the clips: the text burned in now (timed to fit the new length), the voice-over in the
 * video, and the cut's captions worked out again for the new list (lines follow their shots; nothing to move by hand).
 */
export function carriedExtras(cut: Pick<UploadedCut, "clips" | "captions">, list: readonly CloudClip[], palette?: TextPalette): { text: CutText | null; voice: CutVoice | null; captions: ResolvedCaptions | null } {
  const burned = cut.clips?.burned;
  const text = burned ? { ...burned, seconds: clampHookSeconds(burned.seconds, totalSeconds(list.map(toClip))) } : null;
  return { text, voice: cut.clips?.voice ?? null, captions: resolveCaptions(cut.captions, list, palette) };
}

/** What the view says about rendering: since when, and why the last one failed. */
export function renderState(cut: Pick<UploadedCut, "clips">, now: Date): { rendering: string | null; renderError: string | null } {
  const live = liveRender(cut, now);
  if (live) return { rendering: live.requestedAt, renderError: null };
  if (renderTimedOut(cut, now)) return { rendering: null, renderError: RENDER_TOO_LONG };
  if (queueStalled(cut.clips?.queuedAccept, live, now)) return { rendering: null, renderError: ACCEPT_NOT_FINISHED };
  const last = cut.clips?.lastRender;
  return { rendering: null, renderError: last && !last.ok ? last.error ?? "Your edit could not be rendered." : null };
}

/** Every asset the cut's shots use or used (current list, the original, a render in flight): the footage it may use. */
export function assetIdsOf(cut: Pick<UploadedCut, "clips">): string[] {
  const c = cut.clips;
  if (!c) return [];
  return [...new Set([...c.list, ...(c.original?.list ?? []), ...(c.render?.list ?? [])].map((x) => x.assetId.toLowerCase()))];
}

export interface RowState {
  cut: UploadedCut;
  history: CutVersion[];
  version: number;
}

/** The words in the cut's video now, to keep with the original. */
function wordsOf(cut: UploadedCut): OriginalWords {
  return {
    ...(cut.hookBurned ? { hookBurned: cut.hookBurned } : {}),
    ...(cut.clips?.burned ? { burned: cut.clips.burned } : {}),
    ...(cut.clips?.burnedCaptions ? { burnedCaptions: cut.clips.burnedCaptions } : {}),
  };
}

/** The cut's current video goes to `history` (both files when the finished one differs). */
function retire(cut: UploadedCut, history: CutVersion[], version: number, now: Date): void {
  if (cut.preview) history.push({ version, key: cut.preview, mediaId: cut.mediaId ?? null, replacedAt: now.toISOString() });
  if (cut.final && cut.final !== cut.preview) history.push({ version, key: cut.final, mediaId: cut.finalMediaId ?? null, replacedAt: now.toISOString() });
}

/**
 * Pure: the row after the render in flight landed as `key` (counted by media row `mediaId`). The old video goes to
 * history, preview and final both become the new file, version + 1, the first edit keeps what the uploader made as
 * `original`, the list becomes the rendered one, the light trim is dropped (it was made on the old video). The text and
 * voice-over the render carried become `clips.burned` / `clips.voice` (dropped when it carried none). A clip edit keeps
 * the review state (notes, caption, stage, the reviewer's opening text). A render started by Accept also makes its
 * text the cut's opening text (`hook` = `hookBurned`, placement stored), sets the mode from the voice-over, and moves
 * the cut to Final review (unless it was sent back meanwhile). An accept queued on this render is kept, stamped
 * `landedAt` (lib/reels/accept-queue.ts), so the callback starts the accept render; any other queue is dropped.
 */
export function landRender(input: RowState, done: { key: string; mediaId: string; seconds: number; computeSeconds: number | null; now: Date }): RowState {
  const cut: UploadedCut = structuredClone(input.cut);
  const clips = cut.clips;
  const render = clips?.render;
  if (!clips || !render) throw new Error("no render in flight");
  const history = [...input.history];
  const oldKey = cut.preview;
  retire(cut, history, input.version, done.now);
  const seconds = Math.round(done.seconds * 100) / 100;
  const text = render.text ?? null;
  const voice = render.voice ?? null;
  const captions = render.captions ?? null;
  const { burned: _burned, voice: _voice, burnedCaptions: _captions, queuedAccept: queued, ...kept } = clips;
  // An accept queued on this render waits for it: stamped, so the render callback starts the accept render now.
  const stillQueued = !render.accept && inFirstReview(cut.stage) && !cut.changesRequested ? landedQueue(queued, render.jobId, done.now) : null;
  cut.clips = {
    ...kept,
    list: render.list,
    original: clips.original ?? { list: clips.list, key: oldKey, seconds: cut.seconds, ...wordsOf(input.cut) },
    render: null,
    lastRender: { at: done.now.toISOString(), jobId: render.jobId, ok: true, computeSeconds: done.computeSeconds },
    ...(text ? { burned: text } : {}),
    ...(voice ? { voice } : {}),
    ...(captions ? { burnedCaptions: captions } : {}),
    ...(stillQueued ? { queuedAccept: stillQueued } : {}),
  };
  if (render.accept) {
    cut.hookBurned = text?.value ?? "";
    cut.hook = cut.hookBurned;
    if (text) {
      cut.hookSeconds = text.seconds;
      cut.hookPos = { x: text.x, y: text.y };
      const style = textStyleOf(text);
      cut.hookSize = style.size;
      cut.hookColor = style.color;
      cut.hookWidth = style.width;
    }
    if (voice) cut.mode = "voice";
    else if (clips.voice) cut.mode = "music";
    if (inFirstReview(cut.stage) && !cut.changesRequested) cut.stage = "final_review";
  }
  cut.preview = done.key;
  cut.final = done.key;
  cut.mediaId = done.mediaId;
  delete cut.finalMediaId;
  cut.seconds = seconds;
  if (cut.coverAt !== undefined && cut.coverAt > seconds) {
    cut.coverAt = 0;
    delete cut.coverConfirmedAt;
  }
  delete cut.edits;
  return { cut, history, version: input.version + 1 };
}

/**
 * Pure: the cut after the render in flight failed: the old video stays, the error is recorded for the view. An accept
 * queued on it is dropped (the cut is back in Review and edit; the reviewer's choices stay on the cut).
 */
export function failRender(cut: UploadedCut, error: string, computeSeconds: number | null, now: Date): UploadedCut {
  const next: UploadedCut = structuredClone(cut);
  const render = next.clips?.render;
  if (!next.clips || !render) return next;
  const { queuedAccept: _queued, ...clips } = next.clips;
  next.clips = { ...clips, render: null, lastRender: { at: now.toISOString(), jobId: render.jobId, ok: false, computeSeconds, error: error.slice(0, 300) } };
  return next;
}

/**
 * Pure: the row after "Back to the original cut": the uploader's list and video come back (no render), the edited
 * video goes to history, version + 1. The original key's own history entry is taken out (it is current again). Text,
 * captions and a voice-over a cloud render added are gone with the edited video; the words the uploader's own video
 * had in it (`original`) are recorded as in the video again.
 */
export function revertToOriginal(input: RowState, now: Date): RowState {
  const cut: UploadedCut = structuredClone(input.cut);
  const original = cut.clips?.original;
  if (!cut.clips || !original) throw new Error("this cut has not been edited");
  const restored = input.history.find((h) => h.key === original.key);
  const history = input.history.filter((h) => h.key !== original.key);
  retire(cut, history, input.version, now);
  // The uploader's video has none of what a cloud render added, only the words it was uploaded with.
  const { original: _o, burned, voice: _v, burnedCaptions: _c, queuedAccept: _q, ...rest } = cut.clips;
  cut.clips = {
    ...rest,
    list: original.list,
    render: null,
    ...(original.burned ? { burned: original.burned } : {}),
    ...(original.burnedCaptions ? { burnedCaptions: original.burnedCaptions } : {}),
  };
  if (original.hookBurned !== undefined) cut.hookBurned = original.hookBurned;
  else if (burned) cut.hookBurned = "";
  cut.preview = original.key;
  cut.final = original.key;
  if (restored?.mediaId) cut.mediaId = restored.mediaId;
  else delete cut.mediaId;
  delete cut.finalMediaId;
  cut.seconds = original.seconds;
  if (cut.coverAt !== undefined && cut.coverAt > original.seconds) {
    cut.coverAt = 0;
    delete cut.coverConfirmedAt;
  }
  delete cut.edits;
  return { cut, history, version: input.version + 1 };
}

/**
 * The audio a render plays under the shots: the cut's sound bed when it has one; otherwise the audio of the video as
 * it was uploaded (the original once an edit has landed, else the current one), never a later render, so music runs
 * from 0 and nothing compounds across edits.
 */
export function renderAudioKey(cut: Pick<UploadedCut, "clips" | "preview">): string | null {
  return cut.clips?.bed?.key ?? cut.clips?.original?.key ?? (cut.preview || null);
}

/**
 * The file behind a live preview's `audio` / `voice` (media route): what a render started now would play. `audio` is
 * renderAudioKey. `voice` is the voice-over of the render in flight if there is one (its own, or none), else the one in
 * the current video. Null when the cut has no cloud clips or no such file.
 */
export function playbackAudioKey(cut: Pick<UploadedCut, "clips" | "preview">, which: PlaybackAudio, now: Date): string | null {
  if (!hasCloudClips(cut)) return null;
  if (which === "audio") return renderAudioKey(cut);
  const live = liveRender(cut, now);
  return (live ? live.voice : cut.clips?.voice)?.key ?? null;
}

/**
 * Whether what the reviewer wants on the video (a voice-over taken, the opening text, the captions) differs from what a
 * render in flight carries, so accepting needs another render. A voice-over in that render counts: accepting with No
 * voice-over takes it out.
 */
export function needsOtherRender(
  burned: { text?: CutText | null; voice?: unknown; captions?: ResolvedCaptions | null },
  want: { voice: boolean; text: CutText | null; captions: ResolvedCaptions | null },
): boolean {
  return want.voice || Boolean(burned.voice) || textDiffers(want.text, burned.text ?? null) || !sameCaptions(want.captions, burned.captions ?? null);
}
