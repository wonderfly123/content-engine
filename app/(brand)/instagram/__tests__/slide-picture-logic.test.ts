/**
 * The browser's decisions for adding a carousel's pictures (components/reels/slide-picture-logic.ts): which files may
 * be sent and as what type, and how dragging in the framing step moves the focus; and a replaced slide's address changing.
 */
import { describe, expect, it } from "vitest";
import { slideUrl } from "@/components/reels/picture-logic";
import { dragFocus, overflow, pictureProblem, pictureType, splitPictures } from "@/components/reels/slide-picture-logic";

const file = (name: string, type: string, size = 1000) => ({ name, type, size });

describe("which files may be added", () => {
  it("takes JPEG, PNG, HEIC/HEIF and WebP, by type or (when the browser does not know it) by name", () => {
    expect(pictureType(file("a.jpg", "image/jpeg"))).toBe("image/jpeg");
    expect(pictureType(file("IMG_1.HEIC", ""))).toBe("image/heic");
    expect(pictureType(file("IMG_1.heif", "application/octet-stream"))).toBe("image/heif");
    expect(pictureType(file("a.webp", "image/webp"))).toBe("image/webp");
    expect(pictureType(file("a.gif", "image/gif"))).toBeNull();
    expect(pictureType(file("a.jpg", "image/svg+xml"))).toBeNull();
    expect(pictureType(file("notes.txt", ""))).toBeNull();
  });

  it("says plainly what is wrong, and keeps to the room left", () => {
    expect(pictureProblem(file("big.jpg", "image/jpeg", 51 * 1024 * 1024))).toBe("big.jpg is over 50 MB. Export it smaller.");
    expect(pictureProblem(file("empty.png", "image/png", 0))).toBe("empty.png is empty.");
    const { send, problems } = splitPictures([file("1.jpg", "image/jpeg"), file("2.gif", "image/gif"), file("3.png", "image/png"), file("4.png", "image/png")], 2);
    expect(send.map((f) => f.name)).toEqual(["1.jpg", "3.png"]);
    expect(problems).toEqual(["2.gif is not a JPEG, PNG, HEIC or WebP picture.", "Only 2 more pictures fit in a carousel of 10."]);
    expect(splitPictures([file("1.jpg", "image/jpeg")], 0).problems).toEqual(["A carousel has at most 10 pictures."]);
  });
});

describe("framing a new picture", () => {
  it("knows how far a picture overflows a frame it fills", () => {
    expect(overflow({ width: 4000, height: 3000 }, { width: 240, height: 300 })).toEqual({ x: 160, y: 0 });
    expect(overflow({ width: 1000, height: 3000 }, { width: 240, height: 300 })).toEqual({ x: 0, y: 420 });
    expect(overflow({ width: 0, height: 0 }, { width: 240, height: 300 })).toEqual({ x: 0, y: 0 });
  });

  it("dragging right shows more of the left; it stops at the edges and a side that fits stays centred", () => {
    const over = { x: 160, y: 0 };
    expect(dragFocus({ x: 0.5, y: 0.5 }, { dx: 40, dy: 30 }, over)).toEqual({ x: 0.25, y: 0.5 });
    expect(dragFocus({ x: 0.5, y: 0.5 }, { dx: -400, dy: 0 }, over)).toEqual({ x: 1, y: 0.5 });
    expect(dragFocus({ x: 0.1, y: 0.9 }, { dx: 0, dy: 0 }, { x: 0, y: 0 })).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe("a replaced slide's address", () => {
  it("carries the slide's stamp so the browser loads the new picture", () => {
    expect(slideUrl({ ref: "abc", slideStamps: { "slide-02.jpg": "x1" } }, "slide-02.jpg")).toBe("/api/reels/media?ref=abc&file=slide-02.jpg&v=x1");
    expect(slideUrl({ ref: "abc", slideStamps: { "slide-02.jpg": "x1" } }, "slide-02.jpg", true)).toBe("/api/reels/media?ref=abc&file=slide-02.jpg&clean=1&v=x1");
    expect(slideUrl({ ref: "abc" }, "slide-02.jpg")).toBe("/api/reels/media?ref=abc&file=slide-02.jpg");
  });
});
