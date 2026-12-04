/**
 * A person's face photo (Assets > People), on the private R2 bucket like every other library picture:
 *
 *   start  { filename, contentType, size } -> { uploadId, url }  the browser PUTs the file to `url`
 *   finish { uploadId, filename }          -> the server checks it, keeps a small JPEG copy and drops the original
 *
 * Keys are built from the checked workspace and person plus the upload id (lib/storage/keys.ts), never taken from the
 * browser. Only images up to 10 MB (lib/assets/people-rules.ts); HEIC is converted like any library photo
 * (lib/assets/pictures.ts).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { makeStillPictures, readOriginal, writePicture } from "@/lib/assets/pictures";
import { buildPersonPhotoKey } from "@/lib/storage/keys";
import { deleteObject, headObject, presignPut, R2_URI_PREFIX } from "@/lib/storage/r2";
import { isPersonPhotoFile, MAX_PERSON_PHOTO_BYTES } from "./people-rules";

const UPLOAD_SECONDS = 900;

const filename = z.string().trim().min(1).max(200);
export const photoActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), filename, contentType: z.string().trim().max(100).default(""), size: z.number().int().positive() }).strict(),
  z.object({ action: z.literal("finish"), uploadId: z.string().uuid(), filename }).strict(),
]);
export type PhotoAction = z.infer<typeof photoActionSchema>;

export interface PhotoTarget {
  workspaceId: string;
  personId: string;
}

/** A fresh upload: its id and a link to PUT the original to. */
export function startPhotoUpload(target: PhotoTarget): { uploadId: string; url: string } {
  const uploadId = randomUUID();
  return { uploadId, url: presignPut(buildPersonPhotoKey({ ...target, uploadId, stage: "upload" }), UPLOAD_SECONDS) };
}

export type FinishResult = { ok: true; photo: string } | { ok: false; status: 413 | 415 | 422; message: string };

/** Checks the original arrived and is a small enough image, keeps a 512 px JPEG copy, and deletes the original. */
export async function finishPhotoUpload(target: PhotoTarget & { uploadId: string; filename: string }): Promise<FinishResult> {
  const uploadKey = buildPersonPhotoKey({ ...target, stage: "upload" });
  const head = await headObject(uploadKey);
  if (!head) return { ok: false, status: 422, message: "The photo didn't arrive. Try again." };
  const drop = () => deleteObject(uploadKey).catch(() => undefined);
  if (!(head.size <= MAX_PERSON_PHOTO_BYTES)) {
    await drop();
    return { ok: false, status: 413, message: "The photo is over 10 MB. Pick a smaller one." };
  }
  if (!isPersonPhotoFile({ name: target.filename, type: head.contentType })) {
    await drop();
    return { ok: false, status: 415, message: "That file isn't a photo." };
  }
  const made = await makeStillPictures(await readOriginal(uploadKey), { name: target.filename, mime: head.contentType }).catch(() => null);
  await drop();
  if (!made) return { ok: false, status: 415, message: "That photo couldn't be read. Try a JPEG or PNG." };
  const key = buildPersonPhotoKey({ ...target, stage: "photo" });
  if (!(await writePicture(key, made.thumb))) return { ok: false, status: 422, message: "The photo couldn't be saved. Try again." };
  return { ok: true, photo: `${R2_URI_PREFIX}${key}` };
}

/** Deletes a stored photo's file; never throws (a leftover file is harmless, a failed answer is not). */
export async function deletePhotoFile(photo: string | null | undefined): Promise<void> {
  if (!photo?.startsWith(R2_URI_PREFIX)) return;
  await deleteObject(photo.slice(R2_URI_PREFIX.length)).catch(() => undefined);
}
