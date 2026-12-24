/**
 * The cut made for a post that was scheduled straight from a file (scripts/schedule-cut.ts without `--job/--cut`,
 * or scripts/link-bare-posts.ts for a post made earlier). Plan, Calendar and the board expect every scheduled post
 * to have a `reel_cuts` row; this says what that row holds. The database side is ./direct-cut-row.ts.
 *
 * It is a finished video only: no `clips` and no `local`, which is how the app knows there is no clip list, so it
 * offers no Edit clips, voice-over or opening text. `preview` and `final` are the same R2 key, as for an upload.
 *
 * Pure: no database, storage or file access.
 */
import { cutFieldsFor, setCutUserTags, type ReelMode } from "./placement";
import type { UploadedCut } from "./stores/types";
import { defaultCutId } from "./uploads";

/** The job every such cut is filed under (one per brand: cut ids are unique per brand and job). */
export const DIRECT_JOB = "direct-schedule";

export interface DirectCutDetails {
  title: string;
  /** Length of the video. */
  seconds: number;
  postId: string;
  when: Date;
  caption: string;
  mode: ReelMode;
  /** The cover frame, in seconds into the video. Not kept for a Story. */
  coverAt?: number;
  /** The library photo used as the cover instead of the frame. Not kept for a Story. */
  coverAssetId?: string;
  collaborators?: string[];
  userTags?: string[];
}

/** A cut id from the title that the brand's direct job does not use yet: "title", "title-2", "title-3", ... */
export function freeCutId(title: string, taken: ReadonlySet<string>): string {
  const base = defaultCutId(title);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** The stored cut, in the state a cut scheduled from Final review is in. */
export function directCut(d: DirectCutDetails, file: { cutId: string; key: string; mediaId: string; now: Date }): UploadedCut {
  const story = d.mode === "story";
  const cut: UploadedCut = {
    id: file.cutId,
    title: d.title,
    seconds: d.seconds,
    mode: "music",
    stage: "scheduled",
    preview: file.key,
    final: file.key,
    mediaId: file.mediaId,
    hook: "",
    hookBurned: "",
    caption: d.caption.trim(),
    scheduledFor: d.when.toISOString(),
    postId: d.postId,
    updatedAt: file.now.toISOString(),
  };
  if (!story && d.coverAt !== undefined) cut.coverAt = Math.max(0, Math.min(d.coverAt, d.seconds));
  if (!story && d.coverAssetId) cut.coverAssetId = d.coverAssetId;
  Object.assign(cut, cutFieldsFor(d.mode, d.collaborators ?? []));
  if (cut.collaborators === undefined) delete cut.collaborators;
  setCutUserTags(cut, d.userTags ?? []);
  return cut;
}

/** The "where it goes" choice a draft was made with (the reverse of placement.ts modeMeta). */
export function modeFromDraft(format: string, meta: Record<string, unknown> | null): ReelMode {
  if (format === "story") return "story";
  if (meta?.trialReel === "auto") return "trial-auto";
  if (meta?.trialReel === "manual") return "trial-manual";
  return meta?.reelsOnly === true ? "reels-only" : "normal";
}

/** The draft's cover asset (role "cover"), as far as this needs it. */
export interface DraftCover {
  id: string;
  storageUrl: string;
  notes: string | null;
}

/**
 * The cover of a post made earlier. A frame: `coverAtMs` on the draft (cloud scheduling), or the note on the cover
 * picture lib/reels/schedule.ts grabbed ("frame at 3.000s of <file>"). A library photo: the asset itself when it is
 * on R2, or the one its JPEG copy names (lib/reels/cover-photo.ts attachCover).
 */
export function coverOfDraft(meta: Record<string, unknown> | null, cover: DraftCover | null): { coverAt?: number; coverAssetId?: string } {
  if (typeof meta?.coverAtMs === "number") return { coverAt: meta.coverAtMs / 1000 };
  if (!cover) return {};
  const frame = /^frame at (\d+(?:\.\d+)?)s of /.exec(cover.notes ?? "");
  if (frame) return { coverAt: Number(frame[1]) };
  const copy = /^JPEG copy of library photo ([0-9a-f-]{36})$/i.exec(cover.notes ?? "");
  if (copy) return { coverAssetId: copy[1] };
  return cover.storageUrl.startsWith("r2://") ? { coverAssetId: cover.id } : {};
}

/** Where a post's video can be copied from: our R2 bucket (this workspace only) or our public Vercel Blob store. */
export type HostedVideo = { kind: "r2"; key: string } | { kind: "https"; url: string };

export function hostedVideoOf(storageUrl: string, workspaceId: string): HostedVideo | null {
  if (storageUrl.startsWith("r2://")) {
    const key = storageUrl.slice("r2://".length);
    return key.startsWith(`ws/${workspaceId.toLowerCase()}/`) && !key.split("/").includes("..") ? { kind: "r2", key } : null;
  }
  try {
    const url = new URL(storageUrl);
    return url.protocol === "https:" && url.hostname.endsWith(".public.blob.vercel-storage.com") ? { kind: "https", url: url.href } : null;
  } catch {
    return null;
  }
}

/** What to tell the person when the post was made but its cut was not. */
export function linkFailureMessage(postId: string, slug: string, error: string): string {
  return [
    "",
    "!!! THE POST IS SCHEDULED BUT HAS NO CUT IN THE APP !!!",
    `post ${postId}`,
    `reason: ${error}`,
    "Do not run schedule-cut again: that would schedule a second post.",
    `To link it: npx tsx scripts/link-bare-posts.ts ${slug} --post ${postId} --apply`,
  ].join("\n");
}
