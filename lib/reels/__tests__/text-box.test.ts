import { describe, expect, it } from "vitest";
import { barBelow, movedTo, nudgeOf, pastSlop, resized, sizeFromCorner, sizeLabel, steppedSize, widthFromSide, type BoxDragStart } from "../text-box";
import { previewLayout } from "../text-layout";

// A 360 x 640 preview; a box centred at (180, 128) = 50%, 20%; 7% words in an 88% box. The corner grabbed is 100 px right and 30 px down of the centre.
const start: BoxDragStart = { px: 280, py: 158, cx: 180, cy: 128, frameW: 360, frameH: 640, x: 50, y: 20, size: 7, width: 88 };

describe("moving a box", () => {
  it("moves by the pointer, in percent of the frame", () => {
    expect(movedTo(start, 280 + 36, 158 + 64)).toEqual({ x: 60, y: 30 });
    expect(movedTo(start, 280, 158)).toEqual({ x: 50, y: 20 });
  });

  it("ignores a click: under 3 px is no drag", () => {
    expect(pastSlop(start, 281, 159)).toBe(false);
    expect(pastSlop(start, 283, 158)).toBe(true);
  });

  it("does not move in a frame with no size", () => {
    expect(movedTo({ ...start, frameW: 0 }, 400, 400)).toEqual({ x: 50, y: 20 });
  });
});

describe("a corner sets the size", () => {
  it("scales the words with the corner's distance from the centre", () => {
    // Twice as far out: twice the size. Half as far: half.
    expect(sizeFromCorner(start, 380, 188)).toBe(14);
    expect(sizeFromCorner(start, 230, 143)).toBe(3.5);
    expect(sizeFromCorner(start, 280 + 10, 158 + 3)).toBe(7.7);
    expect(resized(start, "se", 280, 158)).toEqual({ size: 7 });
  });

  it("works the same from any corner", () => {
    const nw = { ...start, px: 80, py: 98 }; // 100 px left and 30 px up
    expect(sizeFromCorner(nw, -20, 68)).toBe(14);
    expect(resized(nw, "nw", 130, 113)).toEqual({ size: 3.5 });
  });

  it("stays from 3 to 14", () => {
    expect(sizeFromCorner(start, 2000, 2000)).toBe(14);
    expect(sizeFromCorner(start, 180, 128)).toBe(3);
    expect(sizeFromCorner({ ...start, px: 180, py: 128 }, 400, 400)).toBe(7); // grabbed at the centre: no size change
  });
});

describe("a side sets the box width", () => {
  it("grows on both sides: the right side 18 px out on a 360 px frame is 10% wider", () => {
    expect(widthFromSide({ ...start, width: 60 }, "e", 280 + 18)).toBe(70);
    expect(widthFromSide({ ...start, width: 60 }, "w", 280 + 18)).toBe(50);
    expect(widthFromSide({ ...start, width: 60 }, "w", 280 - 18)).toBe(70);
    expect(resized({ ...start, width: 60 }, "e", 280 - 9, 0)).toEqual({ width: 55 });
  });

  it("stays from 30 to 95 and snaps to 0.5", () => {
    expect(widthFromSide(start, "e", 2000)).toBe(95);
    expect(widthFromSide(start, "e", -2000)).toBe(30);
    expect(widthFromSide({ ...start, width: 60 }, "e", 280 + 1)).toBe(60.5);
    expect(widthFromSide({ ...start, frameW: 0 }, "e", 999)).toBe(88);
  });

  it("re-wraps the words live: a narrower box puts fewer words on each line", () => {
    const words = "Hot apple cider served in real pumpkins";
    const wide = previewLayout(words, 7, 88);
    const narrow = previewLayout(words, 7, widthFromSide(start, "w", 280 + 100)); // 100 px in on each side
    expect(narrow.lines.length).toBeGreaterThan(wide.lines.length);
    expect(narrow.widthCqw).toBeLessThan(wide.widthCqw);
  });
});

describe("keys and the colour bar", () => {
  it("nudges by 0.5, or 2 with Shift, and nothing for other keys", () => {
    expect(nudgeOf("ArrowLeft", false)).toEqual({ dx: -0.5, dy: 0 });
    expect(nudgeOf("ArrowDown", true)).toEqual({ dx: 0, dy: 2 });
    expect(nudgeOf("a", false)).toBe(null);
  });

  it("puts the bar under a box near the top", () => {
    expect(barBelow(10)).toBe(true);
    expect(barBelow(50)).toBe(false);
  });
});

describe("the size buttons", () => {
  it("steps by 0.5 up and down", () => {
    expect(steppedSize(7, 1)).toBe(7.5);
    expect(steppedSize(7, -1)).toBe(6.5);
  });

  it("stops at 3 and 14", () => {
    expect(steppedSize(14, 1)).toBe(14);
    expect(steppedSize(3, -1)).toBe(3);
    expect(steppedSize(13.8, 1)).toBe(14);
    expect(steppedSize(3.2, -1)).toBe(3);
  });

  it("labels the size in pixels on the 1080 px frame", () => {
    expect(sizeLabel(7)).toBe(76);
    expect(sizeLabel(10)).toBe(108);
    expect(sizeLabel(3)).toBe(32);
  });
});
