/**
 * The opening text's size and colour and the palette (lib/reels/text-style.ts), the stale-video rule for each setting
 * (lib/reels/cloud-clips.ts), what a render job carries (lib/reels/cloud-render.ts jobText / jobCaptions) and how an
 * older render service is caught (notConfirmed).
 */
import { describe, expect, it } from "vitest";
import { burnedTextOf, cutText, landRender, revertToOriginal, styledText, textDiffers } from "@/lib/reels/cloud-clips";
import { jobCaptions, jobText, notConfirmed } from "@/lib/reels/render-job";
import { RENDER_NEEDS_NEW_VERSION, RENDER_NEEDS_NEWER_VERSION, type RenderCallback } from "@/lib/media/render-worker";
import type { CloudRender, UploadedCut } from "@/lib/reels/stores/types";
import { clampTextSize, colorHex, colorName, hookStyleOf, isTextColor, parseHookStyle, textPalette, DEFAULT_HOOK_STYLE, HOUSE_PALETTE } from "@/lib/reels/text-style";

const A = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-12-04T12:00:00Z");
const placement = { seconds: 3, x: 50, y: 20 };

describe("the palette", () => {
  it("is yellow (the default), white and black, by name, with upper-case hexes", () => {
    expect(HOUSE_PALETTE.colors.map((c) => [c.name, c.hex])).toEqual([["yellow", "#E3A838"], ["white", "#FFFFFF"], ["black", "#111111"]]);
    expect(textPalette("any-brand")).toBe(HOUSE_PALETTE);
    expect(colorHex("white")).toBe("#FFFFFF");
    expect(colorHex(undefined)).toBe("#E3A838");
  });

  it("takes names only: a hex, another name, a different case or anything else is not a colour", () => {
    for (const ok of ["yellow", "white", "black"]) expect(isTextColor(ok)).toBe(true);
    for (const bad of ["#FFFFFF", "#E3A838", "White", "red", "", " yellow", "constructor", "__proto__", 1, null, undefined, {}]) expect(isTextColor(bad), String(bad)).toBe(false);
    expect(colorHex("#FF0000")).toBe("#E3A838");
    expect(colorHex("constructor")).toBe("#E3A838");
    expect(colorName("red")).toBe("yellow");
  });

  it("keeps sizes from 3 to 14, snapped to 0.1", () => {
    expect(clampTextSize(2, 7)).toBe(3);
    expect(clampTextSize(30, 7)).toBe(14);
    expect(clampTextSize(9.46, 7)).toBe(9.5);
    expect(clampTextSize(NaN, 7)).toBe(7);
    expect(clampTextSize("12", 7)).toBe(7);
  });

  it("reads a style from untrusted input, or null", () => {
    expect(parseHookStyle({ size: 20, color: "white" })).toEqual({ size: 14, color: "white", width: 88 });
    // The width is optional (an older page sends none: the stored one stays), clamped to 30..95, and refused when it is not a number.
    expect(parseHookStyle({ size: 8, color: "white" }, 50)).toEqual({ size: 8, color: "white", width: 50 });
    expect(parseHookStyle({ size: 8, color: "white", width: 10 })).toEqual({ size: 8, color: "white", width: 30 });
    expect(parseHookStyle({ size: 8, color: "white", width: 500 })).toEqual({ size: 8, color: "white", width: 95 });
    expect(parseHookStyle({ size: 8, color: "white", width: 61.3 })).toEqual({ size: 8, color: "white", width: 61.5 });
    for (const width of ["60", NaN, Infinity, null, {}]) expect(parseHookStyle({ size: 8, color: "white", width }), String(width)).toBe(null);
    expect(parseHookStyle({ size: 8, color: "#FFFFFF" })).toBe(null);
    expect(parseHookStyle({ size: Infinity, color: "white" })).toBe(null);
    expect(parseHookStyle(null)).toBe(null);
    expect(hookStyleOf({})).toEqual(DEFAULT_HOOK_STYLE);
    expect(hookStyleOf({ hookSize: 99, hookColor: "pink" })).toEqual({ size: 14, color: "yellow", width: 88 });
    expect(hookStyleOf({ hookWidth: 45 })).toMatchObject({ width: 45 });
    expect(hookStyleOf({ hookWidth: 2 })).toMatchObject({ width: 30 });
  });
});

describe("the stale-video rule for the opening text", () => {
  const burned = cutText("Hi", placement);

  it("stores the look only when it is not the default, so older burned text reads as the house look", () => {
    expect(burned).toEqual({ value: "Hi", ...placement });
    expect(cutText("Hi", placement, { size: 9, color: "white", width: 88 })).toEqual({ value: "Hi", ...placement, size: 9, color: "white" });
    expect(cutText("Hi", placement, { size: 7, color: "yellow", width: 50 })).toEqual({ value: "Hi", ...placement, width: 50 });
    expect(styledText(cutText("Hi", placement, { size: 7, color: "yellow", width: 50 }))).toBe(true);
    expect(styledText(burned)).toBe(false);
    expect(styledText(cutText("Hi", placement, { size: 7, color: "black", width: 88 }))).toBe(true);
  });

  it("needs a render when the words, seconds, place, size or colour differ, and not otherwise", () => {
    expect(textDiffers(cutText("Hi", placement, DEFAULT_HOOK_STYLE), burned)).toBe(false);
    expect(textDiffers({ ...burned, size: 7, color: "yellow" }, burned)).toBe(false);
    expect(textDiffers(cutText("Hi", placement, { size: 8, color: "yellow", width: 88 }), burned)).toBe(true);
    expect(textDiffers(cutText("Hi", placement, { size: 7, color: "white", width: 88 }), burned)).toBe(true);
    expect(textDiffers(cutText("Hi", { ...placement, seconds: 4 }), burned)).toBe(true);
    expect(textDiffers(cutText("Hi", { ...placement, x: 40 }), burned)).toBe(true);
    expect(textDiffers(cutText("Hey", placement), burned)).toBe(true);
    // The box's width: another width wraps the words differently, so it needs a render; 88 spelled out does not.
    expect(textDiffers(cutText("Hi", placement, { ...DEFAULT_HOOK_STYLE, width: 60 }), burned)).toBe(true);
    expect(textDiffers({ ...burned, width: 88 }, burned)).toBe(false);
    expect(textDiffers(cutText("Hi", placement, { ...DEFAULT_HOOK_STYLE, width: 60 }), { ...burned, width: 60 })).toBe(false);
  });

  it("treats text the editor burned in (hookBurned) as the house look", () => {
    const cut = { hookBurned: "Hi", hookSeconds: 3, hookPos: { x: 50, y: 20 }, hookSize: 12, hookColor: "white", seconds: 6 } as UploadedCut;
    expect(burnedTextOf(cut)).toEqual({ value: "Hi", ...placement });
  });
});

describe("landing and reverting a render with a look and captions", () => {
  const list = [{ assetId: A, in: 0, dur: 6, speed: 1 }];
  const captions = { lines: [{ from: 1, to: 2, text: "one" }], y: 70, size: 6, color: "white" };
  const base = (over: Partial<UploadedCut> = {}): UploadedCut => ({
    id: "c", title: "t", seconds: 6, mode: "music", stage: "cut_review", preview: "ws/x/reels/r/v1.mp4", final: "ws/x/reels/r/v1.mp4", hook: "Hi", hookBurned: "", clips: { list }, ...over,
  });
  const render = (over: Partial<CloudRender>): CloudRender => ({ jobId: "j", requestedAt: now.toISOString(), by: "u", list, key: "ws/x/reels/r/v2.mp4", ...over });

  it("from Accept: the look becomes the cut's, and the captions are recorded as burned in", () => {
    const text = cutText("Hi", placement, { size: 10, color: "black", width: 88 });
    const next = landRender({ cut: base({ clips: { list, render: render({ text, captions, accept: true }) } }), history: [], version: 1 }, { key: "ws/x/reels/r/v2.mp4", mediaId: "m", seconds: 6, computeSeconds: 1, now });
    expect(next.cut).toMatchObject({ hookBurned: "Hi", hookSize: 10, hookColor: "black", hookWidth: 88, stage: "final_review" });
    const narrow = cutText("Hi", placement, { size: 7, color: "yellow", width: 40 });
    const landed = landRender({ cut: base({ clips: { list, render: render({ text: narrow, accept: true }) } }), history: [], version: 1 }, { key: "ws/x/reels/r/v2.mp4", mediaId: "m", seconds: 6, computeSeconds: 1, now });
    expect(landed.cut).toMatchObject({ hookWidth: 40 });
    expect(next.cut.clips).toMatchObject({ burned: text, burnedCaptions: captions, render: null });
    // A later render without captions takes the record away; back to the original drops it too.
    const again = landRender({ ...next, cut: { ...next.cut, stage: "cut_review", clips: { ...next.cut.clips!, render: render({ text }) } } }, { key: "ws/x/reels/r/v3.mp4", mediaId: "m3", seconds: 6, computeSeconds: 1, now });
    expect(again.cut.clips!.burnedCaptions).toBeUndefined();
    const back = revertToOriginal({ ...next, cut: { ...next.cut, stage: "cut_review" } }, now);
    expect(back.cut.clips!.burnedCaptions).toBeUndefined();
  });
});

describe("the render job and the older render service", () => {
  const ok = (over: Partial<Extract<RenderCallback, { ok: true }>> = {}): Extract<RenderCallback, { ok: true }> => ({ jobId: crypto.randomUUID(), kind: "render", ok: true, seconds: 6, sizeBytes: 1, ...over });
  const render = (over: Partial<CloudRender>): CloudRender => ({ jobId: "j", requestedAt: now.toISOString(), by: "u", list: [], key: "k", ...over });

  it("sends a hex the server looked up, and the look only when it is not the house one", () => {
    expect(jobText(cutText("Hi", placement))).toEqual({ value: "Hi", ...placement });
    // A line break saved from a form ("\r\n" or "\r") goes to the worker as "\n", the only control character it accepts.
    expect(jobText(cutText("The cup is\r\na real pumpkin", placement)).value).toBe("The cup is\na real pumpkin");
    expect(jobText(cutText("One\rtwo", placement)).value).toBe("One\ntwo");
    expect(jobText(cutText("Hi", placement, { size: 12, color: "white", width: 88 }))).toEqual({ value: "Hi", ...placement, sizePct: 12, color: "#FFFFFF" });
    expect(jobText(cutText("Hi", placement, { size: 7, color: "black", width: 88 }))).toEqual({ value: "Hi", ...placement, color: "#111111" });
    // A stored name the palette no longer has falls back to the default's hex, never passes through.
    expect(jobText({ value: "Hi", ...placement, color: "#FF0000" })).toMatchObject({ color: "#E3A838" });
    expect(jobCaptions({ lines: [{ from: 1, to: 2, text: "one" }], y: 70, size: 6, color: "black" })).toEqual({ lines: [{ from: 1, to: 2, text: "one" }], y: 70, sizePct: 6, color: "#111111" });
    // The width goes only when it is not 88, so a job without it is exactly what it was before.
    expect(jobText(cutText("Hi", placement, { size: 7, color: "yellow", width: 50 }))).toEqual({ value: "Hi", ...placement, widthPct: 50 });
    expect(jobText({ value: "Hi", ...placement, width: 88 })).toEqual({ value: "Hi", ...placement });
    expect(jobCaptions({ lines: [], y: 70, size: 6, color: "yellow", width: 88 })).not.toHaveProperty("widthPct");
    expect(jobCaptions({ lines: [], y: 70, size: 6, color: "yellow", width: 45 })).toMatchObject({ widthPct: 45 });
  });

  it("counts a render as failed when what it asked for is not confirmed", () => {
    const styled = cutText("Hi", placement, { size: 12, color: "white", width: 88 });
    const caps = { lines: [{ from: 1, to: 2, text: "one" }], y: 70, size: 6, color: "yellow" };
    // An old worker: text confirmed, nothing about the look or captions.
    expect(notConfirmed(render({ text: cutText("Hi", placement) }), ok({ text: true }))).toBe(null);
    expect(notConfirmed(render({ text: styled }), ok({ text: true }))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({ captions: caps }), ok({}))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({ text: styled }), ok({ text: false }))).toBe(RENDER_NEEDS_NEW_VERSION);
    // The new worker echoes what it burned.
    expect(notConfirmed(render({ text: styled, captions: caps }), ok({ text: true, captions: true, textSizePct: 12, textColor: "#FFFFFF" }))).toBe(null);
    expect(notConfirmed(render({ text: styled }), ok({ text: true, textSizePct: 7, textColor: "#FFFFFF" }))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({ text: styled }), ok({ text: true, textSizePct: 12, textColor: "#E3A838" }))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({}), ok({}))).toBe(null);
    // A narrower box: an old worker (no width echoed, or 88) wraps it at 88, so it does not count.
    const narrow = cutText("Hi", placement, { size: 7, color: "yellow", width: 40 });
    expect(notConfirmed(render({ text: narrow }), ok({ text: true, textSizePct: 7, textColor: "#E3A838" }))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({ text: narrow }), ok({ text: true, textSizePct: 7, textColor: "#E3A838", textWidthPct: 88 }))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({ text: narrow }), ok({ text: true, textSizePct: 7, textColor: "#E3A838", textWidthPct: 40 }))).toBe(null);
    const narrowCaps = { ...caps, width: 45 };
    expect(notConfirmed(render({ captions: narrowCaps }), ok({ captions: true }))).toBe(RENDER_NEEDS_NEWER_VERSION);
    expect(notConfirmed(render({ captions: narrowCaps }), ok({ captions: true, captionsWidthPct: 45 }))).toBe(null);
    // Captions at 88 (or stored before the width existed) need no echo: the old worker draws them the same.
    expect(notConfirmed(render({ captions: { ...caps, width: 88 } }), ok({ captions: true }))).toBe(null);
  });
});
