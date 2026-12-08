/**
 * Cloud jobs for a teammate's local Claude Code ("builder"): ffmpeg and transcription done on the Cloudflare render
 * service instead of a 16 GB laptop (workers/render). The builder starts a job, the app answers with its id at once, and
 * the builder polls get_cloud_job (lib/builder/job-state.ts); no callback, no database row. Files go under
 * `builder/<workspaceId>/<brandId>/<jobId>/` (lib/storage/keys.ts), the job's owner is the brand id, and every check at the
 * boundary is a plain sentence (AccessError).
 *
 *   startAudioUpload    a music track or voice-over from the builder's disk -> audio_id + a link to PUT it to
 *   startPreviewRender  a cut from this brand's library clips (the finish_cut_upload shape, plus a grade per shot), with
 *                       music, a voice-over, opening text and captions -> render_id. The job always asks for the sound
 *                       bed and, unless told not to, a report (black frames, frozen frames, loudness, contact sheets).
 *                       Every shot gets links to its place in the shot cache (lib/builder/shot-cache.ts), so a render
 *                       after a small change grades only the shots that changed.
 *   startTranscribe     the words in a library clip (seconds from..to) or in a finished render -> transcribe_id
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { clipAssets } from "@/lib/reels/cloud-assets";
import { brandTextPalette } from "@/lib/reels/brand-text-color";
import { resolveCaptions, shotsOfClips } from "@/lib/reels/captions";
import { cutText, toClip } from "@/lib/reels/cloud-clips";
import { clampHookPos, clampHookSeconds, DEFAULT_HOOK_PLACEMENT } from "@/lib/reels/hook-placement";
import { jobCaptions, jobText } from "@/lib/reels/render-job";
import { checkUploadCaptions, checkUploadHook, type UploadHookInput } from "@/lib/reels/upload-text";
import { checkClipList } from "@/lib/reels/upload-clips";
import { hookStyleOf, type TextPalette } from "@/lib/reels/text-style";
import { storageRoom } from "@/lib/limits/storage";
import { postRenderJob, type RenderJob, type RenderJobClip, type TranscribeJob } from "@/lib/media/render-worker";
import { BUILDER_AUDIO_TYPES, buildBuilderAudioKey, builderAudioKeyCandidates, type BuilderAudioType } from "@/lib/storage/keys";
import { headObject, presignGet, presignPut, putObjectText } from "@/lib/storage/r2";
import { isLutName, LUT_NAMES, lutKey, type LutName } from "./luts";
import { cutSeconds, MAX_REPORT_SHOTS, planReport } from "./report-sheets";
import { SHOT_CACHE_VERSION, shotCacheKey } from "./shot-cache";
import { BUILDER_LINK_SECONDS, jobKey, MAX_AUDIO_BYTES, POLL_HINT, refuse, requireTarget, sheetFile, UUID_RE, withStorage, type BuilderScope } from "./common";

export { type BuilderScope } from "./common";

// ---- Audio uploads ----------------------------------------------------------------------------------------------

export interface AudioUploadStarted {
  audioId: string;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
  expiresAt: string;
}

const audioUploadSchema = z.object({
  contentType: z.enum(BUILDER_AUDIO_TYPES, { message: "content_type must be audio/mp4 (.m4a), audio/mpeg (.mp3) or audio/wav." }),
  sizeBytes: z.number().int("size_bytes must be the file's size in bytes.").positive("size_bytes must be the file's size in bytes.").max(MAX_AUDIO_BYTES, "The audio file is over 50 MB. Export it smaller."),
});

/** Opens an upload of one audio file (a music track or a voice-over recording) to this brand's builder area. */
export async function startAudioUpload(scope: BuilderScope, input: { contentType: unknown; sizeBytes: unknown }): Promise<AudioUploadStarted> {
  const parsed = audioUploadSchema.safeParse(input);
  if (!parsed.success) throw refuse(parsed.error.issues[0]?.message ?? "Those audio details are not valid.");
  const room = await storageRoom(scope.workspaceId);
  if (room.full) throw refuse("This organization is out of storage, so the audio cannot be uploaded. Archive or delete files in the app, then try again.");
  const audioId = randomUUID();
  const key = buildBuilderAudioKey({ workspaceId: scope.workspaceId, brandId: scope.brandId, audioId, contentType: parsed.data.contentType as BuilderAudioType });
  const uploadUrl = await withStorage(() => presignPut(key, BUILDER_LINK_SECONDS));
  return { audioId, uploadUrl, uploadHeaders: { "Content-Type": parsed.data.contentType }, expiresAt: new Date(Date.now() + BUILDER_LINK_SECONDS * 1000).toISOString() };
}

/** The key an uploaded audio id is stored at in this brand's area (the object must exist), or the refusal. */
async function uploadedAudioKey(scope: BuilderScope, audioId: string, what: string): Promise<string> {
  if (!UUID_RE.test(audioId)) throw refuse(`${what}'s audio_id must be the audio_id start_audio_upload returned.`);
  for (const key of builderAudioKeyCandidates({ workspaceId: scope.workspaceId, brandId: scope.brandId, audioId })) {
    const head = await withStorage(() => headObject(key));
    if (head && head.size > 0) return key;
  }
  throw refuse(`No audio has arrived for that audio_id (${what}). Upload it with the curl line from start_audio_upload (the link lasts an hour), then try again.`);
}

// ---- Preview renders --------------------------------------------------------------------------------------------

export interface PreviewMusic {
  /** An Epidemic Sound track (search_music); the app gets its download link. Or `audioId`, not both. */
  recordingId?: string;
  audioId?: string;
  /** Seconds into the track where the cut starts (0 to 3600, default 0). */
  start?: number;
  gainDb?: number;
  fadeOut?: number;
}

export interface PreviewInput {
  /** The finish_cut_upload clip shape, each shot with an optional `lut` (a name from LUT_NAMES). */
  clips: unknown;
  music?: PreviewMusic;
  voice?: { audioId: string };
  hook?: Partial<Record<keyof UploadHookInput, unknown>>;
  captions?: unknown;
  captionsStyle?: unknown;
  coverAt?: number;
  /** false: no report (black/freeze/loudness and contact sheets). Default true. */
  report?: boolean;
}

export interface PreviewDeps {
  /** Turns an Epidemic recording id into a download link (the tool passes the shared music path); called last, once the rest is valid. */
  recordingLink?: (recordingId: string) => Promise<string>;
}

export interface PreviewStarted {
  renderId: string;
  /** The cut's length as the render lays it out, in seconds. */
  seconds: number;
  hook: boolean;
  /** How many caption lines show in the cut (0 when none do). */
  captionLines: number;
  sheets: Array<{ sheet: number; description: string }>;
  reportSkipped: string | null;
}

const gainSchema = z.number().min(-30, "gain_db is -30 to 6.").max(6, "gain_db is -30 to 6.");
const fadeSchema = z.number().min(0, "fade_out is 0 to 5 seconds.").max(5, "fade_out is 0 to 5 seconds.");
const startSchema = z.number().min(0, "start is 0 to 3600 seconds into the track.").max(3600, "start is 0 to 3600 seconds into the track.");

/** The grade named on each shot, in order. A name that is not on the list is refused with the list. */
function lutsOf(raw: unknown): Array<LutName | undefined> {
  if (!Array.isArray(raw)) return [];
  return raw.map((c, i) => {
    const lut = c && typeof c === "object" ? (c as { lut?: unknown }).lut : undefined;
    if (lut === undefined || lut === null) return undefined;
    if (!isLutName(lut)) throw refuse(`Clip ${i + 1}: lut must be one of ${LUT_NAMES.join(", ")}.`);
    return lut;
  });
}

function checkMusic(music: PreviewMusic | undefined): void {
  if (!music) return;
  const sources = Number(Boolean(music.recordingId)) + Number(Boolean(music.audioId));
  if (sources !== 1) throw refuse("music needs exactly one of recording_id (an Epidemic Sound track from search_music) or audio_id (a file you uploaded with start_audio_upload).");
  for (const [schema, value] of [[startSchema, music.start], [gainSchema, music.gainDb], [fadeSchema, music.fadeOut]] as const) {
    const r = value === undefined ? null : schema.safeParse(value);
    if (r && !r.success) throw refuse(r.error.issues[0]!.message);
  }
}

/** The opening text for the job: placement and look as the app burns it in on Accept, in the brand's palette. */
function previewText(hook: NonNullable<ReturnType<typeof checkUploadHook>>, total: number, palette: TextPalette) {
  const placement = {
    seconds: clampHookSeconds(hook.seconds ?? DEFAULT_HOOK_PLACEMENT.seconds, total),
    ...clampHookPos(hook.pos?.x ?? DEFAULT_HOOK_PLACEMENT.x, hook.pos?.y ?? DEFAULT_HOOK_PLACEMENT.y),
  };
  const style = hookStyleOf({ hookSize: hook.size, hookColor: hook.color, hookWidth: hook.width }, palette);
  return jobText(cutText(hook.value, placement, style));
}

/**
 * The Epidemic Sound track as a file in this brand's builder audio area, keyed by its recording id (so the same track is
 * copied once per brand). The one-use download link is fetched here and the bytes go to R2, because the render service
 * may start minutes later. At most 50 MB. Returns the storage key.
 */
async function ensureEpidemicCopy(scope: BuilderScope, recordingId: string, deps: PreviewDeps): Promise<string> {
  if (!UUID_RE.test(recordingId)) throw refuse("recording_id must be a track's id from search_music.");
  const key = buildBuilderAudioKey({ workspaceId: scope.workspaceId, brandId: scope.brandId, audioId: recordingId, contentType: "audio/mpeg" });
  const have = await withStorage(() => headObject(key));
  if (have && have.size > 0) return key;
  if (!deps.recordingLink) throw refuse("Epidemic Sound music is not available here. Upload the track with start_audio_upload and pass its audio_id.");
  const link = await deps.recordingLink(recordingId);
  const failed = () => refuse("The Epidemic Sound track could not be fetched. Try again in a moment, or upload the track with start_audio_upload.");
  let bytes: Buffer;
  try {
    const res = await fetch(link, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok || !res.body) throw failed();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_AUDIO_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw refuse("That Epidemic Sound track is over 50 MB, too big to use here.");
      }
      chunks.push(value);
    }
    bytes = Buffer.concat(chunks);
    if (bytes.length === 0) throw failed();
  } catch (err) {
    throw err instanceof Error && err.name === "AccessError" ? err : failed();
  }
  const put = await fetch(await withStorage(() => presignPut(key, BUILDER_LINK_SECONDS)), { method: "PUT", body: new Uint8Array(bytes), headers: { "Content-Type": "audio/mpeg" } }).catch(() => null);
  if (!put?.ok) throw refuse("File storage did not take the Epidemic Sound track. Try again in a moment.");
  return key;
}

/**
 * Checks everything, presigns every link and sends the render. Nothing is sent (and no Epidemic Sound download is used)
 * until every check has passed.
 */
export async function startPreviewRender(scope: BuilderScope, input: PreviewInput, deps: PreviewDeps = {}): Promise<PreviewStarted> {
  const target = requireTarget();
  const luts = lutsOf(input.clips);
  // A shot may keep its own sound: the job always brings the bed back without it.
  const list = await checkClipList(scope, input.clips, true);
  const clips = list.map(toClip);
  const total = cutSeconds(clips.map((c) => ({ dur: c.dur, speed: c.speed })));
  const palette = await brandTextPalette(scope.brandId, scope.slug);

  const hook = checkUploadHook(input.hook ?? {});
  const hasCaptions = input.captions !== undefined && input.captions !== null;
  if (!hasCaptions && input.captionsStyle !== undefined && input.captionsStyle !== null) throw refuse("captions_style goes with captions. Pass captions too, or leave it out.");
  const captions = hasCaptions ? resolveCaptions(checkUploadCaptions(input.captions, input.captionsStyle, list, palette), shotsOfClips(clips), palette) : null;

  checkMusic(input.music);
  if (input.coverAt !== undefined && !(input.coverAt >= 0 && input.coverAt < total)) throw refuse(`cover_at is 0 to ${Number(total.toFixed(2))} seconds, inside the cut.`);
  const wantReport = input.report !== false;
  const plan = wantReport ? planReport(clips.map((c) => ({ dur: c.dur, speed: c.speed })), captions?.lines ?? [], input.coverAt) : null;
  if (wantReport && !plan) throw refuse(`A cut of more than ${MAX_REPORT_SHOTS} shots is too long for a report. Pass report: false, or render it in parts.`);

  const musicKey = input.music?.audioId ? await uploadedAudioKey(scope, input.music.audioId, "music") : null;
  const voiceKey = input.voice ? await uploadedAudioKey(scope, input.voice.audioId, "voice") : null;
  const found = await clipAssets(scope, list.map((c) => c.assetId));
  const room = await storageRoom(scope.workspaceId);
  if (room.full) throw refuse("This organization is out of storage, so a preview cannot be rendered. Archive or delete files, then try again.");

  // The last check that costs something: one of the person's daily Epidemic Sound downloads (not used again for a track already copied).
  let musicUrl: string | null = musicKey ? presignGet(musicKey, BUILDER_LINK_SECONDS) : null;
  if (input.music?.recordingId) musicUrl = presignGet(await ensureEpidemicCopy(scope, input.music.recordingId, deps), BUILDER_LINK_SECONDS);

  const jobId = randomUUID();
  const lutLinks = new Map<LutName, string>();
  // The content tag of each LUT used (its ETag), part of the shot cache key: a .cube re-uploaded under the same name must not reuse shots graded with the old one.
  const lutTags = new Map<LutName, string>();
  for (const name of new Set(luts.filter((l): l is LutName => Boolean(l)))) {
    const head = await withStorage(() => headObject(lutKey(name)));
    if (!head) throw refuse(`The colour grade ${name} is not in storage yet. Upload it with scripts/upload-luts.ts, or leave lut out.`);
    lutTags.set(name, head.etag ?? `size-${head.size}`);
    lutLinks.set(name, presignGet(lutKey(name), BUILDER_LINK_SECONDS));
  }
  const clipJobs: RenderJobClip[] = list.map((c, i) => {
    const sourceKey = found.get(c.assetId)!.originalKey;
    // The shot graded clean, kept for the next render of this brand (the render service reads it when there, writes it when not).
    const cacheKey = shotCacheKey(scope, { sourceKey, in: c.in, dur: c.dur, speed: c.speed, cropX: c.cropX ?? null, lutKey: luts[i] ? lutKey(luts[i]!) : null, lutTag: luts[i] ? lutTags.get(luts[i]!)! : null });
    return {
      url: presignGet(sourceKey, BUILDER_LINK_SECONDS),
      in: c.in,
      dur: c.dur,
      speed: c.speed,
      cropX: c.cropX ?? null,
      sound: Boolean(c.sound),
      ...(luts[i] ? { lut: { url: lutLinks.get(luts[i]!)! } } : {}),
      cache: { get: presignGet(cacheKey, BUILDER_LINK_SECONDS), put: presignPut(cacheKey, BUILDER_LINK_SECONDS) },
    };
  });
  const sheets = plan?.sheets ?? [];
  const job: RenderJob = {
    kind: "render",
    jobId,
    owner: scope.brandId,
    clips: clipJobs,
    cacheVersion: SHOT_CACHE_VERSION,
    audio: musicUrl ? { url: musicUrl, ...(input.music?.start ? { in: input.music.start } : {}), ...(input.music?.gainDb !== undefined ? { gainDb: input.music.gainDb } : {}), ...(input.music?.fadeOut ? { fadeOut: input.music.fadeOut } : {}) } : null,
    output: { url: presignPut(jobKey(scope, jobId, "video.mp4"), BUILDER_LINK_SECONDS), contentType: "video/mp4" },
    bedOutput: { url: presignPut(jobKey(scope, jobId, "bed.m4a"), BUILDER_LINK_SECONDS), contentType: "audio/mp4" },
    ...(hook ? { text: previewText(hook, total, palette) } : {}),
    ...(voiceKey ? { voice: { url: presignGet(voiceKey, BUILDER_LINK_SECONDS) } } : {}),
    ...(captions ? { captions: jobCaptions(captions) } : {}),
    ...(sheets.length ? { report: { sheets: sheets.map((s) => ({ url: presignPut(jobKey(scope, jobId, sheetFile(s.index)), BUILDER_LINK_SECONDS), times: s.times, columns: s.columns })) } } : {}),
  };

  // What each sheet shows, kept next to the files so get_cloud_job can say it later (best effort: the render does not need it).
  const described = sheets.map((s) => ({ sheet: s.index, description: s.description }));
  await putObjectText(jobKey(scope, jobId, "meta.json"), JSON.stringify({ seconds: total, sheets: described, hookBurned: Boolean(hook), captionsBurned: Boolean(captions) }), "application/json").catch(() => undefined);

  const sent = await postRenderJob(target, job);
  if (!sent.ok) throw refuse(sent.error);
  return {
    renderId: jobId,
    seconds: Number(total.toFixed(3)),
    hook: Boolean(hook),
    captionLines: captions?.lines.length ?? 0,
    sheets: described,
    reportSkipped: wantReport ? null : "report: false",
  };
}

// ---- Transcription ----------------------------------------------------------------------------------------------

export const MAX_TRANSCRIBE_SECONDS = 900;
const MIN_TRANSCRIBE_SECONDS = 0.3;

export interface TranscribeInput {
  assetId?: string;
  renderId?: string;
  from?: number;
  to?: number;
}

export interface TranscribeStarted {
  transcribeId: string;
}

/** Sends a transcription of a library clip (seconds from..to of the asset) or of a finished render of this brand's. */
export async function startTranscribe(scope: BuilderScope, input: TranscribeInput): Promise<TranscribeStarted> {
  const target = requireTarget();
  if (Number(Boolean(input.assetId)) + Number(Boolean(input.renderId)) !== 1) throw refuse("Pass exactly one of asset_id (a library clip) or render_id (a finished render_preview).");
  const from = input.from ?? 0;
  if (!(from >= 0)) throw refuse("from is 0 or more (seconds).");
  if (input.to !== undefined && !(input.to > from)) throw refuse("to must be after from (both in seconds).");
  const dur = input.to === undefined ? undefined : input.to - from;
  if (dur !== undefined && dur < MIN_TRANSCRIBE_SECONDS) throw refuse(`Transcribe at least ${MIN_TRANSCRIBE_SECONDS} seconds.`);
  if (dur !== undefined && dur > MAX_TRANSCRIBE_SECONDS) throw refuse(`Transcribe at most ${MAX_TRANSCRIBE_SECONDS} seconds (15 minutes) at a time: ask for from..to in parts.`);

  let url: string;
  if (input.assetId) {
    if (!UUID_RE.test(input.assetId)) throw refuse("asset_id must be a library asset id (search_assets gives it).");
    const asset = (await clipAssets(scope, [input.assetId])).get(input.assetId.toLowerCase());
    if (!asset) throw refuse("That asset is not a video in this brand's library.");
    if (asset.maxSeconds !== null && from >= asset.maxSeconds) throw refuse(`from is past the end of that video (${asset.seconds} seconds).`);
    url = presignGet(asset.originalKey, BUILDER_LINK_SECONDS);
  } else {
    if (!UUID_RE.test(input.renderId!)) throw refuse("render_id must be the render_id render_preview returned.");
    const key = jobKey(scope, input.renderId!, "video.mp4");
    if (!(await withStorage(() => headObject(key)))) throw refuse("No finished render with that render_id belongs to this brand. Wait for get_cloud_job to say it is done, or use the render_id render_preview returned.");
    url = presignGet(key, BUILDER_LINK_SECONDS);
  }

  const jobId = randomUUID();
  const job: TranscribeJob = { kind: "transcribe", jobId, owner: scope.brandId, source: { url, ...(from > 0 ? { in: from } : {}), ...(dur !== undefined ? { dur } : {}) }, language: "en" };
  const sent = await postRenderJob(target, job);
  if (!sent.ok) throw refuse(sent.error);
  return { transcribeId: jobId };
}

export const TRANSCRIBE_NEXT = `The words come back with times counted from \`from\`. ${POLL_HINT}`;
