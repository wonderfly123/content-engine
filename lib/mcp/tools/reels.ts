/**
 * The reels tools: send a cut finished on the user's own computer to the app for review, and see how
 * the brand's cuts are doing there. The app's own screens do the approving and scheduling. Every
 * tool is brand-scoped and sits behind the `reels` switch.
 */
import { z } from "zod";
import { listCuts } from "@/lib/editor/cut-list";
import { uploadedMusicSchema } from "@/lib/editor/manifest";
import { finishExternalCut, startExternalCut } from "@/lib/editor/external-cut";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";

const UUID = z.string().uuid("That id is not valid. Use the ids start_cut_upload returned.");

/** The caller and the brand their switch was checked against: the only brand these tools touch. */
function access(ctx: ToolContext) {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  return { workspaceId: ctx.brand.workspaceId, brandId: ctx.brand.id, userId: ctx.user.userId };
}

export const startCutUpload = defineTool({
  name: "start_cut_upload",
  title: "Start a cut upload",
  description:
    "Step 1 of sending a finished video cut (an mp4 made on this computer) to the app, where a person reviews, approves and schedules it. " +
    "Declare the file, then upload it yourself: run `curl -X PUT --upload-file <path> -H \"Content-Type: video/mp4\" \"<uploadUrl>\"` from the shell " +
    "(the link works for one hour), then call finish_cut_upload with the returned conversation_id and job_id. " +
    "Pass `music` when the cut uses a track from search_music, so the thread shows which one. Nothing is visible in the app until finish_cut_upload succeeds. Limits: mp4 only, at most 500 MB and 600 seconds.",
  feature: "reels",
  mode: "write",
  brandScoped: true,
  input: {
    title: z.string().min(1).max(200).describe("What the reviewer sees as the cut's name."),
    seconds: z.number().positive().max(600).describe("The video's length in seconds."),
    size_bytes: z.number().int().positive().describe("The file's exact size in bytes (check with `stat`); the upload is refused if it differs."),
    mode: z.enum(["music", "voice"]).describe("`music` for a cut set to music, `voice` for one with a voice-over."),
    caption: z.string().max(5000).optional().describe("The post caption to start from."),
    hook_options: z.array(z.string().max(500)).max(20).optional().describe("Alternative opening lines for the on-screen hook."),
    music: uploadedMusicSchema.optional().describe("The Epidemic Sound track the cut uses, exactly as get_music_download returned it (recording_id, title, artist, file); leave out for any other music."),
  },
  handler: async (args, ctx) => {
    const r = await startExternalCut(access(ctx), {
      title: args.title,
      seconds: args.seconds,
      sizeBytes: args.size_bytes,
      mode: args.mode,
      caption: args.caption,
      hookOptions: args.hook_options,
      music: args.music,
    });
    return {
      conversation_id: r.conversationId,
      job_id: r.jobId,
      uploadUrl: r.uploadUrl,
      uploadHeaders: r.uploadHeaders,
      expiresAt: r.expiresAt,
      next: `Run: curl -X PUT --upload-file <path-to-mp4> -H "Content-Type: video/mp4" "<uploadUrl>" — then call finish_cut_upload with conversation_id and job_id.`,
    };
  },
});

export const finishCutUpload = defineTool({
  name: "finish_cut_upload",
  title: "Finish a cut upload",
  description:
    "Step 2 of sending a cut: after the curl upload from start_cut_upload has completed, call this with the ids it returned. " +
    "It checks the file arrived whole, then puts the cut in front of reviewers and returns the link to share. Safe to call again.",
  feature: "reels",
  mode: "write",
  brandScoped: true,
  input: {
    conversation_id: UUID.describe("From start_cut_upload."),
    job_id: UUID.describe("From start_cut_upload."),
  },
  handler: async (args, ctx) => {
    const r = await finishExternalCut(access(ctx), { conversationId: args.conversation_id, jobId: args.job_id });
    return { conversation_id: r.conversationId, review_url: r.reviewUrl, next: "Share review_url with the reviewer. list_cuts shows their notes once they leave any." };
  },
});

export const listCutsTool = defineTool({
  name: "list_cuts",
  title: "List cuts",
  description:
    "The brand's recent reel and story cuts, made by the cloud editor or uploaded from a computer: title, where each stands " +
    "(waiting for review, changes requested, approved, scheduled, posted), dates, the review link, and what the reviewers wrote in the thread. " +
    "Use the notes to make the requested changes, then send the new cut with start_cut_upload.",
  feature: "reels",
  mode: "read",
  brandScoped: true,
  input: { limit: z.number().int().min(1).max(50).optional().describe("How many recent cuts (default 20).") },
  handler: async (args, ctx) => {
    const cuts = await listCuts(access(ctx), args.limit ?? 20);
    return { brand: ctx.brand?.slug, cuts };
  },
});

export const reelsTools = [startCutUpload, finishCutUpload, listCutsTool];
