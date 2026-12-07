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
 *                       of them in one go (lib/reels/cloud-render.ts startRender, `accept`). The cut stays in Review
 *                       and edit while it renders and moves to Final review when it lands. Returns null when nothing
 *                       needs rendering: accept then goes on as before.
 *
 * If the render fails the old video stays, the reviewer's opening text and placement stay saved, and the recording is
 * not reused: the screen asks for a new take. Errors are plain sentences.
 */
import { storageRoom } from "@/lib/limits/storage";
import { buildReelVoiceKey, voiceContentType } from "@/lib/storage/keys";
import { headObject, presignPut } from "@/lib/storage/r2";
import { clipAssets } from "./cloud-assets";
import { resolveCaptions, sameCaptions } from "./captions";
import { burnedTextOf, cutText, hasCloudClips, liveRender, sameClips, textDiffers, RENDERING_NOW } from "./cloud-clips";
import { startRender } from "./cloud-render";
import { parseHookPlacement, placementOf } from "./hook-placement";
import { getUploadedRow, updateUploadedCut, type ReelCutRow } from "./stores/cloud";
import { NEEDS_LOCAL, NO_CLIP_LIST_EXTRAS, inFirstReview } from "./stores/refusals";
import { isPictureKind, type CutScope, type CutText, type CutVoice, type ReelCutView, type UploadedCut } from "./stores/types";
import { brandTextPalette } from "./brand-text-color";
import { hookStyleOf, parseHookStyle } from "./text-style";

/** Largest voice-over recording accepted. */
export const MAX_VOICE_BYTES = 50 * 1024 * 1024;
/** How long the browser's upload link works. */
export const VOICE_LINK_SECONDS = 60 * 60;

export const TRIM_WITH_EXTRAS = "A trim cannot be sent with a voice-over or new opening text for this cut. Use Edit clips to change the cut, then accept.";
export const RECORDING_MISSING = "Your recording did not arrive. Record it again.";
export const RECORDING_BROKEN = "Your recording did not arrive whole. Record it again.";
export const RECORDING_IN_FORM = "This cut's recording is uploaded on its own first. Reload the page and record it again.";

/** Throws when the cut cannot take a voice-over or opening text from the cloud now. */
function refuseExtras(cut: UploadedCut, now: Date): void {
  if (isPictureKind(cut.kind)) throw new Error(NEEDS_LOCAL.pictureEdit);
  if (!hasCloudClips(cut)) throw new Error(NO_CLIP_LIST_EXTRAS);
  if (!inFirstReview(cut.stage)) throw new Error("this cut is not waiting for review");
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
  refuseExtras(row.cut, new Date());
  const room = await storageRoom(row.workspaceId);
  if (room.full || room.usedBytes + input.sizeBytes > room.limitBytes) throw new Error("This organization is out of storage, so the recording cannot be kept. Archive or delete files, then try again.");

  const key = buildReelVoiceKey({ workspaceId: row.workspaceId, rowId: row.id, version: row.version, contentType });
  // The link first: a storage problem refuses before anything is recorded.
  const uploadUrl = presignPut(key, VOICE_LINK_SECONDS);
  await updateUploadedCut(scope, ref, (c) => {
    refuseExtras(c, new Date());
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
export async function acceptCloudCut(scope: CutScope, ref: string, row: ReelCutRow, input: CloudAcceptInput, admin: boolean, ctx: { by: string; origin?: string | null }): Promise<ReelCutView | null> {
  if (input.audio) throw new Error(RECORDING_IN_FORM);
  const placement = parseHookPlacement(input.placement, row.cut.seconds) ?? placementOf(row.cut, row.cut.seconds);
  const palette = await brandTextPalette(scope.brandId, scope.slug);
  const stored = hookStyleOf(row.cut, palette);
  const style = parseHookStyle(input.style, stored.width) ?? stored;
  const wanted: CutText | null = input.hook ? cutText(input.hook, placement, style) : null;
  const textChange = textDiffers(wanted, burnedTextOf(row.cut));
  // A voice-over already in the video is taken out by accepting with No voice-over.
  const voiceChange = input.voice || Boolean(row.cut.clips?.voice);
  // The captions as they are saved now, on the current clips, against the ones in the video (none on an uploaded video).
  const captions = resolveCaptions(row.cut.captions, row.cut.clips!.list, palette);
  const captionsChange = !sameCaptions(captions, row.cut.clips?.burnedCaptions);
  if (!textChange && !voiceChange && !captionsChange) return null;
  if (input.keep) throw new Error(TRIM_WITH_EXTRAS);

  let voice: CutVoice | null = null;
  if (input.voice) {
    const upload = row.cut.clips?.voiceUpload;
    if (!upload) throw new Error(RECORDING_MISSING);
    const head = await headObject(upload.key);
    if (!head) throw new Error(RECORDING_MISSING);
    if (head.size !== upload.sizeBytes || head.size === 0) throw new Error(RECORDING_BROKEN);
    voice = { key: upload.key, sizeBytes: upload.sizeBytes, contentType: upload.contentType };
  }

  const list = row.cut.clips!.list;
  const found = await clipAssets(scope, list.map((c) => c.assetId));
  const missing = list.findIndex((c) => !found.has(c.assetId.toLowerCase()));
  if (missing >= 0) throw new Error(`Clip ${missing + 1} is no longer in this brand's library, so the cut cannot be rendered. Send it back with a note instead.`);

  return startRender(scope, ref, {
    row,
    list,
    originals: new Map([...found].map(([id, a]) => [id, a.originalKey])),
    text: wanted,
    voice,
    captions,
    accept: true,
    by: ctx.by,
    change: (c, at) => {
      refuseExtras(c, at);
      if (!sameClips(c.clips!.list, list) || c.preview !== row.cut.preview) throw new Error("the clips changed; reload and try again");
      if (!sameCaptions(resolveCaptions(c.captions, list, palette), captions)) throw new Error("The captions changed meanwhile. Accept again.");
      if (voice && c.clips?.voiceUpload?.key !== voice.key) throw new Error("A newer recording was started. Accept again.");
      // The reviewer's choice is kept whatever happens to the render, so a failed one can be accepted again.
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
      const { voiceUpload: _taken, ...clips } = c.clips!;
      c.clips = clips;
    },
  }, admin, ctx.origin);
}
