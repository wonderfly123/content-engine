import { describe, expect, it } from "vitest";
import { RENDER_TIMEOUT_MS } from "../cloud-clips";
import { downloadFingerprint, downloadLive, downloadStep, mayRenderDownload, DOWNLOAD_CHANGED, DOWNLOAD_TOO_LONG, type CloudDownload, type DownloadInputs } from "../download-plan";

const base: DownloadInputs = {
  preview: "ws/w/reels/r/v1-a.mp4",
  audioKey: "ws/w/reels/r/v1-a.mp4",
  list: [{ assetId: "AAA", in: 0, dur: 3, speed: 1 }, { assetId: "aaa", in: 5, dur: 3, speed: 1, sound: true }],
  text: { value: "Watch this", seconds: 4, x: 40, y: 30 },
  voice: null,
  captions: { lines: [{ from: 0, to: 1.5, text: "Hi" }], y: 80, size: 5, color: "white", width: 88 },
};
const now = new Date("2026-12-19T12:00:00Z");
const stored = (over: Partial<CloudDownload> = {}): CloudDownload => ({ jobId: "j", requestedAt: now.toISOString(), by: "u", fingerprint: "fp", key: "k", status: "rendering", ...over });

describe("downloadFingerprint", () => {
  it("is the same for the same inputs, whatever the asset id's case", () => {
    expect(downloadFingerprint(base)).toBe(downloadFingerprint({ ...base, list: base.list.map((c) => ({ ...c, assetId: c.assetId.toLowerCase() })) }));
    expect(downloadFingerprint(base)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("changes with every choice the video is made from", () => {
    const fp = downloadFingerprint(base);
    const changed: DownloadInputs[] = [
      { ...base, preview: "ws/w/reels/r/v2-b.mp4" },
      { ...base, audioKey: "ws/w/reels/r/v1-bed.m4a" },
      { ...base, list: [base.list[0]] },
      { ...base, list: [{ ...base.list[0], dur: 2.5 }, base.list[1]] },
      { ...base, text: null },
      { ...base, text: { ...base.text!, value: "Other words" } },
      { ...base, text: { ...base.text!, x: 41 } },
      { ...base, text: { ...base.text!, seconds: 3 } },
      { ...base, text: { ...base.text!, size: 9 } },
      { ...base, text: { ...base.text!, color: "white" } },
      { ...base, voice: { key: "ws/w/reels/r/v1-voice-x.webm", sizeBytes: 10, contentType: "audio/webm" } },
      { ...base, captions: null },
      { ...base, captions: { ...base.captions!, lines: [{ from: 0, to: 1.5, text: "Hello" }] } },
      { ...base, captions: { ...base.captions!, color: "yellow" } },
    ];
    for (const c of changed) expect(downloadFingerprint(c)).not.toBe(fp);
  });

  it("never holds a storage key in the clear", () => {
    expect(downloadFingerprint(base)).not.toContain("ws/");
  });
});

describe("mayRenderDownload", () => {
  const facts = { picture: false, cloudClips: true, local: false, firstReview: true, renderer: true };
  it("renders only a cloud-clips cut in Review and edit, rendered in the cloud", () => {
    expect(mayRenderDownload(facts)).toBe(true);
  });
  it("gives every other cut its own file at once", () => {
    for (const over of [{ picture: true }, { cloudClips: false }, { local: true }, { firstReview: false }, { renderer: false }]) {
      expect(mayRenderDownload({ ...facts, ...over })).toBe(false);
    }
  });
});

describe("downloadStep", () => {
  it("starts a render on a press when there is none, or it was for other settings", () => {
    expect(downloadStep(null, "fp", now, true)).toEqual({ step: "start" });
    expect(downloadStep(stored({ fingerprint: "other", status: "ready" }), "fp", now, true)).toEqual({ step: "start" });
  });
  it("reuses a ready file made from the same settings", () => {
    expect(downloadStep(stored({ status: "ready" }), "fp", now, true)).toEqual({ step: "ready" });
    expect(downloadStep(stored({ status: "ready" }), "fp", now, false)).toEqual({ step: "ready" });
  });
  it("waits for the same settings' render in flight instead of starting another", () => {
    expect(downloadStep(stored(), "fp", now, true)).toEqual({ step: "rendering" });
    expect(downloadStep(stored(), "fp", now, false)).toEqual({ step: "rendering" });
  });
  it("a failed or too old render is started again on a press, and said on a check", () => {
    const old = stored({ requestedAt: new Date(now.getTime() - RENDER_TIMEOUT_MS - 1).toISOString() });
    expect(downloadLive(old, now)).toBe(false);
    expect(downloadStep(old, "fp", now, true)).toEqual({ step: "start" });
    expect(downloadStep(old, "fp", now, false)).toEqual({ step: "failed", error: DOWNLOAD_TOO_LONG });
    expect(downloadStep(stored({ status: "failed", error: "Broke." }), "fp", now, true)).toEqual({ step: "start" });
    expect(downloadStep(stored({ status: "failed", error: "Broke." }), "fp", now, false)).toEqual({ step: "failed", error: "Broke." });
  });
  it("a check never starts anything", () => {
    expect(downloadStep(null, "fp", now, false)).toEqual({ step: "failed", error: DOWNLOAD_CHANGED });
    expect(downloadStep(stored({ fingerprint: "other" }), "fp", now, false)).toEqual({ step: "failed", error: DOWNLOAD_CHANGED });
  });
});
