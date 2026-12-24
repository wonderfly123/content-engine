/**
 * A photo from the brand's library as a video cut's cover (`cut.coverAssetId`), instead of a frame inside the video
 * (`cut.coverAt`). Instagram takes it as the Reel's `cover_url` (lib/publishing/meta.ts uses the draft's asset with role
 * "cover"); without one the frame is sent as `thumb_offset`.
 *
 *   - Only a library photo of the cut's OWN brand (and its workspace) counts: kind "image", not archived, the original on
 *     our R2 bucket under that workspace. Anything else (another brand's asset, a video, an archived one, an id that does
 *     not exist) is refused with the same sentence.
 *   - It is chosen in Final review only (Final review in the app, or the set_cut_cover_photo tool), never while the cut is
 *     scheduled or posted, and never on a carousel or picture post (their first picture is the cover). Choosing it counts
 *     as a confirmed cover. Clearing it goes back to the frame cover.
 *   - When the cut is scheduled the photo goes on the draft with role "cover": the library asset itself when its original
 *     is a JPEG Instagram takes (8 MB at most), else a new cover asset for the library's 1280-wide JPEG copy of it.
 *     A Story has no cover, so none is attached.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { originalKeyOf } from "@/lib/assets/web-copy";
import { frameKey } from "@/lib/storage/keys";
import { R2_URI_PREFIX, headObject, resolveStorageUrl } from "@/lib/storage/r2";
import { updateUploadedCut, type Tx } from "./stores/cloud";
import { isPictureKind, type CutScope, type ReelCutView, type UploadedCut } from "./stores/types";

const { assets, brands } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const NOT_A_COVER_PHOTO = "That photo is not in this brand's library.";
export const COVER_PHOTO_FINAL_ONLY = "A cover photo can only be chosen in Final review.";
export const COVER_PHOTO_SCHEDULED = "This cut is scheduled. Unschedule it before changing its cover.";
export const COVER_PHOTO_POSTED = "This cut is already posted, so its cover can't change.";
export const COVER_PHOTO_PICTURES = "A carousel or picture post has no cover photo: its first picture is the cover.";
export const COVER_PHOTO_GONE = "The cover photo is no longer in the library. Pick another photo, or use a frame instead.";
export const COVER_PHOTO_NO_COPY = "The cover photo can't be sent to Instagram: it is not a JPEG under 8 MB and has no smaller copy. Pick another photo, or use a frame instead.";
export const COVER_CHANGED = "The cover changed. Reload and try again.";

/** Instagram's largest cover image. */
export const IG_COVER_MAX_BYTES = 8 * 1024 * 1024;

/** A library photo that may be a cut's cover, as stored (storage urls are r2:// and never go to the browser as they are). */
export interface CoverPhotoAsset {
  id: string;
  label: string;
  storageUrl: string;
  thumbnailUrl: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
}

/** The library photo `id` of this scope's brand, or null when it is not one (see the file header). */
export async function coverPhotoAsset(scope: Pick<CutScope, "brandId" | "workspaceId">, id: unknown, tx: Tx | typeof db = db): Promise<CoverPhotoAsset | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const [row] = await tx
    .select({
      id: assets.id, kind: assets.kind, archived: assets.archived, label: assets.label, storageUrl: assets.storageUrl, thumbnailUrl: assets.thumbnailUrl,
      mimeType: assets.mimeType, sizeBytes: assets.sizeBytes, width: assets.width, height: assets.height,
    })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(and(eq(assets.id, id.toLowerCase()), eq(assets.brandId, scope.brandId), eq(brands.workspaceId, scope.workspaceId)))
    .limit(1);
  if (!row || row.kind !== "image" || row.archived || !originalKeyOf(row.storageUrl, scope.workspaceId)) return null;
  const { kind: _kind, archived: _archived, ...photo } = row;
  return photo;
}

/** Whether this cut's cover may change now (a video in Final review); throws a plain sentence when not. Pure. */
export function checkCoverPhotoTarget(c: Pick<UploadedCut, "kind" | "stage">): void {
  if (isPictureKind(c.kind)) throw new Error(COVER_PHOTO_PICTURES);
  if (c.stage === "scheduled") throw new Error(COVER_PHOTO_SCHEDULED);
  if (c.stage === "posted") throw new Error(COVER_PHOTO_POSTED);
  if (c.stage !== "final_review") throw new Error(COVER_PHOTO_FINAL_ONLY);
}

/** Sets a library photo as the cut's cover, or with null goes back to the frame cover. Throws a plain sentence when refused. */
export async function setCoverPhoto(scope: CutScope, ref: string, assetId: string | null, admin = false): Promise<ReelCutView> {
  const photo = assetId === null ? null : await coverPhotoAsset(scope, assetId);
  if (assetId !== null && !photo) throw new Error(NOT_A_COVER_PHOTO);
  return updateUploadedCut(scope, ref, (c) => {
    checkCoverPhotoTarget(c);
    if (photo) {
      c.coverAssetId = photo.id;
      // The confirmation was of the frame cover, which the photo replaces.
      delete c.coverConfirmedAt;
    } else delete c.coverAssetId;
  }, admin);
}

/**
 * A short link to a small copy of the cut's cover photo for the review screens (its library thumbnail, else the
 * original), or null when the cut has none or it is no longer a library photo of the brand.
 */
export async function coverPhotoViewUrl(scope: Pick<CutScope, "brandId" | "workspaceId">, cut: Pick<UploadedCut, "coverAssetId">, expiresIn: number): Promise<string | null> {
  if (!cut.coverAssetId) return null;
  const photo = await coverPhotoAsset(scope, cut.coverAssetId);
  if (!photo) return null;
  return resolveStorageUrl(photo.thumbnailUrl ?? photo.storageUrl, expiresIn);
}

/** Which file of the photo Instagram gets: the original when it is a JPEG of 8 MB at most, else the library's JPEG copy. Pure. */
export function postableCover(photo: Pick<CoverPhotoAsset, "mimeType" | "sizeBytes">): "original" | "copy" {
  const jpeg = photo.mimeType === "image/jpeg" || photo.mimeType === "image/jpg";
  return jpeg && photo.sizeBytes != null && photo.sizeBytes > 0 && photo.sizeBytes <= IG_COVER_MAX_BYTES ? "original" : "copy";
}

/** What goes on the draft as its cover: the library photo itself, or a new asset for its JPEG copy (`copy` is its storage url). */
export interface CoverForPost {
  photo: CoverPhotoAsset;
  copy: string | null;
}

/** Works out the cover for a post before the scheduling transaction (it may read R2). Throws a plain sentence when it can't be sent. */
export async function coverForPost(scope: Pick<CutScope, "brandId" | "workspaceId">, assetId: string): Promise<CoverForPost> {
  const photo = await coverPhotoAsset(scope, assetId);
  if (!photo) throw new Error(COVER_PHOTO_GONE);
  if (postableCover(photo) === "original") return { photo, copy: null };
  const key = frameKey(scope.workspaceId, photo.id, "sheet");
  if (!(await headObject(key))) throw new Error(COVER_PHOTO_NO_COPY);
  return { photo, copy: `${R2_URI_PREFIX}${key}` };
}

/** Puts the cover on a draft (inside the scheduling transaction): the asset id linked with role "cover". */
export async function attachCover(tx: Tx | typeof db, brandId: string, draftId: string, slotIndex: number, cover: CoverForPost, title: string): Promise<string> {
  let assetId = cover.photo.id;
  if (cover.copy) {
    const [made] = await tx
      .insert(assets)
      .values({
        brandId, kind: "image", label: `${title} cover`, tags: ["reel-cover"], storageUrl: cover.copy, thumbnailUrl: cover.photo.thumbnailUrl,
        mimeType: "image/jpeg", source: "uploaded", section: "finished_edits", notes: `JPEG copy of library photo ${cover.photo.id}`,
      })
      .returning({ id: assets.id });
    assetId = made.id;
  }
  await tx.insert(schema.draftAssets).values({ draftId, assetId, slotIndex, role: "cover" });
  return assetId;
}
