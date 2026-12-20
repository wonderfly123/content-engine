import { describe, expect, it } from "vitest";
import { assetDownloadName } from "../download-name";

const ID = "abcdef12-0000-4000-8000-000000000000";
const base = { label: null, sourcePath: null, storageKey: "ws/x/abc", mimeType: null, kind: "image", id: ID };

describe("assetDownloadName", () => {
  it("uses the file name from the imported path, without folders or odd characters", () => {
    expect(assetDownloadName({ ...base, sourcePath: "Event/Day 1/Sunset: toast #3.MOV", storageKey: "ws/x/1.mov" })).toBe("Sunset toast 3.mov");
  });
  it("falls back to the label, then to asset <id8>", () => {
    expect(assetDownloadName({ ...base, label: "Sunset toast", storageKey: "ws/x/1.jpg" })).toBe("Sunset toast.jpg");
    expect(assetDownloadName({ ...base, storageKey: "ws/x/1.jpg" })).toBe("asset abcdef12.jpg");
    expect(assetDownloadName({ ...base, label: "???", storageKey: "ws/x/1.jpg" })).toBe("asset abcdef12.jpg");
  });
  it("takes the extension from the storage key, then the path, then the mime type, then the kind", () => {
    expect(assetDownloadName({ ...base, label: "a", storageKey: "ws/x/File.PNG", sourcePath: "a.jpg" })).toBe("a.png");
    expect(assetDownloadName({ ...base, label: "a", sourcePath: "dir/b.HEIC" })).toBe("b.heic");
    expect(assetDownloadName({ ...base, label: "a", mimeType: "video/quicktime", kind: "video" })).toBe("a.mov");
    expect(assetDownloadName({ ...base, label: "a", kind: "video" })).toBe("a.mp4");
    expect(assetDownloadName({ ...base, label: "a", kind: "audio" })).toBe("a.mp3");
    expect(assetDownloadName({ ...base, label: "a", kind: "logo" })).toBe("a.jpg");
  });
  it("does not double the extension", () => {
    expect(assetDownloadName({ ...base, label: "Clip.MP4", storageKey: "ws/x/1.mp4" })).toBe("Clip.MP4");
    expect(assetDownloadName({ ...base, sourcePath: "x/Clip.mp4", storageKey: "ws/x/1.mp4" })).toBe("Clip.mp4");
  });
  it("cuts a long name to 80 characters", () => {
    expect(assetDownloadName({ ...base, label: "a".repeat(200), storageKey: "k/1.jpg" })).toBe(`${"a".repeat(80)}.jpg`);
  });
});
