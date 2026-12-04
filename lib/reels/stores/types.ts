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

/**
 * What a row in review is. A row with no `kind` is a video (every row made before pictures existed).
 * `image` is a single picture post (exactly one slide); `carousel` has two or more. The kind of a row never changes.
 */
export const PIECE_KINDS = ["video", "carousel", "image"] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];
export type PictureKind = Exclude<PieceKind, "video">;
/** Instagram's API takes at most 10 pictures in one carousel. */
export const MAX_SLIDES = 10;
export const kindForSlides = (count: number): PictureKind => (count === 1 ? "image" : "carousel");
export const isPictureKind = (kind: PieceKind | undefined): kind is PictureKind => kind === "carousel" || kind === "image";
/** slide-01.jpg ... slide-10.jpg: the only slide names there are. */
export const slideFile = (index: number): string => `slide-${String(index + 1).padStart(2, "0")}.jpg`;
export const SLIDE_FILE = /^slide-(0[1-9]|10)\.jpg$/;
export const THUMB_FILE = "thumb.jpg";

/** One picture of a carousel or single picture post, as stored on the row. `key` never leaves the server. */
export interface SlideFile {
  file: string;
  key: string;
  sizeBytes: number;
  /** The media_objects row that counts it against the workspace's storage. */
  mediaId: string | null;
  width: number;
  height: number;
}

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
  /** Absent on a video. On a picture piece `seconds` is 0, `mode` is "music", and `preview` and `final` hold the first slide's key. */
  kind?: PieceKind;
  /** A picture piece's pictures, in the order people swipe. */
  slides?: SlideFile[];
  /** A picture piece's small picture for lists. */
  thumb?: { key: string; mediaId: string | null };
}

/** A cut as the review pages see it. */
export interface ReelCutView extends Omit<UploadedCut, "preview" | "final" | "mediaId" | "finalMediaId" | "music" | "local" | "cloudStale" | "kind" | "slides" | "thumb"> {
  /** video, carousel or image. */
  kind: PieceKind;
  /** A picture piece's slide file names in order (slide-01.jpg, ...), each readable through /api/reels/media; empty for a video. */
  slides: string[];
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
  /** This server has the cut's clip list: Edit clips and notes pinned to clips. */
  clips: boolean;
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
  /** Absent for a video upload. A picture upload: `key` is the first slide's key and `sizeBytes` the total of the slides. */
  kind?: PictureKind;
  /** A picture upload's slides as declared at start, in order. */
  slides?: { file: string; key: string; sizeBytes: number }[];
  thumbKey?: string;
  /** A picture upload's opening-text options, copied onto the cut when it finishes. */
  hookOptions?: string[];
}

/** An earlier version, kept so nothing is lost when a new one replaces it. */
export interface CutVersion {
  version: number;
  key: string;
  mediaId: string | null;
  replacedAt: string;
  /** A picture piece's earlier slides (the files stay on R2). */
  slides?: SlideFile[];
  thumb?: { key: string; mediaId: string | null };
}
