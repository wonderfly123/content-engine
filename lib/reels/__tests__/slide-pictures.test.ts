/**
 * The pure rules for adding, replacing and removing a carousel's pictures (lib/reels/slide-pictures.ts), and a burned
 * copy made from an older picture counting as stale (lib/reels/picture-render-rules.ts).
 */
import { describe, expect, it } from "vitest";
import { dropUnwantedBurns, slidesToBurn } from "../picture-render-rules";
import {
  applyRemoveSlide, clearStalePrepares, failPrepare, landPrepare, planAdd, planReplace, preparingView, slideStamp,
  KEEP_ONE, PICTURES_FULL, PREPARE_TOO_LONG, REPLACED_SLIDE_GONE, SLIDE_GONE,
} from "../slide-pictures";
import type { SlideFile, SlidePrepare, UploadedCut } from "../stores/types";

const now = new Date("2026-12-07T12:00:00Z");
const slide = (n: number, over: Partial<SlideFile> = {}): SlideFile => ({ file: `slide-${String(n).padStart(2, "0")}.jpg`, key: `k/${n}.jpg`, sizeBytes: 10, mediaId: `m${n}`, width: 1080, height: 1350, ...over });
const cut = (over: Partial<UploadedCut> = {}): UploadedCut => ({
  id: "c", title: "T", seconds: 0, mode: "music", stage: "cut_review", kind: "carousel", preview: "k/1.jpg", final: "k/1.jpg", mediaId: "m1",
  slides: [1, 2, 3].map((n) => slide(n)), thumb: { key: "k/thumb.jpg", mediaId: "t" }, ...over,
});
const prepare = (over: Partial<SlidePrepare> = {}): SlidePrepare => ({ jobId: "j1", requestedAt: now.toISOString(), by: "u", action: "add", file: "slide-04.jpg", at: 3, key: "k/new.jpg", ...over });
const made = (over: Partial<SlideFile> = {}) => ({ key: "k/new.jpg", sizeBytes: 5, mediaId: null, width: 1080, height: 1350, ...over });
const text = { text: "Hi", x: 50, y: 20, size: 7, width: 80, color: "white" };

describe("planning", () => {
  it("takes the lowest free name (slides and pictures on their way hold theirs) and clamps the place", () => {
    const c = cut({ slides: [slide(1), slide(3)] });
    expect(planAdd(c, undefined, now)).toEqual({ file: "slide-02.jpg", at: 2 });
    expect(planAdd(cut({ slides: [slide(1), slide(3)], slidePrepares: [prepare({ file: "slide-02.jpg" })] }), 9, now)).toEqual({ file: "slide-04.jpg", at: 2 });
    expect(planAdd(c, -3, now).at).toBe(0);
    expect(() => planAdd(cut({ slides: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => slide(n)), slidePrepares: [prepare({ file: "slide-10.jpg" })] }), undefined, now)).toThrow(PICTURES_FULL);
    // One stuck for over 30 minutes no longer holds a place.
    const old = new Date(now.getTime() - 31 * 60_000).toISOString();
    expect(planAdd(cut({ slides: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => slide(n)), slidePrepares: [prepare({ file: "slide-10.jpg", requestedAt: old })] }), undefined, now).file).toBe("slide-10.jpg");
  });

  it("a replacement needs the slide", () => {
    expect(planReplace(cut(), "slide-02.jpg", now)).toEqual({ file: "slide-02.jpg", at: 1 });
    expect(() => planReplace(cut(), "slide-07.jpg", now)).toThrow(SLIDE_GONE);
  });
});

describe("landing a new picture", () => {
  it("an add goes in at its place, the kind follows and the cover follows a new first slide", () => {
    const one = cut({ kind: "image", slides: [slide(1)], slidePrepares: [prepare({ file: "slide-02.jpg", at: 0 })] });
    const { cut: out, landed } = landPrepare(one, "j1", made(), now);
    expect(landed).toBe(true);
    expect(out.kind).toBe("carousel");
    expect(out.slides!.map((s) => s.file)).toEqual(["slide-02.jpg", "slide-01.jpg"]);
    expect(out).toMatchObject({ preview: "k/new.jpg", final: "k/new.jpg", thumb: { key: "k/new.jpg", mediaId: null } });
    expect(out.slidePrepares).toBeUndefined();
    expect(out.lastSlidePrepare).toMatchObject({ ok: true, jobId: "j1" });
    // The input is untouched.
    expect(one.slides).toHaveLength(1);
  });

  it("an add at the end leaves the cover and the list picture alone", () => {
    const { cut: out } = landPrepare(cut({ slidePrepares: [prepare()] }), "j1", made(), now);
    expect(out.slides!.map((s) => s.file)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg", "slide-04.jpg"]);
    expect(out).toMatchObject({ preview: "k/1.jpg", thumb: { key: "k/thumb.jpg" } });
  });

  it("a replacement keeps the name and the text, and drops the burned copy", () => {
    const c = cut({ slides: [slide(1, { burned: { key: "b1", sizeBytes: 1, mediaId: null, text, from: "k/1.jpg" } }), slide(2)], slideText: { "slide-01.jpg": text }, slidePrepares: [prepare({ action: "replace", file: "slide-01.jpg", at: 0 })] });
    const { cut: out } = landPrepare(c, "j1", made(), now);
    expect(out.slides![0]).toEqual({ file: "slide-01.jpg", ...made() });
    expect(out.slideText).toEqual({ "slide-01.jpg": text });
    expect(out.preview).toBe("k/new.jpg");
    expect(slidesToBurn(out)).toEqual([{ file: "slide-01.jpg", text }]);
  });

  it("a replacement drops the old picture's zoom, and a zoom on another slide stays", () => {
    const f = { zoom: 2, x: 0.5, y: 0.5 };
    const c = cut({ slideText: { "slide-01.jpg": text }, slideFrame: { "slide-01.jpg": f, "slide-02.jpg": f }, slidePrepares: [prepare({ action: "replace", file: "slide-01.jpg", at: 0 })] });
    const { cut: out } = landPrepare(c, "j1", made(), now);
    expect(out.slideFrame).toEqual({ "slide-02.jpg": f });
    expect(out.slideText).toEqual({ "slide-01.jpg": text });
    expect(slidesToBurn(out)).toEqual([{ file: "slide-01.jpg", text }, { file: "slide-02.jpg", frame: f }]);
  });

  it("is not used when its slide is gone, the carousel is full, or its shape differs", () => {
    const gone = landPrepare(cut({ slidePrepares: [prepare({ action: "replace", file: "slide-09.jpg" })] }), "j1", made(), now);
    expect(gone.landed).toBe(false);
    expect(gone.cut.lastSlidePrepare).toMatchObject({ ok: false, error: REPLACED_SLIDE_GONE });
    expect(gone.cut.slides).toHaveLength(3);
    const full = landPrepare(cut({ slides: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => slide(n)), slidePrepares: [prepare({ file: "slide-11.jpg" })] }), "j1", made(), now);
    expect(full.cut.lastSlidePrepare?.error).toBe(PICTURES_FULL);
    const shape = landPrepare(cut({ slidePrepares: [prepare()] }), "j1", made({ height: 1080 }), now);
    expect(shape.landed).toBe(false);
    expect(shape.cut.slides).toHaveLength(3);
    expect(landPrepare(cut(), "nope", made(), now).landed).toBe(false);
  });

  it("a whole picture of another shape lands with the post's frame pinned and the framer's focus as its first frame", () => {
    const wide = landPrepare(cut({ slidePrepares: [prepare({ focus: { x: 0, y: 0.5 } })] }), "j1", made({ width: 2400, height: 1350 }), now);
    expect(wide.landed).toBe(true);
    expect(wide.cut.postFrame).toEqual({ width: 1080, height: 1350 });
    expect(wide.cut.slideFrame).toEqual({ "slide-04.jpg": { zoom: 1, x: 0.225, y: 0.5 } });
    // An old render service crops to the frame: nothing to move, so no frame is kept.
    const old = landPrepare(cut({ slidePrepares: [prepare({ focus: { x: 0, y: 0.5 } })] }), "j1", made(), now);
    expect(old.landed).toBe(true);
    expect(old.cut.slideFrame?.["slide-04.jpg"]).toBeUndefined();
  });

  it("a failure only takes the picture off the list and keeps the sentence", () => {
    const out = failPrepare(cut({ slidePrepares: [prepare(), prepare({ jobId: "j2", file: "slide-05.jpg" })] }), "j1", "The picture could not be added.", now);
    expect(out.slidePrepares!.map((p) => p.jobId)).toEqual(["j2"]);
    expect(out.slides).toHaveLength(3);
    expect(preparingView(out, now)).toEqual({ preparing: [{ id: "j2", action: "add", file: "slide-05.jpg", at: 3, since: now.toISOString() }], prepareError: "The picture could not be added." });
  });

  it("one stuck for over 30 minutes counts as failed", () => {
    const old = new Date(now.getTime() - 31 * 60_000).toISOString();
    const c = cut({ slidePrepares: [prepare({ requestedAt: old })] });
    expect(preparingView(c, now)).toEqual({ preparing: [], prepareError: PREPARE_TOO_LONG });
    clearStalePrepares(c, now);
    expect(c.slidePrepares).toBeUndefined();
    expect(c.lastSlidePrepare).toMatchObject({ ok: false, error: PREPARE_TOO_LONG });
  });
});

describe("removing a picture", () => {
  it("takes its text, follows the kind and cover, keeps one", () => {
    const c = cut({ slides: [slide(1), slide(2)], slideText: { "slide-01.jpg": text, "slide-02.jpg": text } });
    applyRemoveSlide(c, "slide-01.jpg", now);
    expect(c).toMatchObject({ kind: "image", preview: "k/2.jpg", mediaId: "m2", thumb: { key: "k/2.jpg" }, slideText: { "slide-02.jpg": text } });
    expect(() => applyRemoveSlide(c, "slide-02.jpg", now)).toThrow(KEEP_ONE);
    expect(() => applyRemoveSlide(cut(), "slide-05.jpg", now)).toThrow(SLIDE_GONE);
    expect(() => applyRemoveSlide(cut({ stage: "final_review" }), "slide-01.jpg", now)).toThrow(/Review and edit/);
  });
});

describe("removing a zoomed picture", () => {
  it("takes its zoom and keeps the others", () => {
    const f = { zoom: 2, x: 0.5, y: 0.5 };
    const c = cut({ slideFrame: { "slide-01.jpg": f, "slide-02.jpg": f } });
    applyRemoveSlide(c, "slide-01.jpg", now);
    expect(c.slideFrame).toEqual({ "slide-02.jpg": f });
    applyRemoveSlide(c, "slide-02.jpg", now);
    expect(c.slideFrame).toBeUndefined();
  });
});

describe("a burned copy tied to its clean picture", () => {
  it("is burned again (and dropped meanwhile) when the clean picture is not the one it was made from", () => {
    const c = cut({ slides: [slide(1, { burned: { key: "b1", sizeBytes: 1, mediaId: null, text, from: "k/old.jpg" } }), slide(2, { burned: { key: "b2", sizeBytes: 1, mediaId: null, text, from: "k/2.jpg" } })], slideText: { "slide-01.jpg": text, "slide-02.jpg": text } });
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-01.jpg"]);
    dropUnwantedBurns(c);
    expect(c.slides![0].burned).toBeUndefined();
    expect(c.slides![1].burned?.key).toBe("b2");
  });

  it("the stamp changes with the picture", () => {
    expect(slideStamp(slide(1))).toBe(slideStamp(slide(1)));
    expect(slideStamp(slide(1))).not.toBe(slideStamp(slide(1, { key: "k/other.jpg" })));
    expect(slideStamp(slide(1))).not.toBe(slideStamp(slide(1, { burned: { key: "b", sizeBytes: 1, mediaId: null, text } })));
  });
});
