import { describe, expect, it } from "vitest";
import { dropUnwantedBurns, landPictures, failPictures, pictureRenderState, slidesToBurn, PICTURES_TOO_LONG } from "../picture-render-rules";
import type { SlideTextBlock } from "../slide-text";
import type { UploadedCut } from "../stores/types";

const t = (text: string, over: Partial<SlideTextBlock> = {}): SlideTextBlock => ({ text, x: 50, y: 15, size: 7, width: 88, color: "white", ...over });
const slide = (n: number) => ({ file: `slide-0${n}.jpg`, key: `k/${n}`, sizeBytes: 1, mediaId: `m${n}`, width: 1080, height: 1350 });
const cut = (over: Partial<UploadedCut> = {}): UploadedCut => ({ id: "c", kind: "carousel", title: "t", seconds: 0, mode: "music", stage: "cut_review", preview: "k/1", final: "k/1", slides: [1, 2, 3].map(slide), thumb: { key: "k/thumb", mediaId: "mt" }, ...over }) as UploadedCut;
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
