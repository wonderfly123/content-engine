/**
 * The frames service's pure parts against the app's own rules: the sheet shape and frame times of
 * lib/assets/sheet.ts, the callback signature lib/media/worker-signature.ts checks, and the job contract of the
 * Modal frames endpoint (workers/optimize/app.py `_valid_frames_job`).
 */
import { describe, expect, it } from "vitest";
import { frameTimes as appFrameTimes, sheetShape } from "@/lib/assets/sheet";
import { displayedSizeOf as appDisplayedSizeOf } from "@/lib/assets/video-size";
import { isValidWorkerSignature, signWorkerBody } from "@/lib/media/worker-signature";
import {
  bearerMatches, callbackBody, displayedSizeOf, durationOf, FRAME_BOX, FRAME_BOX_LONG, frameArgs, frameTimes, instanceType, planFrames, poolSize, probeArgs, retryDelayMs, runnerName, safeMessage, signBody, thumbArgs, tileArgs, validFramesJob,
} from "../src/plan";

const job = {
  jobId: "11111111-1111-4111-8111-111111111111",
  assetId: "22222222-2222-4222-8222-222222222222",
  sourceUrl: "https://acct.r2.cloudflarestorage.com/b/ws/x/library/a.mov?X-Amz-Signature=abc",
  sheetUrl: "https://acct.r2.cloudflarestorage.com/b/ws/x/frames/a-sheet.jpg?X-Amz-Signature=def",
  thumbUrl: "https://acct.r2.cloudflarestorage.com/b/ws/x/frames/a-thumb.jpg?X-Amz-Signature=ghi",
  callbackUrl: "https://app.nekter.io/api/media/frames",
};

describe("frame plan matches lib/assets/sheet.ts", () => {
  for (const d of [0.5, 3, 8.2, 19.4, 20, 20.4, 20.5, 21, 45, 600]) {
    it(`${d} s: same frame count, columns and times as the app`, () => {
      const plan = planFrames(d);
      const shape = sheetShape(d);
      expect(plan.frames).toBe(shape.frames);
      expect(plan.columns).toBe(shape.columns);
      expect(plan.rows).toBe(shape.frames / shape.columns);
      expect(plan.times).toEqual(appFrameTimes(d, shape.frames));
      expect(frameTimes(d, 6)).toEqual(appFrameTimes(d, 6));
    });
  }

  it("uses Modal's letterbox boxes and tiles: 3x2 of 360x640, or 4x3 of 270x480 over 20 s", () => {
    expect(planFrames(10)).toMatchObject({ tile: "tile=3x2", box: FRAME_BOX, boxWidth: 360, boxHeight: 640 });
    expect(planFrames(30)).toMatchObject({ tile: "tile=4x3", box: FRAME_BOX_LONG, boxWidth: 270, boxHeight: 480 });
    // Both sheets are 1080 wide; the app.py strings exactly.
    expect(FRAME_BOX).toBe("scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2:black");
    expect(FRAME_BOX_LONG).toBe("scale=270:480:force_original_aspect_ratio=decrease,pad=270:480:(ow-iw)/2:(oh-ih)/2:black");
  });

  it("spreads frames through the clip and never past its end", () => {
    const t = planFrames(12).times;
    expect(t).toEqual([1, 3, 5, 7, 9, 11]);
    expect(Math.max(...planFrames(0.5).times)).toBeLessThanOrEqual(0.4);
    expect(planFrames(0.1).times).toEqual([0]);
  });
});

describe("ffmpeg arguments", () => {
  it("seeks before -i (ranged reads, no full download) and writes one JPEG per frame", () => {
    const args = frameArgs(job.sourceUrl, 2.5, FRAME_BOX, "/tmp/f0.jpg");
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args).toEqual(expect.arrayContaining(["-ss", "2.500", "-i", job.sourceUrl, "-frames:v", "1", "-vf", FRAME_BOX, "-q:v", "4", "/tmp/f0.jpg"]));
    // No autorotate flag: ffmpeg applies a phone clip's rotation by itself, as on Modal.
    expect(args).not.toContain("-noautorotate");
  });

  it("tiles the frames, takes a 540 px thumbnail from the middle, and probes the link", () => {
    expect(tileArgs("/tmp/f%d.jpg", "tile=4x3", "/tmp/sheet.jpg")).toEqual(["-v", "error", "-y", "-i", "/tmp/f%d.jpg", "-vf", "tile=4x3", "-frames:v", "1", "-q:v", "4", "/tmp/sheet.jpg"]);
    const thumb = thumbArgs(job.sourceUrl, 31, "/tmp/thumb.jpg");
    expect(thumb).toEqual(expect.arrayContaining(["-ss", "15.500", "-vf", "scale=540:-2", "/tmp/thumb.jpg"]));
    expect(probeArgs(job.sourceUrl)).toEqual(expect.arrayContaining(["-show_format", "-show_streams", job.sourceUrl]));
  });

  it("reads the length from ffprobe's JSON", () => {
    expect(durationOf({ format: { duration: "12.345" } })).toBe(12.345);
    expect(durationOf({ format: {} })).toBe(0);
    expect(durationOf(null)).toBe(0);
  });
});

describe("the job contract (app.py _valid_frames_job)", () => {
  it("keeps exactly the six fields", () => {
    expect(validFramesJob({ ...job, extra: "x" })).toEqual(job);
  });
  it("refuses a missing or empty field, an over-long one, a non-https link, or a non-object", () => {
    expect(validFramesJob({ ...job, assetId: "" })).toBeNull();
    expect(validFramesJob({ ...job, jobId: undefined })).toBeNull();
    expect(validFramesJob({ ...job, jobId: 5 })).toBeNull();
    expect(validFramesJob({ ...job, sourceUrl: `https://x/${"a".repeat(8200)}` })).toBeNull();
    for (const k of ["sourceUrl", "sheetUrl", "thumbUrl", "callbackUrl"]) expect(validFramesJob({ ...job, [k]: "http://insecure.test/x" })).toBeNull();
    expect(validFramesJob([job])).toBeNull();
    expect(validFramesJob("job")).toBeNull();
    expect(validFramesJob(null)).toBeNull();
  });
});

describe("secrets", () => {
  it("accepts only the exact bearer header", async () => {
    expect(await bearerMatches("Bearer s3cret", "s3cret")).toBe(true);
    expect(await bearerMatches("Bearer s3cre", "s3cret")).toBe(false);
    expect(await bearerMatches("bearer s3cret", "s3cret")).toBe(false);
    expect(await bearerMatches(null, "s3cret")).toBe(false);
    expect(await bearerMatches("Bearer ", "")).toBe(false);
  });

  it("signs the callback exactly as the app verifies it", async () => {
    const body = callbackBody(job, { ok: true, durationSec: 12.5 });
    const signature = await signBody("shared-secret", body);
    expect(signature).toBe(signWorkerBody("shared-secret", body));
    expect(isValidWorkerSignature("shared-secret", body, signature)).toBe(true);
    expect(isValidWorkerSignature("other-secret", body, signature)).toBe(false);
  });

  it("sends app.py's callback body: ok with the length, or the failure", () => {
    expect(JSON.parse(callbackBody(job, { ok: true, durationSec: 8 }))).toEqual({ jobId: job.jobId, assetId: job.assetId, ok: true, durationSec: 8 });
    expect(JSON.parse(callbackBody(job, { ok: false, error: "The clip has no length." }))).toEqual({ jobId: job.jobId, assetId: job.assetId, ok: false, error: "The clip has no length." });
    expect(JSON.parse(callbackBody(job, { ok: false }))).toMatchObject({ ok: false, error: "Taking frames failed." });
  });

  it("appends the displayed size after the existing keys, only when both are whole positive numbers", () => {
    const body = callbackBody(job, { ok: true, durationSec: 7, width: 1080, height: 1920 });
    expect(body).toBe(JSON.stringify({ jobId: job.jobId, assetId: job.assetId, ok: true, durationSec: 7, width: 1080, height: 1920 }));
    expect(JSON.parse(callbackBody(job, { ok: true, durationSec: 7, width: 1080 }))).not.toHaveProperty("width");
    expect(JSON.parse(callbackBody(job, { ok: true, width: 0, height: 1920 }))).not.toHaveProperty("height");
    expect(JSON.parse(callbackBody(job, { ok: true, width: 10.5, height: 20 }))).not.toHaveProperty("width");
    expect(JSON.parse(callbackBody(job, { ok: false, error: "x", width: 1080, height: 1920 }))).not.toHaveProperty("width");
  });

  it("signs a body that carries the size over its exact bytes", async () => {
    const body = callbackBody(job, { ok: true, durationSec: 7, width: 1080, height: 1920 });
    expect(isValidWorkerSignature("shared-secret", body, await signBody("shared-secret", body))).toBe(true);
  });

  it("never lets a link into a message", () => {
    expect(safeMessage(`${job.sourceUrl}: Server returned 403 Forbidden`)).toBe("[link]: Server returned 403 Forbidden");
    expect(safeMessage("x".repeat(300))).toHaveLength(200);
  });
});

describe("runners and retries", () => {
  it("sends a job to the same runner every time, spread over the pool", () => {
    expect(runnerName(job.jobId, 4)).toBe(runnerName(job.jobId, 4));
    const names = new Set(Array.from({ length: 200 }, (_, i) => runnerName(`job-${i}`, 4)));
    expect(names).toEqual(new Set(["runner-0", "runner-1", "runner-2", "runner-3"]));
    expect(runnerName(job.jobId, 0)).toBe("runner-0");
  });
  it("reads the pool size and instance type vars, with safe defaults", () => {
    expect(poolSize("8")).toBe(8);
    expect(poolSize("0")).toBe(4);
    expect(poolSize(undefined)).toBe(4);
    expect(poolSize("99")).toBe(4);
    expect(instanceType("standard-3")).toBe("standard-3");
    expect(instanceType("huge")).toBe("standard-2");
    expect(instanceType(undefined)).toBe("standard-2");
  });
  it("backs off 2 s, 4 s, 8 s, up to 5 minutes", () => {
    expect([1, 2, 3].map(retryDelayMs)).toEqual([2000, 4000, 8000]);
    expect(retryDelayMs(20)).toBe(300_000);
  });
});

describe("displayed size (rotation applied), the same rule in the Worker and the app", () => {
  const video = (width: number, height: number, extra: Record<string, unknown> = {}) => ({ codec_type: "video", width, height, ...extra });
  const cases: Array<[string, unknown, { width: number; height: number } | null]> = [
    ["no rotation", { streams: [video(1920, 1080)] }, { width: 1920, height: 1080 }],
    ["display matrix 90", { streams: [video(1920, 1080, { side_data_list: [{ side_data_type: "Display Matrix", rotation: 90 }] })] }, { width: 1080, height: 1920 }],
    ["display matrix -90 (an iPhone portrait clip)", { streams: [video(1920, 1080, { side_data_list: [{ rotation: -90 }] })] }, { width: 1080, height: 1920 }],
    ["display matrix 270", { streams: [video(1920, 1080, { side_data_list: [{ rotation: 270 }] })] }, { width: 1080, height: 1920 }],
    ["display matrix 180 keeps the size", { streams: [video(1920, 1080, { side_data_list: [{ rotation: 180 }] })] }, { width: 1920, height: 1080 }],
    ["display matrix -180 keeps the size", { streams: [video(1920, 1080, { side_data_list: [{ rotation: -180 }] })] }, { width: 1920, height: 1080 }],
    ["old rotate tag 90", { streams: [video(1280, 720, { tags: { rotate: "90" } })] }, { width: 720, height: 1280 }],
    ["old rotate tag 270", { streams: [video(1280, 720, { tags: { rotate: "270" } })] }, { width: 720, height: 1280 }],
    ["old rotate tag 0", { streams: [video(1280, 720, { tags: { rotate: "0" } })] }, { width: 1280, height: 720 }],
    ["side data wins over the tag", { streams: [video(1280, 720, { tags: { rotate: "90" }, side_data_list: [{ rotation: 0 }] })] }, { width: 1280, height: 720 }],
    ["skips an audio stream before the video", { streams: [{ codec_type: "audio" }, video(640, 480)] }, { width: 640, height: 480 }],
    ["no video stream", { streams: [{ codec_type: "audio" }] }, null],
    ["a stream with no size", { streams: [{ codec_type: "video" }] }, null],
    ["no streams at all", {}, null],
    ["not an object", null, null],
  ];
  for (const [name, probe, expected] of cases) {
    it(`${name}: ${JSON.stringify(expected)}`, () => {
      expect(displayedSizeOf(probe)).toEqual(expected);
      expect(appDisplayedSizeOf(probe)).toEqual(expected);
    });
  }
});
