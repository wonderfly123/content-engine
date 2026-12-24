import { describe, expect, it } from "vitest";
import { postMedia, type PostAsset } from "../post-media";

const resolve = (url: string) => url.replace("r2://", "https://signed.test/");

const video: PostAsset = { role: "primary", kind: "video", storageUrl: "r2://clips/a.mp4", thumbnailUrl: null };
const cover: PostAsset = { role: "cover", kind: "image", storageUrl: "https://blob.test/cover.jpg", thumbnailUrl: "https://blob.test/cover-thumb.jpg" };

describe("postMedia", () => {
  it("prefers the cover", () => {
    expect(postMedia([{ ...video, thumbnailUrl: "r2://clips/a.jpg" }, cover], resolve)).toEqual({ thumbnailUrl: "https://blob.test/cover-thumb.jpg", videoUrl: null });
    expect(postMedia([video, { ...cover, thumbnailUrl: null }], resolve)).toEqual({ thumbnailUrl: "https://blob.test/cover.jpg", videoUrl: null });
  });

  it("uses the primary's thumbnail without a cover", () => {
    expect(postMedia([{ ...video, thumbnailUrl: "https://blob.test/a.jpg" }], resolve)).toEqual({ thumbnailUrl: "https://blob.test/a.jpg", videoUrl: null });
  });

  it("falls back to the file of an image primary", () => {
    expect(postMedia([{ role: "primary", kind: "image", storageUrl: "r2://p/1.jpg", thumbnailUrl: null }], resolve)).toEqual({
      thumbnailUrl: "https://signed.test/p/1.jpg",
      videoUrl: null,
    });
  });

  it("never offers a video as a picture: it goes in videoUrl, resolved", () => {
    expect(postMedia([video], resolve)).toEqual({ thumbnailUrl: null, videoUrl: "https://signed.test/clips/a.mp4" });
  });

  it("resolves an r2 thumbnail", () => {
    expect(postMedia([{ ...video, thumbnailUrl: "r2://clips/a.jpg" }], resolve).thumbnailUrl).toBe("https://signed.test/clips/a.jpg");
  });

  it("has nothing for a post with no assets", () => {
    expect(postMedia([], resolve)).toEqual({ thumbnailUrl: null, videoUrl: null });
  });
});
