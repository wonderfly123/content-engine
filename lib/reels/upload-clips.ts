/**
 * The shot list a connector upload may bring with its video (finish_cut_upload `clips`): one entry per shot, in play
 * order, naming the brand's library video by asset id. With it the cut can be edited in the app with no computer
 * (lib/reels/cloud-render.ts). Checked here, at the boundary:
 *   - 1 to 200 shots, numbers in range (lib/reels/clips.ts limits);
 *   - every asset is a video of THIS brand, not archived, stored on our R2 bucket (another brand's or workspace's
 *     asset gets exactly the answer a missing one does);
 *   - each shot ends within its video's length (stored in whole seconds, so + 1 s, plus 0.1 s slack; an unknown
 *     length is left to the render);
 *   - a shot that keeps its own sound needs the cut's sound bed (start_cut_upload `bed`);
 *   - the shots' timeline adds up to the uploaded video's length, within 0.5 s + 1/30 s per shot + 2 %.
 * Every refusal is an AccessError with a plain sentence: the connector shows its message as is.
 */
import { z } from "zod";
import { isLutName, LUT_NAMES } from "@/lib/builder/luts";
import { AccessError } from "@/lib/auth/workspace";
import { clipAssets, cloudClipsProblem } from "./cloud-assets";
import { timelineMatches, timelineTolerance, toClip } from "./cloud-clips";
import { MAX_CLIPS, totalSeconds } from "./clips";
import type { CloudClip } from "./stores/types";

export const uploadClipSchema = z.object({
  asset_id: z.string().uuid("Each clip's asset_id must be a library asset id (search_assets or finish_asset_upload gives it)."),
  in: z.number().min(0, "A clip's in must be 0 or more."),
  dur: z.number().positive("A clip's dur must be more than 0."),
  speed: z.number().positive("A clip's speed must be more than 0.").max(2000, "A clip's speed is at most 2000."),
  crop_x: z.number().min(0, "crop_x is between 0 and 1.").max(1, "crop_x is between 0 and 1.").nullable().optional(),
  sound: z.boolean().optional(),
  /** A colour grade the shot was rendered with (LUT_NAMES), kept so a re-render in the app applies it again. */
  lut: z.string().refine(isLutName, { message: `lut must be one of ${LUT_NAMES.join(", ")}.` }).nullable().optional(),
});
export const uploadClipsSchema = z.array(uploadClipSchema).min(1, "clips needs at least one clip.").max(MAX_CLIPS, `clips can hold at most ${MAX_CLIPS} clips.`);
export type UploadClipInput = z.input<typeof uploadClipSchema>;

const refuse = (message: string) => new AccessError(403, message);
const s = (n: number) => `${Number(n.toFixed(2))}s`;

export const NEEDS_BED =
  "Some clips keep their own sound (sound: true), so the cut needs its sound bed too: export the music and voice-over without any clip's own sound, " +
  "as long as the video, and pass it as `bed` to start_cut_upload (then upload it with the second link). Or leave clips out.";

/**
 * The checked shot list for the brand, or the refusal, with no length to match (a cloud preview has no declared length:
 * lib/builder/cloud-jobs.ts). `hasBed`: see checkUploadClips.
 */
export async function checkClipList(scope: { workspaceId: string; brandId: string }, raw: unknown, hasBed = false): Promise<CloudClip[]> {
  const parsed = uploadClipsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = typeof issue?.path[0] === "number" ? `Clip ${issue.path[0] + 1}: ` : "";
    throw refuse(`${at}${issue?.message ?? "The clips are not valid."}`);
  }
  const list: CloudClip[] = parsed.data.map((c) => ({
    assetId: c.asset_id.toLowerCase(),
    in: c.in,
    dur: c.dur,
    speed: c.speed,
    ...(c.crop_x === undefined || c.crop_x === null ? {} : { cropX: c.crop_x }),
    ...(c.sound ? { sound: true } : {}),
    ...(isLutName(c.lut) ? { lut: c.lut } : {}),
  }));
  if (!hasBed && list.some((c) => c.sound)) throw refuse(NEEDS_BED);
  const found = await clipAssets(scope, list.map((c) => c.assetId));
  const missing = list.findIndex((c) => !found.has(c.assetId));
  if (missing >= 0) {
    throw refuse(`Clip ${missing + 1} names asset ${list[missing].assetId}, which is not a video in this brand's library. Upload that footage with start_asset_upload first (or leave clips out).`);
  }
  const problem = cloudClipsProblem(list, found);
  if (problem) throw refuse(problem);
  return list;
}

/**
 * The checked shot list for the brand, or the refusal. `seconds` is the uploaded video's declared length; `hasBed`
 * whether a sound bed came with the upload (needed when any shot keeps its own sound: the video's audio already has
 * that sound baked in where the shot used to be).
 */
export async function checkUploadClips(scope: { workspaceId: string; brandId: string }, raw: unknown, seconds: number, hasBed = false): Promise<CloudClip[]> {
  const list = await checkClipList(scope, raw, hasBed);
  if (!timelineMatches(list, seconds)) {
    const total = totalSeconds(list.map(toClip));
    throw refuse(`The clips add up to ${s(total)} but the video is ${s(seconds)} (they may differ by ${s(timelineTolerance(list.length, seconds))}). Send the exact clip list the video was rendered from, or leave clips out.`);
  }
  return list;
}
