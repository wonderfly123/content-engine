import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isMd5, Md5, md5OfBlob, normaliseMd5 } from "../md5";

const oneShot = (data: Uint8Array | string) => createHash("md5").update(data).digest("hex");
const feed = (data: Uint8Array, sizes: number[]) => {
  const h = new Md5();
  let at = 0;
  for (let i = 0; at < data.length; i++) {
    const n = sizes[i % sizes.length];
    h.update(data.subarray(at, at + n));
    at += n;
  }
  return h.digest();
};

describe("Md5 (incremental)", () => {
  it("matches the published test vectors", () => {
    const vectors: Array<[string, string]> = [
      ["", "d41d8cd98f00b204e9800998ecf8427e"],
      ["abc", "900150983cd24fb0d6963f7d28e17f72"],
      ["The quick brown fox jumps over the lazy dog", "9e107d9d372bb6826bd81d3542a419d6"],
      ["12345678901234567890123456789012345678901234567890123456789012345678901234567890", "57edf4a22be3c955ac49da2e2107b67a"],
    ];
    for (const [text, md5] of vectors) expect(new Md5().update(new TextEncoder().encode(text)).digest()).toBe(md5);
  });

  it("gives the same answer however the bytes are cut up, and the same as the one-shot hash", () => {
    const data = new Uint8Array(randomBytes(300_001));
    const want = oneShot(data);
    for (const sizes of [[300_001], [1], [63, 64, 65], [4096], [1000, 7, 55555]]) expect(feed(data, sizes)).toBe(want);
  });

  it("is not thrown by a view into the middle of a bigger buffer", () => {
    const big = new Uint8Array(randomBytes(1000));
    expect(new Md5().update(big.subarray(100, 900)).digest()).toBe(oneShot(big.subarray(100, 900)));
  });
});

describe("md5OfBlob", () => {
  it("hashes a blob in slices, reports progress, and equals the one-shot hash", async () => {
    const data = new Uint8Array(randomBytes(50_000));
    const seen: number[] = [];
    const md5 = await md5OfBlob(new Blob([data]), { sliceBytes: 12_345, onProgress: (n) => seen.push(n) });
    expect(md5).toBe(oneShot(data));
    expect(seen).toEqual([12_345, 24_690, 37_035, 49_380, 50_000]);
  });

  it("hashes an empty blob and stops when aborted", async () => {
    expect(await md5OfBlob(new Blob([]))).toBe("d41d8cd98f00b204e9800998ecf8427e");
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(md5OfBlob(new Blob([new Uint8Array(10)]), { signal: ctrl.signal })).rejects.toThrow("aborted");
  });
});

describe("isMd5 / normaliseMd5", () => {
  it("takes 32 hex characters and nothing else", () => {
    expect(isMd5("d41d8cd98f00b204e9800998ecf8427e")).toBe(true);
    for (const bad of ["", "D41D8CD98F00B204E9800998ECF8427E", "d41d8cd98f00b204e9800998ecf8427", "d41d8cd98f00b204e9800998ecf8427ez", null, 5]) expect(isMd5(bad)).toBe(false);
    expect(normaliseMd5(" D41D8CD98F00B204E9800998ECF8427E ")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(normaliseMd5("nope")).toBeNull();
  });
});
