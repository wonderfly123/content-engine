/**
 * Voice-over and opening text on the live site, for a cut uploaded with its library clip list (`cut.clips`) and no
 * local files here. Renders are always made from the source clips, so text never compounds:
 *
 *   startVoiceUpload -> POST /api/reels/voice: checks the cut, records `clips.voiceUpload` under the row lock (a newer
 *                       one replaces an older one) and gives the browser an hour-long link to PUT the recording straight
 *                       to R2 (a request to the app is capped near 4.5 MB). The key is built here from the row's own
 *                       workspace and id; the browser never names one.
 *   acceptCloudCut   -> Accept (lib/reels/stores/review.ts acceptCut): when the reviewer chose a voice-over, the
 *                       opening text (or its placement, size or colour) differs from what is in the video, or the
 *                       cut's captions (worked out for the current clips, with their style and on/off) differ from the
 *                       ones burned in, the recording is checked on R2 and the current clip list is rendered with all
 *                       of them in one go (lib/reels/cloud-render.ts startRender, `accept`). The cut leaves Review
 *                       and edit at once (`finishing` on the view) and is ready in Final review when it lands. Returns
 *                       null when nothing needs rendering: accept then goes on as before.
 *   acceptDuringRender -> Accept while a clip edit renders: never waits (the render is marked accepted, or the accept is
 *                       queued on it, lib/reels/accept-queue.ts).
 *
 * If the render fails the old video stays, the reviewer's opening text and placement stay saved, and the recording is
 * not reused: the screen asks for a new take. Errors are plain sentences.
 */
import { storageRoom } from "@/lib/limits/storage";
import { buildReelVoiceKey, voiceContentType } from "@/lib/storage/keys";
import { headObject, presignPut } from "@/lib/storage/r2";
import { clipAssets } from "./cloud-assets";
import { resolveCaptions, sameCaptions } from "./captions";
import { acceptFinishing, burnedTextOf, cutText, hasCloudClips, liveRender, needsOtherRender, queuedAccept, sameClips, textDiffers, ACCEPT_ALREADY_IN, RENDERING_NOW } from "./cloud-clips";
import { startRender } from "./cloud-render";
import { parseHookPlacement, placementOf } from "./hook-placement";
import { getUploadedRow, updateUploadedCut, type ReelCutRow } from "./stores/cloud";
import { NEEDS_LOCAL, NO_CLIP_LIST_EXTRAS, inFirstReview } from "./stores/refusals";
import { isPictureKind, type CloudClip, type CutScope, type CutText, type CutVoice, type ReelCutView, type UploadedCut } from "./stores/types";
import { brandTextPalette } from "./brand-text-color";
import { hookStyleOf, parseHookStyle, type TextPalette } from "./text-style";

/** Largest voice-over recording accepted. */
export const MAX_VOICE_BYTES = 50 * 1024 * 1024;
/** How long the browser's upload link works. */
export const VOICE_LINK_SECONDS = 60 * 60;

export const TRIM_WITH_EXTRAS = "A trim cannot be sent with a voice-over or new opening text for this cut. Use Edit clips to change the cut, then accept.";
export const RECORDING_MISSING = "Your recording did not arrive. Record it again.";
export const RECORDING_BROKEN = "Your recording did not arrive whole. Record it again.";
export { ACCEPT_ALREADY_IN };
export const RECORDING_IN_FORM = "This cut's recording is uploaded on its own first. Reload the page and record it again.";

/** Throws when the cut cannot be accepted with a voice-over or opening text from the cloud at all (accepted already, or not that kind of cut). */
function refuseAccepting(cut: UploadedCut, now: Date): void {
  if (isPictureKind(cut.kind)) throw new Error(NEEDS_LOCAL.pictureEdit);
  if (!hasCloudClips(cut)) throw new Error(NO_CLIP_LIST_EXTRAS);
  if (!inFirstReview(cut.stage)) throw new Error("this cut is not waiting for review");
  if (acceptFinishing(cut, now)) throw new Error(ACCEPT_ALREADY_IN);
}

/** Throws when an accept render cannot start now: as refuseAccepting, and nothing may be rendering. */
function refuseExtras(cut: UploadedCut, now: Date): void {
  refuseAccepting(cut, now);
  if (liveRender(cut, now)) throw new Error(RENDERING_NOW);
}

export interface VoiceUploadStarted {
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
}

/** Records where the browser will put the recording and returns the link for it. */
export async function startVoiceUpload(scope: CutScope, ref: string, input: { contentType: string; sizeBytes: number }, by: string): Promise<VoiceUploadStarted> {
  const contentType = voiceContentType(input.contentType);
  if (!contentType) throw new Error("Your recording is in a format that cannot be kept. Try another browser.");
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 1) throw new Error("Your recording is empty. Record it again.");
  if (input.sizeBytes > MAX_VOICE_BYTES) throw new Error("Your recording is over 50 MB. Record a shorter take.");
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  // While a clip edit renders a take can still be recorded: an accept then waits for that render (acceptDuringRender).
  refuseAccepting(row.cut, new Date());
  const room = await storageRoom(row.workspaceId);
  if (room.full || room.usedBytes + input.sizeBytes > room.limitBytes) throw new Error("This organization is out of storage, so the recording cannot be kept. Archive or delete files, then try again.");

  const key = buildReelVoiceKey({ workspaceId: row.workspaceId, rowId: row.id, version: row.version, contentType });
  // The link first: a storage problem refuses before anything is recorded.
  const uploadUrl = presignPut(key, VOICE_LINK_SECONDS);
  await updateUploadedCut(scope, ref, (c) => {
    refuseAccepting(c, new Date());
    c.clips = { ...c.clips!, voiceUpload: { key, sizeBytes: input.sizeBytes, contentType, startedAt: new Date().toISOString(), by } };
  });
  return { uploadUrl, uploadHeaders: { "Content-Type": contentType } };
}

/** What accept was sent (lib/reels/stores/review.ts AcceptInput, without the local recording's bytes). */
export interface CloudAcceptInput {
  keep: unknown[] | null;
  voice: boolean;
  hook: string;
  placement: { seconds: number; x: number; y: number } | null;
  /** The opening text's size, colour name and box width as sent (checked here); null when not sent: the stored choice stays. */
  style?: { size: number; color: string; width?: number } | null;
  /** A recording sent in the accept form: never used for a cloud cut. */
  audio: unknown;
}

/**
 * Accept for a cloud-clips cut without local files here. Starts the render and returns the cut (`rendering`), or null
 * when the video already has what the reviewer chose (accept then goes on as before).
 */
/** The opening text the reviewer chose as the render would burn it (null for none), with its placement and look, and the brand's palette. */
async function wantedText(scope: CutScope, row: ReelCutRow, input: Pick<CloudAcceptInput, "hook" | "placement" | "style">) {
  const placement = parseHookPlacement(input.placement, row.cut.seconds) ?? placementOf(row.cut, row.cut.seconds);
  const palette: TextPalette = await brandTextPalette(scope.brandId, scope.slug);
  const stored = hookStyleOf(row.cut, palette);
  const style = parseHookStyle(input.style, stored.width) ?? stored;
  const wanted: CutText | null = input.hook ? cutText(input.hook, placement, style) : null;
  return { placement, palette, style, wanted };
}

/** The reviewer's text choice kept on the cut, whatever happens to the render, and the review state an accept clears. */
function keepChoice(c: UploadedCut, input: CloudAcceptInput, placement: { seconds: number; x: number; y: number }, style: { size: number; color: string; width: number }): void {
  c.hook = input.hook;
  c.hookSeconds = placement.seconds;
  c.hookPos = { x: placement.x, y: placement.y };
  c.hookSize = style.size;
  c.hookColor = style.color;
  c.hookWidth = style.width;
  c.changesRequested = false;
  c.note = "";
  delete c.clipNotes;
  delete c.edits;
}

/** The recording the browser uploaded for this cut, checked on R2 (whole and the size it said), as a render plays it. */
export async function checkedRecording(cut: UploadedCut): Promise<CutVoice> {
  const upload = cut.clips?.voiceUpload;
  if (!upload) throw new Error(RECORDING_MISSING);
  const head = await headObject(upload.key);
  if (!head) throw new Error(RECORDING_MISSING);
  if (head.size !== upload.sizeBytes || head.size === 0) throw new Error(RECORDING_BROKEN);
  return { key: upload.key, sizeBytes: upload.sizeBytes, contentType: upload.contentType };
}

/** Each shot's library original by lowercase asset id, for a render of `list`; a plain sentence when one has left the library. */
export async function renderOriginals(scope: CutScope, list: CloudClip[]): Promise<Map<string, string>> {
  const found = await clipAssets(scope, list.map((c) => c.assetId));
  const missing = list.findIndex((c) => !found.has(c.assetId.toLowerCase()));
  if (missing >= 0) throw new Error(`Clip ${missing + 1} is no longer in this brand's library, so the cut cannot be rendered. Send it back with a note instead.`);
  return new Map([...found].map(([id, a]) => [id, a.originalKey]));
}

/**
 * Accept while a clip edit is rendering: it never waits. When what the reviewer wants on the video (no voice-over, the
 * opening text and the captions) is already what that render carries, the live render is marked `accept` under the row
 * lock: when it lands the cut moves to Final review (lib/reels/cloud-clips.ts landRender). Otherwise the accept is queued
 * on the cut against that render (`clips.queuedAccept`, lib/reels/accept-queue.ts) with the text and the checked
 * recording: when the render lands, the accept render starts with them (lib/reels/cloud-accept-queue.ts). Either way the
 * reviewer's choices are kept on the cut, and the cut leaves Review and edit at once (`finishing`).
 * A trim is not offered for a cut with clips, so none is looked at.
 */
export async function acceptDuringRender(scope: CutScope, ref: string, row: ReelCutRow, input: CloudAcceptInput, admin: boolean, ctx: { by: string; origin?: string | null; check?: (cut: UploadedCut) => void }): Promise<ReelCutView> {
  if (input.audio) throw new Error(RECORDING_IN_FORM);
  const at = new Date();
  const live = liveRender(row.cut, at);
  if (!live) throw new Error(RENDERING_NOW);
  if (live.accept || queuedAccept(row.cut, at)) throw new Error(ACCEPT_ALREADY_IN);
  const { placement, palette, style, wanted } = await wantedText(scope, row, input);
  const captions = resolveCaptions(row.cut.captions, live.list, palette);
  const queue = needsOtherRender(live, { voice: input.voice, text: wanted, captions });
  // The recording is checked now, so a missing one is said at once; the accept render plays it when the edit lands.
  const voice = queue && input.voice ? await checkedRecording(row.cut) : null;
  return updateUploadedCut(scope, ref, (c) => {
    ctx.check?.(c);
    const now = new Date();
    const current = liveRender(c, now);
    if (!current || current.jobId !== live.jobId) throw new Error("The new video just finished. Press Accept again.");
    if (current.accept || queuedAccept(c, now)) throw new Error(ACCEPT_ALREADY_IN);
    if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
    if (queue) {
      if (voice && c.clips?.voiceUpload?.key !== voice.key) throw new Error("A newer recording was started. Accept again.");
      c.clips = { ...c.clips!, queuedAccept: { afterJob: live.jobId, at: now.toISOString(), by: ctx.by, slug: scope.slug, origin: ctx.origin ?? null, text: wanted, voice } };
    } else {
      if (!sameCaptions(resolveCaptions(c.captions, current.list, palette), captions)) throw new Error("The captions changed meanwhile. Accept again.");
      c.clips = { ...c.clips!, render: { ...current, accept: true } };
    }
    keepChoice(c, input, placement, style);
  }, admin);
}

/** What Accept would render for a cut with cloud clips (acceptPlan): the reviewer's text with its placement and look, the captions, and whether the video differs from that at all. */
export interface AcceptPlan {
  placement: { seconds: number; x: number; y: number };
  palette: TextPalette;
  style: { size: number; color: string; width: number };
  /** The opening text to burn in, or null for none. */
  wanted: CutText | null;
  /** The cut's saved captions worked out for its current clips, or null for none. */
  captions: ReturnType<typeof resolveCaptions>;
  /** The current video lacks something of it (text, voice-over in or out, captions): accepting renders. */
  needed: boolean;
}

/**
 * What Accept renders for the reviewer's choices, decided once for Accept (acceptCloudCut) and for Download
 * (lib/reels/cloud-download.ts), so the two can never differ.
 */
export async function acceptPlan(scope: CutScope, row: ReelCutRow, input: Pick<CloudAcceptInput, "voice" | "hook" | "placement" | "style">): Promise<AcceptPlan> {
  const { placement, palette, style, wanted } = await wantedText(scope, row, input);
  const textChange = textDiffers(wanted, burnedTextOf(row.cut));
  // A voice-over already in the video is taken out by accepting with No voice-over.
  const voiceChange = input.voice || Boolean(row.cut.clips?.voice);
  // The captions as they are saved now, on the current clips, against the ones in the video (none on an uploaded video).
  const captions = resolveCaptions(row.cut.captions, row.cut.clips!.list, palette);
  const captionsChange = !sameCaptions(captions, row.cut.clips?.burnedCaptions);
  return { placement, palette, style, wanted, captions, needed: textChange || voiceChange || captionsChange };
}

export async function acceptCloudCut(scope: CutScope, ref: string, row: ReelCutRow, input: CloudAcceptInput, admin: boolean, ctx: { by: string; origin?: string | null; check?: (cut: UploadedCut) => void }): Promise<ReelCutView | null> {
  if (input.audio) throw new Error(RECORDING_IN_FORM);
  const { placement, palette, style, wanted, captions, needed } = await acceptPlan(scope, row, input);
  if (!needed) return null;
  if (input.keep) throw new Error(TRIM_WITH_EXTRAS);

  const voice = input.voice ? await checkedRecording(row.cut) : null;
  const list = row.cut.clips!.list;

  return startRender(scope, ref, {
    row,
    list,
    originals: await renderOriginals(scope, list),
    text: wanted,
    voice,
    captions,
    accept: true,
    by: ctx.by,
    change: (c, at) => {
      ctx.check?.(c);
      refuseExtras(c, at);
      if (!sameClips(c.clips!.list, list) || c.preview !== row.cut.preview) throw new Error("the clips changed; reload and try again");
      if (!sameCaptions(resolveCaptions(c.captions, list, palette), captions)) throw new Error("The captions changed meanwhile. Accept again.");
      if (voice && c.clips?.voiceUpload?.key !== voice.key) throw new Error("A newer recording was started. Accept again.");
      // The reviewer's choice is kept whatever happens to the render, so a failed one can be accepted again.
      keepChoice(c, input, placement, style);
      const { voiceUpload: _taken, queuedAccept: _stale, ...clips } = c.clips!;
      c.clips = clips;
    },
  }, admin, ctx.origin);
}
