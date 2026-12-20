/**
 * The only place that builds storage keys. Every key starts with its workspace:
 *
 *   ws/<workspaceId>/conv/<conversationId>/<kind>/<uuid>-<sanitised filename>
 *   ws/<workspaceId>/conv/<conversationId>/incoming/<uuid>-<sanitised filename>   (holding area: as uploaded)
 *   ws/<workspaceId>/conv/<conversationId>/raw/<uuid>.mp4                         (the optimizer's output)
 *   ws/<workspaceId>/conv/<conversationId>/preview/<jobId>/<sanitised filename>   (the editor's output for one job)
 *
 *   ws/<workspaceId>/library/<assetId>-<sanitised filename>                        (a bulk-imported library original)
 *   ws/<workspaceId>/library/<assetId>-copy-<md5>.mp4                              (a smaller copy that replaced that original)
 *   ws/<workspaceId>/reels/<reelCutId>/v<version>-<uuid>.mp4                        (a cut uploaded for Reels review)
 *   ws/<workspaceId>/reels/<reelCutId>/v<version>-<uploadId>/slide-01.jpg|thumb.jpg  (a picture piece uploaded for Reels review)
 *   ws/<workspaceId>/reels/<reelCutId>/v<version>-bed-<uuid>.<ext>                  (that cut's sound bed, when uploaded)
 *   ws/<workspaceId>/reels/<reelCutId>/v<version>-voice-<uuid>.<ext>                (a voice-over recorded in the app for that cut)
 *   ws/<workspaceId>/reels/<reelCutId>/incoming-<uploadId>.<ext>                    (a picture the reviewer sends to add to a picture piece, as uploaded)
 *   ws/<workspaceId>/webcopy/<assetId>.mp4                                         (a library video's web copy)
 *
 * `incoming` is a key area only, not a media kind: an uploaded clip is a `raw` clip wherever its
 * bytes sit, and the optimizer moves it from incoming/ to raw/ (lib/media/optimize.ts).
 *
 * Filenames with path tricks (slashes, backslashes, control characters, "." or "..") are refused;
 * everything else is reduced to letters, digits, ".", "_" and "-".
 */
import { randomUUID } from "node:crypto";
import { mediaKindValues, type MediaKind } from "@/lib/db/enums";
import { SLIDE_FILE, THUMB_FILE } from "@/lib/reels/stores/types";

export class InvalidMediaKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMediaKeyError";
  }
}

const UUID_SRC = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID = new RegExp(`^${UUID_SRC}$`, "i");
/** Where a key's bytes sit: one of the media kinds, or the upload holding area. */
export const INCOMING = "incoming";
export type KeyArea = MediaKind | typeof INCOMING;
const AREAS: readonly string[] = [...mediaKindValues, INCOMING];
const SAFE_NAME = "[A-Za-z0-9_][A-Za-z0-9._-]*";
const KEY = new RegExp(
  `^ws/(${UUID_SRC})/conv/(${UUID_SRC})/(?:(${AREAS.join("|")})/${UUID_SRC}(?:-${SAFE_NAME}|\\.mp4)|preview/(${UUID_SRC})/${SAFE_NAME})$`,
  "i",
);
const MAX_BASE = 100;
const MAX_EXT = 10;

/** A storage-safe version of a file's name, or an error when the name tries to name a path. */
export function sanitiseFilename(name: unknown): string {
  if (typeof name !== "string") throw new InvalidMediaKeyError("A filename is required.");
  const trimmed = name.normalize("NFC").trim();
  if (!trimmed || trimmed.length > 255) throw new InvalidMediaKeyError("The filename is empty or too long.");
  // eslint-disable-next-line no-control-regex
  if (/[/\\\u0000-\u001f\u007f]/.test(trimmed)) throw new InvalidMediaKeyError("Filenames cannot contain slashes or control characters.");
  if (trimmed === "." || trimmed === "..") throw new InvalidMediaKeyError("That is not a filename.");

  const dot = trimmed.lastIndexOf(".");
  const rawBase = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  const rawExt = dot > 0 ? trimmed.slice(dot + 1) : "";
  const base = rawBase
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, MAX_BASE)
    .replace(/[.-]+$/g, "");
  const ext = rawExt.replace(/[^A-Za-z0-9]/g, "").slice(0, MAX_EXT);
  return `${base || "clip"}${ext ? `.${ext}` : ""}`;
}

export interface MediaKeyInput {
  workspaceId: string;
  conversationId: string;
  filename: string;
  kind?: KeyArea;
  /** The object's own id (defaults to a new one); the media row uses the same id. */
  id?: string;
}

export function buildMediaKey({ workspaceId, conversationId, filename, kind = "raw", id = randomUUID() }: MediaKeyInput): string {
  for (const [label, value] of [["workspace", workspaceId], ["conversation", conversationId], ["object", id]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  if (!AREAS.includes(kind)) throw new InvalidMediaKeyError("Invalid media kind.");
  const key = `ws/${workspaceId.toLowerCase()}/conv/${conversationId.toLowerCase()}/${kind}/${id.toLowerCase()}-${sanitiseFilename(filename)}`;
  if (!KEY.test(key)) throw new InvalidMediaKeyError("Could not build a storage key.");
  return key;
}

/** The optimizer's output for one clip: `.../raw/<id>.mp4` (derived, never taken from the worker). */
export function buildOptimizedKey({ workspaceId, conversationId, id }: { workspaceId: string; conversationId: string; id: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["conversation", conversationId], ["object", id]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  return `ws/${workspaceId.toLowerCase()}/conv/${conversationId.toLowerCase()}/raw/${id.toLowerCase()}.mp4`;
}

/** True for a key in the upload holding area. */
export const isIncomingKey = (key: string): boolean => KEY.exec(key)?.[3]?.toLowerCase() === INCOMING;

/** True only for a well-formed key inside this workspace (checked again before any signing). */
export function isWorkspaceKey(key: unknown, workspaceId: string): key is string {
  if (typeof key !== "string") return false;
  const m = KEY.exec(key);
  return Boolean(m && m[1].toLowerCase() === workspaceId.toLowerCase());
}

/** Where the editor worker may write for one job: `.../preview/<jobId>/` (derived, never taken from the worker). */
export function buildPreviewPrefix({ workspaceId, conversationId, jobId }: { workspaceId: string; conversationId: string; jobId: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["conversation", conversationId], ["job", jobId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  return `ws/${workspaceId.toLowerCase()}/conv/${conversationId.toLowerCase()}/preview/${jobId.toLowerCase()}/`;
}

/** One file of an editor job: `.../preview/<jobId>/<sanitised filename>`. */
export function buildPreviewKey(input: { workspaceId: string; conversationId: string; jobId: string; filename: string }): string {
  const key = `${buildPreviewPrefix(input)}${sanitiseFilename(input.filename)}`;
  if (!KEY.test(key)) throw new InvalidMediaKeyError("Could not build a storage key.");
  return key;
}

/** True only for a well-formed key directly under this job's preview prefix. */
export function isJobPreviewKey(key: unknown, input: { workspaceId: string; conversationId: string; jobId: string }): key is string {
  if (typeof key !== "string") return false;
  const m = KEY.exec(key);
  return Boolean(m && m[4] && key.startsWith(buildPreviewPrefix(input)));
}

/** A bulk-imported library original: `ws/<workspaceId>/library/<assetId>-<sanitised filename>` (its frames use lib/media/describe.ts frameKey). */
export function buildLibraryKey({ workspaceId, assetId, filename }: { workspaceId: string; assetId: string; filename: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["asset", assetId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  return `ws/${workspaceId.toLowerCase()}/library/${assetId.toLowerCase()}-${sanitiseFilename(filename)}`;
}

/**
 * A smaller prepared copy that replaces a library original (scripts/replace-asset-files.ts):
 * `ws/<workspaceId>/library/<assetId>-copy-<md5>.mp4`. Derived from the asset and the copy's own MD5, never taken from a
 * file name, so a re-run of the same copy lands on the same key and a different copy never overwrites it. The caller
 * still refuses it when it equals the asset's current key (an original can never be overwritten by its copy).
 */
export function buildLibraryCopyKey({ workspaceId, assetId, md5 }: { workspaceId: string; assetId: string; md5: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["asset", assetId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  if (typeof md5 !== "string" || !/^[0-9a-f]{32}$/.test(md5)) throw new InvalidMediaKeyError("Invalid MD5.");
  return `ws/${workspaceId.toLowerCase()}/library/${assetId.toLowerCase()}-copy-${md5}.mp4`;
}

/**
 * One version of a cut uploaded for the Reels review pipeline: `ws/<workspaceId>/reels/<rowId>/v<version>-<uuid>.mp4`
 * (the row is `reel_cuts`; derived here, never taken from the uploader).
 */
export function buildReelCutKey({ workspaceId, rowId, version }: { workspaceId: string; rowId: string; version: number }): string {
  for (const [label, value] of [["workspace", workspaceId], ["cut", rowId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  if (!Number.isInteger(version) || version < 1) throw new InvalidMediaKeyError("Invalid version.");
  return `ws/${workspaceId.toLowerCase()}/reels/${rowId.toLowerCase()}/v${version}-${randomUUID()}.mp4`;
}

/**
 * A cut's video made for Download with the reviewer's current choices (lib/reels/cloud-download.ts), never a version of
 * the cut: `ws/<workspaceId>/reels/<rowId>/download-<uuid>.mp4`. Derived here, never taken from the browser.
 */
export function buildReelDownloadKey({ workspaceId, rowId }: { workspaceId: string; rowId: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["cut", rowId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  return `ws/${workspaceId.toLowerCase()}/reels/${rowId.toLowerCase()}/download-${randomUUID()}.mp4`;
}

/** The audio types a cut's sound bed may be uploaded as, and the file extension each is stored with. */
export const BED_CONTENT_TYPES = { "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav" } as const;
export type BedContentType = keyof typeof BED_CONTENT_TYPES;

/**
 * The sound bed uploaded with one version of a Reels cut (its music and voice-over without any shot's own sound), next
 * to that version's video: `ws/<workspaceId>/reels/<rowId>/v<version>-bed-<uuid>.<m4a|mp3|wav>`. Derived here, never
 * taken from the uploader.
 */
export function buildReelBedKey({ workspaceId, rowId, version, contentType }: { workspaceId: string; rowId: string; version: number; contentType: BedContentType }): string {
  for (const [label, value] of [["workspace", workspaceId], ["cut", rowId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  if (!Number.isInteger(version) || version < 1) throw new InvalidMediaKeyError("Invalid version.");
  const ext = BED_CONTENT_TYPES[contentType];
  if (!ext) throw new InvalidMediaKeyError("Invalid audio type.");
  return `ws/${workspaceId.toLowerCase()}/reels/${rowId.toLowerCase()}/v${version}-bed-${randomUUID()}.${ext}`;
}

/** The audio types a voice-over recorded in the browser may be uploaded as, and the file extension each is stored with. */
export const VOICE_CONTENT_TYPES = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav" } as const;
export type VoiceContentType = keyof typeof VOICE_CONTENT_TYPES;

/** A recording's type without the browser's `;codecs=...`, if it is one of the four kept; otherwise null. */
export function voiceContentType(raw: string): VoiceContentType | null {
  const type = raw.split(";")[0].trim().toLowerCase();
  return Object.hasOwn(VOICE_CONTENT_TYPES, type) ? (type as VoiceContentType) : null;
}

/**
 * A voice-over recorded on Review and edit for a cut uploaded with its clip list, sent by the browser straight to R2:
 * `ws/<workspaceId>/reels/<rowId>/v<version>-voice-<uuid>.<webm|m4a|ogg|wav>`. Built here from the row's own workspace
 * and id, never taken from the browser.
 */
export function buildReelVoiceKey({ workspaceId, rowId, version, contentType }: { workspaceId: string; rowId: string; version: number; contentType: VoiceContentType }): string {
  for (const [label, value] of [["workspace", workspaceId], ["cut", rowId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  if (!Number.isInteger(version) || version < 1) throw new InvalidMediaKeyError("Invalid version.");
  const ext = Object.hasOwn(VOICE_CONTENT_TYPES, contentType) ? VOICE_CONTENT_TYPES[contentType] : undefined;
  if (!ext) throw new InvalidMediaKeyError("Invalid audio type.");
  return `ws/${workspaceId.toLowerCase()}/reels/${rowId.toLowerCase()}/v${version}-voice-${randomUUID()}.${ext}`;
}

/**
 * One picture of a carousel or single picture post: `ws/<workspaceId>/reels/<rowId>/v<version>-<uploadId>/<file>`.
 * `file` is slide-01.jpg ... slide-10.jpg or thumb.jpg, nothing else; every id is checked, so a key built here
 * can only sit under the row's own folder in the workspace.
 */
export function buildReelSlideKey({ workspaceId, rowId, version, uploadId, file }: { workspaceId: string; rowId: string; version: number; uploadId: string; file: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["cut", rowId], ["upload", uploadId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  if (!Number.isInteger(version) || version < 1) throw new InvalidMediaKeyError("Invalid version.");
  if (typeof file !== "string" || !(SLIDE_FILE.test(file) || file === THUMB_FILE)) throw new InvalidMediaKeyError("Invalid picture file name.");
  return `ws/${workspaceId.toLowerCase()}/reels/${rowId.toLowerCase()}/v${version}-${uploadId.toLowerCase()}/${file}`;
}

/** The picture types a reviewer may send to add to a picture piece, and the extension each is stored with. */
export const PICTURE_UPLOAD_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/heif": "heif", "image/webp": "webp" } as const;
export type PictureUploadType = keyof typeof PICTURE_UPLOAD_TYPES;

/** A picture's type as the browser says it (lower case, any `;...` dropped), if it is one of those; otherwise null. */
export function pictureUploadType(raw: string): PictureUploadType | null {
  const type = raw.split(";")[0].trim().toLowerCase();
  return Object.hasOwn(PICTURE_UPLOAD_TYPES, type) ? (type as PictureUploadType) : null;
}

/**
 * A picture the reviewer sends from their computer to add to a picture piece, as uploaded (the render service makes the
 * clean slide from it): `ws/<workspaceId>/reels/<rowId>/incoming-<uploadId>.<jpg|png|heic|heif|webp>`. Built here from
 * the row's own ids, never taken from the browser.
 */
export function buildReelPictureUploadKey({ workspaceId, rowId, uploadId, contentType }: { workspaceId: string; rowId: string; uploadId: string; contentType: PictureUploadType }): string {
  for (const [label, value] of [["workspace", workspaceId], ["cut", rowId], ["upload", uploadId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  const ext = Object.hasOwn(PICTURE_UPLOAD_TYPES, contentType) ? PICTURE_UPLOAD_TYPES[contentType] : undefined;
  if (!ext) throw new InvalidMediaKeyError("Invalid picture type.");
  return `ws/${workspaceId.toLowerCase()}/reels/${rowId.toLowerCase()}/incoming-${uploadId.toLowerCase()}.${ext}`;
}

/**
 * A face photo of a person in a brand's footage (Assets > People): `ws/<workspaceId>/people/<personId>/<uuid>.<ext>`.
 * `upload` is the original as the browser put it; `.jpg` is the small copy the server makes from it and keeps.
 * Built here from ids the server checked, never taken from the browser.
 */
export function buildPersonPhotoKey({ workspaceId, personId, uploadId, stage }: { workspaceId: string; personId: string; uploadId: string; stage: "upload" | "photo" }): string {
  for (const [label, value] of [["workspace", workspaceId], ["person", personId], ["upload", uploadId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  return `ws/${workspaceId.toLowerCase()}/people/${personId.toLowerCase()}/${uploadId.toLowerCase()}${stage === "upload" ? "-upload" : ".jpg"}`;
}

/**
 * A library video's small web-playable copy, for the Reels clip editor: `ws/<workspaceId>/webcopy/<assetId>.mp4`.
 * One per asset (a remake overwrites it), derived from ids the server checked, never taken from the browser or the
 * worker. Media keys (`isWorkspaceKey`) are conversation files only, so these have their own check.
 */
export function buildWebCopyKey({ workspaceId, assetId }: { workspaceId: string; assetId: string }): string {
  for (const [label, value] of [["workspace", workspaceId], ["asset", assetId]] as const) {
    if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
  }
  return `ws/${workspaceId.toLowerCase()}/webcopy/${assetId.toLowerCase()}.mp4`;
}

/** True only for the web copy key of this asset in this workspace. */
export function isWebCopyKey(key: unknown, input: { workspaceId: string; assetId: string }): key is string {
  try {
    return typeof key === "string" && key === buildWebCopyKey(input);
  } catch {
    return false;
  }
}

/** Where an asset's contact sheet (the tagging picture, up to 1280px) and thumbnail live: ws/<workspace>/frames/<asset>-sheet.jpg. */
export const frameKey = (workspaceId: string, assetId: string, which: "sheet" | "thumb") => `ws/${workspaceId.toLowerCase()}/frames/${assetId.toLowerCase()}-${which}.jpg`;

// ---- Builder jobs (lib/builder): cloud renders and uploads for a teammate's local Claude Code ----------------------

/** What a builder's job folder or uploaded audio file is named: derived here from ids the server checked. */
const AUDIO_EXT = { "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav" } as const;
export type BuilderAudioType = keyof typeof AUDIO_EXT;
export const BUILDER_AUDIO_TYPES = Object.keys(AUDIO_EXT) as [BuilderAudioType, ...BuilderAudioType[]];

function checkIds(ids: ReadonlyArray<readonly [string, unknown]>): void {
  for (const [label, value] of ids) if (typeof value !== "string" || !UUID.test(value)) throw new InvalidMediaKeyError(`Invalid ${label} id.`);
}

/** `builder/<workspaceId>/<brandId>/`: everything a brand's builders put in storage, so a prefix check is a brand check. */
export function buildBuilderBrandPrefix({ workspaceId, brandId }: { workspaceId: string; brandId: string }): string {
  checkIds([["workspace", workspaceId], ["brand", brandId]]);
  return `builder/${workspaceId.toLowerCase()}/${brandId.toLowerCase()}/`;
}

/** One file of a builder job: `builder/<workspaceId>/<brandId>/<jobId>/<video.mp4|bed.m4a|sheet-NN.jpg|meta.json>`. */
export function buildBuilderJobKey(input: { workspaceId: string; brandId: string; jobId: string; file: string }): string {
  checkIds([["job", input.jobId]]);
  if (!/^(video\.mp4|bed\.m4a|meta\.json|sheet-\d{2}\.jpg)$/.test(input.file)) throw new InvalidMediaKeyError("Invalid builder file name.");
  return `${buildBuilderBrandPrefix(input)}${input.jobId.toLowerCase()}/${input.file}`;
}

/** A cached clean shot of a builder render (lib/builder/shot-cache.ts): `builder/<workspaceId>/<brandId>/shots/<sha256 hex>.mp4`. */
export function buildBuilderShotKey(input: { workspaceId: string; brandId: string; hash: string }): string {
  if (typeof input.hash !== "string" || !/^[0-9a-f]{64}$/.test(input.hash)) throw new InvalidMediaKeyError("Invalid shot hash.");
  return `${buildBuilderBrandPrefix(input)}shots/${input.hash}.mp4`;
}

/** An audio file a builder uploaded (music track or voice-over): `builder/<workspaceId>/<brandId>/audio/<audioId>.<m4a|mp3|wav>`. */
export function buildBuilderAudioKey(input: { workspaceId: string; brandId: string; audioId: string; contentType: BuilderAudioType }): string {
  checkIds([["audio", input.audioId]]);
  const ext = Object.hasOwn(AUDIO_EXT, input.contentType) ? AUDIO_EXT[input.contentType] : undefined;
  if (!ext) throw new InvalidMediaKeyError("Invalid audio type.");
  return `${buildBuilderBrandPrefix(input)}audio/${input.audioId.toLowerCase()}.${ext}`;
}

/** The audio keys an audio id may be stored under in this brand's prefix (the type is not part of the id), most likely first. */
export function builderAudioKeyCandidates(input: { workspaceId: string; brandId: string; audioId: string }): string[] {
  return BUILDER_AUDIO_TYPES.map((contentType) => buildBuilderAudioKey({ ...input, contentType }));
}
