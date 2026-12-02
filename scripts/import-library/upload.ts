/**
 * Puts one local file (or one small buffer) on the private R2 bucket under a key from lib/storage/keys.ts.
 * Files up to 100 MB go up in one request; larger ones in 64 MB parts (multipart), each part retried on its own.
 * A file already there with the same size is left alone, so a re-run costs nothing.
 */
import { open } from "node:fs/promises";
import { withRetry, StepError } from "@/lib/library-import/retry";
import { abortMultipartUpload, completeMultipartUpload, createMultipartUpload, headObject, presignPut, presignUploadPart, type CompletedPart } from "@/lib/storage/r2";

const SINGLE_MAX = 100 * 1024 * 1024;
const PART_SIZE = 64 * 1024 * 1024;
const LINK_SECONDS = 3600;

async function put(url: string, body: Buffer, contentType: string | null): Promise<string | null> {
  const res = await fetch(url, { method: "PUT", body: body as unknown as BodyInit, headers: contentType ? { "content-type": contentType } : undefined, signal: AbortSignal.timeout(10 * 60_000) }).catch(() => {
    throw new StepError("upload", null);
  });
  if (!res.ok) throw new StepError("upload", res.status);
  return res.headers.get("etag");
}

/** A small buffer (thumbnail, contact sheet). */
export async function putBuffer(key: string, body: Buffer, contentType: string): Promise<void> {
  await withRetry(() => put(presignPut(key, LINK_SECONDS), body, contentType));
}

/** A local file of any size. Returns false when R2 already held a file of this size under the key. */
export async function putFile(key: string, absPath: string, size: number, contentType: string): Promise<boolean> {
  const head = await withRetry(() => headObject(key));
  if (head && head.size === size) return false;
  const fh = await open(absPath, "r");
  try {
    if (size <= SINGLE_MAX) {
      const buf = Buffer.alloc(size);
      await fh.read(buf, 0, size, 0);
      await withRetry(() => put(presignPut(key, LINK_SECONDS), buf, contentType));
      return true;
    }
    const uploadId = await withRetry(() => createMultipartUpload(key, contentType));
    try {
      const parts: CompletedPart[] = [];
      for (let n = 1, offset = 0; offset < size; n++, offset += PART_SIZE) {
        const len = Math.min(PART_SIZE, size - offset);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, offset);
        const etag = await withRetry(() => put(presignUploadPart(key, uploadId, n, LINK_SECONDS), buf, null));
        if (!etag) throw new StepError("upload part", null);
        parts.push({ partNumber: n, etag });
      }
      await withRetry(() => completeMultipartUpload(key, uploadId, parts));
    } catch (err) {
      await abortMultipartUpload(key, uploadId).catch(() => undefined);
      throw err;
    }
    return true;
  } finally {
    await fh.close();
  }
}
