/**
 * The reels tools: send a cut finished on the user's own computer to the app's Reels review pipeline
 * (Review and edit, then Final review, then the Calendar), and see how the brand's cuts are doing there.
 * No tool here approves, schedules or publishes: a person does that in the app, or, when the organization has
 * turned Posting on, Claude does with the tools in ./posting.ts.
 * Every tool is brand-scoped and sits behind the `reels` switch.
 *
 * Uploads never make a Chats thread any more, whether Chats is on or off. Cuts uploaded into threads
 * before this stay readable through list_cuts, and an upload started that way can still be finished.
 */
import { z } from "zod";
import { listCuts } from "@/lib/editor/cut-list";
import { uploadedMusicSchema } from "@/lib/editor/manifest";
import { finishExternalCut } from "@/lib/editor/external-cut";
import { AccessError } from "@/lib/auth/workspace";
import { listUploadedForConnector } from "@/lib/reels/uploaded-list";
import { uploadClipSchema } from "@/lib/reels/upload-clips";
import { uploadCaptionSchema, uploadCaptionsStyleSchema } from "@/lib/reels/upload-text";
import { HOUSE_PALETTE } from "@/lib/reels/text-style";
import { finishUpload, startUpload } from "@/lib/reels/uploads";
import { setCoverPhoto } from "@/lib/reels/cover-photo";
import { finishedRender } from "@/lib/builder/job-state";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";

const UUID = z.string().uuid("That id is not valid. Use the ids start_cut_upload returned.");
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export const COLORS = HOUSE_PALETTE.colors.map((c) => c.name) as [string, ...string[]];

/**
 * The suggested opening text, sent as settings instead of burned in (only with `clips`). Loose types here: the checks
 * and their plain refusals are in lib/reels/upload-text.ts.
 */
export const hookInput = {
  hook: z.string().max(400).optional().describe(
    "Only for a cut sent with `clips`: the opening text. The reviewer sees it pre-selected and can change it. It counts as already in the video's picture only for a from_render cut whose render has it, or with words_in_video: true; " +
      "otherwise the video is taken to be clean and Accept renders it in. " +
      "1 to 120 characters, \n for a line break. Without clips, burn the opening text into the video and leave this out.",
  ),
  hook_seconds: z.number().optional().describe("How long the opening text shows from the start, 0.5 to 10 seconds (default 3)."),
  hook_pos: z.object({ x: z.number(), y: z.number() }).optional().describe("The opening text's centre in percent of the frame: x 10 to 90, y 5 to 95 (default 50, 20)."),
  hook_size: z.number().optional().describe("The opening text's font size in percent of the video's width, 3 to 14 (default 7)."),
  hook_color: z.enum(COLORS).optional().describe(`The opening text's colour by name: ${COLORS.join(", ")} (default: the brand's text colour, else yellow).`),
  hook_width: z.number().optional().describe("The opening text box's width: the longest line in percent of the video's width, 30 to 95 (default 88). Narrower puts fewer words on each line."),
};
export const hookOf = (args: { hook?: string; hook_seconds?: number; hook_pos?: { x: number; y: number }; hook_size?: number; hook_color?: string; hook_width?: number }) => ({
  hook: args.hook, hook_seconds: args.hook_seconds, hook_pos: args.hook_pos, hook_size: args.hook_size, hook_color: args.hook_color, hook_width: args.hook_width,
});

/** The caller and the brand their switch was checked against: the only brand these tools touch. */
export function access(ctx: ToolContext) {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  return { workspaceId: ctx.brand.workspaceId, brandId: ctx.brand.id, userId: ctx.user.userId };
}

export const startCutUpload = defineTool({
  name: "start_cut_upload",
  title: "Start a cut upload",
  description:
    "Step 1 of sending a finished video cut (an mp4 made on this computer) to the app's Review and edit page, where a person watches it, " +
    "trims it or sends it back with a note, or accepts it; accepted cuts move to Final review, where they confirm cover and caption and pick a time. " +
    "When the organization has turned Posting on, accept_cut and schedule_cuts can do the accepting and scheduling, on the person's say-so. " +
    "Pass `job` (the local job folder's name) and `cut_id` (the cut's id in that job's manifest): uploading the same job and cut_id again " +
    "replaces the earlier version in review (its note and trim are cleared). An upload is refused while that cut is scheduled or posted; " +
    "the person unschedules it in the app first. Declare the file, then upload it yourself: run " +
    "`curl -X PUT --upload-file <path> -H \"Content-Type: video/mp4\" \"<uploadUrl>\"` from the shell (the link works for one hour), " +
    "then call finish_cut_upload with the returned cut_ref. Nothing is visible in the app until finish_cut_upload succeeds. " +
    "Limits: mp4 only, at most 500 MB and 600 seconds. A cut that is a carousel or single picture post is refused here: pictures go through start_carousel_upload. " +
    "A cut made with render_preview needs no curl upload at all: pass `from_render` (its render_id, once get_cloud_job says done) and the app copies the rendered video, and its sound bed, into the cut itself; " +
    "`seconds` and `size_bytes` then come from the render (leave them out) and you go straight to finish_cut_upload. Render ONCE, with the opening text and captions in it: the app records exactly what that render burned in " +
    "and Accept renders again only if the reviewer changes something. So leave hook and captions out here and in finish_cut_upload (any you pass that differ are treated as the wanted words, and Accept renders them over a new video).",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    title: z.string().min(1).max(200).describe("What the reviewer sees as the cut's name."),
    seconds: z.number().positive().max(600).optional().describe("The video's length in seconds. Required unless from_render is given."),
    size_bytes: z.number().int().positive().optional().describe("The file's exact size in bytes (check with `stat`); the upload is refused if it differs. Required unless from_render is given."),
    from_render: z.string().uuid("from_render must be the render_id render_preview returned.").optional().describe("The render_id of a finished render_preview of this brand's: the app copies its video (and bed) instead of you uploading a file. Leave out seconds, size_bytes and bed."),
    mode: z.enum(["music", "voice"]).describe("`music` for a cut set to music, `voice` for one with a voice-over."),
    job: z.string().max(120).regex(NAME, "job may only use letters, digits, \".\", \"_\" and \"-\".").optional().describe("The local job folder's name. Same job and cut_id = a new version of the same cut. Default: \"uploads\"."),
    cut_id: z.string().max(120).regex(NAME, "cut_id may only use letters, digits, \".\", \"_\" and \"-\".").optional().describe("The cut's id in the job's manifest. Default: made from the title (a trailing \" v2\" is ignored)."),
    cover_at: z.number().min(0).max(600).optional().describe("Cover frame, in seconds into the video. It is the cover unless the reviewer picks another frame."),
    caption: z.string().max(5000).optional().describe("The post caption to start from."),
    hook_options: z.array(z.string().max(500)).max(20).optional().describe("Alternative opening lines. The reviewer can pick one; for a cut sent with clips the app renders the pick in, otherwise they are kept for reference."),
    ...hookInput,
    music: uploadedMusicSchema.optional().describe("The Epidemic Sound track the cut uses, exactly as get_music_download returned it (recording_id, title, artist, file); leave out for any other music."),
    bed: z
      .object({
        size_bytes: z.number().int().positive().max(50 * 1024 * 1024).describe("The bed file's exact size in bytes."),
        content_type: z.enum(["audio/mp4", "audio/mpeg", "audio/wav"]).describe("audio/mp4 (.m4a), audio/mpeg (.mp3) or audio/wav."),
      })
      .optional()
      .describe(
        "The cut's sound bed: its music and voice-over mixed WITHOUT any clip's own sound, exactly as long as the video (at most 50 MB). " +
          "Needed when you will send `clips` with a shot that keeps its own sound (sound: true): Nekter re-renders an edited cut over this bed and adds those shots' sound where they land. " +
          "Upload it to bedUploadUrl with the bedUploadHeaders, like the video.",
      ),
  },
  handler: async (args, ctx) => {
    const who = access(ctx);
    const render = args.from_render
      ? await finishedRender({ ...who, slug: ctx.brand!.slug }, args.from_render)
      : null;
    if (render && (args.seconds !== undefined || args.size_bytes !== undefined || args.bed)) throw new AccessError(403, "With from_render, leave out seconds, size_bytes and bed: they come from the render.");
    const seconds = render?.seconds ?? args.seconds;
    const sizeBytes = render?.sizeBytes ?? args.size_bytes;
    if (seconds === undefined || sizeBytes === undefined) throw new AccessError(403, "Pass seconds and size_bytes, or from_render (the render_id of a finished render_preview).");
    const r = await startUpload(who, {
      title: args.title,
      seconds,
      sizeBytes,
      mode: args.mode,
      job: args.job,
      cutId: args.cut_id,
      coverAt: args.cover_at,
      caption: args.caption,
      hookOptions: args.hook_options,
      music: args.music,
      bed: render?.bed ? { sizeBytes: render.bed.sizeBytes, contentType: "audio/mp4" } : args.bed ? { sizeBytes: args.bed.size_bytes, contentType: args.bed.content_type } : undefined,
      hook: hookOf(args),
      ...(render ? { fromRender: { videoKey: render.videoKey, bedKey: render.bed?.key ?? null, words: render.words } } : {}),
    });
    if (r.copied) {
      return {
        cut_ref: r.cutRef,
        version: r.version,
        expiresAt: r.expiresAt,
        copied_from_render: true,
        next: `The rendered video${render?.bed ? " and its sound bed were" : " was"} copied into the cut: nothing to upload. Call finish_cut_upload with cut_ref${render?.bed || render?.words ? " and clips (the same shots you rendered, with their library asset_ids)" : ""}.${render?.words ? " The words in the render are recorded already: leave hook and captions out." : ""}`,
      };
    }
    return {
      cut_ref: r.cutRef,
      version: r.version,
      uploadUrl: r.uploadUrl,
      uploadHeaders: r.uploadHeaders,
      ...(r.bedUploadUrl ? { bedUploadUrl: r.bedUploadUrl, bedUploadHeaders: r.bedUploadHeaders } : {}),
      expiresAt: r.expiresAt,
      next: r.bedUploadUrl
        ? `Run: curl -X PUT --upload-file <path-to-mp4> -H "Content-Type: video/mp4" "<uploadUrl>" and curl -X PUT --upload-file <path-to-bed> -H "Content-Type: ${args.bed?.content_type}" "<bedUploadUrl>" — then call finish_cut_upload with cut_ref and clips.`
        : `Run: curl -X PUT --upload-file <path-to-mp4> -H "Content-Type: video/mp4" "<uploadUrl>" — then call finish_cut_upload with cut_ref.`,
    };
  },
});

export const finishCutUpload = defineTool({
  name: "finish_cut_upload",
  title: "Finish a cut upload",
  description:
    "Step 2 of sending a cut: after the curl upload from start_cut_upload has completed, call this with the cut_ref it returned. " +
    "It checks the file arrived whole, then puts the cut on Review and edit (replacing the earlier version of the same cut) and returns the link to share. " +
    "When every shot of the cut comes from the brand's library, also pass `clips`: the shot list in play order, each shot naming its library " +
    "asset_id (from search_assets, get_asset or finish_asset_upload) with in, dur, speed, crop_x and sound exactly as the video was rendered. " +
    "With it the reviewer can edit the clips and pin notes to them in the app, with no computer involved. The shots must add up to the video's length. " +
    "If any shot keeps its own sound (sound: true), the cut must have been started with `bed` (its music and voice-over without the clips' own sound) and the bed uploaded; otherwise clips is refused. " +
    "Leave clips out when any shot is not in the library (a re-upload without clips drops the earlier list). " +
    "Words on a cut sent with clips: for a from_render cut they are recorded from the render, so leave hook and captions out. For a file you uploaded that ALREADY has the opening text and/or captions in its picture, send them as `hook` " +
    "(with hook_seconds, hook_pos, hook_size, hook_color, hook_width) and `captions`, `captions_style`, exactly as burned (same words, position, seconds, size, colour, width), with words_in_video: true; Accept then renders only if the reviewer changes something. " +
    "If you cannot say exactly what was burned, or the burn does not look like the app's, upload a clean video (no words in it) and send the same settings without words_in_video: the reviewer corrects them and Accept renders them in. " +
    "A caption line is tied to the clip's library asset and its seconds in that asset's own source (not the cut's timeline). Without clips, burn both into the video and leave these out. " +
    "Safe to call again. (An upload started before cut_ref existed is finished with its conversation_id and job_id instead.)",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    cut_ref: UUID.optional().describe("From start_cut_upload."),
    clips: z
      .array(uploadClipSchema)
      .min(1)
      .max(200)
      .optional()
      .describe(
        "The cut's shots in play order, when every shot is a library video of this brand: asset_id, in (seconds into the asset), dur (seconds of the asset used), " +
          "speed (1 = real time), crop_x (0-1 horizontal crop for landscape footage, or null), sound (true when the shot keeps its own sound) and, for a shot rendered with a colour grade (render_preview `lut`), the same `lut` name so the app applies it again when the reviewer edits the clips. Only with cut_ref.",
      ),
    ...hookInput,
    captions: z
      .array(uploadCaptionSchema)
      .max(200)
      .optional()
      .describe(
        "Only with clips: the words spoken on camera, one line per short phrase (at most 200 lines, 200 characters each, no line breaks): asset_id (the clip's library asset), " +
          "from and to (seconds into THAT asset's source, from the transcript of the talking shot, corrected against the audio), text. A line shows wherever a shot at speed 0.5 to 2 plays that part of the asset, so it follows clip edits.",
      ),
    captions_style: uploadCaptionsStyleSchema
      .optional()
      .describe(`Only with captions: y (centre in percent of the height, 5 to 95, default 70), size (percent of the width, 3 to 14, default 6), color (${COLORS.join(", ")}, default: the brand's text colour, else yellow), width (the longest line in percent of the width, 30 to 95, default 88).`),
    words_in_video: z
      .boolean()
      .optional()
      .describe("true: the uploaded video ALREADY has exactly this hook and these captions burned into its picture. Only with clips and at least one of hook or captions. Leave out for a clean video, and for from_render."),
    conversation_id: UUID.optional().describe("Only for an older upload that returned conversation_id and job_id."),
    job_id: UUID.optional().describe("Only for an older upload that returned conversation_id and job_id."),
  },
  handler: async (args, ctx) => {
    if (args.cut_ref) {
      const r = await finishUpload(access(ctx), args.cut_ref, args.clips, { hook: hookOf(args), captions: args.captions, captionsStyle: args.captions_style, wordsInVideo: args.words_in_video });
      return {
        cut_ref: r.cutRef,
        version: r.version,
        review_url: r.reviewUrl,
        next: "Share review_url: the cut is on Review and edit. list_cuts shows the reviewer's note and trim once they send it back or accept it.",
      };
    }
    if (args.conversation_id && args.job_id) {
      const r = await finishExternalCut(access(ctx), { conversationId: args.conversation_id, jobId: args.job_id });
      return { conversation_id: r.conversationId, review_url: r.reviewUrl, next: "Share review_url with the reviewer. list_cuts shows their notes once they leave any." };
    }
    throw new AccessError(403, "Pass the cut_ref that start_cut_upload returned.");
  },
});

export const listCutsTool = defineTool({
  name: "list_cuts",
  title: "List cuts",
  description:
    "The brand's recent cuts. Cuts uploaded for review (`place: review`) show `kind` (video, carousel or image: a single picture post), title, version, stage, a plain status " +
    "(waiting for review, changes requested, approved, scheduled, posted), `finishing: true` while an accepted cut is still being finished (it is not in Final review yet), the reviewer's notes (one per line, including notes pinned to clips with the clip's footage file, " +
    "or library asset id, and seconds), the trim they asked for " +
    "(`trim`: start, end and removed sections in seconds into the uploaded video, plus a one-line summary) and when it is scheduled. " +
    "A cut uploaded with `clips` lists its current shots (`clips`, the finish_cut_upload shape), including any clip edit the reviewer made and rendered in the app, " +
    "its opening text settings (`opening_text`: text, seconds, pos, size, color, width, and whether the current video has it burned in) and its captions " +
    "(`captions`: on, style, and every line with asset_id, from, to in the asset's own seconds and the reviewer's current text). " +
    "A carousel or single picture post shows `slideCount` instead of `seconds` and has no trim or clips; for those make the change the note asks for and send the pictures again with start_carousel_upload, same job and cut_id. " +
    "Older cuts in Chats threads (`place: chat`) show the notes written in the thread. The note and trim are what people asked for: " +
    "make those changes, then upload the new version with the same job and cut_id. A cut that is scheduled must be unscheduled before a new version is accepted (in the app, or unschedule_cut when Posting is on). " +
    "A cut in Final review that has a posting plan shows it as `plan` (date, time, place, collaborators, user_tags); plans are set with set_cut_plans or fill_plan.",
  feature: "reels",
  mode: "read",
  brandScoped: true,
  input: { limit: z.number().int().min(1).max(50).optional().describe("How many recent cuts (default 20).") },
  handler: async (args, ctx) => {
    const limit = args.limit ?? 20;
    const [uploaded, threads] = await Promise.all([listUploadedForConnector(access(ctx), limit), listCuts(access(ctx), limit)]);
    const cuts = [...uploaded, ...threads.map((t) => ({ place: "chat" as const, ...t }))]
      .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))
      .slice(0, limit);
    return { brand: ctx.brand?.slug, cuts };
  },
});

export const setCutCoverPhoto = defineTool({
  name: "set_cut_cover_photo",
  title: "Set a cut's cover photo",
  description:
    "Uses a photo from the brand's library as a video cut's Instagram cover, instead of a frame from the video (cover_at). " +
    "Pass the cut_ref (from start_cut_upload or list_cuts) and asset_id: an image in this brand's library (search_assets with kind image, or get_asset). " +
    "The cut must be in Final review, a video (a carousel's or picture post's cover is its first picture), and not scheduled or posted. " +
    "Choosing a photo counts as a confirmed cover; when the cut is scheduled the photo goes to Instagram as the Reel's cover. A Story has no cover, so it is not sent for one. " +
    "Pass asset_id null to go back to the frame cover.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    cut_ref: UUID.describe("The cut's ref, from start_cut_upload or list_cuts."),
    asset_id: z.string().uuid("asset_id must be a library asset id (from search_assets or get_asset).").nullable().describe("An image asset of this brand's library, or null to use the frame cover again."),
  },
  handler: async (args, ctx) => {
    const who = access(ctx);
    try {
      const cut = await setCoverPhoto({ workspaceId: who.workspaceId, brandId: who.brandId, slug: ctx.brand!.slug }, args.cut_ref, args.asset_id);
      return {
        cut_ref: cut.ref,
        stage: cut.stage,
        cover: cut.coverAssetId ? { photo_asset_id: cut.coverAssetId } : { frame_at: cut.coverAt ?? null },
        next: cut.coverAssetId ? "The photo is the cut's confirmed cover. The reviewer schedules it in the app (or schedule_cuts, when Posting is on)." : "The cut is back on its frame cover (cover_at).",
      };
    } catch (err) {
      if (err instanceof AccessError) throw err;
      throw new AccessError(403, (err as Error).message === "cut not found" ? "That cut is not in this brand's review." : (err as Error).message);
    }
  },
});

export const reelsTools = [startCutUpload, finishCutUpload, listCutsTool, setCutCoverPhoto];
