import { describe, expect, it } from "vitest";
import { dropUnwantedBurns, landPictures, failPictures, pictureRenderState, sameBurnPlan, slidesToBurn, PICTURES_TOO_LONG } from "../picture-render-rules";
import type { SlideFrame } from "../slide-frame";
import type { SlideTextBlock } from "../slide-text";
import type { UploadedCut } from "../stores/types";

const t = (text: string, over: Partial<SlideTextBlock> = {}): SlideTextBlock => ({ text, x: 50, y: 15, size: 7, width: 88, color: "white", ...over });
const slide = (n: number) => ({ file: `slide-0${n}.jpg`, key: `k/${n}`, sizeBytes: 1, mediaId: `m${n}`, width: 1080, height: 1350 });
const cut = (over: Partial<UploadedCut> = {}): UploadedCut => ({ id: "c", kind: "carousel", title: "t", seconds: 0, mode: "music", stage: "cut_review", preview: "k/1", final: "k/1", slides: [1, 2, 3].map(slide), thumb: { key: "k/thumb", mediaId: "mt" }, ...over }) as UploadedCut;
const z = (zoom = 2, over: Partial<SlideFrame> = {}): SlideFrame => ({ zoom, x: 0.5, y: 0.5, ...over });
const NOW = new Date("2026-12-07T12:00:00Z");
const render = (at = NOW) => ({ jobId: "j1", requestedAt: at.toISOString(), by: "u", slides: [{ file: "slide-01.jpg", key: "k/1-text", text: t("Hook") }] });

describe("slidesToBurn", () => {
  it("lists slides whose text is not in their copy yet, in slide order", () => {
    const c = cut({ slideText: { "slide-03.jpg": t("Save"), "slide-01.jpg": t("Hook") } });
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-01.jpg", "slide-03.jpg"]);
    c.slides![0] = { ...c.slides![0], burned: { key: "k/1-text", sizeBytes: 1, mediaId: null, text: t("Hook") } };
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-03.jpg"]);
    c.slideText!["slide-01.jpg"] = t("Hook", { y: 40 });
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-01.jpg", "slide-03.jpg"]);
  });
});

describe("slidesToBurn with a zoom", () => {
  const burned = (over: Record<string, unknown> = {}) => ({ key: "k/1-text", sizeBytes: 1, mediaId: null, from: "k/1", ...over });
  it("a slide with only a zoom, only text, both or neither: burned unless neither", () => {
    const c = cut({ slideText: { "slide-02.jpg": t("Mid"), "slide-03.jpg": t("End") }, slideFrame: { "slide-01.jpg": z(), "slide-03.jpg": z(1.5) } });
    expect(slidesToBurn(c)).toEqual([{ file: "slide-01.jpg", frame: z() }, { file: "slide-02.jpg", text: t("Mid") }, { file: "slide-03.jpg", text: t("End"), frame: z(1.5) }]);
    expect(slidesToBurn(cut({ slideText: { "slide-01.jpg": t("") }, slideFrame: { "slide-02.jpg": z(1) } }))).toEqual([]);
    expect(slidesToBurn(cut())).toEqual([]);
  });
  it("a copy with the same text and zoom is current; a changed zoom or place makes it stale, and so does adding or taking off either", () => {
    const c = cut({ slides: [{ ...slide(1), burned: burned({ frame: z() }) }, slide(2), slide(3)], slideFrame: { "slide-01.jpg": z() } });
    expect(slidesToBurn(c)).toEqual([]);
    c.slideFrame!["slide-01.jpg"] = z(2, { x: 0.4 });
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-01.jpg"]);
    c.slideFrame!["slide-01.jpg"] = z(2.5);
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-01.jpg"]);
    // Text added to a slide whose copy only has the zoom.
    c.slideFrame!["slide-01.jpg"] = z();
    c.slideText = { "slide-01.jpg": t("New") };
    expect(slidesToBurn(c)).toEqual([{ file: "slide-01.jpg", text: t("New"), frame: z() }]);
    // The zoom added to a slide whose copy only has text.
    const d = cut({ slides: [{ ...slide(1), burned: burned({ text: t("Hook") }) }, slide(2), slide(3)], slideText: { "slide-01.jpg": t("Hook") } });
    expect(slidesToBurn(d)).toEqual([]);
    d.slideFrame = { "slide-01.jpg": z() };
    expect(slidesToBurn(d)).toEqual([{ file: "slide-01.jpg", text: t("Hook"), frame: z() }]);
  });
  it("a zoom taken off a slide that had a zoomed copy: nothing to burn, and the copy goes back to the clean picture", () => {
    const c = cut({ slides: [{ ...slide(1), burned: { key: "k/1-text", sizeBytes: 1, mediaId: "m1t", frame: z(), from: "k/1" } }, slide(2)], preview: "k/1-text", final: "k/1-text" });
    expect(slidesToBurn(c)).toEqual([]);
    dropUnwantedBurns(c);
    expect(c.slides![0].burned).toBeUndefined();
    expect(c).toMatchObject({ preview: "k/1", final: "k/1" });
  });
  it("a zoomed copy is kept while the slide still has its zoom", () => {
    const c = cut({ slides: [{ ...slide(1), burned: burned({ frame: z() }) }, slide(2)], slideFrame: { "slide-01.jpg": z() } });
    dropUnwantedBurns(c);
    expect(c.slides![0].burned).toBeDefined();
  });
  it("sameBurnPlan compares the zoom too", () => {
    const a = [{ file: "slide-01.jpg", text: t("A"), frame: z() }];
    expect(sameBurnPlan(a, [{ file: "slide-01.jpg", text: t("A"), frame: z() }])).toBe(true);
    expect(sameBurnPlan(a, [{ file: "slide-01.jpg", text: t("A"), frame: z(2, { y: 0.6 }) }])).toBe(false);
    expect(sameBurnPlan(a, [{ file: "slide-01.jpg", text: t("A") }])).toBe(false);
    expect(sameBurnPlan([{ file: "slide-01.jpg", frame: z() }], [{ file: "slide-01.jpg", frame: z() }])).toBe(true);
  });
  it("landing a zoom-only render records the frame (and no text) on the copy", () => {
    const r = { jobId: "j1", requestedAt: NOW.toISOString(), by: "u", slides: [{ file: "slide-01.jpg", key: "k/1-z", frame: z() }] };
    const out = landPictures(cut({ pictureRender: r }), new Map([["slide-01.jpg", { sizeBytes: 9, mediaId: "mz" }]]), 1, NOW);
    expect(out.slides![0].burned).toEqual({ key: "k/1-z", sizeBytes: 9, mediaId: "mz", frame: z(), from: "k/1" });
  });
});

describe("dropUnwantedBurns", () => {
  it("puts a slide whose text was removed back to its clean picture, and the cover follows", () => {
    const c = cut({ slides: [{ ...slide(1), burned: { key: "k/1-text", sizeBytes: 1, mediaId: "m1t", text: t("Hook") } }, slide(2)], preview: "k/1-text", final: "k/1-text" });
    dropUnwantedBurns(c);
    expect(c.slides![0].burned).toBeUndefined();
    expect(c).toMatchObject({ preview: "k/1", final: "k/1", mediaId: "m1", thumb: { key: "k/1" } });
  });
});

describe("landPictures and failPictures", () => {
  it("lands the copies, points the cover at slide 1's copy and moves to Final review", () => {
    const out = landPictures(cut({ pictureRender: render() }), new Map([["slide-01.jpg", { sizeBytes: 9, mediaId: "mt1" }]]), 3, NOW);
    expect(out.slides![0].burned).toEqual({ key: "k/1-text", sizeBytes: 9, mediaId: "mt1", text: t("Hook"), from: out.slides![0].key });
    expect(out).toMatchObject({ stage: "final_review", preview: "k/1-text", mediaId: "mt1", pictureRender: null, lastPictureRender: { ok: true, computeSeconds: 3 } });
  });
  it("stays in review when it was sent back meanwhile", () => {
    expect(landPictures(cut({ pictureRender: render(), changesRequested: true }), new Map([["slide-01.jpg", { sizeBytes: 9, mediaId: null }]]), null, NOW).stage).toBe("cut_review");
  });
  it("a failure keeps the pictures and the sentence shows in the view; 30 minutes counts as failed", () => {
    const failed = failPictures(cut({ pictureRender: render() }), "The text could not be put on your pictures.", null, NOW);
    expect(failed.slides!.every((s) => !s.burned)).toBe(true);
    expect(pictureRenderState(failed, NOW)).toEqual({ rendering: null, renderError: "The text could not be put on your pictures." });
    expect(pictureRenderState(cut({ pictureRender: render() }), NOW)).toEqual({ rendering: NOW.toISOString(), renderError: null });
    const old = cut({ pictureRender: render(new Date(NOW.getTime() - 31 * 60_000)) });
    expect(pictureRenderState(old, NOW)).toEqual({ rendering: null, renderError: PICTURES_TOO_LONG });
  });
});

describe("slidesToBurn with a whole picture of another shape", () => {
  const wide = { file: "slide-02.jpg", key: "k/2", sizeBytes: 1, mediaId: "m2", width: 2400, height: 1350 };
  it("a slide that is not the post frame's shape is always cut, carrying a zoom-1 move; same-shape slides are as before", () => {
    const c = cut({ postFrame: { width: 1080, height: 1350 }, slides: [slide(1), wide, slide(3)] });
    expect(slidesToBurn(c)).toEqual([{ file: "slide-02.jpg", fit: { width: 2400, height: 1350 } }]);
    c.slideFrame = { "slide-02.jpg": z(1, { x: 0.7 }), "slide-03.jpg": z(1, { x: 0.2 }) };
    expect(slidesToBurn(c)).toEqual([{ file: "slide-02.jpg", frame: z(1, { x: 0.7 }), fit: { width: 2400, height: 1350 } }]);
  });
  it("a burned copy cut with the same frame is not cut again; a new frame is", () => {
    const c = cut({ postFrame: { width: 1080, height: 1350 }, slides: [slide(1), { ...wide, burned: { key: "k/2-fit", sizeBytes: 1, mediaId: null, from: "k/2" } }, slide(3)] });
    expect(slidesToBurn(c)).toEqual([]);
    c.slideFrame = { "slide-02.jpg": z(1, { x: 0.7 }) };
    expect(slidesToBurn(c).map((s) => s.file)).toEqual(["slide-02.jpg"]);
  });
});
