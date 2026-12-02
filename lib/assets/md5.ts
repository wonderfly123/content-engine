/**
 * Identifying a file by its contents: the MD5 of its bytes, lowercase hex (32 characters). MD5 was chosen because
 * Google Drive's API reports `md5Checksum` for every file, so a later Drive import can skip files already in the library
 * without downloading them.
 *
 * NOT a security control. MD5 can be forged on purpose and the browser sends its own value, so the server uses it only as
 * a duplicate hint (the "already in the library" notice) and for the "deleted, do not bring back" list. Nothing is
 * allowed or refused because of it.
 *
 * Browser-safe (no node imports): the browser hashes a file in slices (`md5OfBlob`), the importer and the backfill hash
 * streams with `node:crypto` (`md5OfStream`). Both give the same answer as `createHash("md5")` over the whole file.
 */
import SparkMD5 from "spark-md5";

export const MD5_PATTERN = /^[0-9a-f]{32}$/;

/** True for 32 lowercase hex characters. */
export const isMd5 = (value: unknown): value is string => typeof value === "string" && MD5_PATTERN.test(value);

/** The value lowercased when it is a valid MD5, else null. */
export function normaliseMd5(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return MD5_PATTERN.test(v) ? v : null;
}

/** Incremental MD5: feed bytes in order with `update`, read the hex with `digest` (once). */
export class Md5 {
  private readonly state = new SparkMD5.ArrayBuffer();

  update(chunk: ArrayBuffer | ArrayBufferView): this {
    const buf = chunk instanceof ArrayBuffer ? chunk : (chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer);
    this.state.append(buf);
    return this;
  }

  digest(): string {
    return this.state.end();
  }
}

export const MD5_SLICE_BYTES = 8 * 1024 * 1024;

export interface HashOptions {
  signal?: AbortSignal;
  /** Bytes hashed so far. */
  onProgress?: (hashed: number) => void;
  sliceBytes?: number;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * MD5 of a File or Blob, read one slice at a time (never the whole file in memory) with a pause between slices so the
 * page stays responsive. Rejects with an AbortError-like Error("aborted") when the signal fires.
 */
export async function md5OfBlob(blob: Blob, { signal, onProgress, sliceBytes = MD5_SLICE_BYTES }: HashOptions = {}): Promise<string> {
  const h = new Md5();
  for (let offset = 0; offset < blob.size; offset += sliceBytes) {
    if (signal?.aborted) throw new Error("aborted");
    h.update(await blob.slice(offset, Math.min(blob.size, offset + sliceBytes)).arrayBuffer());
    onProgress?.(Math.min(blob.size, offset + sliceBytes));
    await nextTask();
  }
  return h.digest();
}
