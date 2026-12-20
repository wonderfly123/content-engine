import { describe, expect, it } from "vitest";
import { downloadName } from "../download-name";

describe("downloadName", () => {
  it("names a video with its version, the same for preview and final", () => {
    expect(downloadName({ title: "Sunset reel", version: 3, file: "preview" })).toBe("Sunset reel v3.mp4");
    expect(downloadName({ title: "Sunset reel", version: 3, file: "final" })).toBe("Sunset reel v3.mp4");
  });

  it("names a slide with its two digits", () => {
    expect(downloadName({ title: "Pics", version: 2, file: "slide-04.jpg" })).toBe("Pics 04.jpg");
  });

  it("sanitises another picture file name", () => {
    expect(downloadName({ title: "Pics", version: 1, file: "thumb.jpg" })).toBe("Pics thumb.jpg");
    expect(downloadName({ title: "Pics", version: 1, file: "a/b\"c.jpg" })).toBe("Pics a b c.jpg");
  });

  it("replaces quotes, slashes, emoji and newlines with single spaces", () => {
    const name = downloadName({ title: "Say \"hi\"/../ a\\b 🔥🔥\nnew\r\nline", version: 1, file: "preview" });
    expect(name).toBe("Say hi .. a b new line v1.mp4");
    expect(name).toMatch(/^[A-Za-z0-9 ._-]+$/);
  });

  it("falls back to cut when the title has nothing usable", () => {
    expect(downloadName({ title: "", version: 1, file: "preview" })).toBe("cut v1.mp4");
    expect(downloadName({ title: "🔥🔥 \n", version: 4, file: "slide-01.jpg" })).toBe("cut 01.jpg");
    expect(downloadName({ title: "...", version: 1, file: "preview" })).toBe("cut v1.mp4");
  });

  it("cuts a long title to 80 characters and drops trailing dots and spaces", () => {
    const long = downloadName({ title: "a".repeat(200), version: 1, file: "preview" });
    expect(long).toBe(`${"a".repeat(80)} v1.mp4`);
    expect(downloadName({ title: `${"a".repeat(79)} . .b`, version: 1, file: "preview" })).toBe(`${"a".repeat(79)} v1.mp4`);
  });
});
