import { describe, expect, it } from "vitest";
import { cleanFacts, fitWidth, hasStillPictures, isHeic, isTaggedKind, labelFromFilename, MAX_STILL_BYTES, MAX_VIDEO_BYTES, maxBytesFor, resolveKind } from "../upload-rules";
import { filePercent, PARALLEL_FILES, summarise, toStart, type QueueEntry } from "../upload-queue";

describe("resolveKind", () => {
  it("infers the kind from the file's type, whatever the case", () => {
    expect(resolveKind("IMG_1.JPG")).toEqual({ kind: "image", mime: "image/jpeg" });
    expect(resolveKind("a.heic")).toEqual({ kind: "image", mime: "image/heic" });
    expect(resolveKind("clip.MOV")).toEqual({ kind: "video", mime: "video/quicktime" });
    expect(resolveKind("clip.mp4")).toMatchObject({ kind: "video" });
    expect(resolveKind("song.mp3")).toMatchObject({ kind: "audio" });
    expect(resolveKind("mark.svg")).toMatchObject({ kind: "graphic" });
  });

  it("lets a still be filed as a logo or a graphic, but not a video or audio file", () => {
    expect(resolveKind("mark.png", "logo")).toEqual({ kind: "logo", mime: "image/png" });
    expect(resolveKind("deck.jpg", "graphic")).toMatchObject({ kind: "graphic" });
    expect(resolveKind("mark.svg", "logo")).toMatchObject({ kind: "logo" });
    expect(resolveKind("clip.mov", "logo")).toHaveProperty("error");
    expect(resolveKind("song.mp3", "graphic")).toHaveProperty("error");
    expect(resolveKind("a.jpg", "video")).toHaveProperty("error");
  });

  it("refuses types the library does not take", () => {
    for (const bad of ["notes.pdf", "data.csv", "a.zip", "README", "a.jpg.exe", ".DS_Store"]) expect(resolveKind(bad), bad).toHaveProperty("error");
  });
});

describe("limits and kinds", () => {
  it("allows camera originals and big videos", () => {
    expect(MAX_STILL_BYTES).toBe(500 * 1024 ** 2);
    expect(MAX_VIDEO_BYTES).toBe(10 * 1024 ** 3);
    expect(maxBytesFor("image")).toBeGreaterThan(8 * 1024 ** 2);
    expect(maxBytesFor("video")).toBe(MAX_VIDEO_BYTES);
    expect(maxBytesFor("logo")).toBe(MAX_STILL_BYTES);
  });
  it("tags photos, graphics and video, not logos or audio", () => {
    expect(["image", "graphic", "video"].every((k) => isTaggedKind(k as never))).toBe(true);
    expect(isTaggedKind("logo")).toBe(false);
    expect(isTaggedKind("audio")).toBe(false);
    expect(hasStillPictures("logo")).toBe(true);
    expect(hasStillPictures("video")).toBe(false);
  });
  it("knows HEIC", () => {
    expect(isHeic("a.HEIC")).toBe(true);
    expect(isHeic("a.jpg")).toBe(false);
  });
});

describe("labels, sizes and facts", () => {
  it("titles a file by its name without extension until the AI names it", () => {
    expect(labelFromFilename("windandsea_logo-white.PNG")).toBe("windandsea logo white");
    expect(labelFromFilename(".png")).toBe("Untitled");
  });
  it("scales down to a width and never up", () => {
    expect(fitWidth(4000, 3000, 1280)).toEqual({ width: 1280, height: 960 });
    expect(fitWidth(800, 600, 1280)).toEqual({ width: 800, height: 600 });
    expect(fitWidth(5000, 1, 512).height).toBe(1);
    expect(() => fitWidth(0, 10, 512)).toThrow();
  });
  it("keeps only sane numbers the browser reported", () => {
    expect(cleanFacts({ width: 1080.4, height: 1920, durationSec: 12.6 })).toEqual({ width: 1080, height: 1920, durationSec: 13 });
    expect(cleanFacts({ width: 1080, durationSec: 5 })).toEqual({ width: null, height: null, durationSec: 5 });
    expect(cleanFacts({ width: -1, height: 1e9, durationSec: NaN })).toEqual({ width: null, height: null, durationSec: null });
    expect(cleanFacts({ width: 10, height: 10, durationSec: 100_000 }).durationSec).toBeNull();
  });
});

describe("the upload queue", () => {
  const q = (...s: Array<[QueueEntry["status"], number?, number?]>): QueueEntry[] => s.map(([status, size = 100, uploaded = 0], i) => ({ id: String(i), status, size, uploaded }));

  it("starts queued files so that two are uploading at most", () => {
    expect(PARALLEL_FILES).toBe(2);
    expect(toStart(q(["queued"], ["queued"], ["queued"]))).toEqual(["0", "1"]);
    expect(toStart(q(["uploading"], ["queued"], ["queued"]))).toEqual(["1"]);
    expect(toStart(q(["uploading"], ["uploading"], ["queued"]))).toEqual([]);
    expect(toStart(q(["done"], ["error"], ["queued"]))).toEqual(["2"]);
  });

  it("summarises: counts, percent of bytes, finished, tagging", () => {
    const s = summarise([...q(["done", 100], ["uploading", 100, 50], ["error", 100], ["queued", 100])]);
    expect(s).toMatchObject({ total: 4, done: 1, failed: 1, waiting: 1, uploading: 1, finished: false });
    expect(s.line).toBe("1 of 4 added · 1 failed");
    expect(s.percent).toBe(50); // 150 of 300 bytes (the failed file is not counted)
    const end = summarise([{ id: "a", status: "done", size: 10, uploaded: 10, tagging: "pending" }, { id: "b", status: "done", size: 10, uploaded: 10, tagging: "done" }]);
    expect(end).toMatchObject({ finished: true, percent: 100 });
    expect(end.line).toBe("2 of 2 added · 1 being tagged");
    expect(summarise([])).toMatchObject({ total: 0, finished: false, percent: 0 });
  });

  it("gives per-file percent", () => {
    expect(filePercent({ status: "uploading", size: 200, uploaded: 50 })).toBe(25);
    expect(filePercent({ status: "done", size: 200, uploaded: 0 })).toBe(100);
    expect(filePercent({ status: "uploading", size: 0, uploaded: 0 })).toBe(0);
    expect(filePercent({ status: "uploading", size: 10, uploaded: 99 })).toBe(100);
  });
});
