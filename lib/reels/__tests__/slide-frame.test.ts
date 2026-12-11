import { describe, expect, it } from "vitest";
import { clampZoom, cropRect, dropFrame, frameBox, frameCss, isFramed, parseSlideFrame, sameSlideFrame } from "../slide-frame";

describe("parseSlideFrame", () => {
  it("clamps zoom to the slider's steps (1 to 3) and the centre to where the picture still fills the slide", () => {
    expect(parseSlideFrame({ zoom: 2, x: 0.5, y: 0.5 })).toEqual({ zoom: 2, x: 0.5, y: 0.5 });
    expect(parseSlideFrame({ zoom: 9, x: -1, y: 2 })).toEqual({ zoom: 3, x: 0.1667, y: 0.8333 });
    expect(parseSlideFrame({ zoom: 1.24, x: 0.5, y: 0.5 })?.zoom).toBe(1.2);
    expect(parseSlideFrame({ zoom: 2, x: 0, y: 1 })).toEqual({ zoom: 2, x: 0.25, y: 0.75 });
  });
  it("is null at zoom 1 (and below): a frame at zoom 1 is never stored", () => {
    expect(parseSlideFrame({ zoom: 1, x: 0.3, y: 0.3 })).toBeNull();
    expect(parseSlideFrame({ zoom: 0.2, x: 0.5, y: 0.5 })).toBeNull();
    expect(parseSlideFrame({ zoom: 1.04, x: 0.5, y: 0.5 })).toBeNull();
  });
  it("throws a plain sentence for something that is not a number", () => {
    expect(() => parseSlideFrame({ zoom: Number.NaN, x: 0.5, y: 0.5 })).toThrow("Pick a zoom from 1 to 3.");
    expect(() => parseSlideFrame({ zoom: 2, x: Infinity, y: 0.5 })).toThrow();
    expect(() => parseSlideFrame({ zoom: "2" as unknown as number, x: 0.5, y: 0.5 })).toThrow();
  });
  it("clampZoom lands on multiples of 0.1", () => {
    expect(clampZoom(1.2000000000000002)).toBe(1.2);
    expect(clampZoom(0)).toBe(1);
    expect(clampZoom(7)).toBe(3);
  });
});

describe("isFramed and sameSlideFrame", () => {
  it("only zoom above 1 is a frame", () => {
    expect(isFramed({ zoom: 1, x: 0.5, y: 0.5 })).toBe(false);
    expect(isFramed(null)).toBe(false);
    expect(isFramed({ zoom: 1.1, x: 0.5, y: 0.5 })).toBe(true);
  });
  it("compares zoom and place; no frame and zoom 1 are the same", () => {
    const f = { zoom: 2, x: 0.4, y: 0.6 };
    expect(sameSlideFrame(f, { ...f })).toBe(true);
    expect(sameSlideFrame(f, { ...f, x: 0.5 })).toBe(false);
    expect(sameSlideFrame(f, null)).toBe(false);
    expect(sameSlideFrame(undefined, null)).toBe(true);
    expect(sameSlideFrame({ zoom: 1, x: 0.2, y: 0.2 }, undefined)).toBe(true);
  });
});

describe("cropRect (the numbers the render service's copy in workers/render must also give)", () => {
  it("pins whole even pixels for a 1080 x 1350 slide", () => {
    expect(cropRect({ zoom: 2, x: 0.5, y: 0.5 }, 1080, 1350)).toEqual({ left: 270, top: 338, w: 540, h: 676 });
    expect(cropRect({ zoom: 3, x: 0, y: 1 }, 1080, 1350)).toEqual({ left: 0, top: 900, w: 360, h: 450 });
    expect(cropRect({ zoom: 1.5, x: 0.5, y: 0.25 }, 1080, 1350)).toEqual({ left: 180, top: 0, w: 720, h: 900 });
    expect(cropRect({ zoom: 1.7, x: 0.3, y: 0.7 }, 1080, 1350)).toEqual({ left: 6, top: 548, w: 636, h: 794 });
  });
  it("a 1.91:1 slide (1080 x 566) and not framed", () => {
    expect(cropRect({ zoom: 2, x: 0.5, y: 0.5 }, 1080, 566)).toEqual({ left: 270, top: 142, w: 540, h: 284 });
    expect(cropRect(null, 1080, 566)).toEqual({ left: 0, top: 0, w: 1080, h: 566 });
    expect(cropRect({ zoom: 1, x: 0.2, y: 0.2 }, 1080, 566)).toEqual({ left: 0, top: 0, w: 1080, h: 566 });
  });
  it("always stays inside the picture, even for a centre the rules would not store", () => {
    for (const zoom of [1.1, 1.3, 2, 2.9, 3]) {
      for (const c of [-3, 0, 0.17, 0.5, 1, 4]) {
        const r = cropRect({ zoom, x: c, y: c }, 1080, 1350);
        expect(r.left).toBeGreaterThanOrEqual(0);
        expect(r.top).toBeGreaterThanOrEqual(0);
        expect(r.left + r.w).toBeLessThanOrEqual(1080);
        expect(r.top + r.h).toBeLessThanOrEqual(1350);
        expect([r.left, r.top, r.w, r.h].every((n) => n % 2 === 0)).toBe(true);
      }
    }
  });
});

describe("frameCss", () => {
  it("is derived from the same rectangle: the picture is scaled up by width / w and moved by the left edge", () => {
    expect(frameCss({ zoom: 2, x: 0.5, y: 0.5 }, { width: 1080, height: 1350 })).toEqual({ width: "200%", height: `${(100 * 1350) / 676}%`, left: "-50%", top: `${(-100 * 338) / 676}%` });
    expect(frameCss({ zoom: 3, x: 0, y: 1 }, { width: 1080, height: 1350 })).toEqual({ width: "300%", height: "300%", left: "0%", top: "-200%" });
  });
  it("uses the render's frame for the slide's shape", () => {
    expect(frameBox({ width: 1080, height: 1350 })).toEqual({ width: 1080, height: 1350 });
    expect(frameBox({ width: 2160, height: 1132 })).toEqual({ width: 1080, height: 566 });
    expect(frameBox(null)).toEqual({ width: 1080, height: 1350 });
  });
});

describe("dropFrame", () => {
  it("takes one slide's frame out and the record with the last one", () => {
    const f = { zoom: 2, x: 0.5, y: 0.5 };
    const cut: { slideFrame?: Record<string, typeof f> } = { slideFrame: { "slide-01.jpg": f, "slide-02.jpg": f } };
    dropFrame(cut, "slide-01.jpg");
    expect(cut.slideFrame).toEqual({ "slide-02.jpg": f });
    dropFrame(cut, "slide-03.jpg");
    dropFrame(cut, "slide-02.jpg");
    expect(cut.slideFrame).toBeUndefined();
  });
});
