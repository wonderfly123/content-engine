/**
 * A cut in the Reels review pipeline (Review and edit, Final review). The database is the one record of
 * review state: every cut is a `reel_cuts` row, addressed by its id (`ref`), and all state lives in
 * `row.cut`.
 *
 * Files:
 *   - `cut.preview` / `cut.final` are R2 keys, for every row. They never leave the server.
 *   - `cut.local` (optional) names the cut's files on the owner's machine, relative to the job's `_cuts`
 *     folder. A cut "has local files" on a server when the caller passes `requireLocalReels()`, `local` is
 *     set, and the job folder exists under VIDEO_JOBS_DIR there (lib/reels/stores/local-files.ts).
 *
 * The browser's view carries no paths and no keys: `preview` and `final` are the words "preview" and
 * "final" (the media route serves the local file or a short presigned link), and capability flags say what
 * the cut offers here.
 */
import type { StoredCutMusic } from "@/lib/editor/manifest";
import type { BedContentType } from "@/lib/storage/keys";
import type { ReelCut } from "@/lib/reels/store";

/** What a request about a cut names: its row id. */
export type CutRef = { ref: string };

/** The brand a cut was checked against (from `requireOwned` / `requireBrand`). */
export interface CutScope {
  workspaceId: string;
  brandId: string;
  slug: string;
}

/** What the browser may ask for of a cut's video. */
export const MEDIA_FILES = ["preview", "final"] as const;
export type MediaFile = (typeof MEDIA_FILES)[number];

/** A local file as it was when last uploaded to R2: a sync compares these to see whether the file changed. */
export interface FileStamp {
  path: string;
  size: number;
  mtimeMs: number;
}

/** The cut's files on the owner's machine, relative to `<VIDEO_JOBS_DIR>/<job>/_cuts`. */
export interface LocalFiles {
  preview?: string;
  final?: string;
  /** The clip list (EDL) the preview was rendered from: with it, Edit clips and notes pinned to clips work. */
  edl?: string;
  /** Set once the reviewer edits clips in the app: what the editor made. */
  original?: { edl: string; preview: string };
  /** The reviewer's voice-over recording. */
  voiceover?: string;
  /** What was last uploaded to R2 as the row's `preview` / `final`. */
  uploaded?: { preview?: FileStamp; final?: FileStamp };
}

/**
 * Set when a new local preview or final could not be uploaded to R2: the local change stands, the row keeps
 * the older cloud file, and `reel:sync push` (or the next local change) retries.
 */
export interface CloudStale {
  preview?: boolean;
  final?: boolean;
  at: string;
  error: string;
}

/**
 * One shot of a cut whose footage is in the brand's library (an `assets` row of the cut's brand, a video): which
 * asset, where the shot starts in it and how much of it is used (seconds), the playback speed, the horizontal crop for
 * landscape footage, and whether the shot keeps its own sound.
 */
export interface CloudClip {
  assetId: string;
  in: number;
  dur: number;
  speed: number;
  cropX?: number;
  sound?: boolean;
}

/** A sound bed on R2 (see CloudClips.bed). */
export interface CutBed {
  key: string;
  sizeBytes: number;
  contentType: BedContentType;
}

/** A render of a new clip list in the cloud, in flight (lib/reels/cloud-render.ts). */
export interface CloudRender {
  /** The job the render container's callback must name. */
  jobId: string;
  requestedAt: string;
  /** Supabase auth user id of whoever saved the edit. */
  by: string;
  /** The clips being rendered; they become `list` when the render lands. */
  list: CloudClip[];
  /** Where the container writes the video (the cut's next version key). Never leaves the server. */
  key: string;
}

/**
 * A cut uploaded with its shot list by library asset id (finish_cut_upload `clips`): with it, Edit clips and notes
 * pinned to clips work on the live site, from web copies of the library videos, and a saved edit is rendered in the
 * cloud. The list always matches the current video.
 */
export interface CloudClips {
  /** The shots of the current video, in play order. */
  list: CloudClip[];
  /** Set by the first edit saved in the app: what the uploader made (its list, video key and length), for "Back to the original cut". */
  original?: { list: CloudClip[]; key: string; seconds: number };
  /** A render in flight, or null. One older than 30 minutes counts as failed (lib/reels/cloud-clips.ts). */
  render?: CloudRender | null;
  /**
   * The cut's music and voice-over WITHOUT any shot's own sound, uploaded with the video (start_cut_upload `bed`). Every
   * render plays it from 0 under the shots; without it a render uses the audio of the uploaded video. Required when a
   * shot keeps its own sound. The key never leaves the server.
   */
  bed?: CutBed;
  /** How the last render ended, and what it cost in container seconds. */
  lastRender?: { at: string; jobId: string; ok: boolean; computeSeconds: number | null; error?: string };
}

/** A cut as stored in `reel_cuts.cut`: review state, R2 keys, and the optional local-file attachment. */
export interface UploadedCut extends Omit<ReelCut, "edl" | "original" | "voiceover"> {
  /** The media_objects row that counts the current preview against the workspace's storage. */
  mediaId?: string;
  /** The same for `final`, when it is a different file from `preview`. */
  finalMediaId?: string;
  /** The Epidemic Sound track the cut named on upload, if any. */
  music?: StoredCutMusic | null;
  local?: LocalFiles;
  cloudStale?: CloudStale;
  /** The cut's shots by library asset, when it was uploaded with them. */
  clips?: CloudClips;
}

/** A cut as the review pages see it. */
export interface ReelCutView extends Omit<UploadedCut, "preview" | "final" | "mediaId" | "finalMediaId" | "music" | "local" | "cloudStale" | "clips"> {
  job: string;
  brand: string;
  /** The `reel_cuts` row id: every request about the cut names it. */
  ref: string;
  /** Which version of the cloud file this is (1, 2, ...). */
  version: number;
  preview: "preview";
  final?: "final";
  /** This server has the cut's local files and the caller may use them: voice-over, opening text, the local schedule path. */
  local: boolean;
  /** Edit clips and notes pinned to clips work for this cut: its local clip list is on this server, or it has cloud clips. */
  clips: boolean;
  /** The cut's clips are library assets: Edit clips plays web copies and a saved edit renders in the cloud. */
  cloudClips: boolean;
  /** Since when a saved edit has been rendering (ISO time), or null. */
  rendering: string | null;
  /** Why the last saved edit did not render (the earlier video is still in place), or null. */
  renderError: string | null;
  /** Every clip of a cloud-clips cut has its web copy ready (always true for other cuts). */
  clipsReady: boolean;
  /** How many of those web copies are still being made. */
  clipsPreparing: number;
  /** The reviewer edited the clips in the app (the editor's version is kept and can be restored). */
  edited: boolean;
  /** A voice-over recording is attached. */
  recorded: boolean;
  /** The cut was made on the owner's machine (it has local files somewhere), whether or not this server has them. */
  localOrigin: boolean;
  /** The cloud copy of the video is older than the local file. */
  cloudStale: boolean;
}

export const REEL_CUT_STATUSES = ["pending", "ready", "deleted"] as const;
/** pending: the first upload has not finished. ready: in review. deleted: taken out of review (files kept). */
export type ReelCutStatus = (typeof REEL_CUT_STATUSES)[number];

/** The upload in flight for a row (start_cut_upload), until finish_cut_upload checks the file. */
export interface PendingUpload {
  key: string;
  version: number;
  sizeBytes: number;
  startedAt: string;
  startedBy: string;
  title: string;
  seconds: number;
  mode: "music" | "voice";
  caption: string;
  coverAt: number | null;
  music: StoredCutMusic | null;
  /** Opening-line drafts sent with the upload (kept for reference). Absent on uploads started before they were kept. */
  hookOptions?: string[];
  /** The sound bed declared at start, uploaded next to the video; checked and kept (with a clip list) at finish. */
  bed?: CutBed;
}

/** An earlier version, kept so nothing is lost when a new one replaces it. */
export interface CutVersion {
  version: number;
  key: string;
  mediaId: string | null;
  replacedAt: string;
}
