/**
 * Final approval of a cut from its cloud file, on a server without the cut's local files (no ffmpeg): the
 * counterpart of lib/reels/schedule.ts (used when the files are here), modelled on lib/editor/schedule.ts.
 *
 *   scheduleUploadedCut   -> asset (video at r2://<final key>) -> brief -> draft -> post (queued), and the
 *                            cut moves to `scheduled`, all in one transaction with the row locked. A picture
 *                            piece (carousel or single image) gets one image asset per slide instead, and one
 *                            draft_assets row per slide (slot = swipe position); the draft's format is
 *                            "carousel" or "image" and the publisher (lib/publishing/meta.ts) builds the post.
 *                            (Changing one that is already scheduled: ./schedule-edit.ts.)
 *   unscheduleUploadedCut -> takes the post off the calendar if it has not started publishing; the cut goes
 *                            back to Final review.
 *
 * With `tiktok` choices the same steps make a TikTok post (./schedule-tiktok.ts, lib/publishing/tiktok.ts).
 *
 * The publish cron presigns the r2:// video when it hands it to Instagram (lib/storage/r2.ts
 * resolveStorageUrl), and the cover is `metaJson.coverAtMs` (Instagram `thumb_offset`,
 * lib/pipelines/publish.ts), or, when the cut has a cover photo from the library (lib/reels/cover-photo.ts), that photo
 * on the draft with role "cover" (Instagram `cover_url`) and no `coverAtMs`. The caller has already checked access to the row's brand (`requireOwned`).
 * The asset's size is left empty: the file is already counted against storage by its media_objects row.
 * Unscheduling leaves the assets (video or pictures) in the library, like the video asset.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { cancelScheduledPost } from "@/lib/editor/schedule";
import { tiktokEnabled } from "@/lib/publishing/tiktok-auth";
import type { TikTokPostOptions } from "@/lib/publishing/tiktok-options";
import { STORY_MAX_PICTURE_BYTES, STORY_PICTURE_TOO_BIG } from "@/lib/publishing/story-limits";
import { checkUserTags, userTagsMeta } from "@/lib/publishing/user-tags";
import { collaboratorsFor, cutFieldsFor, modeDetails, modeMeta, modeProblem, REEL_MODES, setCutUserTags, type ReelMode } from "@/lib/reels/placement";
import { R2_URI_PREFIX } from "@/lib/storage/r2";
import { brandTextPalette } from "@/lib/reels/brand-text-color";
import { postedKey } from "@/lib/reels/slide-order";
import { burnedIsStale } from "@/lib/reels/picture-render-rules";
import { fillsFrame, GRID_PICTURE_NOT_STORY, isPictureStory, isStoryFrame, postFrameOf, STORY_ONE_PICTURE, STORY_ONLY } from "@/lib/reels/slide-frame";
import { attachCover, coverForPost, COVER_CHANGED, COVER_PHOTO_GONE, COVER_PHOTO_NO_COPY, type CoverForPost } from "./cover-photo";
import { getUploadedRow, inScope, postStates, settleSchedule, toView, type ReelCutRow } from "./stores/cloud";
import { tiktokChoiceProblem, TIKTOK_VIDEO_ONLY } from "./schedule-tiktok";
import { NEEDS_LOCAL } from "./stores/review";
import { isPictureKind, MAX_SLIDES, type CutScope, type ReelCutView, type UploadedCut } from "./stores/types";

const { assets, briefs, channelConnections, draftAssets, drafts, posts, reelCuts } = schema;

/** A refusal the reviewer can act on; the route answers it with 400. */
export class CloudScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudScheduleError";
  }
}

export const STALE_FINAL = "The finished file in the cloud is older than the one on the editing computer. Schedule it from that computer, or sync it first.";

/** Why a carousel or single picture post cannot be scheduled as it stands, in plain words; null when it can. Pure. */
export function picturesProblem(cut: UploadedCut): string | null {
  const kind = cut.kind === "image" ? "image" : "carousel";
  const slides = cut.slides ?? [];
  if (slides.length === 0) return "this piece has no pictures";
  if (isStoryFrame(postFrameOf(cut)) && (kind !== "image" || slides.length !== 1)) return STORY_ONE_PICTURE;
  if (kind === "image" && slides.length !== 1) return "a single picture post needs exactly one picture";
  if (kind === "carousel" && (slides.length < 2 || slides.length > MAX_SLIDES)) return `a carousel needs 2 to ${MAX_SLIDES} pictures`;
  // A whole picture of another shape posts only as its copy cut to the post's frame (made on Accept); never the whole picture.
  const frame = postFrameOf(cut);
  const unfitted = (s: (typeof slides)[number]) => !fillsFrame(s, frame) && (!s.burned || burnedIsStale(s));
  if (slides.some(unfitted)) return "a picture has not been fitted to the post yet. Send it back to Review and edit and accept it again";
  return isStoryFrame(frame) && slides.some((s) => (s.burned ?? s).sizeBytes > STORY_MAX_PICTURE_BYTES) ? STORY_PICTURE_TOO_BIG : null;
}

/** Why a post cannot go out at this time, in plain words; null when it can. Pure. */
export function timeProblem(when: Date): string | null {
  if (Number.isNaN(when.getTime())) return "cannot read the scheduled time";
  return when.getTime() < Date.now() + 60_000 ? "the scheduled time is in the past; scheduled posts publish as soon as they are due" : null;
}

/** Why this frame cannot be the cover of a video this long, in plain words; null when it can. Pure. */
export function coverFrameProblem(coverAt: number | undefined, seconds: number): string | null {
  return coverAt === undefined || !Number.isFinite(coverAt) || coverAt < 0 || coverAt > seconds + 0.5 ? "the cover frame is outside the video" : null;
}

/** Why a picture piece cannot go where the person chose (its shape decides: the grid, or Story); null when it can. Pure. */
export function pictureModeProblem(story: boolean, mode: ReelMode | undefined): string | null {
  if (story) return mode !== undefined && mode !== "story" ? STORY_ONLY : null;
  if (mode === undefined || mode === "normal") return null;
  return mode === "story" ? GRID_PICTURE_NOT_STORY : "a carousel or picture post always goes on the grid";
}

/** The library photo as a post's cover (lib/reels/cover-photo.ts), worked out before the transaction: it may read R2. */
export async function photoCover(scope: CutScope, photoId: string): Promise<CoverForPost> {
  try {
    return await coverForPost(scope, photoId);
  } catch (err) {
    // Only the cover's own refusals are for the person; a database or storage error stays what it is.
    const message = (err as Error).message;
    if (message === COVER_PHOTO_GONE || message === COVER_PHOTO_NO_COPY) throw new CloudScheduleError(message);
    throw err;
  }
}

export interface ScheduleUploadedInput {
  caption: string;
  when: Date;
  /** Required for a video (where it goes: Reel, Reels tab only, trial Reel or Story); a picture piece needs none (a photo Story may say "story"). */
  mode?: ReelMode;
  /** Seconds into the video of the frame the reviewer confirmed as the cover. Required for a video, except a Story (it has no cover). */
  coverAt?: number;
  /** Opening text the reviewer chose; from here it can only be the text already on the video. */
  hook?: string;
  /** Instagram usernames to invite as collaborators (up to 3). A Story cannot have them. */
  collaborators?: string[];
  /** Instagram usernames tagged in the post (up to 20); on a Story they are mentioned. */
  userTags?: string[];
  /** Post to TikTok instead of Instagram, with these choices (./schedule-tiktok.ts). A video only; no mode, cover photo or people. */
  tiktok?: TikTokPostOptions;
}

export async function scheduleUploadedCut(scope: CutScope, ref: string, input: ScheduleUploadedInput): Promise<ReelCutView> {
  const caption = input.caption.trim();
  const { when, coverAt, tiktok } = input;
  // On TikTok a video is just a video, which is what "normal" records.
  const mode = tiktok ? input.mode ?? "normal" : input.mode;
  const channel = tiktok ? ("tiktok" as const) : ("instagram" as const);
  const before = await getUploadedRow(scope, ref);
  // A photo Story's shape says where it goes, with or without a mode. A Story has no caption on Instagram.
  const story = mode === "story" || Boolean(before && isPictureStory(before.cut));
  if (!caption && !story) throw new CloudScheduleError("caption is empty");
  const badTime = timeProblem(when);
  if (badTime) throw new CloudScheduleError(badTime);
  if (mode !== undefined && !REEL_MODES.includes(mode)) throw new CloudScheduleError(`unknown mode ${mode}`);
  const collabs = collaboratorsFor(story ? "story" : mode, input.collaborators);
  if (!collabs.ok) throw new CloudScheduleError(collabs.problem);
  const tags = checkUserTags(input.userTags);
  if (!tags.ok) throw new CloudScheduleError(tags.problem);

  if (tiktok) {
    if (!tiktokEnabled()) throw new CloudScheduleError("TikTok is not set up yet.");
    const problem = before && isPictureKind(before.cut.kind) ? TIKTOK_VIDEO_ONLY : tiktokChoiceProblem(input);
    if (problem) throw new CloudScheduleError(problem);
  }

  const [brand] = await db
    .select({ id: schema.brands.id, name: schema.brands.name })
    .from(schema.brands)
    .where(and(eq(schema.brands.id, scope.brandId), eq(schema.brands.workspaceId, scope.workspaceId)))
    .limit(1);
  if (!brand) throw new Error("cut not found");
  const [conn] = await db
    .select({ status: channelConnections.status })
    .from(channelConnections)
    .where(and(eq(channelConnections.brandId, brand.id), eq(channelConnections.channel, channel)))
    .limit(1);
  if (!conn || conn.status !== "connected") throw new CloudScheduleError(`${brand.name} has no connected ${tiktok ? "TikTok" : "Instagram"} account.`);
  // A library photo as the cover (lib/reels/cover-photo.ts): worked out before the transaction (it may read R2), and
  // checked again on the locked row. A Story has no cover, and a picture piece's cover is its first picture.
  const photoId = before && !tiktok && !isPictureKind(before.cut.kind) && mode !== "story" ? before.cut.coverAssetId ?? null : null;
  const cover = photoId ? await photoCover(scope, photoId) : null;

  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(and(inScope(scope, ref), eq(reelCuts.status, "ready"))).for("update");
    if (!row) throw new Error("cut not found");
    const cut: UploadedCut = structuredClone(row.cut);
    await settleSchedule(tx, scope.brandId, cut);
    if (isPictureKind(cut.kind)) return schedulePictures(tx, scope, brand.id, row, cut, caption, when, mode, collabs.names, tags.names);
    if (!tiktok && mode !== "story" && (cut.coverAssetId ?? null) !== (cover?.photo.id ?? null)) throw new CloudScheduleError(COVER_CHANGED);
    if (mode === undefined || (coverAt === undefined && mode !== "story" && !cover && !tiktok)) throw new CloudScheduleError("a video needs a mode and a cover frame");
    if (cut.stage !== "final_review" || !cut.final) throw new CloudScheduleError("this cut is not ready for final approval");
    if ((input.hook ?? "").trim() !== (cut.hookBurned ?? "")) throw new CloudScheduleError(NEEDS_LOCAL.hook);
    if (cut.cloudStale?.final) throw new CloudScheduleError(STALE_FINAL);
    // With a cover photo the frame is optional (kept as the cut's fallback cover); when sent it must still be inside the video.
    const badFrame = mode !== "story" && ((!cover && !tiktok) || coverAt !== undefined) ? coverFrameProblem(coverAt, cut.seconds) : null;
    if (badFrame) throw new CloudScheduleError(badFrame);
    // A Story must fit Instagram's limits (length and file size): refused here in plain words, not when it fails to post.
    if (mode === "story") {
      const fileId = cut.finalMediaId ?? cut.mediaId;
      const [file] = fileId ? await tx.select({ sizeBytes: schema.mediaObjects.sizeBytes }).from(schema.mediaObjects).where(eq(schema.mediaObjects.id, fileId)).limit(1) : [];
      const tooBig = modeProblem(mode, { seconds: cut.seconds, sizeBytes: file?.sizeBytes });
      if (tooBig) throw new CloudScheduleError(tooBig);
    }

    const title = `${row.job} · ${cut.title}`;
    const [asset] = await tx
      .insert(assets)
      .values({
        brandId: brand.id,
        kind: "video",
        label: title,
        tags: ["finished-cut", "uploaded-cut"],
        storageUrl: `${R2_URI_PREFIX}${cut.final}`,
        thumbnailUrl: null,
        durationSec: Math.round(cut.seconds),
        mimeType: "video/mp4",
        source: "uploaded",
        section: "finished_edits",
        notes: `uploaded cut ${row.job}/${row.cutId}, version ${row.version}`,
      })
      .returning({ id: assets.id });
    const [brief] = await tx
      .insert(briefs)
      .values({ brandId: brand.id, channel, format: modeDetails(mode).format, title, status: "approved", targetPublishDate: when.toISOString().slice(0, 10), reviewedAt: new Date() })
      .returning({ id: briefs.id });
    const [draft] = await tx
      .insert(drafts)
      .values({
        briefId: brief.id,
        brandId: brand.id,
        channel,
        format: modeDetails(mode).format,
        caption: mode === "story" ? "" : caption,
        status: "scheduled",
        reviewedAt: new Date(),
        metaJson: {
          title,
          reelCutId: row.id,
          version: row.version,
          // A Story has no cover frame, and a cover photo replaces it (Instagram gets cover_url, not thumb_offset).
          ...(mode === "story" || coverAt === undefined || cover ? {} : { coverAtMs: Math.round(Math.max(0, coverAt) * 1000) }),
          ...modeMeta(mode, collabs.names),
          ...userTagsMeta(tags.names),
          ...(tiktok ? { tiktok } : {}),
        },
      })
      .returning({ id: drafts.id });
    await tx.insert(draftAssets).values({ draftId: draft.id, assetId: asset.id, slotIndex: 0, role: "primary" });
    if (cover) await attachCover(tx, brand.id, draft.id, 1, cover, title);
    const [post] = await tx
      .insert(posts)
      .values({ draftId: draft.id, brandId: brand.id, channel, status: "queued", scheduledFor: when })
      .returning({ id: posts.id });

    cut.stage = "scheduled";
    delete cut.choicesSavedAt;
    delete cut.plan;
    cut.caption = caption;
    cut.scheduledFor = when.toISOString();
    cut.postId = post.id;
    if (mode !== "story" && coverAt !== undefined) cut.coverAt = coverAt;
    cut.hook = cut.hookBurned ?? "";
    Object.assign(cut, cutFieldsFor(mode, collabs.names));
    setCutUserTags(cut, tags.names);
    if (tiktok) cut.platform = "tiktok";
    else delete cut.platform;
    const now = new Date();
    cut.updatedAt = now.toISOString();
    const [saved] = await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, row.id)).returning();
    return toView(saved, scope.slug, undefined, undefined, undefined, await brandTextPalette(scope.brandId, scope.slug, tx));
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The pictures' half of scheduleUploadedCut, inside its transaction (row already locked and settled). */
async function schedulePictures(tx: Tx, scope: CutScope, brandId: string, row: ReelCutRow, cut: UploadedCut, caption: string, when: Date, mode: ReelMode | undefined, collaborators: string[], userTags: string[]): Promise<ReelCutView> {
  if (cut.stage !== "final_review") throw new CloudScheduleError("this cut is not ready for final approval");
  const kind = cut.kind === "image" ? "image" : "carousel";
  const slides = cut.slides ?? [];
  const problem = picturesProblem(cut);
  if (problem) throw new CloudScheduleError(problem);
  const frame = postFrameOf(cut);
  // Checked on the locked row: the pictures may have been sent again since the caller read them.
  const story = isPictureStory(cut);
  const badMode = pictureModeProblem(story, mode);
  if (badMode) throw new CloudScheduleError(badMode);
  if (!story && !caption) throw new CloudScheduleError("caption is empty");
  if (story && collaborators.length > 0) throw new CloudScheduleError("A Story can't have collaborators.");
  const format = story ? ("story" as const) : kind;
  const posted = story ? "" : caption;

  const title = `${row.job} · ${cut.title}`;
  const tag = story ? "story" : kind === "carousel" ? "carousel" : "picture-post";
  const thumbUrl = cut.thumb ? `${R2_URI_PREFIX}${cut.thumb.key}` : null;
  const inserted = await tx
    .insert(assets)
    .values(
      slides.map((slide, i) => ({
        brandId,
        kind: "image" as const,
        label: `${title} - slide ${String(i + 1).padStart(2, "0")}`,
        tags: ["finished-cut", "uploaded-cut", tag],
        // The publisher checks a Story picture's size before sending it.
        ...(story ? { sizeBytes: (slide.burned ?? slide).sizeBytes } : {}),
        // The copy with the slide's text burned in when it has one (lib/reels/picture-render.ts).
        storageUrl: `${R2_URI_PREFIX}${postedKey(slide)}`,
        thumbnailUrl: i === 0 ? thumbUrl : null,
        // What posts: a burned copy of a whole picture is the post's frame, not the picture's own size.
        width: slide.burned && !fillsFrame(slide, frame) ? frame.width : slide.width,
        height: slide.burned && !fillsFrame(slide, frame) ? frame.height : slide.height,
        durationSec: null,
        mimeType: "image/jpeg",
        source: "uploaded" as const,
        section: "finished_edits" as const,
        notes: `uploaded cut ${row.job}/${row.cutId}, version ${row.version}`,
      })),
    )
    .returning({ id: assets.id });
  // A multi-row insert returns rows in the order given; the slot index below relies on it.
  const [brief] = await tx
    .insert(briefs)
    .values({ brandId, channel: "instagram", format, title, status: "approved", targetPublishDate: when.toISOString().slice(0, 10), reviewedAt: new Date() })
    .returning({ id: briefs.id });
  const [draft] = await tx
    .insert(drafts)
    .values({
      briefId: brief.id,
      brandId,
      channel: "instagram",
      format,
      caption: posted,
      status: "scheduled",
      reviewedAt: new Date(),
      metaJson: { title, reelCutId: row.id, version: row.version, slideCount: slides.length, ...(collaborators.length > 0 ? { collaborators } : {}), ...userTagsMeta(userTags) },
    })
    .returning({ id: drafts.id });
  // Every slide is "primary": the attach route counts a carousel as complete at 2+ rows and an image at one primary,
  // and the publisher orders by slot_index, not by role.
  await tx.insert(draftAssets).values(inserted.map((a, i) => ({ draftId: draft.id, assetId: a.id, slotIndex: i, role: "primary" as const })));
  const [post] = await tx
    .insert(posts)
    .values({ draftId: draft.id, brandId, channel: "instagram", status: "queued", scheduledFor: when })
    .returning({ id: posts.id });

  cut.stage = "scheduled";
  delete cut.plan;
  // A Story posts no caption; the cut keeps the one it has.
  if (story) cut.placement = "story";
  else { delete cut.placement; cut.caption = caption; }
  cut.scheduledFor = when.toISOString();
  cut.postId = post.id;
  if (collaborators.length > 0) cut.collaborators = collaborators;
  else delete cut.collaborators;
  setCutUserTags(cut, userTags);
  const now = new Date();
  cut.updatedAt = now.toISOString();
  const [saved] = await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, row.id)).returning();
  return toView(saved, scope.slug, undefined, undefined, undefined, await brandTextPalette(scope.brandId, scope.slug, tx));
}

/** Takes a scheduled uploaded cut off the calendar (only before it starts publishing); it goes back to Final review. */
export async function unscheduleUploadedCut(scope: CutScope, ref: string): Promise<ReelCutView> {
  const [row] = await db.select().from(reelCuts).where(and(inScope(scope, ref), eq(reelCuts.status, "ready"))).limit(1);
  if (!row) throw new Error("cut not found");
  const postId = row.cut.postId;
  if (row.cut.stage !== "scheduled" || !postId) throw new CloudScheduleError("this cut is not scheduled");
  const state = (await postStates(scope.brandId, [postId])).get(postId);
  if (state === "posted") throw new CloudScheduleError("this cut is already posted");
  if (state === "scheduled" && !(await cancelScheduledPost(postId, scope.workspaceId))) {
    throw new CloudScheduleError("it's already posting, so it can't be stopped now");
  }
  return db.transaction(async (tx) => {
    const [locked]: ReelCutRow[] = await tx.select().from(reelCuts).where(inScope(scope, row.id)).for("update");
    if (!locked) throw new Error("cut not found");
    const cut: UploadedCut = structuredClone(locked.cut);
    if (cut.postId === postId) {
      cut.stage = "final_review";
      delete cut.postId;
      delete cut.scheduledFor;
      delete cut.platform;
    }
    const now = new Date();
    cut.updatedAt = now.toISOString();
    const [saved] = await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, row.id)).returning();
    return toView(saved, scope.slug, undefined, undefined, undefined, await brandTextPalette(scope.brandId, scope.slug, tx));
  });
}
