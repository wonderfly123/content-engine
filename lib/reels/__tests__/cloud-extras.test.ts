/**
 * The pure rules for opening text and a voice-over rendered in the cloud (lib/reels/cloud-clips.ts): what is in the
 * video, what a clip edit carries, and the row after a render that carried them lands or is reverted.
 */
import { describe, expect, it } from "vitest";
import { burnedTextOf, carriedExtras, landRender, revertToOriginal, textDiffers } from "@/lib/reels/cloud-clips";
import { voiceContentType } from "@/lib/storage/keys";
import type { CloudRender, UploadedCut } from "@/lib/reels/stores/types";

const A = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-12-04T12:00:00Z");
const voice = { key: "ws/x/reels/r/v1-voice-a.webm", sizeBytes: 9, contentType: "audio/webm" as const };
const text = { value: "Watch this", seconds: 3, x: 50, y: 20 };
const base = (over: Partial<UploadedCut> = {}): UploadedCut => ({
  id: "cut-1", title: "t", seconds: 6, mode: "music", stage: "cut_review", preview: "ws/x/reels/r/v1.mp4", final: "ws/x/reels/r/v1.mp4", mediaId: "m1",
  hook: "Watch this", hookBurned: "", caption: "c",
  clips: { list: [{ assetId: A, in: 0, dur: 6, speed: 1 }] },
  ...over,
});
const render = (over: Partial<CloudRender> = {}): CloudRender => ({ jobId: "j1", requestedAt: now.toISOString(), by: "u", list: [{ assetId: A, in: 0, dur: 6, speed: 1 }], key: "ws/x/reels/r/v2.mp4", ...over });
const land = (cut: UploadedCut) => landRender({ cut, history: [], version: 1 }, { key: "ws/x/reels/r/v2.mp4", mediaId: "m2", seconds: 6, computeSeconds: 1, now });

describe("what is in the video", () => {
  it("is the cloud-burned text, else hookBurned at the stored placement, else none", () => {
    expect(burnedTextOf(base())).toBe(null);
    expect(burnedTextOf(base({ hookBurned: "Hi", hookSeconds: 4, hookPos: { x: 30, y: 60 } }))).toEqual({ value: "Hi", seconds: 4, x: 30, y: 60 });
    expect(burnedTextOf(base({ hookBurned: "Watch this", clips: { list: [], burned: text } }))).toEqual(text);
  });

  it("differs on other words, or the same words moved or timed differently", () => {
    expect(textDiffers(null, null)).toBe(false);
    expect(textDiffers(text, text)).toBe(false);
    expect(textDiffers(text, null)).toBe(true);
    expect(textDiffers(null, text)).toBe(true);
    expect(textDiffers({ ...text, y: 40 }, text)).toBe(true);
    expect(textDiffers({ ...text, seconds: 5 }, text)).toBe(true);
  });

  it("a clip edit carries the burned text (timed to fit) and the voice-over", () => {
    const cut = base({ clips: { list: [], burned: { ...text, seconds: 8 }, voice } });
    expect(carriedExtras(cut, [{ assetId: A, in: 0, dur: 5, speed: 1 }])).toEqual({ text: { ...text, seconds: 5 }, voice, captions: null });
    expect(carriedExtras(base(), [{ assetId: A, in: 0, dur: 5, speed: 1 }])).toEqual({ text: null, voice: null, captions: null });
  });

  it("takes only the four recording types, without the codecs part", () => {
    expect(voiceContentType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(voiceContentType("Audio/MP4")).toBe("audio/mp4");
    expect(voiceContentType("audio/mpeg")).toBe(null);
    expect(voiceContentType("constructor")).toBe(null);
  });
});

describe("landing a render that carried text and a voice-over", () => {
  it("from Accept: the text becomes the cut's, the mode voice, and the cut moves to Final review", () => {
    const next = land(base({ hookSeconds: 9, clips: { list: base().clips!.list, render: render({ text, voice, accept: true }) } }));
    expect(next.version).toBe(2);
    expect(next.cut).toMatchObject({ stage: "final_review", mode: "voice", hook: "Watch this", hookBurned: "Watch this", hookSeconds: 3, hookPos: { x: 50, y: 20 }, preview: "ws/x/reels/r/v2.mp4" });
    expect(next.cut.clips).toMatchObject({ burned: text, voice, render: null });
  });

  it("from Accept with the text taken off: none burned, hook empty; a voice-over taken out sets music", () => {
    const cut = base({ mode: "voice", hookBurned: "Old", clips: { list: base().clips!.list, burned: { ...text, value: "Old" }, voice, render: render({ text: null, accept: true }) } });
    const next = land(cut);
    expect(next.cut).toMatchObject({ stage: "final_review", mode: "music", hook: "", hookBurned: "" });
    expect(next.cut.clips!.burned).toBeUndefined();
    expect(next.cut.clips!.voice).toBeUndefined();
  });

  it("from Accept on a cut sent back meanwhile: stays in Review and edit", () => {
    const next = land(base({ changesRequested: true, note: "x", clips: { list: base().clips!.list, render: render({ text, accept: true }) } }));
    expect(next.cut.stage).toBe("cut_review");
    expect(next.cut.hookBurned).toBe("Watch this");
  });

  it("from a clip edit: keeps the text and voice-over it carried and the review state", () => {
    const cut = base({ hook: "Draft", hookBurned: "Watch this", mode: "voice", clips: { list: base().clips!.list, burned: text, voice, render: render({ text: { ...text, seconds: 2 }, voice }) } });
    const next = land(cut);
    expect(next.cut).toMatchObject({ stage: "cut_review", hook: "Draft", hookBurned: "Watch this", mode: "voice" });
    expect(next.cut.clips).toMatchObject({ burned: { ...text, seconds: 2 }, voice });
  });

  it("from a clip edit of a cut with nothing burned in: exactly as before", () => {
    const next = land(base({ clips: { list: base().clips!.list, render: render() } }));
    expect(next.cut).toMatchObject({ stage: "cut_review", hook: "Watch this", hookBurned: "", mode: "music" });
    expect(next.cut.clips!.burned).toBeUndefined();
    expect(next.cut.clips!.voice).toBeUndefined();
  });

  it("back to the original cut drops what the renders added", () => {
    const landed = land(base({ clips: { list: base().clips!.list, render: render({ text, voice, accept: true }) } }));
    const back = revertToOriginal({ ...landed, cut: { ...landed.cut, stage: "cut_review" } }, now);
    expect(back.cut.hookBurned).toBe("");
    expect(back.cut.clips!.burned).toBeUndefined();
    expect(back.cut.clips!.voice).toBeUndefined();
  });
});
