/**
 * The shot cache and shot helpers of builder renders (README.md "Shot cache"), and the timings a render reports. Pure:
 * no Cloudflare or Node imports, so vitest runs it as is and the container runs it with Node's type stripping.
 *
 * A builder render may give each clip `cache: { get, put }`: presigned links of that shot as a clean graded segment (no
 * opening text, no captions) in the app's storage, keyed by everything that changes its pixels or frames
 * (lib/builder/shot-cache.ts). The container uses a segment that is there and writes one it grades; it never sees a
 * credential. A segment is written whole or not at all, so a partial cache is only a smaller one.
 *
 * Helpers: before a builder render is submitted, its runner (src/runner.ts) looks which shots are missing and, when there
 * are enough, sends `grade` jobs for some of them to other runners. Those shots carry `cache.helper: true`: the assembling
 * container grades its own share first, then waits for the helpers' segments, and grades any still missing after
 * STEAL_AFTER_MS itself. Nothing waits on a helper, so a helper that fails or starts late only costs time.
 */
import { isRecord, validUrl, type ValidateOptions } from "./links.ts";
import { shotFrames } from "./plan.ts";
import type { RenderClip, RenderJob } from "./contract.ts";

/**
 * Bumped whenever shotArgs' picture settings change (filters, encoder, size, frame rate) or the image's ffmpeg does. The app
 * keys its cache with the same number (lib/builder/shot-cache.ts SHOT_CACHE_VERSION; test/shot-cache.test.ts pins them
 * equal) and sends it as `cacheVersion`: a job with another number is rendered without the cache.
 */
export const CACHE_VERSION = 1;

export interface ShotCache {
  /** Presigned GET of the clean segment (404 while it is not cached). */
  get: string;
  /** Presigned PUT of the same key. */
  put: string;
  /** Another container (a grade job) is grading this shot: wait for it before grading it here. */
  helper?: boolean;
}

/** A clip's `cache`, or the plain sentence. Absent or null is no cache. */
export function validCache(v: unknown, at: string, opts: ValidateOptions): { cache?: ShotCache } | { error: string } {
  if (v === undefined || v === null) return {};
  const get = isRecord(v) ? validUrl(v.get, opts) : null;
  const put = isRecord(v) ? validUrl(v.put, opts) : null;
  if (!isRecord(v) || !get || !put) return { error: `${at} needs "cache.get" and "cache.put" as https links, or "cache" null.` };
  if (v.helper !== undefined && typeof v.helper !== "boolean") return { error: `${at} needs "cache.helper" as true or false.` };
  return { cache: { get, put, ...(v.helper === true ? { helper: true } : {}) } };
}

export const validCacheVersion = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1_000_000;

/** Whether a render uses the cache: a builder job (owner), this worker's cache version, and at least one clip with links. */
export const usesCache = (job: Pick<RenderJob, "owner" | "cacheVersion" | "clips">): boolean =>
  !!job.owner && job.cacheVersion === CACHE_VERSION && job.clips.some((c) => !!c.cache);

// ---- helpers: grading missing shots on other runners -------------------------------------------------------------

/** Fewer missing shots than this are graded by the assembling container alone (a helper's start would cost more than it saves). */
export const MIN_HELPED_SHOTS = 4;
/** Shots one container grades at once (plan.ts SHOT_CONCURRENCY): each container gets about this many. */
export const SHOTS_PER_CONTAINER = 2;
/** A grade job its runner has not started this long after it was sent is dropped: its render has gone on without it. */
export const GRADE_STALE_MS = 3 * 60_000;
/** The assembling container waits this long, from the start of its shots, for the helpers' segments; then it grades what is still missing. */
export const STEAL_AFTER_MS = 30_000;
/** How often the assembling container looks for a helper's segment. */
export const CACHE_POLL_MS = 2_000;
/** Job ids of grade jobs are the render's id and "-g<n>": a render id longer than this gets no helpers (ids are at most 64). */
const MAX_PARENT_ID = 60;

/** What grading a shot costs, roughly: 4K frames decoded (keyframes only from speed 30) and frames encoded. */
const cost = (c: Pick<RenderClip, "dur" | "speed">): number => (Math.floor(c.speed) >= 30 ? shotFrames(c.dur, c.speed) : Math.max(c.dur * 30, shotFrames(c.dur, c.speed)));

export interface HelperPlan {
  /** Shots the assembling container grades itself. */
  own: number[];
  /** One list of shots per helper (none empty). */
  helpers: number[][];
}

/**
 * Splits the missing shots (clip indices) between the assembling container and up to `pool - 1` helpers, about
 * SHOTS_PER_CONTAINER each, longest first onto the least loaded (so the containers finish together). Fewer than
 * MIN_HELPED_SHOTS, or a pool of one, and the assembling container keeps them all.
 */
export function planHelpers(clips: ReadonlyArray<Pick<RenderClip, "dur" | "speed">>, missing: readonly number[], pool: number): HelperPlan {
  const count = missing.length < MIN_HELPED_SHOTS ? 0 : Math.min(Math.max(0, Math.floor(pool) - 1), Math.ceil(missing.length / SHOTS_PER_CONTAINER) - 1);
  if (count <= 0) return { own: [...missing].sort((a, b) => a - b), helpers: [] };
  const bins = Array.from({ length: count + 1 }, () => ({ load: 0, shots: [] as number[] }));
  const order = [...missing].sort((a, b) => cost(clips[b]) - cost(clips[a]) || a - b);
  for (const i of order) {
    const bin = bins.reduce((least, b) => (b.load < least.load ? b : least));
    bin.shots.push(i);
    bin.load += cost(clips[i]);
  }
  const sorted = bins.map((b) => b.shots.sort((x, y) => x - y));
  return { own: sorted[0], helpers: sorted.slice(1).filter((s) => s.length > 0) };
}

/** Whether a render may send helpers: it uses the cache and its id leaves room for the grade jobs' ids. */
export const mayHelp = (job: RenderJob): boolean => usesCache(job) && job.jobId.length <= MAX_PARENT_ID;

/** The runners the helpers go to: the ones after the render's own (`runner-<n>`), never the render's own. */
export function helperRunners(own: string, pool: number, count: number): string[] {
  const n = Math.max(1, Math.floor(pool));
  const at = Number(/^runner-(\d+)$/.exec(own)?.[1] ?? 0);
  return Array.from({ length: Math.min(count, n - 1) }, (_, h) => `runner-${(at + h + 1) % n}`);
}

/** The grade job of helper `h` (0-based): the render's clips at `shots`, same links, no text. */
export const gradeJob = (job: RenderJob, shots: readonly number[], h: number): GradeJob => ({
  kind: "grade", jobId: `${job.jobId}-g${h + 1}`, owner: job.owner ?? "", cacheVersion: job.cacheVersion ?? CACHE_VERSION,
  clips: shots.map((i) => ({ ...job.clips[i], sound: false })),
});

/** The render with the helpers' shots marked, so its container waits for them before grading them itself. */
export function markHelped(job: RenderJob, helped: readonly number[]): RenderJob {
  const set = new Set(helped);
  return { ...job, clips: job.clips.map((c, i) => (set.has(i) && c.cache ? { ...c, cache: { ...c.cache, helper: true } } : c)) };
}

// ---- timings --------------------------------------------------------------------------------------------------------

/** Seconds a render spent in each phase. */
export interface RenderPhases {
  /** The voice-over check, text files, probes, colour LUTs and the bed's probe: everything before the shots. */
  probe: number;
  /** Every shot: read from the cache or graded (a cached render probes the sources it needs here), the text pass, the shots' own sound. */
  shots: number;
  /** Joining the shots, the sound mix, the finished file and its checks. */
  assemble: number;
  /** The video upload, and the bed's encode and upload. */
  upload: number;
  /** The quality report and its sheets (0 without one). */
  report: number;
}

/** Where a render's shots came from: read from the cache, or graded in the assembling container; `helpers` grade jobs were sent. */
export interface ShotCounts {
  cached: number;
  graded: number;
  helpers?: number;
}

const secs = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : null);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** The phases with only known, finite fields; null when any is missing. */
export function cleanPhases(v: unknown): RenderPhases | null {
  if (!isRecord(v)) return null;
  const p = { probe: secs(v.probe), shots: secs(v.shots), assemble: secs(v.assemble), upload: secs(v.upload), report: secs(v.report) };
  return Object.values(p).every((x) => x !== null) ? (p as RenderPhases) : null;
}

/** The shot counts with only known fields; null when malformed. */
export function cleanShotCounts(v: unknown): ShotCounts | null {
  if (!isRecord(v)) return null;
  const cached = count(v.cached);
  const graded = count(v.graded);
  if (cached === null || graded === null) return null;
  const helpers = count(v.helpers);
  return { cached, graded, ...(helpers !== null ? { helpers } : {}) };
}

// ---- grade jobs ------------------------------------------------------------------------------------------------

/** Builder renders only, sent by a runner to another (src/runner.ts): grade these shots into the shot cache, nothing else. */
export interface GradeJob {
  kind: "grade";
  jobId: string;
  owner: string;
  cacheVersion: number;
  /** Every clip has `cache`. */
  clips: RenderClip[];
  /** Never: a grade job's result is only stored. */
  callbackUrl?: undefined;
}

/** What a grade job ends with: shots graded and written to the cache, found there already, and failed (nothing else waits on them). */
export interface GradeResult {
  ok: true;
  graded: number;
  cached: number;
  failed: number;
  computeSeconds: number;
}

/** A grade job's clip limit: the same as a render's (MAX_CLIPS in src/contract.ts; test/shot-cache.test.ts pins them equal). */
export const MAX_GRADE_CLIPS = 200;

/** Checks a grade job's own fields; `clip` is the render's clip check (builder rules). Refused unless it has an owner, no callback and cache links on every clip. */
export function validGrade(raw: Record<string, unknown>, owner: string | undefined, callbackUrl: string | null | undefined, clip: (v: unknown, n: number) => { clip: RenderClip } | { error: string }): Omit<GradeJob, "jobId"> | { error: string } {
  if (!owner || callbackUrl) return { error: 'A "grade" job needs "owner" and no "callbackUrl".' };
  if (!validCacheVersion(raw.cacheVersion)) return { error: '"cacheVersion" must be a whole number from 1.' };
  if (!Array.isArray(raw.clips) || raw.clips.length < 1 || raw.clips.length > MAX_GRADE_CLIPS) return { error: `"clips" must hold 1 to ${MAX_GRADE_CLIPS} clips.` };
  const clips: RenderClip[] = [];
  for (let i = 0; i < raw.clips.length; i++) {
    const c = clip(raw.clips[i], i + 1);
    if ("error" in c) return c;
    if (!c.clip.cache) return { error: `Clip ${i + 1} needs "cache".` };
    clips.push(c.clip);
  }
  return { kind: "grade", owner, cacheVersion: raw.cacheVersion, clips };
}
