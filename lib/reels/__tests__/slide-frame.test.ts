import { describe, expect, it } from "vitest";
import { adjustBoxes, canMove, clampZoom, coversFrame, cropRect, dropFrame, fillsFrame, frameBox, frameCss, frameFromFocus, hasFrame, isCropped, isFramed, parseSlideFrame, postFrameOf, sameSlideFrame, shownShare, slideCrop } from "../slide-frame";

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
    expect(sameSlideFrame({ zoom: 1, x: 0.5, y: 0.5 }, undefined)).toBe(true);
    // A frame at zoom 1 off the centre is a moved whole picture (only those are stored at zoom 1), not "no frame".
    expect(sameSlideFrame({ zoom: 1, x: 0.2, y: 0.2 }, undefined)).toBe(false);
    expect(sameSlideFrame({ zoom: 1, x: 0.2, y: 0.5 }, { zoom: 1, x: 0.2, y: 0.5 })).toBe(true);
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

describe("a whole picture of another shape in the post's frame", () => {
  const F = { width: 1080, height: 1350 };
  const P34 = { width: 1080, height: 1440 };
  const P169 = { width: 2400, height: 1350 };

  it("tells a picture that fills the frame (within 2%) from one with room on a side", () => {
    expect(fillsFrame({ width: 1080, height: 1350 }, F)).toBe(true);
    expect(fillsFrame({ width: 2160, height: 2700 }, F)).toBe(true);
    expect(fillsFrame({ width: 1080, height: 1364 }, F)).toBe(true);
    expect(fillsFrame(P34, F)).toBe(false);
    expect(fillsFrame(P169, F)).toBe(false);
    expect(fillsFrame(null, F)).toBe(true);
    expect(coversFrame(P169, F)).toBe(true);
    expect(coversFrame({ width: 1080, height: 1080 }, F)).toBe(false);
    expect(coversFrame({ width: 5000, height: 1350 }, F)).toBe(false);
  });

  it("works out the post's frame as before when none is stored, else the stored one", () => {
    expect(postFrameOf({ slides: [{ width: 2160, height: 1132 }] })).toEqual({ width: 1080, height: 566 });
    expect(postFrameOf({ slides: [] })).toEqual(F);
    expect(postFrameOf({ postFrame: { width: 1080, height: 1080 }, slides: [P169] })).toEqual({ width: 1080, height: 1080 });
  });

  it("a 3:4 portrait at zoom 1: centred by default, movable up and down only, and stored only when moved", () => {
    expect(cropRect(null, 1080, 1440, F)).toEqual({ left: 0, top: 46, w: 1080, h: 1350 });
    expect(parseSlideFrame({ zoom: 1, x: 0.5, y: 0.5 }, P34, F)).toBeNull();
    expect(parseSlideFrame({ zoom: 1, x: 0.9, y: 0.52 }, P34, F)).toEqual({ zoom: 1, x: 0.5, y: 0.52 });
    expect(parseSlideFrame({ zoom: 1, x: 0.5, y: 0.3 }, P34, F)).toEqual({ zoom: 1, x: 0.5, y: 0.4688 });
    expect(cropRect({ zoom: 1, x: 0.5, y: 0.52 }, 1080, 1440, F)).toEqual({ left: 0, top: 74, w: 1080, h: 1350 });
    expect(cropRect({ zoom: 1, x: 0.5, y: 0.4688 }, 1080, 1440, F)).toEqual({ left: 0, top: 0, w: 1080, h: 1350 });
    expect(cropRect({ zoom: 2, x: 0.5, y: 0.5 }, 1080, 1440, F)).toEqual({ left: 270, top: 382, w: 540, h: 676 });
  });

  it("a 16:9 landscape at zoom 1: centred by default, movable across, and zoomed from the frame's shape", () => {
    expect(cropRect(null, 2400, 1350, F)).toEqual({ left: 660, top: 0, w: 1080, h: 1350 });
    expect(parseSlideFrame({ zoom: 1, x: 0.1, y: 0.8 }, P169, F)).toEqual({ zoom: 1, x: 0.225, y: 0.5 });
    expect(parseSlideFrame({ zoom: 1, x: 0.7, y: 0.5 }, P169, F)).toEqual({ zoom: 1, x: 0.7, y: 0.5 });
    expect(cropRect({ zoom: 1, x: 0.7, y: 0.5 }, 2400, 1350, F)).toEqual({ left: 1140, top: 0, w: 1080, h: 1350 });
    expect(cropRect({ zoom: 1, x: 0.225, y: 0.5 }, 2400, 1350, F)).toEqual({ left: 0, top: 0, w: 1080, h: 1350 });
    expect(parseSlideFrame({ zoom: 1.5, x: 0.3, y: 0.6 }, P169, F)).toEqual({ zoom: 1.5, x: 0.3, y: 0.6 });
    expect(cropRect({ zoom: 1.5, x: 0.3, y: 0.6 }, 2400, 1350, F)).toEqual({ left: 360, top: 360, w: 720, h: 900 });
  });

  it("a picture that fills the frame gives exactly the numbers it always did, whatever its own pixel size", () => {
    const f = { zoom: 2, x: 0.5, y: 0.5 };
    expect(slideCrop(f, { width: 2160, height: 2700 }, F)).toEqual({ space: F, rect: cropRect(f, 1080, 1350) });
    expect(slideCrop(f, F)).toEqual({ space: F, rect: { left: 270, top: 338, w: 540, h: 676 } });
    expect(frameCss(f, F, F)).toEqual(frameCss(f, F));
    expect(parseSlideFrame({ zoom: 1, x: 0.2, y: 0.2 }, F, F)).toBeNull();
    expect(isCropped(null, F, F)).toBe(false);
    expect(canMove(null, F, F)).toBe(false);
  });

  it("the preview CSS shows the same rectangle, and adjusting shows the whole picture with the window on it", () => {
    expect(isCropped(null, P169, F)).toBe(true);
    expect(frameCss(null, P169, F)).toEqual({ width: `${(100 * 2400) / 1080}%`, height: "100%", left: `${(-100 * 660) / 1080}%`, top: "0%" });
    expect(adjustBoxes(null, P169, F)).toEqual({ picture: { left: 0, top: 27.5, width: 100, height: 45 }, window: { left: 27.5, top: 27.5, width: 45, height: 45 } });
    expect(adjustBoxes(null, F, F).picture).toEqual({ left: 0, top: 0, width: 100, height: 100 });
    expect(shownShare(null, P169, F)).toEqual({ x: 0.45, y: 1 });
    expect(canMove(null, P34, F)).toBe(true);
  });

  it("the framing dialog's focus (object-position) becomes the centre of what shows", () => {
    expect(frameFromFocus({ x: 0, y: 0.5 }, P169, F)).toEqual({ zoom: 1, x: 0.225, y: 0.5 });
    expect(frameFromFocus({ x: 0.5, y: 1 }, P34, F)).toEqual({ zoom: 1, x: 0.5, y: 0.53125 });
    expect(hasFrame({ zoom: 1, x: 0.5, y: 0.5 })).toBe(false);
    expect(hasFrame({ zoom: 1, x: 0.4, y: 0.5 })).toBe(true);
  });
});
