/** The Cloudflare frames route: where it sits in the order, which service a job goes to, and the browser-sheet switch. */
import { describe, expect, it } from "vitest";
import { browserMakesVideoSheet, cloudflareFramesTarget, decideVideoFrames, framesTarget, modalFramesTarget } from "../frames-plan";

const base = { haveSheet: false, onVercel: true, ffmpeg: false, cloudflareConfigured: false, callbackReachable: true, useModal: false, modalConfigured: false };
const CF = { CF_FRAMES_URL: "https://nekter-frames.example.workers.dev", CF_FRAMES_SECRET: "cf" };
const MODAL = { MODAL_FRAMES_URL: "https://nekter--frames-submit.modal.run", MODAL_OPTIMIZE_SECRET: "modal" };

describe("decideVideoFrames with the container", () => {
  it("browser sheet first, then the container, then local ffmpeg, then Modal, then none", () => {
    const all = { ...base, onVercel: false, ffmpeg: true, cloudflareConfigured: true, useModal: true, modalConfigured: true };
    expect(decideVideoFrames({ ...all, haveSheet: true })).toBe("tag_now");
    expect(decideVideoFrames(all)).toBe("cloudflare");
    expect(decideVideoFrames({ ...all, cloudflareConfigured: false })).toBe("ffmpeg");
    expect(decideVideoFrames({ ...all, cloudflareConfigured: false, ffmpeg: false })).toBe("modal");
    expect(decideVideoFrames(base)).toBe("none");
  });

  it("on Vercel, a video without a sheet goes to the container", () => {
    expect(decideVideoFrames({ ...base, cloudflareConfigured: true })).toBe("cloudflare");
  });

  it("skips the container when its callback could not reach this app (a local app on http)", () => {
    expect(decideVideoFrames({ ...base, onVercel: false, ffmpeg: true, cloudflareConfigured: true, callbackReachable: false })).toBe("ffmpeg");
    expect(decideVideoFrames({ ...base, cloudflareConfigured: true, callbackReachable: false })).toBe("none");
  });

  it("an older caller that does not say leaves the container out", () => {
    expect(decideVideoFrames({ haveSheet: false, onVercel: true, ffmpeg: false, useModal: false, modalConfigured: false })).toBe("none");
  });
});

describe("framesTarget: one request, two possible addresses", () => {
  it("the container's link and secret, only when both are set and the link is https", () => {
    expect(cloudflareFramesTarget(CF)).toEqual({ url: CF.CF_FRAMES_URL, secret: "cf" });
    expect(cloudflareFramesTarget({ CF_FRAMES_URL: CF.CF_FRAMES_URL })).toBeNull();
    expect(cloudflareFramesTarget({ CF_FRAMES_SECRET: "cf" })).toBeNull();
    expect(cloudflareFramesTarget({ ...CF, CF_FRAMES_URL: "http://localhost:8787" })).toBeNull();
  });

  it("Modal keeps its own link and the optimizer's secret", () => {
    expect(modalFramesTarget(MODAL)).toEqual({ url: MODAL.MODAL_FRAMES_URL, secret: "modal" });
    expect(modalFramesTarget({ MODAL_FRAMES_URL: MODAL.MODAL_FRAMES_URL })).toBeNull();
  });

  it("picks by route; routes that make no request have no target", () => {
    const env = { ...CF, ...MODAL };
    expect(framesTarget("cloudflare", env)?.url).toBe(CF.CF_FRAMES_URL);
    expect(framesTarget("modal", env)?.url).toBe(MODAL.MODAL_FRAMES_URL);
    for (const r of ["tag_now", "ffmpeg", "none"] as const) expect(framesTarget(r, env)).toBeNull();
  });
});

describe("TAGGING_BROWSER_SHEET", () => {
  it("the browser makes the sheet by default, and whenever the container is not set up", () => {
    expect(browserMakesVideoSheet({})).toBe(true);
    expect(browserMakesVideoSheet(CF)).toBe(true);
    expect(browserMakesVideoSheet({ TAGGING_BROWSER_SHEET: "0" })).toBe(true);
    expect(browserMakesVideoSheet({ ...CF, TAGGING_BROWSER_SHEET: "1" })).toBe(true);
  });
  it("0 with the container set up hands the sheet to the container", () => {
    expect(browserMakesVideoSheet({ ...CF, TAGGING_BROWSER_SHEET: " 0 " })).toBe(false);
  });
});
