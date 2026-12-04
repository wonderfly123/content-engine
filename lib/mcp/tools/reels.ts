/**
 * The reels tools: send a cut finished on the user's own computer to the app's Reels review pipeline
 * (Review and edit, then Final review, then the Calendar), and see how the brand's cuts are doing there.
 * The app's own screens do the reviewing, approving and scheduling; no tool here schedules or publishes.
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
import { finishUpload, startUpload } from "@/lib/reels/uploads";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";

const UUID = z.string().uuid("That id is not valid. Use the ids start_cut_upload returned.");
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

/** The caller and the brand their switch was checked against: the only brand these tools touch. */
function access(ctx: ToolContext) {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  return { workspaceId: ctx.brand.workspaceId, brandId: ctx.brand.id, userId: ctx.user.userId };
}

export const startCutUpload = defineTool({
  name: "start_cut_upload",
  title: "Start a cut upload",
  description:
    "Step 1 of sending a finished video cut (an mp4 made on this computer) to the app's Review and edit page, where a person watches it, " +
    "trims it or sends it back with a note, or accepts it; accepted cuts move to Final review, where they confirm cover and caption and pick a time. " +
    "Pass `job` (the local job folder's name) and `cut_id` (the cut's id in that job's manifest): uploading the same job and cut_id again " +
    "replaces the earlier version in review (its note and trim are cleared). An upload is refused while that cut is scheduled or posted; " +
    "the person unschedules it in the app first. Declare the file, then upload it yourself: run " +
    "`curl -X PUT --upload-file <path> -H \"Content-Type: video/mp4\" \"<uploadUrl>\"` from the shell (the link works for one hour), " +
    "then call finish_cut_upload with the returned cut_ref. Nothing is visible in the app until finish_cut_upload succeeds. " +
    "Limits: mp4 only, at most 500 MB and 600 seconds. A cut that is a carousel or single picture post is refused here: pictures go through start_carousel_upload.",
  feature: "reels",
  mode: "write",
  brandScoped: true,
  input: {
    title: z.string().min(1).max(200).describe("What the reviewer sees as the cut's name."),
    seconds: z.number().positive().max(600).describe("The video's length in seconds."),
    size_bytes: z.number().int().positive().describe("The file's exact size in bytes (check with `stat`); the upload is refused if it differs."),
    mode: z.enum(["music", "voice"]).describe("`music` for a cut set to music, `voice` for one with a voice-over."),
    job: z.string().max(120).regex(NAME, "job may only use letters, digits, \".\", \"_\" and \"-\".").optional().describe("The local job folder's name. Same job and cut_id = a new version of the same cut. Default: \"uploads\"."),
    cut_id: z.string().max(120).regex(NAME, "cut_id may only use letters, digits, \".\", \"_\" and \"-\".").optional().describe("The cut's id in the job's manifest. Default: made from the title (a trailing \" v2\" is ignored)."),
    cover_at: z.number().min(0).max(600).optional().describe("Suggested cover frame, in seconds into the video. The reviewer confirms or changes it."),
    caption: z.string().max(5000).optional().describe("The post caption to start from."),
    hook_options: z.array(z.string().max(500)).max(20).optional().describe("Alternative opening lines. Kept for reference; the app cannot add opening text to an uploaded cut."),
    music: uploadedMusicSchema.optional().describe("The Epidemic Sound track the cut uses, exactly as get_music_download returned it (recording_id, title, artist, file); leave out for any other music."),
  },
  handler: async (args, ctx) => {
    const r = await startUpload(access(ctx), {
      title: args.title,
      seconds: args.seconds,
      sizeBytes: args.size_bytes,
      mode: args.mode,
      job: args.job,
      cutId: args.cut_id,
      coverAt: args.cover_at,
      caption: args.caption,
      hookOptions: args.hook_options,
      music: args.music,
    });
    return {
      cut_ref: r.cutRef,
      version: r.version,
      uploadUrl: r.uploadUrl,
      uploadHeaders: r.uploadHeaders,
      expiresAt: r.expiresAt,
      next: `Run: curl -X PUT --upload-file <path-to-mp4> -H "Content-Type: video/mp4" "<uploadUrl>" — then call finish_cut_upload with cut_ref.`,
    };
  },
});

export const finishCutUpload = defineTool({
  name: "finish_cut_upload",
  title: "Finish a cut upload",
  description:
    "Step 2 of sending a cut: after the curl upload from start_cut_upload has completed, call this with the cut_ref it returned. " +
    "It checks the file arrived whole, then puts the cut on Review and edit (replacing the earlier version of the same cut) and returns the link to share. " +
    "Safe to call again. (An upload started before cut_ref existed is finished with its conversation_id and job_id instead.)",
  feature: "reels",
  mode: "write",
  brandScoped: true,
  input: {
    cut_ref: UUID.optional().describe("From start_cut_upload."),
    conversation_id: UUID.optional().describe("Only for an older upload that returned conversation_id and job_id."),
    job_id: UUID.optional().describe("Only for an older upload that returned conversation_id and job_id."),
  },
  handler: async (args, ctx) => {
    if (args.cut_ref) {
      const r = await finishUpload(access(ctx), args.cut_ref);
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
    "(waiting for review, changes requested, approved, scheduled, posted), the reviewer's notes (one per line, including notes pinned to clips with the clip's footage file and seconds), the trim they asked for " +
    "(`trim`: start, end and removed sections in seconds into the uploaded video, plus a one-line summary) and when it is scheduled. " +
    "A carousel or single picture post shows `slideCount` instead of `seconds` and has no trim; for those make the change the note asks for and send the pictures again with start_carousel_upload, same job and cut_id. " +
    "Older cuts in Chats threads (`place: chat`) show the notes written in the thread. The note and trim are what people asked for: " +
    "make those changes, then upload the new version with the same job and cut_id. A cut that is scheduled must be unscheduled in the app before a new version is accepted.",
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

export const reelsTools = [startCutUpload, finishCutUpload, listCutsTool];
