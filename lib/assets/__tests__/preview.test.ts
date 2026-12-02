import { describe, expect, it } from "vitest";
import { needsPreview, previewUrlFor } from "../preview";

const row = (over: Partial<Parameters<typeof previewUrlFor>[0]> = {}) => ({ kind: "image", mimeType: "image/heic", sourcePath: "IMG_1.HEIC", label: "IMG_1", storageUrl: "r2://ws/w/library/a-IMG_1.HEIC", ...over });
const sign = (key: string, seconds: number) => `https://signed.test/${key}?s=${seconds}`;
const WS = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

describe("previewUrlFor", () => {
  it("signs the tagging picture (frames sheet) for a HEIC photo", () => {
    expect(previewUrlFor(row(), WS, ID, sign)).toBe(`https://signed.test/ws/${WS}/frames/${ID}-sheet.jpg?s=21600`);
  });
  it("recognises HEIC by mime type, by file name, and by the stored key", () => {
    expect(needsPreview(row({ sourcePath: null, label: "x", storageUrl: "r2://k/x", mimeType: "image/heif" }))).toBe(true);
    expect(needsPreview(row({ mimeType: null, sourcePath: "a.heif" }))).toBe(true);
    expect(needsPreview(row({ mimeType: null, sourcePath: null, label: "photo.heic", storageUrl: "r2://k/x" }))).toBe(true);
  });
  it("is null for what a browser can show, and for non-images", () => {
    expect(previewUrlFor(row({ mimeType: "image/jpeg", sourcePath: "a.jpg", label: "a", storageUrl: "r2://k/a.jpg" }), WS, ID, sign)).toBeNull();
    expect(previewUrlFor(row({ kind: "video", mimeType: "video/quicktime", sourcePath: "a.mov" }), WS, ID, sign)).toBeNull();
  });
});
