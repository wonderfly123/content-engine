/** The shot cache of builder renders: the job fields, grade jobs, the helpers' plan, the text pass and the timings (src/shot-cache.ts). */
import { describe, expect, it } from "vitest";
import { callbackBody, MAX_CLIPS, validateJob, type GradeJob, type JobResult, type RenderJob } from "../src/contract.ts";
import { burnFilters, FPS, HEIGHT, shotArgs, textPassArgs, WIDTH, type SourceInfo } from "../src/plan.ts";
import { cleanResult } from "../src/result.ts";
import {
  CACHE_VERSION, cleanPhases, MAX_GRADE_CLIPS, cleanShotCounts, gradeJob, helperRunners, markHelped, mayHelp, MIN_HELPED_SHOTS, planHelpers, usesCache,
} from "../src/shot-cache.ts";
import { layoutText, type ShotText } from "../src/text.ts";
import { SHOT_CACHE_VERSION, SHOT_OUTPUT } from "@/lib/builder/shot-cache";

describe("the app keys its shot cache with this worker's settings", () => {
  it("has the same cache version and shot size (bump both together)", () => {
    expect(SHOT_CACHE_VERSION).toBe(CACHE_VERSION);
    expect(SHOT_OUTPUT).toEqual({ width: WIDTH, height: HEIGHT, fps: FPS });
  });
  it("lets a grade job hold as many clips as a render", () => {
    expect(MAX_GRADE_CLIPS).toBe(MAX_CLIPS);
  });
});

const link = (path: string) => `https://acct.r2.cloudflarestorage.com/b/${path}?X-Amz-Signature=abc`;
const cache = (n: number) => ({ get: link(`builder/w/b/shots/${n}.mp4`), put: link(`builder/w/b/shots/${n}.mp4`) });
const clip = (n: number, over: Record<string, unknown> = {}) => ({ url: link(`ws/library/${n}.mov`), in: 1, dur: 2, speed: 1, cropX: null, sound: false, cache: cache(n), ...over });
const render = (over: Record<string, unknown> = {}) => ({
  kind: "render", jobId: "11111111-1111-4111-8111-111111111111", owner: "brand1", cacheVersion: CACHE_VERSION,
  clips: [clip(1), clip(2)], audio: null, output: { url: link("out.mp4"), contentType: "video/mp4" }, ...over,
});
const error = (raw: unknown) => {
  const v = validateJob(raw);
  return v.ok ? null : v.error;
};
const job = (raw: unknown) => {
  const v = validateJob(raw);
  if (!v.ok) throw new Error(v.error);
  return v.job;
};

describe("validateJob: the shot cache", () => {
  it("keeps each clip's cache links and the job's cacheVersion on a builder job", () => {
    const j = job(render()) as RenderJob;
    expect(j.cacheVersion).toBe(CACHE_VERSION);
    expect(j.clips[0].cache).toEqual(cache(1));
    expect(usesCache(j)).toBe(true);
    expect(job(render({ clips: [clip(1, { cache: { ...cache(1), helper: true } })] })).kind).toBe("render");
  });

  it("refuses the cache on a job with a callback and no owner (the app's Accept renders never use it)", () => {
    const accept = render({ owner: undefined, cacheVersion: undefined, callbackUrl: "https://app.nekter.io/api/media/render" });
    expect(error(accept)).toBe('Clip 1: "cache" is only for builder jobs (with "owner").');
    expect(error({ ...accept, clips: [clip(1, { cache: undefined })], cacheVersion: 1 })).toBe('"cacheVersion" is only for builder jobs (with "owner").');
  });

  it("refuses links that are not https and a malformed version or helper flag", () => {
    expect(error(render({ clips: [clip(1, { cache: { get: "http://x.example.com/a", put: link("a") } })] }))).toMatch(/cache.get/);
    expect(error(render({ clips: [clip(1, { cache: { get: link("a") } })] }))).toMatch(/cache.put/);
    expect(error(render({ clips: [clip(1, { cache: { ...cache(1), helper: "yes" } })] }))).toMatch(/cache.helper/);
    for (const v of [0, 1.5, "1", -1]) expect(error(render({ cacheVersion: v }))).toMatch(/cacheVersion/);
  });

  it("does not use the cache when the app's version is not this worker's", () => {
    expect(usesCache(job(render({ cacheVersion: CACHE_VERSION + 1 })) as RenderJob)).toBe(false);
    expect(usesCache(job(render({ cacheVersion: undefined })) as RenderJob)).toBe(false);
    expect(usesCache(job(render({ clips: [clip(1, { cache: null })] })) as RenderJob)).toBe(false);
  });

  it("takes a grade job only with an owner, no callback, a version and cache links on every clip", () => {
    const grade = { kind: "grade", jobId: "11111111-1111-4111-8111-111111111111-g1", owner: "brand1", cacheVersion: 1, clips: [clip(1)] };
    expect(job(grade)).toEqual({ ...grade, clips: [{ ...clip(1) }] });
    expect(error({ ...grade, owner: undefined })).toMatch(/callbackUrl/);
    expect(error({ ...grade, callbackUrl: "https://app.nekter.io/cb" })).toMatch(/callbackUrl/);
    expect(error({ ...grade, cacheVersion: undefined })).toMatch(/cacheVersion/);
    expect(error({ ...grade, clips: [clip(1, { cache: undefined })] })).toBe('Clip 1 needs "cache".');
  });
});

describe("helpers", () => {
  const clips = (durs: number[]) => durs.map((dur) => ({ dur, speed: 1 }));

  it("keeps a few missing shots, or a pool of one, in the assembling container", () => {
    expect(planHelpers(clips([2, 2, 2]), [0, 1, 2], 6)).toEqual({ own: [0, 1, 2], helpers: [] });
    expect(planHelpers(clips([2, 2, 2, 2, 2]), [0, 1, 2, 3, 4], 1).helpers).toEqual([]);
    expect(MIN_HELPED_SHOTS).toBe(4);
  });

  it("gives every container about two shots, longest first onto the least loaded, each shot once", () => {
    const durs = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5];
    const plan = planHelpers(clips(durs), durs.map((_, i) => i), 6);
    expect(plan.helpers).toHaveLength(5);
    const all = [plan.own, ...plan.helpers].flat().sort((a, b) => a - b);
    expect(all).toEqual(durs.map((_, i) => i));
    const loads = [plan.own, ...plan.helpers].map((s) => s.reduce((sum, i) => sum + durs[i], 0));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(4);
  });

  it("uses fewer helpers than the pool when there are few shots", () => {
    expect(planHelpers(clips([2, 2, 2, 2]), [0, 1, 2, 3], 6).helpers).toHaveLength(1);
    expect(planHelpers(clips([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 3).helpers).toHaveLength(2);
  });

  it("sends helpers to the runners after the render's own, never to it", () => {
    expect(helperRunners("runner-4", 6, 3)).toEqual(["runner-5", "runner-0", "runner-1"]);
    expect(helperRunners("runner-0", 6, 9)).toEqual(["runner-1", "runner-2", "runner-3", "runner-4", "runner-5"]);
    expect(helperRunners("runner-0", 1, 2)).toEqual([]);
  });

  it("makes grade jobs that a runner accepts, and marks the render's helped shots", () => {
    const r = job(render({ clips: [clip(1, { sound: true, lut: { url: link("lut.cube") } }), clip(2), clip(3)] })) as RenderJob;
    const g = gradeJob(r, [0, 2], 0);
    expect(g.jobId).toBe(`${r.jobId}-g1`);
    expect(g.clips.map((c) => c.cache?.get)).toEqual([cache(1).get, cache(3).get]);
    expect(g.clips[0].lut).toEqual({ url: link("lut.cube") });
    expect(validateJob(g).ok).toBe(true);
    const marked = markHelped(r, [2]);
    expect(marked.clips.map((c) => c.cache?.helper === true)).toEqual([false, false, true]);
    expect(r.clips[2].cache?.helper).toBeUndefined();
    expect(mayHelp(r)).toBe(true);
    expect(mayHelp({ ...r, jobId: "x".repeat(61) })).toBe(false);
  });
});

describe("the text pass", () => {
  const info: SourceInfo = { width: 3840, height: 2160, duration: 20, fps: 30, hdr: true, hasAudio: false };
  const text: ShotText = { layout: layoutText({ value: "Hello there", seconds: 2, x: 50, y: 30 }, 10), files: ["/tmp/j/text-0.txt"], fontFile: "/f.otf", shotStart: 0 };

  it("draws the same filters the first pass would, on frames numbered from 0 at 30 fps, with the count kept", () => {
    const burn = burnFilters(text, []);
    expect(shotArgs({ clip: clip(1) as never, info, out: "/o.mp4", text }).join(" ")).toContain(burn);
    const args = textPassArgs("/clean.mp4", "/seg.mp4", 60, burn);
    expect(args.slice(args.indexOf("-vf"), args.indexOf("-vf") + 2)).toEqual(["-vf", `setpts=N/(30*TB),${burn}`]);
    expect(args.slice(args.indexOf("-frames:v"), args.indexOf("-frames:v") + 2)).toEqual(["-frames:v", "60"]);
    // The encoder settings are the shot's own, so the joined file stays one stream.
    const enc = (a: string[]) => a.slice(a.indexOf("-c:v"), a.indexOf("-map_metadata"));
    expect(enc(args)).toEqual(enc(shotArgs({ clip: clip(1) as never, info, out: "/o.mp4" })));
  });

  it("draws nothing for a shot the text does not reach", () => {
    expect(burnFilters({ ...text, shotStart: 5 }, [])).toBe("");
  });
});

describe("timings and counts in the result", () => {
  const ok: JobResult = { ok: true, seconds: 2, sizeBytes: 10, width: 1080, height: 1920, computeSeconds: 9.5 };
  const phases = { probe: 1.2, shots: 5.04, assemble: 1, upload: 0.5, report: 0 };

  it("keeps phases (to a tenth) and shot counts for builders", () => {
    const r = cleanResult({ ...ok, phases, shots: { cached: 3, graded: 8, helpers: 2 } });
    expect(r.ok && "phases" in r && r.phases).toEqual({ ...phases, shots: 5 });
    expect(r.ok && "shots" in r && r.shots).toEqual({ cached: 3, graded: 8, helpers: 2 });
    expect(cleanPhases({ ...phases, upload: -1 })).toBeNull();
    expect(cleanShotCounts({ cached: 1 })).toBeNull();
  });

  it("never puts them in a callback body, so an Accept render's callback is the one it always was", () => {
    const body = JSON.parse(callbackBody({ jobId: "j", kind: "render" }, { ...ok, phases, shots: { cached: 0, graded: 1 } }));
    expect(body.phases).toBeUndefined();
    expect(body.shots).toBeUndefined();
    expect(body).toEqual(JSON.parse(callbackBody({ jobId: "j", kind: "render" }, ok)));
  });

  it("keeps a grade job's counts", () => {
    const g = cleanResult({ ok: true, graded: 2, cached: 1, failed: 0, computeSeconds: 20 });
    expect(g).toEqual({ ok: true, graded: 2, cached: 1, failed: 0, computeSeconds: 20 });
    const grade: GradeJob = { kind: "grade", jobId: "j-g1", owner: "b", cacheVersion: 1, clips: [] };
    expect(JSON.parse(callbackBody(grade, { ok: true, graded: 2, cached: 1, failed: 0, computeSeconds: 20 })).graded).toBe(2);
  });
});
