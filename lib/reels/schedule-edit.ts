/**
 * Changing a cut that is already on the calendar, in place: its caption, time, where it goes, cover frame,
 * collaborators and tagged people. Scheduling (./schedule-cloud.ts, ./schedule.ts) writes those on three records, and
 * an edit leaves all of them as unscheduling and scheduling again with the new choices would:
 *
 *   posts      `scheduled_for`
 *   drafts     `format`, `caption` and `meta_json` (trialReel, reelsOnly, collaborators, userTags, coverAtMs): what the
 *              publish cron reads (lib/pipelines/publish.ts), with its brief's format and date
 *   reel_cuts  `cut.scheduledFor`, `caption`, `trial`, `placement`, `coverAt`, `collaborators`, `userTags`
 *
 * The video and pictures are never touched. A Story posts the same file as a Reel, so a video can move between them.
 * A cover that is a picture of its own (role "cover" on the draft: a library photo, or the frame ./schedule.ts uploaded)
 * is what Instagram gets whatever `coverAtMs` says, so another frame is refused there.
 *
 * Everything happens in one transaction that locks the cut, then its post, then the draft. The publish cron moves the
 * post to `publishing` before it reads the draft, so it sees all of an edit or none of it. A post that is due is
 * refused: the cron may already have picked it up. The caller has already checked access to the row's brand.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { DraftMeta } from "@/lib/db/types";
import { checkUserTags, userTagsMeta } from "@/lib/publishing/user-tags";
import { attachCover, COVER_CHANGED, COVER_PHOTO_PICTURES } from "./cover-photo";
import { modeFromDraft } from "./direct-cut";
import { collaboratorsFor, cutFieldsFor, modeDetails, modeMeta, modeProblem, REEL_MODES, setCutUserTags, type ReelMode } from "./placement";
import { CloudScheduleError, coverFrameProblem, photoCover, pictureModeProblem, timeProblem } from "./schedule-cloud";
import { tiktokChoiceProblem } from "./schedule-tiktok";
import { isPictureStory } from "./slide-frame";
import { getUploadedRow, inScope, settleSchedule, viewOf, type ReelCutRow, type Tx } from "./stores/cloud";
import { isPictureKind, type CutScope, type ReelCutView, type UploadedCut } from "./stores/types";

const { assets, briefs, draftAssets, drafts, mediaObjects, posts, reelCuts } = schema;

export const NOT_SCHEDULED = "This cut is not scheduled.";
export const ALREADY_POSTED = "This post is already posted.";
export const ALREADY_PUBLISHING = "This post is already publishing.";
export const POST_FAILED = "This post failed to go out and is waiting to be tried again. Unschedule it first to change it.";
export const NOTHING_TO_CHANGE = "Nothing to change.";
export const HOOK_IN_VIDEO = "The opening text is part of the video. Unschedule this cut first to change it.";
export const STORY_NO_CAPTION = "A Story has no caption.";
export const STORY_NO_COVER = "A Story has no cover.";
export const COVER_IS_PHOTO = "This post's cover is a photo, not a frame of the video. Unschedule it first to change its cover.";
export const COVER_IS_UPLOADED = "This post's cover was uploaded as its own picture when it was scheduled. Unschedule it first to change its cover.";
export const NEEDS_COVER = "Choose a cover frame: a Story has none, and this needs one.";

/** A post this close to its time counts as due: the publish cron could pick it up while the change is being saved. */
const DUE_MARGIN_MS = 10_000;

/** What to change; a field left out stays as it is. */
export interface EditScheduledInput {
  caption?: string;
  when?: Date;
  mode?: ReelMode;
  /** Seconds into the video of the cover frame. */
  coverAt?: number;
  /** The whole new list; an empty one removes them. */
  collaborators?: string[];
  /** The whole new list; an empty one removes them. */
  userTags?: string[];
}

type PostRow = typeof posts.$inferSelect;
type DraftRow = typeof drafts.$inferSelect;
/** The parts of a draft an edit may change. */
type DraftFields = Pick<DraftRow, "format" | "caption" | "metaJson">;

const refuse = (problem: string | null): void => {
  if (problem) throw new CloudScheduleError(problem);
};

/** Why this post cannot be changed any more, in plain words; null when it can. Pure. */
export function postEditProblem(post: Pick<PostRow, "status" | "scheduledFor">, now: Date): string | null {
  if (post.status === "published") return ALREADY_POSTED;
  if (post.status === "failed") return POST_FAILED;
  return post.status !== "queued" || post.scheduledFor.getTime() <= now.getTime() + DUE_MARGIN_MS ? ALREADY_PUBLISHING : null;
}

export async function editScheduledCut(scope: CutScope, ref: string, input: EditScheduledInput, admin = false): Promise<ReelCutView> {
  const { when, mode } = input;
  if (Object.values(input).every((v) => v === undefined)) throw new CloudScheduleError(NOTHING_TO_CHANGE);
  if (when) refuse(timeProblem(when));
  if (mode !== undefined && !REEL_MODES.includes(mode)) throw new CloudScheduleError(`unknown mode ${mode}`);
  const collabs = collaboratorsFor(mode, input.collaborators);
  if (!collabs.ok) throw new CloudScheduleError(collabs.problem);
  const tags = checkUserTags(input.userTags);
  if (!tags.ok) throw new CloudScheduleError(tags.problem);
  const change: EditScheduledInput = { ...input, caption: input.caption?.trim(), collaborators: input.collaborators && collabs.names, userTags: input.userTags && tags.names };

  const before = await getUploadedRow(scope, ref);
  if (!before) throw new Error("cut not found");
  // A Story that becomes a Reel gets its cover photo back, when the cut has one; checked again on the locked row.
  const photoId = !isPictureKind(before.cut.kind) && before.cut.stage === "scheduled" && before.cut.placement === "story" && mode !== undefined && mode !== "story" ? before.cut.coverAssetId : undefined;
  const cover = photoId ? await photoCover(scope, photoId) : null;

  const saved = await db.transaction(async (tx): Promise<ReelCutRow> => {
    const [row] = await tx.select().from(reelCuts).where(and(inScope(scope, ref), eq(reelCuts.status, "ready"))).for("update");
    if (!row) throw new Error("cut not found");
    const cut: UploadedCut = structuredClone(row.cut);
    await settleSchedule(tx, scope.brandId, cut);
    if (cut.stage === "posted") throw new CloudScheduleError(ALREADY_POSTED);
    if (cut.stage !== "scheduled" || !cut.postId) throw new CloudScheduleError(NOT_SCHEDULED);
    const [post] = await tx.select().from(posts).where(and(eq(posts.id, cut.postId), eq(posts.brandId, scope.brandId))).for("update");
    if (!post) throw new CloudScheduleError(NOT_SCHEDULED);
    refuse(postEditProblem(post, new Date()));
    const [draft] = await tx.select().from(drafts).where(and(eq(drafts.id, post.draftId), eq(drafts.brandId, scope.brandId))).for("update");
    if (!draft) throw new Error("the post has no draft");

    // A TikTok post keeps its TikTok choices: its caption, time and cover frame can change.
    if (post.channel === "tiktok") refuse(tiktokChoiceProblem(change));

    const next: DraftFields = { format: draft.format, caption: draft.caption, metaJson: { ...draft.metaJson } };
    if (isPictureKind(cut.kind)) editPictures(cut, next, change);
    else {
      const to = editVideo(cut, next, change);
      if (to.story && !to.wasStory) {
        refuse(modeProblem("story", { seconds: cut.seconds, sizeBytes: await videoSize(tx, draft.id, cut) }));
        await tx.delete(draftAssets).where(and(eq(draftAssets.draftId, draft.id), eq(draftAssets.role, "cover")));
      } else if (!to.story && to.wasStory) {
        if ((cut.coverAssetId ?? null) !== (cover?.photo.id ?? null)) throw new CloudScheduleError(COVER_CHANGED);
        setFrame(cut, next.metaJson, change.coverAt ?? cut.coverAt, cover !== null);
        if (cover) await attachCover(tx, scope.brandId, draft.id, 1, cover, `${row.job} · ${cut.title}`);
      } else if (change.coverAt !== undefined && !sameFrame(cut, next.metaJson, change.coverAt)) {
        if (to.story) throw new CloudScheduleError(STORY_NO_COVER);
        const [own] = await tx.select({ id: draftAssets.assetId }).from(draftAssets).where(and(eq(draftAssets.draftId, draft.id), eq(draftAssets.role, "cover"))).limit(1);
        if (own) throw new CloudScheduleError(cut.coverAssetId ? COVER_IS_PHOTO : COVER_IS_UPLOADED);
        setFrame(cut, next.metaJson, change.coverAt, false);
      }
    }
    if (change.userTags) {
      delete next.metaJson.userTags;
      Object.assign(next.metaJson, userTagsMeta(change.userTags));
      setCutUserTags(cut, change.userTags);
    }

    const now = new Date();
    const time = when ?? post.scheduledFor;
    cut.scheduledFor = time.toISOString();
    cut.updatedAt = now.toISOString();
    await tx.update(drafts).set(next).where(eq(drafts.id, draft.id));
    await tx.update(posts).set({ scheduledFor: time, updatedAt: now }).where(eq(posts.id, post.id));
    if (when || next.format !== draft.format) {
      await tx.update(briefs).set({ format: next.format, ...(when ? { targetPublishDate: when.toISOString().slice(0, 10) } : {}) }).where(and(eq(briefs.id, draft.briefId), eq(briefs.brandId, scope.brandId)));
    }
    const changed = Object.entries(input).filter(([, v]) => v !== undefined).map(([k]) => k);
    await tx.insert(schema.events).values({ entityType: "post", entityId: post.id, brandId: scope.brandId, actor: "user", note: `Changed while scheduled: ${changed.join(", ")}` });
    const [out] = await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, row.id)).returning();
    return out;
  });
  return viewOf(saved, scope.slug, admin);
}

/** A carousel, picture post or photo Story: its shape says where it goes, and its first picture is its cover. */
function editPictures(cut: UploadedCut, next: DraftFields, change: EditScheduledInput): void {
  const story = isPictureStory(cut);
  refuse(pictureModeProblem(story, change.mode));
  if (change.coverAt !== undefined) throw new CloudScheduleError(COVER_PHOTO_PICTURES);
  if (change.caption !== undefined) setCaption(cut, next, change.caption, story);
  if (change.collaborators) {
    const checked = collaboratorsFor(story ? "story" : change.mode, change.collaborators);
    if (!checked.ok) throw new CloudScheduleError(checked.problem);
    delete next.metaJson.collaborators;
    delete cut.collaborators;
    if (checked.names.length > 0) next.metaJson.collaborators = cut.collaborators = checked.names;
  }
}

/** Where a video goes, its collaborators and its caption. The cover is the caller's: it may need the database. */
function editVideo(cut: UploadedCut, next: DraftFields, change: EditScheduledInput): { story: boolean; wasStory: boolean } {
  const from = modeFromDraft(next.format, next.metaJson);
  const mode = change.mode ?? from;
  const story = mode === "story";
  const wasStory = from === "story";
  const checked = collaboratorsFor(mode, change.collaborators);
  if (!checked.ok) throw new CloudScheduleError(checked.problem);
  if (mode !== from || change.collaborators) {
    // As in scheduling: every Reel, a trial one too, keeps its collaborators; a Story has none.
    const names = change.collaborators ? checked.names : story ? [] : savedNames(next.metaJson.collaborators);
    const { trialReel: _trial, reelsOnly: _reelsOnly, collaborators: _collaborators, ...rest } = next.metaJson;
    next.metaJson = { ...rest, ...modeMeta(mode, names) };
    next.format = modeDetails(mode).format;
    Object.assign(cut, cutFieldsFor(mode, names));
  }
  if (story && !wasStory) {
    // The cut keeps its caption (or the one sent) and its cover, so it can go back to being a Reel.
    next.caption = "";
    if (change.caption !== undefined) cut.caption = change.caption;
    delete next.metaJson.coverAtMs;
  } else if (change.caption !== undefined || (wasStory && !story)) setCaption(cut, next, change.caption ?? (cut.caption ?? "").trim(), story);
  return { story, wasStory };
}

function setCaption(cut: UploadedCut, next: DraftFields, caption: string, story: boolean): void {
  if (story) {
    if (caption) throw new CloudScheduleError(STORY_NO_CAPTION);
    return;
  }
  if (!caption) throw new CloudScheduleError("caption is empty");
  next.caption = caption;
  cut.caption = caption;
}

/** Records the cover frame: on the cut, and on the draft unless a photo is the cover (the frame is then only kept as the fallback). */
function setFrame(cut: UploadedCut, meta: DraftMeta, coverAt: number | undefined, photo: boolean): void {
  if (coverAt === undefined) {
    if (photo) return;
    throw new CloudScheduleError(NEEDS_COVER);
  }
  refuse(coverFrameProblem(coverAt, cut.seconds));
  cut.coverAt = coverAt;
  if (!photo) meta.coverAtMs = Math.round(coverAt * 1000);
}

/** Whether this is the cover frame the post already has (a form may send every field back). */
function sameFrame(cut: UploadedCut, meta: DraftMeta, coverAt: number): boolean {
  const now = typeof meta.coverAtMs === "number" ? meta.coverAtMs : cut.coverAt === undefined ? null : Math.round(cut.coverAt * 1000);
  return now === Math.round(coverAt * 1000);
}

const savedNames = (saved: unknown): string[] => (Array.isArray(saved) ? saved.filter((n): n is string => typeof n === "string") : []);

/** The size of the video that posts: on its asset when it was scheduled from a local file, else on the cut's media row. */
async function videoSize(tx: Tx, draftId: string, cut: UploadedCut): Promise<number | null> {
  const [asset] = await tx
    .select({ sizeBytes: assets.sizeBytes })
    .from(draftAssets)
    .innerJoin(assets, eq(assets.id, draftAssets.assetId))
    .where(and(eq(draftAssets.draftId, draftId), eq(draftAssets.role, "primary")))
    .limit(1);
  if (asset?.sizeBytes) return asset.sizeBytes;
  const fileId = cut.finalMediaId ?? cut.mediaId;
  if (!fileId) return null;
  const [file] = await tx.select({ sizeBytes: mediaObjects.sizeBytes }).from(mediaObjects).where(eq(mediaObjects.id, fileId)).limit(1);
  return file?.sizeBytes ?? null;
}
