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
 *
 * A cut uploaded with its library clip list (`cut.clips`) is rendered in the cloud: a clip edit, and since accept on
 * the live site can add a voice-over and opening text to it, a render with the reviewer's recording (`clips.voiceUpload`
 * while it is being uploaded, `clips.voice` once it is in the video) and the text (`clips.burned`). None of that, nor
 * any key, reaches the browser: the view drops `clips` and says what the cut offers (`cloudExtras`, `extrasNote`).
 */
import type { LutName } from "@/lib/builder/luts";
import type { StoredCutMusic } from "@/lib/editor/manifest";
import type { CaptionLine, CaptionStyle, CaptionWindow, CutCaptions, ResolvedCaptions } from "@/lib/reels/captions"; import type { BurnedWords, OriginalWords, VideoWordsView } from "../burned-words";
import type { BedContentType, VoiceContentType } from "@/lib/storage/keys";
import type { ReelCut } from "@/lib/reels/store";
import type { PictureSize, PostShape, SlideFrame } from "@/lib/reels/slide-frame"; import type { SlideTextBlock } from "@/lib/reels/slide-text";
import type { CutPlan } from "@/lib/reels/plan";
import type { CloudDownload } from "@/lib/reels/download-plan";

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

/** The sound a cloud-clips cut's live preview plays under its shots (media route): `audio` the bed, else the video's audio; `voice` the voice-over in it. */
export const PLAYBACK_AUDIO = ["audio", "voice"] as const;
export type PlaybackAudio = (typeof PLAYBACK_AUDIO)[number];

/**
 * What a row in review is. A row with no `kind` is a video (every row made before pictures existed).
 * `image` is a single picture post (exactly one slide); `carousel` has two or more. A video never becomes
 * pictures or the other way round; between the two picture kinds the kind follows the count when the reviewer adds or
 * removes pictures (lib/reels/slide-pictures.ts).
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
/** What the browser asks the media route for to show a video cut's cover photo (`coverAssetId`): a small copy of it. */
export const COVER_PHOTO_FILE = "cover-photo";

/** One picture of a carousel or single picture post, as stored on the row. `key` never leaves the server. */
export interface SlideFile {
  file: string;
  key: string;
  sizeBytes: number;
  /** The media_objects row that counts it against the workspace's storage. */
  mediaId: string | null;
  width: number;
  height: number;
  /** A copy of this picture with its text and zoom burned in (lib/reels/picture-render.ts): made from the clean picture (`key`) on Accept; what Final review shows, the cover and what posts. Moves with its slide; the key never leaves the server. */
  burned?: BurnedSlide;
}

/** A slide's copy with text and/or zoom burned in: where it is, its size, the media row that counts it, and the text and frame in it. */
export interface BurnedSlide {
  key: string;
  sizeBytes: number;
  mediaId: string | null;
  text?: SlideTextBlock;
  frame?: SlideFrame;
  /** The clean picture it was made from: a copy whose `from` is not the slide's `key` any more is stale and burned again. Absent on copies made before it was kept. */
  from?: string;
}

/** A picture the reviewer is sending from their computer straight to R2 (lib/reels/slide-pictures-server.ts). The key never leaves the server. */
export interface PictureUpload {
  id: string;
  key: string;
  sizeBytes: number;
  contentType: string;
  startedAt: string;
  by: string;
}

/**
 * A new picture being made into a clean slide by the render service (one job each): `add` puts a new slide named `file`
 * at `at` (or the end), `replace` puts it in place of slide `file`, which keeps its text. Keys never leave the server.
 */
export interface SlidePrepare {
  jobId: string;
  requestedAt: string;
  by: string;
  action: "add" | "replace";
  file: string;
  at: number;
  /** Where the clean slide goes. */
  key: string;
  /** The reviewer's own upload, removed once the job ends; absent for a library picture. */
  uploadKey?: string;
  /** The library asset the picture came from. */
  assetId?: string;
  /** Where the framing dialog put the picture (0 to 1 of its overflow): the slide's first frame when it is kept whole. */
  focus?: { x: number; y: number };
}

/** A new picture on its way, as the browser sees it: no keys. */
export interface PreparingSlideView {
  id: string;
  action: "add" | "replace";
  file: string;
  at: number;
  since: string;
}

/** A cloud render putting text on a picture piece's slides, in flight (lib/reels/picture-render.ts). Always started by Accept. */
export interface PictureRender {
  jobId: string;
  requestedAt: string;
  by: string;
  /** The slides being burned: file name, where its copy goes (never leaves the server), its text and frame; `fitted` when cut from a whole picture of another shape. */
  slides: Array<{ file: string; key: string; text?: SlideTextBlock; frame?: SlideFrame; fitted?: true }>;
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

/** Set when a new local preview or final could not be uploaded to R2: the local change stands, the row keeps the older cloud file, and `reel:sync push` retries. */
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
  /** The colour grade the shot was rendered with (lib/builder/luts.ts), so a re-render applies it again. */
  lut?: LutName;
}

/** A sound bed on R2 (see CloudClips.bed). */
export interface CutBed {
  key: string;
  sizeBytes: number;
  contentType: BedContentType;
}

/** A voice-over recording on R2 (see CloudClips.voice). The key never leaves the server. */
export interface CutVoice {
  key: string;
  sizeBytes: number;
  contentType: VoiceContentType;
}

/**
 * Opening text burned into a video by a cloud render: the words, how long they show from 0, the centre (percent of the
 * frame), and its look: `size` (percent of the frame width), `color` (a palette name, lib/reels/text-style.ts) and
 * `width` (the box, percent of the frame width), each absent when it is the default (7, yellow, 88), so text burned
 * before they existed reads as what it is.
 */
export interface CutText {
  value: string;
  seconds: number;
  x: number;
  y: number;
  size?: number;
  color?: string;
  /** The box's width (the longest line) in percent of the frame width; absent when it is the default 88. */
  width?: number;
}

/** The opening text suggested with an upload (start_cut_upload / finish_cut_upload `hook`): the reviewer's starting choice. */
export interface HookChoice {
  value: string;
  seconds?: number;
  pos?: { x: number; y: number };
  size?: number;
  color?: string;
  width?: number;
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
  /** Opening text burned in by this render; absent or null for none. */
  text?: CutText | null;
  /** The voice-over this render plays over the bed; absent or null for none. */
  voice?: CutVoice | null;
  /** The captions this render burns in (worked out from the cut's captions and `list`); absent or null for none. */
  captions?: ResolvedCaptions | null;
  /** Started by Accept on Review and edit (lib/reels/cloud-accept.ts): when it lands the text and voice become the cut's and it moves to Final review. */
  accept?: true;
}

/** An Accept made while a clip edit was rendering, whose choices that render does not carry (lib/reels/accept-queue.ts); started when `afterJob` lands. */
export interface QueuedAccept {
  /** The clip edit render it waits for. */
  afterJob: string;
  /** When it was accepted (ISO time). */
  at: string;
  /** Supabase auth user id of whoever accepted. */
  by: string;
  /** The brand's slug when accepted (its text palette). */
  slug: string;
  /** The app's origin when accepted, for the render callback; null when not known. */
  origin: string | null;
  /** The opening text to burn in (null for none), timed to the old video: clamped to the new one when the render starts. */
  text: CutText | null;
  /** The recording to play (already checked on R2); null for no voice-over. */
  voice: CutVoice | null;
  /** When its clip render landed (ISO time): the accept render is being started. */
  landedAt?: string;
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
  original?: { list: CloudClip[]; key: string; seconds: number } & OriginalWords;
  /** A render in flight, or null. One older than 30 minutes counts as failed (lib/reels/cloud-clips.ts). */
  render?: CloudRender | null;
  /**
   * The cut's music and voice-over WITHOUT any shot's own sound, uploaded with the video (start_cut_upload `bed`). Every
   * render plays it from 0 under the shots; without it a render uses the audio of the uploaded video. Required when a
   * shot keeps its own sound. The key never leaves the server.
   */
  bed?: CutBed;
  /** A voice-over the browser is uploading (POST /api/reels/voice), until Accept takes it into a render. A newer one replaces it. */
  voiceUpload?: CutVoice & { startedAt: string; by: string };
  /** The voice-over in the current video, from an accepted render. Every later render plays it again. */
  voice?: CutVoice;
  /** The opening text in the current video, from a cloud render. Every later render burns it again. */
  burned?: CutText;
  /** The captions in the current video, from a cloud render, as burned (cut-timeline windows and style). */
  burnedCaptions?: ResolvedCaptions;
  /** An accept waiting on the render in flight (lib/reels/accept-queue.ts), or absent. */
  queuedAccept?: QueuedAccept | null;
  /** How the last render ended, and what it cost in container seconds. */
  lastRender?: { at: string; jobId: string; ok: boolean; computeSeconds: number | null; error?: string };
  /** The video Download made with the reviewer's current choices (lib/reels/cloud-download.ts): a side render that never changes the cut. */
  download?: CloudDownload | null;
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
  /** The cut's shots by library asset, when it was uploaded with them. */
  clips?: CloudClips;
  /** The opening text's size (percent of the frame width), colour (palette name) and box width (percent of the frame width) the reviewer chose; unset = 7, yellow, 88. */
  hookSize?: number;
  hookColor?: string;
  hookWidth?: number;
  /** Caption lines tied to the library videos' own seconds (lib/reels/captions.ts), sent with the clip list. */
  captions?: CutCaptions;
  /** A picture piece's text, at most one block per slide, keyed by the slide's file name (lib/reels/slide-text.ts). */
  slideText?: Record<string, SlideTextBlock>;
  /** A picture piece's zoom and place per slide file name, only for slides framed (lib/reels/slide-frame.ts). */
  slideFrame?: Record<string, SlideFrame>;
  /** A picture piece's post frame (1080 x 566..1350, or 1920 for a photo Story, lib/reels/slide-frame.ts isPictureStory). Absent on older rows: worked out from slide 1 (slide-frame.ts postFrameOf). */
  postFrame?: PictureSize;
  /** A render putting that text on the pictures, in flight, or null. One older than 30 minutes counts as failed. */
  pictureRender?: PictureRender | null;
  /** How the last picture render ended. */
  lastPictureRender?: { at: string; jobId: string; ok: boolean; computeSeconds: number | null; error?: string };
  /** Pictures the reviewer is sending from their computer for this piece, newest last (at most a few kept). */
  pictureUploads?: PictureUpload[];
  /** New pictures being made into clean slides. One older than 30 minutes counts as failed. */
  slidePrepares?: SlidePrepare[];
  /** How the last new picture ended: the view shows a failure's sentence. */
  lastSlidePrepare?: { at: string; jobId: string; ok: boolean; error?: string };
  /** The posting plan pencilled on a cut in Final review (Plan page, set_plan): not a schedule; "Schedule all" turns it into a post. The view carries it as is. */
  plan?: CutPlan;
  /**
   * A video's cover photo: a library photo (an image asset of the cut's brand) used as the Reel's cover instead of the
   * frame at `coverAt` (lib/reels/cover-photo.ts). Chosen in Final review; it counts as a confirmed cover. Absent = the
   * frame cover. The view carries the id as is (the browser shows it through the media route, COVER_PHOTO_FILE).
   */
  coverAssetId?: string;
}

/** A cut's captions as the browser sees them: the lines, where each shows in the current video, and whether the video already has exactly these burned in. */
export interface CaptionsView {
  on: boolean;
  style: CaptionStyle;
  lines: CaptionLine[];
  /** Where each line shows in the current video (seconds of the cut). */
  windows: CaptionWindow[];
  /** The current video has these captions burned in, so the preview does not draw them again. */
  burned: boolean;
}

/** One shot of a render in flight, as the browser plays it from the library footage: the asset id and timings, never a key. */
export interface PendingClip {
  file: string;
  in: number;
  dur: number;
  speed: number;
  cropX?: number;
  sound?: boolean;
}

/** What the render in flight burns in, so the preview can draw it and Accept can tell whether it needs another render. */
export interface PendingEdit {
  /** The opening text it burns in, or null. */
  text: CutText | null;
  /** The captions it burns in (cut-timeline windows), or null. */
  captions: ResolvedCaptions | null;
  /** It was started by Accept: the cut moves to Final review when it lands. */
  accept: boolean;
}

/** A cut as the review pages see it. */
export interface ReelCutView extends VideoWordsView, Omit<UploadedCut, "preview" | "final" | "mediaId" | "finalMediaId" | "music" | "local" | "cloudStale" | "clips" | "kind" | "slides" | "thumb" | "captions" | "slideText" | "slideFrame" | "pictureRender" | "lastPictureRender" | "pictureUploads" | "slidePrepares" | "lastSlidePrepare" | "postFrame"> {
  /** The cut's captions, or null when it has none. */
  captions: CaptionsView | null;
  /** video, carousel or image. */
  kind: PieceKind;
  /** A picture piece's slide file names in order (slide-01.jpg, ...), each readable through /api/reels/media; empty for a video. */
  slides: string[];
  /** A picture piece's text per slide file name (empty for a video, and for a piece with its text burned in on upload). */
  slideText: Record<string, SlideTextBlock>;
  /** A picture piece's zoom and place per slide file name (empty for a video; only slides framed). */
  slideFrame: Record<string, SlideFrame>;
  /** The post's frame in pixels (1080 x 566..1350, or 1920 for a photo Story), or null for a video. */
  slideSize: { width: number; height: number } | null;
  /** Each slide's clean picture size, and the slides shown and posted as a burned copy (which fills the frame). */
  pictureSizes?: Record<string, PictureSize>;
  burnedSlides?: string[];
  /** A short stamp per slide file that changes when its picture does, so the browser loads a replaced picture again. */
  slideStamps?: Record<string, string>;
  /** New pictures on their way into the piece (added or replacing a slide). */
  preparing?: PreparingSlideView[];
  /** Why the last new picture could not be added, or null. */
  prepareError?: string | null;
  job: string;
  brand: string;
  /** The brand's default text colour (a palette name; yellow when it has none): used for opening text and captions with no colour of their own. */
  textColor: string;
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
  /** Voice-over and opening text work here without local files: the cut has cloud clips, a video, and cloud rendering is set up. */
  cloudExtras: boolean;
  /** Why voice-over and opening text are not offered (one plain sentence) when neither `local` nor `cloudExtras`; null otherwise. */
  extrasNote: string | null;
  /** The current video has `hookBurned` burned into it (a local clip edit re-renders without it; a cloud render burns it again). */
  textBurned: boolean;
  /** Since when a saved edit has been rendering (ISO time), or null. */
  rendering: string | null;
  /** Accepted and being finished in the background (render in flight accepted, or an accept queued on it): shows in Final review, not openable until the video lands. */
  finishing: boolean;
  /** While `rendering`: the shots being rendered, played live from the library footage; otherwise null. */
  pendingClips: PendingClip[] | null;
  /** While `rendering`: what that render burns in; otherwise null. */
  pendingEdit: PendingEdit | null;
  /** The sound a render of this cut plays: whether it has a bed (shots with their own sound are then mixed in) and a voice-over. Null for a cut without cloud clips. */
  cloudSound: { bed: boolean; voice: boolean } | null;
  /** Why the last saved edit did not render (the earlier video is still in place), or null. */
  renderError: string | null;
  /** Every clip of a cloud-clips cut has its web copy ready (always true for other cuts). */
  clipsReady: boolean;
  /** How many of those web copies are still being made. */
  clipsPreparing: number;
  /** The reviewer edited the clips in the app (the editor's version is kept and can be restored). */
  edited: boolean;
  /** A voice-over recording is attached (a local take, or one in the current cloud-rendered video). */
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
  words?: BurnedWords | null; // from_render only: the words in that video, null for none
  /** Absent for a video upload. A picture upload: `key` is the first slide's key and `sizeBytes` the total of the slides. */
  kind?: PictureKind;
  /** A picture upload's slides as declared at start, in order. */
  slides?: { file: string; key: string; sizeBytes: number }[];
  thumbKey?: string;
  /** Opening-line drafts sent with the upload (kept for reference). Absent on uploads started before they were kept. */
  hookOptions?: string[];
  /** A picture upload's text per slide file name (start_carousel_upload `slide_text`); finish makes it the cut's `slideText`. */
  slideText?: Record<string, SlideTextBlock>;
  /** A picture upload's post shape and each slide's point to keep in view (start_carousel_upload `shape`, `focus`). */
  postShape?: PostShape;
  slideFocus?: Array<{ x: number; y: number } | null>;
  /** The sound bed declared at start, uploaded next to the video; checked and kept (with a clip list) at finish. */
  bed?: CutBed;
  /** The opening text suggested at start; finish keeps it (with a clip list) as the reviewer's starting choice. */
  hook?: HookChoice;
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
