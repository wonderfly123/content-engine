/**
 * Put a finished, approved video on the posting calendar as an Instagram Reel.
 * Scheduling IS the approval: the publish cron posts it at the scheduled time.
 *
 * Hosts the video and the confirmed cover frame on the public Vercel Blob store so Instagram can
 * fetch it, then creates asset -> brief -> draft -> post (queued).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { checkUserTags, userTagsMeta } from "@/lib/publishing/user-tags";
import { collaboratorsFor, modeDetails, modeMeta, modeProblem, REEL_MODES, type ReelMode } from "./placement";

export { REEL_MODES, type ReelMode };

export interface ScheduleCutInput {
  brandSlug: string;
  /** The workspace the brand must belong to (slugs are only unique inside a workspace). Left out by the command-line script. */
  workspaceId?: string;
  /** Absolute path to the finished video on this machine. */
  video: string;
  caption: string;
  when: Date;
  mode: ReelMode;
  /** Instagram usernames to invite as collaborators (up to 3). Not for a Story. */
  collaborators?: string[];
  /** Instagram usernames tagged in the post (up to 20); on a Story they are mentioned. */
  userTags?: string[];
  /** Seconds into the video of the frame the reviewer confirmed as the cover. Not used for a Story. */
  coverAt?: number;
  /** A library photo of the brand as the cover instead of the frame (lib/reels/cover-photo.ts); the frame then only makes the library thumbnail. Not used for a Story. */
  coverAssetId?: string;
  title?: string;
  /** The review job and cut this video is: gives the finished video a stable id. */
  job?: string;
  cutId?: string;
  /** The cut's clip list, relative to the job's `_cuts` folder (`cut.local.edl`): the finished video inherits its clips' event and tags. */
  edl?: string;
}

export interface ScheduledCut {
  /** Resolves when the finished video's AI tagging (queued after it was filed) has finished; a script waits on it, a request need not. */
  tagging?: Promise<void>;
  postId: string;
  brandName: string;
  title: string;
  when: Date;
  /** Length of the video. */
  seconds: number;
}

export async function scheduleCut(input: ScheduleCutInput): Promise<ScheduledCut> {
  const { brandSlug, video, mode, when } = input;
  const story = mode === "story";
  // A Story has no cover: a frame is still grabbed for the library thumbnail, but it is not posted.
  const photoId = story ? undefined : input.coverAssetId;
  const coverAt = story ? 0 : input.coverAt ?? (photoId ? 0 : undefined);
  const caption = input.caption.trim();
  if (!existsSync(video) || !/\.(mp4|mov)$/i.test(video)) throw new Error(`not a video file: ${video}`);
  if (!caption && !story) throw new Error("caption is empty");
  if (Number.isNaN(when.getTime())) throw new Error("cannot read the scheduled time");
  if (when.getTime() < Date.now() + 60_000) throw new Error("the scheduled time is in the past; scheduled posts publish as soon as they are due");
  if (!REEL_MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  const collabs = collaboratorsFor(mode, input.collaborators);
  if (!collabs.ok) throw new Error(collabs.problem);
  const tags = checkUserTags(input.userTags);
  if (!tags.ok) throw new Error(tags.problem);
  if (!process.env.BLOB_READ_WRITE_TOKEN?.startsWith("vercel_blob_rw_")) throw new Error("BLOB_READ_WRITE_TOKEN is not set in .env.local");

  const probe = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", video], { encoding: "utf8" }),
  ) as { streams: Array<{ width: number; height: number }>; format: { duration: string } };
  const { width, height } = probe.streams[0];
  const durationSec = Math.round(Number(probe.format.duration));
  const tooBigForMode = modeProblem(mode, { seconds: Number(probe.format.duration), sizeBytes: statSync(video).size });
  if (tooBigForMode) throw new Error(tooBigForMode);
  if (coverAt === undefined || !Number.isFinite(coverAt) || coverAt < 0 || coverAt > Number(probe.format.duration)) throw new Error("the cover frame is outside the video");
  const work = mkdtempSync(join(tmpdir(), "cut-"));
  const cover = join(work, "cover.jpg");
  const thumb = join(work, "thumb.jpg");
  // Stay a little inside the end so there is always a frame to grab.
  const at = Math.max(0, Math.min(coverAt, Number(probe.format.duration) - 0.1)).toFixed(3);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", at, "-i", video, "-frames:v", "1", "-q:v", "2", cover]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", cover, "-vf", "scale=540:-2", thumb]);
  if (!existsSync(cover) || !existsSync(thumb)) throw new Error("could not grab the cover frame");

  const { db, schema } = await import("@/lib/db");
  const { and, eq } = await import("drizzle-orm");
  const { put } = await import("@vercel/blob");

  const matches = await db
    .select()
    .from(schema.brands)
    .where(input.workspaceId ? and(eq(schema.brands.slug, brandSlug), eq(schema.brands.workspaceId, input.workspaceId)) : eq(schema.brands.slug, brandSlug))
    .limit(2);
  if (matches.length > 1) throw new Error(`more than one brand has the slug "${brandSlug}"; say which workspace it belongs to`);
  const [brand] = matches;
  if (!brand) throw new Error(`no brand with slug "${brandSlug}"`);
  const [conn] = await db
    .select({ status: schema.channelConnections.status })
    .from(schema.channelConnections)
    .where(and(eq(schema.channelConnections.brandId, brand.id), eq(schema.channelConnections.channel, "instagram")))
    .limit(1);
  if (!conn || conn.status !== "connected") throw new Error(`brand "${brandSlug}" has no connected Instagram account`);
  const { attachCover, coverForPost } = await import("./cover-photo");
  const coverPhoto = photoId ? await coverForPost({ brandId: brand.id, workspaceId: brand.workspaceId }, photoId) : null;

  const title = input.title ?? basename(video).replace(/\.[^.]+$/, "");
  const stem = `${brandSlug}/${title.replace(/[^a-zA-Z0-9-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase()}`;
  const size = statSync(video).size;
  const hosted = await put(`reels/${stem}.mp4`, createReadStream(video), { access: "public", addRandomSuffix: true, contentType: "video/mp4", multipart: true });
  const hostedThumb = await put(`reels/${stem}.jpg`, readFileSync(thumb), { access: "public", addRandomSuffix: true, contentType: "image/jpeg" });
  const hostedCover = story || coverPhoto ? null : await put(`reels/${stem}-cover.jpg`, readFileSync(cover), { access: "public", addRandomSuffix: true, contentType: "image/jpeg" });

  // The finished video joins the library (section finished_edits, with the event and tags of its clips). A failure
  // there falls back to a plain asset, so scheduling is never held up.
  const { fileFinishedVideoSafe } = await import("@/lib/assets/finished");
  const { localCutKey, sourceFilesOfCut } = await import("./finished-sources");
  const sources = input.job ? await sourceFilesOfCut(input.job, input.edl) : { names: [], clipCount: 0 };
  const filed = await fileFinishedVideoSafe({
    brandId: brand.id, workspaceId: brand.workspaceId, origin: "local", title, storageUrl: hosted.url, thumbnailUrl: hostedThumb.url,
    key: input.job && input.cutId ? localCutKey(input.job, input.cutId) : `local:file:${createHash("sha1").update(video).digest("hex").slice(0, 16)}`,
    durationSec, width, height, sizeBytes: size, jobId: input.job, cutId: input.cutId, sourceFileNames: sources.names, clipCount: sources.clipCount,
  });
  const [asset] = filed ? [{ id: filed.assetId }] : await db.insert(schema.assets).values({
    brandId: brand.id, kind: "video", label: title, tags: ["finished-cut"], storageUrl: hosted.url, thumbnailUrl: hostedThumb.url,
    durationSec, width, height, mimeType: "video/mp4", sizeBytes: size, source: "uploaded", section: "finished_edits", notes: `from ${video}`,
  }).returning({ id: schema.assets.id });
  const [brief] = await db.insert(schema.briefs).values({
    brandId: brand.id, channel: "instagram", format: modeDetails(mode).format, title, status: "approved",
    targetPublishDate: when.toISOString().slice(0, 10), reviewedAt: new Date(),
  }).returning({ id: schema.briefs.id });
  const [draft] = await db.insert(schema.drafts).values({
    briefId: brief.id, brandId: brand.id, channel: "instagram", format: modeDetails(mode).format, caption: story ? "" : caption, status: "scheduled", reviewedAt: new Date(),
    metaJson: { title, ...modeMeta(mode, collabs.names), ...userTagsMeta(tags.names), sourceFile: video },
  }).returning({ id: schema.drafts.id });
  const links: Array<{ draftId: string; assetId: string; slotIndex: number; role: "primary" | "cover" }> = [{ draftId: draft.id, assetId: asset.id, slotIndex: 0, role: "primary" }];
  if (hostedCover) {
    const [coverAsset] = await db.insert(schema.assets).values({
      brandId: brand.id, kind: "image", label: `${title} cover`, tags: ["reel-cover"], storageUrl: hostedCover.url, thumbnailUrl: hostedThumb.url,
      width, height, mimeType: "image/jpeg", sizeBytes: statSync(cover).size, source: "uploaded", section: "finished_edits", notes: `frame at ${at}s of ${video}`,
    }).returning({ id: schema.assets.id });
    links.push({ draftId: draft.id, assetId: coverAsset.id, slotIndex: 1, role: "cover" });
  }
  await db.insert(schema.draftAssets).values(links);
  // The reviewer's library photo is the cover (Instagram cover_url) instead of the frame.
  if (coverPhoto) await attachCover(db, brand.id, draft.id, 1, coverPhoto, title);
  const [post] = await db.insert(schema.posts).values({
    draftId: draft.id, brandId: brand.id, channel: "instagram", status: "queued", scheduledFor: when,
  }).returning({ id: schema.posts.id });

  // Tag the new finished video like any library video (this machine has ffmpeg); after the post is made, and never able to stop it.
  const { queueFinishedTagging } = await import("@/lib/assets/finished-tagging");
  return { postId: post.id, brandName: brand.name, title, when, seconds: Number(probe.format.duration), tagging: queueFinishedTagging(filed) };
}
