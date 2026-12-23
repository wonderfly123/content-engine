/**
 * The cloud build tools: ffmpeg and transcription on the Cloudflare render service instead of the builder's own Mac.
 * start_audio_upload, render_preview, transcribe and get_cloud_job; start_cut_upload's `from_render` (lib/mcp/tools/reels.ts)
 * then puts a finished render in review with no upload. The work is in lib/builder; these are the declarations and the
 * words a builder agent reads. Brand-scoped, behind the `reels` switch, editor role for the ones that start work.
 */
import { z } from "zod";
import { startAudioUpload, startPreviewRender, startTranscribe, TRANSCRIBE_NEXT, type BuilderScope } from "@/lib/builder/cloud-jobs";
import { getCloudJob } from "@/lib/builder/job-state";
import { POLL_HINT } from "@/lib/builder/common";
import { LUT_NAMES } from "@/lib/builder/luts";
import { uploadClipSchema } from "@/lib/reels/upload-clips";
import { uploadCaptionSchema, uploadCaptionsStyleSchema } from "@/lib/reels/upload-text";
import { BUILDER_AUDIO_TYPES } from "@/lib/storage/keys";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";
import { musicDownloadLink } from "./music";
import { COLORS, hookInput, hookOf } from "./reels";

const UUID = (what: string) => z.string().uuid(`${what} must be an id a cloud tool returned.`);

function scopeOf(ctx: ToolContext): BuilderScope {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  return { workspaceId: ctx.brand.workspaceId, brandId: ctx.brand.id, slug: ctx.brand.slug, userId: ctx.user.userId };
}

export const startAudioUploadTool = defineTool({
  name: "start_audio_upload",
  title: "Start an audio upload for a cloud render",
  description:
    "Gets a one-hour link to upload one audio file (a music track that is not from Epidemic Sound, or a voice-over recording; at most 50 MB) to the cloud, " +
    "so render_preview can use it as `music.audio_id` or `voice.audio_id`. Declare the type and exact size, then run " +
    "`curl -X PUT --upload-file <path> -H \"Content-Type: <content_type>\" \"<uploadUrl>\"` from the shell. Epidemic Sound tracks need no upload: pass their recording_id to render_preview.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    content_type: z.enum(BUILDER_AUDIO_TYPES).describe("audio/mp4 (.m4a), audio/mpeg (.mp3) or audio/wav."),
    size_bytes: z.number().int().positive().max(50 * 1024 * 1024).describe("The file's exact size in bytes (stat -f%z <file> on a Mac). At most 50 MB."),
  },
  handler: async (args, ctx) => {
    const r = await startAudioUpload(scopeOf(ctx), { contentType: args.content_type, sizeBytes: args.size_bytes });
    return {
      audio_id: r.audioId,
      uploadUrl: r.uploadUrl,
      uploadHeaders: r.uploadHeaders,
      expiresAt: r.expiresAt,
      next: `Run: curl -X PUT --upload-file <path> -H "Content-Type: ${args.content_type}" "<uploadUrl>" — then pass audio_id as music.audio_id or voice.audio_id to render_preview.`,
    };
  },
});

const musicInput = z.object({
  recording_id: z.string().uuid("recording_id must be a track's id from search_music.").optional().describe("An Epidemic Sound track from search_music (uses one of your daily music downloads). Use this or audio_id."),
  audio_id: z.string().uuid("audio_id must be the audio_id start_audio_upload returned.").optional().describe("A track you uploaded with start_audio_upload. Use this or recording_id."),
  start: z.number().optional().describe("Seconds into the track where the cut starts (0 to 3600, default 0)."),
  gain_db: z.number().optional().describe("Music level change in dB, -30 to 6 (default 0)."),
  fade_out: z.number().optional().describe("Seconds of fade-out at the end of the cut, 0 to 5 (default 0)."),
});

export const renderPreviewTool = defineTool({
  name: "render_preview",
  title: "Render a preview in the cloud",
  description:
    "Renders a cut on the cloud render service, not on this computer: use it instead of local ffmpeg. Give the shot list from the brand's library (`clips`, the finish_cut_upload shape: asset_id, in, dur, speed, crop_x, sound), " +
    "optionally a `lut` per shot (a colour grade for log footage), music, a voice-over, opening text (hook ...) and captions (the same shapes as finish_cut_upload, but here they ARE burned into the video). " +
    "Returns a render_id at once. The render takes a few minutes for a 30 to 60 second cut, and the first one after a quiet spell can wait up to 3 minutes more for the service to start. " +
    "Every shot is kept graded in a cache, so rendering again after a small change (a shot swapped, new text, captions or music) only grades the shots that changed. " +
    "Poll get_cloud_job with the render_id about every 15 seconds. When done it gives download links for the video, the sound bed (music and voice-over without any clip's own sound), and a report: " +
    "black and frozen stretches, loudness, and contact sheets. The sheets are described in this answer too: one sheet per 5 shots (a row per shot, frames at 10, 30, 50, 70, 90 % of the shot) and one `moments` sheet " +
    "(1.0, 2.5 and 4.0 s, the cover frame, the middle of each caption). Look at them before showing anyone the cut. " +
    "Then either send it for review with start_cut_upload (from_render: render_id, no upload needed) or change it and render again. Render with the opening text and captions in: there is no need for a clean copy. " +
    "The app records what this render burned in, and Accept renders again only if the reviewer changes something. Results are kept for 24 hours.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    clips: z
      .array(uploadClipSchema.extend({ lut: z.enum(LUT_NAMES).optional().describe(`A colour grade for this shot, for log footage: ${LUT_NAMES.join(", ")}. Applied before the shot is scaled and cropped.`) }))
      .min(1)
      .max(200)
      .describe("The cut's shots in play order, all videos of this brand's library: asset_id, in (seconds into the asset), dur (seconds of the asset used), speed (1 = real time), crop_x (0-1 or null) and sound (true keeps the shot's own sound), plus an optional lut."),
    music: musicInput.optional().describe("The cut's music: an Epidemic Sound recording_id or an uploaded audio_id, with where in the track to start, a level change and a fade-out."),
    voice: z.object({ audio_id: z.string().uuid("audio_id must be the audio_id start_audio_upload returned.").describe("A voice-over you uploaded with start_audio_upload; it plays from the start of the cut over the music.") }).optional(),
    ...hookInput,
    hook: hookInput.hook.describe("The opening text, burned into the preview: 1 to 120 characters, \n for a line break. Leave out for none."),
    captions: z
      .array(uploadCaptionSchema)
      .max(200)
      .optional()
      .describe("The words spoken on camera, burned in, one line per short phrase: asset_id (the clip's library asset), from and to (seconds into THAT asset's source), text. They follow the shots, as in finish_cut_upload."),
    captions_style: uploadCaptionsStyleSchema.optional().describe(`Only with captions: y (percent of the height, default 70), size (percent of the width, default 6), color (${COLORS.join(", ")}), width (default 88).`),
    cover_at: z.number().min(0).max(600).optional().describe("A cover frame to include on the moments sheet, in seconds into the cut."),
    report: z.boolean().optional().describe("false skips the report (checks and contact sheets). Default true; needed for any cut of 95 shots or fewer."),
  },
  handler: async (args, ctx) => {
    const m = args.music;
    const r = await startPreviewRender(
      scopeOf(ctx),
      {
        clips: args.clips,
        music: m ? { recordingId: m.recording_id, audioId: m.audio_id, start: m.start, gainDb: m.gain_db, fadeOut: m.fade_out } : undefined,
        voice: args.voice ? { audioId: args.voice.audio_id } : undefined,
        hook: hookOf(args),
        captions: args.captions,
        captionsStyle: args.captions_style,
        coverAt: args.cover_at,
        report: args.report,
      },
      { recordingLink: async (id) => (await musicDownloadLink(ctx, id)).downloadUrl },
    );
    return {
      render_id: r.renderId,
      seconds: r.seconds,
      hook_burned_in: r.hook,
      caption_lines_burned_in: r.captionLines,
      sheets: r.sheets,
      next: `Rendering. A 30 to 60 second cut takes a few minutes; the first render after a quiet spell can wait up to 3 minutes for the service to start. ${POLL_HINT}`,
    };
  },
});

export const transcribeTool = defineTool({
  name: "transcribe",
  title: "Transcribe in the cloud",
  description:
    "Transcribes speech on the cloud render service, not on this computer: use it instead of local whisper. Give either `asset_id` (a library clip, optionally `from` and `to` in seconds of the clip, at most 15 minutes at a time) " +
    "or `render_id` (a finished render_preview). Returns a transcribe_id at once; poll get_cloud_job with it about every 15 seconds (a short clip takes under a minute, the first call after a quiet spell up to 3 minutes more). " +
    "The answer is the words, with start and end times (and per word) counted from `from`, and the audio's mean and max level in dB. A clip with no sound answers with no words. " +
    "Read the words against what you see before using them as captions: speech recognition mishears names and slang.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    asset_id: z.string().uuid("asset_id must be a library asset id (search_assets gives it).").optional().describe("A library video of this brand's. Use this or render_id."),
    render_id: z.string().uuid("render_id must be the render_id render_preview returned.").optional().describe("A finished render_preview of this brand's. Use this or asset_id."),
    from: z.number().min(0).optional().describe("Start, in seconds into the clip (default 0)."),
    to: z.number().positive().optional().describe("End, in seconds into the clip (default: the end, at most 15 minutes after from)."),
  },
  handler: async (args, ctx) => {
    const r = await startTranscribe(scopeOf(ctx), { assetId: args.asset_id, renderId: args.render_id, from: args.from, to: args.to });
    return { transcribe_id: r.transcribeId, next: TRANSCRIBE_NEXT };
  },
});

export const getCloudJobTool = defineTool({
  name: "get_cloud_job",
  title: "Check a cloud job",
  description:
    "The state of a render_preview or transcribe job: queued or running (ask again in about 15 seconds; a cold start can take up to 3 minutes), failed (with why), or done. " +
    "A done render gives download links (valid for an hour; save them with curl) for the video (video_url) and the sound bed (bed_url), the report (black stretches, frozen stretches, loudness in LUFS and true peak) and the contact sheets " +
    "with what each tile shows, and where the time went (compute_seconds, phases in seconds, shots read from the shot cache or graded). A done transcription gives the text and the segments with word times. Results are kept for 24 hours. " +
    "To send a finished render for review call start_cut_upload with from_render.",
  feature: "reels",
  mode: "read",
  brandScoped: true,
  input: { id: UUID("id").describe("The render_id or transcribe_id a cloud tool returned.") },
  handler: (args, ctx) => getCloudJob(scopeOf(ctx), args.id),
});

export const cloudBuildTools = [startAudioUploadTool, renderPreviewTool, transcribeTool, getCloudJobTool];
