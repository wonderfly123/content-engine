/**
 * Writing the cut for a post that has none (what it holds: ./direct-cut.ts): the video goes to R2 under the same key
 * scheme as a connector upload (so /api/reels/media plays it), with one media_objects row counting it, and the
 * `reel_cuts` row is inserted already `scheduled`. Used by the owner's command-line tools, like ./local-rows.ts:
 * nothing here checks a signed-in user.
 */
import { randomUUID } from "node:crypto";
import { createWriteStream, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { storageRoom } from "@/lib/limits/storage";
import { buildReelCutKey } from "@/lib/storage/keys";
import { copyObject, headObject, putObjectFile } from "@/lib/storage/r2";
import { coverOfDraft, DIRECT_JOB, directCut, freeCutId, hostedVideoOf, modeFromDraft, type DirectCutDetails, type HostedVideo } from "./direct-cut";
import type { OwnerScope } from "./local-rows";
import { stampOf } from "./stores/local-files";
import type { Tx } from "./stores/cloud";

const { assets, draftAssets, drafts, mediaObjects, posts, reelCuts } = schema;

/** The finished video: a file on this machine, or an object already on R2. */
export type CutVideo = { kind: "file"; path: string } | { kind: "r2"; key: string };

export interface LinkedCut {
  ref: string;
  cutId: string;
  /** False when the post already had a cut: nothing was written. */
  created: boolean;
}

async function cutOfPost(brandId: string, postId: string, tx: Tx | typeof db): Promise<LinkedCut | null> {
  const [row] = await tx
    .select({ ref: reelCuts.id, cutId: reelCuts.cutId })
    .from(reelCuts)
    .where(and(eq(reelCuts.brandId, brandId), sql`${reelCuts.cut}->>'postId' = ${postId}`))
    .limit(1);
  return row ? { ...row, created: false } : null;
}

/** Throws a plain sentence when a file of this size does not fit in the organization's storage. */
export async function requireStorageRoom(workspaceId: string, bytes: number): Promise<void> {
  const room = await storageRoom(workspaceId);
  if (room.full || room.usedBytes + bytes > room.limitBytes) throw new Error("the organization is out of storage for this file");
}

async function sizeOfVideo(video: CutVideo): Promise<number> {
  const size = video.kind === "file" ? (await stampOf(video.path))?.size : (await headObject(video.key))?.size;
  if (!size) throw new Error("the video file is missing or empty");
  return size;
}

/** Makes the post's cut. Running it again for the same post changes nothing. */
export async function createDirectCut(scope: OwnerScope, details: DirectCutDetails, video: CutVideo): Promise<LinkedCut> {
  const already = await cutOfPost(scope.brandId, details.postId, db);
  if (already) return already;
  const size = await sizeOfVideo(video);
  await requireStorageRoom(scope.workspaceId, size);
  const id = randomUUID();
  const key = buildReelCutKey({ workspaceId: scope.workspaceId, rowId: id, version: 1 });
  // The file first, so the row never shows without one.
  if (video.kind === "file") await putObjectFile(key, video.path, "video/mp4");
  else await copyObject(video.key, key);

  return db.transaction(async (tx): Promise<LinkedCut> => {
    // The post's row is the lock: two runs for one post cannot both make a cut.
    const [post] = await tx.select({ id: posts.id }).from(posts).where(and(eq(posts.id, details.postId), eq(posts.brandId, scope.brandId))).for("update");
    if (!post) throw new Error("the post is not on this brand's calendar");
    const meanwhile = await cutOfPost(scope.brandId, details.postId, tx);
    if (meanwhile) return meanwhile;
    const used = await tx.select({ cutId: reelCuts.cutId }).from(reelCuts).where(and(eq(reelCuts.brandId, scope.brandId), eq(reelCuts.job, DIRECT_JOB)));
    const cutId = freeCutId(details.title, new Set(used.map((r) => r.cutId)));
    const [media] = await tx
      .insert(mediaObjects)
      .values({ workspaceId: scope.workspaceId, brandId: scope.brandId, kind: "preview", r2Key: key, filename: `${cutId}-v1.mp4`, contentType: "video/mp4", sizeBytes: size, status: "ready", uploadedBy: scope.ownerId })
      .returning({ id: mediaObjects.id });
    const now = new Date();
    const cut = directCut(details, { cutId, key, mediaId: media.id, now });
    const inserted = await tx
      .insert(reelCuts)
      .values({ id, workspaceId: scope.workspaceId, brandId: scope.brandId, job: DIRECT_JOB, cutId, cut, version: 1, status: "ready", uploadedBy: scope.ownerId, updatedAt: now })
      .onConflictDoNothing({ target: [reelCuts.brandId, reelCuts.job, reelCuts.cutId] })
      .returning({ id: reelCuts.id });
    if (inserted.length === 0) throw new Error("another cut took this name meanwhile; run again");
    return { ref: id, cutId, created: true };
  });
}

/** A queued post with no cut: what its cut would hold, or why one cannot be made from it. */
export type BarePost =
  | { postId: string; when: Date; title: string; details: DirectCutDetails; video: HostedVideo }
  | { postId: string; when: Date; title: string; problem: string };

export async function barePosts(scope: OwnerScope): Promise<BarePost[]> {
  const queued = await db
    .select({ postId: posts.id, when: posts.scheduledFor, draftId: posts.draftId, format: drafts.format, caption: drafts.caption, meta: drafts.metaJson })
    .from(posts)
    .innerJoin(drafts, eq(drafts.id, posts.draftId))
    .where(and(eq(posts.brandId, scope.brandId), eq(posts.channel, "instagram"), eq(posts.status, "queued")))
    .orderBy(asc(posts.scheduledFor));
  const out: BarePost[] = [];
  for (const post of queued) {
    if (await cutOfPost(scope.brandId, post.postId, db)) continue;
    const files = await db
      .select({ role: draftAssets.role, id: assets.id, kind: assets.kind, label: assets.label, storageUrl: assets.storageUrl, durationSec: assets.durationSec, notes: assets.notes })
      .from(draftAssets)
      .innerJoin(assets, eq(assets.id, draftAssets.assetId))
      .where(and(eq(draftAssets.draftId, post.draftId), eq(assets.brandId, scope.brandId)))
      .orderBy(asc(draftAssets.slotIndex));
    const meta = post.meta as Record<string, unknown> | null;
    const primary = files.filter((f) => f.role === "primary");
    const main = primary[0];
    const title = (typeof meta?.title === "string" && meta.title.trim()) || main?.label || "Scheduled video";
    const base = { postId: post.postId, when: post.when, title };
    const video = main?.kind === "video" ? hostedVideoOf(main.storageUrl, scope.workspaceId) : null;
    if (primary.length !== 1 || main.kind !== "video") out.push({ ...base, problem: "not a single video (a carousel, a picture post, or no file)" });
    else if (!video) out.push({ ...base, problem: "its video is not in our storage" });
    else if (!main.durationSec) out.push({ ...base, problem: "its video has no length recorded" });
    else {
      const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((n): n is string => typeof n === "string") : []);
      out.push({
        ...base,
        video,
        details: {
          title,
          seconds: main.durationSec,
          postId: post.postId,
          when: post.when,
          caption: post.caption ?? "",
          mode: modeFromDraft(post.format, meta),
          ...coverOfDraft(meta, files.find((f) => f.role === "cover") ?? null),
          collaborators: names(meta?.collaborators),
          userTags: names(meta?.userTags),
        },
      });
    }
  }
  return out;
}

/** A copy of a video from our public store, in a new temporary folder. */
async function download(url: string): Promise<string> {
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok || !res.body) throw new Error(`could not download the video (${res.status})`);
  const file = join(mkdtempSync(join(tmpdir(), "link-")), "video.mp4");
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(file));
  return file;
}

/** Makes the cut for one bare post from the video it will post. */
export async function linkBarePost(scope: OwnerScope, post: Extract<BarePost, { details: DirectCutDetails }>): Promise<LinkedCut> {
  const video: CutVideo = post.video.kind === "r2" ? post.video : { kind: "file", path: await download(post.video.url) };
  return createDirectCut(scope, post.details, video);
}
