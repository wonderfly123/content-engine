/**
 * The pure rules for cuts whose shots are library assets (lib/reels/cloud-clips.ts), and the `sound` flag travelling
 * through every clip editor operation (lib/reels/clips.ts) so a shot keeps its own sound after an edit.
 */
import { describe, expect, it } from "vitest";
import { clipsProblem, duplicateClip, flatten, moveClip, overlayInto, splitAt, trimLeft, trimRight, type EditorClip } from "@/lib/reels/clips";
import { failRender, fromClip, landRender, liveRender, needsOtherRender, playbackAudioKey, renderAudioKey, renderState, revertToOriginal, sameClips, timelineMatches, toClip, RENDER_TOO_LONG } from "@/lib/reels/cloud-clips";
import type { CloudClip, UploadedCut } from "@/lib/reels/stores/types";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const talk: EditorClip = { key: "t", file: A, in: 2, dur: 4, speed: 1, sound: true, max: 20 };
const wide: EditorClip = { key: "w", file: B, in: 0, dur: 3, speed: 1, max: 10 };

describe("the sound flag survives every edit", () => {
  it("trims, splits, duplicates, moves and lays over keep it", () => {
    expect(trimLeft(talk, 0.5).sound).toBe(true);
    expect(trimRight(talk, -1, 20).sound).toBe(true);
    const split = splitAt([talk, wide], 2, "s1");
    expect(split.map((c) => [c.key, c.sound])).toEqual([["t", true], ["s1", true], ["w", undefined]]);
    expect(duplicateClip([talk], 0, "d1").map((c) => c.sound)).toEqual([true, true]);
    expect(moveClip([talk, wide], 0, 2).map((c) => c.key)).toEqual(["w", "t"]);
    const over = overlayInto([wide, { ...wide, key: "w2" }], { ...talk, at: 1, dur: 2 }, (k) => `${k}~`);
    expect(over.find((c) => c.key === "t")?.sound).toBe(true);
    expect(flatten({ main: [talk], over: [] })[0].sound).toBe(true);
  });

  it("goes to and from the stored shape, only when on", () => {
    expect(fromClip(talk)).toEqual({ assetId: A, in: 2, dur: 4, speed: 1, sound: true });
    expect(fromClip(wide)).toEqual({ assetId: B, in: 0, dur: 3, speed: 1 });
    expect(toClip({ assetId: A, in: 1, dur: 2, speed: 2, cropX: 0.3, sound: true })).toEqual({ file: A, in: 1, dur: 2, speed: 2, cropX: 0.3, sound: true });
  });

  it("is checked like any other field", () => {
    expect(clipsProblem([{ file: A, in: 0, dur: 1, speed: 1, sound: "yes" as unknown as boolean }], () => 10)).toBe("invalid sound");
    expect(clipsProblem([{ ...talk }], () => 10)).toBe(null);
  });
});

describe("comparing lists and the declared length", () => {
  const list: CloudClip[] = [{ assetId: A, in: 0, dur: 3, speed: 1 }, { assetId: B, in: 1, dur: 6, speed: 2, sound: true }];
  it("sees the same shots to the millisecond, and a changed sound flag as a change", () => {
    expect(sameClips(list, list.map((c) => ({ ...c, in: c.in + 0.0001 })))).toBe(true);
    expect(sameClips(list, [list[0], { ...list[1], sound: false }])).toBe(false);
    expect(sameClips(list, [list[0]])).toBe(false);
  });
  it("accepts a timeline within 0.5 s + 1/30 s per shot + 2 %", () => {
    expect(timelineMatches(list, 6)).toBe(true);
    expect(timelineMatches(list, 6.6)).toBe(true);
    expect(timelineMatches(list, 7)).toBe(false);
  });
});

const base = (over: Partial<UploadedCut> = {}): UploadedCut => ({
  id: "cut-1", title: "t", seconds: 6, mode: "music", stage: "cut_review", preview: "ws/x/reels/r/v1.mp4", final: "ws/x/reels/r/v1.mp4", mediaId: "m1", coverAt: 5,
  note: "Shorter", changesRequested: true, edits: { keep: [{ from: 0, to: 4 }], seconds: 4 },
  clips: { list: [{ assetId: A, in: 0, dur: 6, speed: 1 }] },
  ...over,
});

describe("renders in flight", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const render = (minutesAgo: number) => ({ jobId: "j1", requestedAt: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), by: "u", list: [{ assetId: A, in: 1, dur: 3, speed: 1 }], key: "ws/x/reels/r/v2.mp4" });
  it("counts for 30 minutes, then reads as failed without anything written", () => {
    const fresh = base({ clips: { list: base().clips!.list, render: render(5) } });
    expect(liveRender(fresh, now)?.jobId).toBe("j1");
    expect(renderState(fresh, now)).toEqual({ rendering: fresh.clips!.render!.requestedAt, renderError: null });
    const old = base({ clips: { list: base().clips!.list, render: render(31) } });
    expect(liveRender(old, now)).toBe(null);
    expect(renderState(old, now)).toEqual({ rendering: null, renderError: RENDER_TOO_LONG });
  });

  it("lands: old video to history, both files the new one, version + 1, original kept, trim dropped, notes kept", () => {
    const cut = base({ clips: { list: base().clips!.list, render: render(1) } });
    const next = landRender({ cut, history: [], version: 1 }, { key: "ws/x/reels/r/v2.mp4", mediaId: "m2", seconds: 3.004, computeSeconds: 12, now });
    expect(next.version).toBe(2);
    expect(next.history).toEqual([{ version: 1, key: "ws/x/reels/r/v1.mp4", mediaId: "m1", replacedAt: now.toISOString() }]);
    expect(next.cut).toMatchObject({ preview: "ws/x/reels/r/v2.mp4", final: "ws/x/reels/r/v2.mp4", mediaId: "m2", seconds: 3, coverAt: 0, note: "Shorter", changesRequested: true });
    expect(next.cut.edits).toBeUndefined();
    expect(next.cut.clips).toMatchObject({ list: [{ assetId: A, in: 1, dur: 3, speed: 1 }], render: null, original: { list: base().clips!.list, key: "ws/x/reels/r/v1.mp4", seconds: 6 }, lastRender: { ok: true, computeSeconds: 12, jobId: "j1" } });
    // A second edit keeps the uploader's original.
    const again = landRender({ ...next, cut: { ...next.cut, clips: { ...next.cut.clips!, render: { ...render(1), jobId: "j2", key: "ws/x/reels/r/v3.mp4" } } } }, { key: "ws/x/reels/r/v3.mp4", mediaId: "m3", seconds: 3, computeSeconds: 9, now });
    expect(again.cut.clips!.original!.key).toBe("ws/x/reels/r/v1.mp4");

    const back = revertToOriginal(again, now);
    expect(back.cut).toMatchObject({ preview: "ws/x/reels/r/v1.mp4", final: "ws/x/reels/r/v1.mp4", mediaId: "m1", seconds: 6 });
    expect(back.cut.clips).toMatchObject({ list: base().clips!.list, render: null });
    expect(back.cut.clips!.original).toBeUndefined();
    expect(back.history.map((h) => h.key)).toEqual(["ws/x/reels/r/v2.mp4", "ws/x/reels/r/v3.mp4"]);
    expect(back.version).toBe(4);
  });

  it("keeps the sound bed through renders and reverts, and always renders over the bed or the uploaded video", () => {
    const bed = { key: "ws/x/reels/r/v1-bed-a.m4a", sizeBytes: 9, contentType: "audio/mp4" as const };
    const plain = base({ clips: { list: base().clips!.list, render: render(1) } });
    expect(renderAudioKey(plain)).toBe("ws/x/reels/r/v1.mp4");
    const landed = landRender({ cut: plain, history: [], version: 1 }, { key: "ws/x/reels/r/v2.mp4", mediaId: "m2", seconds: 3, computeSeconds: 1, now });
    expect(renderAudioKey(landed.cut)).toBe("ws/x/reels/r/v1.mp4");

    const withBed = base({ clips: { list: base().clips!.list, bed, render: render(1) } });
    const next = landRender({ cut: withBed, history: [], version: 1 }, { key: "ws/x/reels/r/v2.mp4", mediaId: "m2", seconds: 3, computeSeconds: 1, now });
    expect(next.cut.clips!.bed).toEqual(bed);
    expect(renderAudioKey(next.cut)).toBe(bed.key);
    expect(revertToOriginal(next, now).cut.clips!.bed).toEqual(bed);
  });

  it("fails: the old video stays and the error is kept for the view", () => {
    const cut = base({ clips: { list: base().clips!.list, render: render(1) } });
    const failed = failRender(cut, "Your edit could not be rendered.", 3, now);
    expect(failed.preview).toBe(cut.preview);
    expect(failed.clips).toMatchObject({ list: cut.clips!.list, render: null, lastRender: { ok: false, error: "Your edit could not be rendered.", computeSeconds: 3 } });
    expect(renderState(failed, now).renderError).toBe("Your edit could not be rendered.");
  });
});

describe("the sound of the live preview", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const voice = { key: "v.webm", sizeBytes: 1, contentType: "audio/webm" as const };
  const list: CloudClip[] = [{ assetId: A, in: 0, dur: 2, speed: 1 }];
  const cutWith = (clips: Partial<NonNullable<UploadedCut["clips"]>>): Pick<UploadedCut, "clips" | "preview"> => ({ preview: "p.mp4", clips: { list, ...clips } });

  it("audio is what a render plays; voice is the render in flight's own, else the video's; none without cloud clips", () => {
    expect(playbackAudioKey(cutWith({}), "audio", now)).toBe("p.mp4");
    expect(playbackAudioKey(cutWith({ bed: { key: "bed.m4a", sizeBytes: 1, contentType: "audio/mp4" } }), "audio", now)).toBe("bed.m4a");
    expect(playbackAudioKey(cutWith({}), "voice", now)).toBeNull();
    expect(playbackAudioKey(cutWith({ voice }), "voice", now)).toBe("v.webm");
    const live = { jobId: "j", requestedAt: now.toISOString(), by: "u", list, key: "k" };
    expect(playbackAudioKey(cutWith({ voice, render: live }), "voice", now)).toBeNull();
    expect(playbackAudioKey(cutWith({ voice, render: { ...live, voice: { ...voice, key: "new.webm" } } }), "voice", now)).toBe("new.webm");
    expect(playbackAudioKey({ preview: "p.mp4" }, "audio", now)).toBeNull();
  });

  it("another render is needed for a voice-over taken or kept, other text, or other captions", () => {
    const text = { value: "Hi", seconds: 3, x: 50, y: 20 };
    const none = { voice: false, text: null, captions: null };
    expect(needsOtherRender({}, none)).toBe(false);
    expect(needsOtherRender({ text }, { ...none, text: { ...text } })).toBe(false);
    expect(needsOtherRender({}, { ...none, voice: true })).toBe(true);
    expect(needsOtherRender({ voice }, none)).toBe(true);
    expect(needsOtherRender({ text }, none)).toBe(true);
    expect(needsOtherRender({}, { ...none, text })).toBe(true);
    expect(needsOtherRender({ text }, { ...none, text: { ...text, x: 40 } })).toBe(true);
    const captions = { lines: [{ from: 0, to: 1, text: "a" }], y: 70, size: 6, color: "yellow" };
    expect(needsOtherRender({ captions }, { ...none, captions: { ...captions } })).toBe(false);
    expect(needsOtherRender({ captions }, none)).toBe(true);
  });
});
