/**
 * Where a cut in the Reels review pipeline (Review and edit, Final review) lives.
 *
 *   disk      the owner's own local workflow: <jobs>/<job>/_cuts/review.json on this machine
 *             (lib/reels/store.ts, platform admin only, unchanged).
 *   uploaded  a cut a teammate's own Claude Code sent through the connector: one `reel_cuts` row per
 *             (brand, job, cut id), its video on R2. Any member who reaches the brand reviews it.
 *
 * The page lists both. An uploaded cut carries `ref` (its row id); every request about it names that
 * `ref` and is checked against the row's brand. Storage keys never reach the browser: an uploaded cut's
 * `preview` and `final` are the words "preview" and "final", which the media route turns into a short
 * presigned link.
 */
import type { StoredCutMusic } from "@/lib/editor/manifest";
import type { ReelCut, ReelCutView as DiskCutView, ReelStage } from "@/lib/reels/store";

export type CutSource = "disk" | "uploaded";

/** A cut as the review pages see it. */
export interface ReelCutView extends DiskCutView {
  source: CutSource;
  /** The `reel_cuts` row id, for uploaded cuts only. */
  ref?: string;
  /** Which upload this is (1, 2, ...), for uploaded cuts only. */
  version?: number;
}

/** How a request names a cut: a disk job and cut id, or an uploaded cut's row id. */
export type CutRef = { job: string; id: string } | { ref: string };

/** The brand an uploaded cut was checked against (from `requireOwned` / `requireBrand`). */
export interface CutScope {
  workspaceId: string;
  brandId: string;
  slug: string;
}

export interface ReelStore {
  list(scope: CutScope): Promise<ReelCutView[]>;
  get(scope: CutScope, ref: string): Promise<ReelCutView | null>;
  update(scope: CutScope, ref: string, change: (cut: ReelCut) => void): Promise<ReelCutView>;
  remove(scope: CutScope, ref: string, allowed: readonly ReelStage[]): Promise<void>;
  /** A short-lived link to the cut's video. */
  mediaUrl(scope: CutScope, ref: string, file: MediaFile): Promise<string | null>;
}

/** What the browser may ask for of an uploaded cut. */
export const MEDIA_FILES = ["preview", "final"] as const;
export type MediaFile = (typeof MEDIA_FILES)[number];

/** An uploaded cut as stored in `reel_cuts.cut`: a ReelCut whose `preview` and `final` are R2 keys. */
export interface UploadedCut extends ReelCut {
  /** The media_objects row that counts the current file against the workspace's storage. */
  mediaId?: string;
  /** The Epidemic Sound track the cut named on upload, if any. */
  music?: StoredCutMusic | null;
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
}

/** An earlier version, kept so nothing is lost when a new one replaces it. */
export interface CutVersion {
  version: number;
  key: string;
  mediaId: string | null;
  replacedAt: string;
}
