/**
 * Browser-only: one picture from the computer into the brand's library, through the same steps the Assets uploader
 * takes (components/assets/upload-zone.tsx): parts straight to R2, the thumbnail and tagging picture made here, and
 * the server filing and tagging it. No event, tags or batch fields.
 */
import { putPicture, readPhoto, type PhotoPictures } from "./browser-media";
import { md5OfBlob } from "./md5";
import { abortClip, uploadClip } from "@/lib/media/upload-client";

const BASE = "/api/assets/uploads";

/** Resolves to the new asset's id once the picture is in the library; throws with the server's sentence when it is not. */
export async function uploadLibraryImage(brandId: string, file: File): Promise<string> {
  const conversationId = `library-${brandId}`;
  // A fingerprint for the library's "already here" notice; the upload goes on without it.
  const hashing = md5OfBlob(file).catch(() => undefined);
  const reading: Promise<PhotoPictures | null> = readPhoto(file, true);
  let md5: string | undefined;
  let pictures: PhotoPictures | null = null;
  let sideUploads: Promise<unknown> = Promise.resolve();
  let mediaId: string | undefined;
  let assetId: string | undefined;
  try {
    await uploadClip({
      conversationId,
      base: BASE,
      file,
      signal: new AbortController().signal,
      resume: null,
      startBody: { brandId },
      onStarted: (id) => { mediaId = id; },
      onProgress: () => undefined,
      onStartResponse: (r) => {
        const urls = r.pictures as { thumbUrl?: string; sheetUrl?: string } | undefined;
        sideUploads = reading.then((p) => {
          pictures = p;
          if (!p || !urls) return;
          return Promise.all([urls.thumbUrl ? putPicture(urls.thumbUrl, p.thumb) : null, urls.sheetUrl && p.view ? putPicture(urls.sheetUrl, p.view) : null]);
        });
      },
      beforeComplete: async () => {
        await sideUploads;
        md5 = await hashing;
      },
      // What the browser could not read (a HEIC in Chrome) is left out: the server reads it from the stored file.
      completeBody: () => ({ width: pictures?.width, height: pictures?.height, md5 }),
      onComplete: (r) => { assetId = (r as { asset?: { id?: string } }).asset?.id; },
    });
  } catch (err) {
    if (mediaId) void abortClip(conversationId, mediaId, BASE);
    throw err;
  }
  if (!assetId) throw new Error(`${file.name} could not be filed. Please add it again.`);
  return assetId;
}
