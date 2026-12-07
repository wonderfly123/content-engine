/**
 * The shots of a builder render that uses the shot cache, and the grade jobs of its helpers (src/shot-cache.ts, README.md
 * "Shot cache"). A cached segment is the shot graded and clean: no opening text, no captions. A shot that shows text gets it
 * in a cheap second pass over that 1080p segment (plan.ts textPassArgs); one that shows none is used as it is. Every segment
 * read from the cache is checked (frame count and size) before it is used, and every segment written is checked before it
 * is uploaded, so a bad or partial file is never used or cached. Cache writes are best effort: a failed one only means the
 * next render grades that shot again. Errors that come back never include a link.
 */
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import type { GradeJob, RenderClip, RenderJob } from "../src/contract.ts";
import { burnFilters, HEIGHT, keepsOwnSound, shotArgs, shotFrames, shotSoundArgs, SHOT_CONCURRENCY, sourceInfoOf, textPassArgs, WIDTH, type SourceInfo, type TimelineShot } from "../src/plan.ts";
import { CACHE_POLL_MS, STEAL_AFTER_MS, type ShotCounts } from "../src/shot-cache.ts";
import type { ShotText } from "../src/text.ts";
import { JobError, mapLimit } from "./exec.ts";
import { check, fetchLut, ffmpeg, probeJson, putFile, stepMs, type Ctx } from "./shared.ts";

const pad = (i: number): string => String(i + 1).padStart(3, "0");
/** One cached segment's download. */
const FETCH_MS = 120_000;

// ---- the sources a job reads, each probed and each LUT fetched once, when first needed ---------------------------------

export interface Sources {
  /** The probe of clip i's original (checked: the shot starts before its end). */
  info(i: number): Promise<SourceInfo>;
  /** Clip i's LUT file in the scratch folder, if it has one. */
  lut(i: number): Promise<string | undefined>;
}

export function sourcesOf(ctx: Ctx, clips: readonly RenderClip[]): Sources {
  const probes = new Map<string, Promise<SourceInfo>>();
  const luts = new Map<string, Promise<string>>();
  return {
    async info(i) {
      const url = clips[i].url;
      if (!probes.has(url)) {
        const n = clips.findIndex((c) => c.url === url) + 1;
        probes.set(url, probeJson(ctx, url, `Clip ${n}`).then((p) => sourceInfoOf(p) ?? Promise.reject(new JobError(`Clip ${n} has no video.`))));
      }
      const info = await probes.get(url)!;
      if (info.duration > 0 && clips[i].in >= info.duration) throw new JobError(`Clip ${i + 1} starts after the end of its source.`);
      return info;
    },
    async lut(i) {
      const url = clips[i].lut?.url;
      if (!url) return undefined;
      if (!luts.has(url)) {
        const file = join(ctx.dir, `lut${luts.size + 1}.cube`);
        luts.set(url, fetchLut(ctx, url, file).then(() => file));
      }
      return luts.get(url)!;
    },
  };
}

// ---- one shot ------------------------------------------------------------------------------------------------------------

/**
 * Cuts clip i (shown to people as clip n) into `out` with shotArgs; from speed 30 a file that decodes nothing with keyframes
 * only is cut again frame by frame. Used for every shot, cached or not.
 */
export async function gradeShot(ctx: Ctx, s: { clip: RenderClip; n: number; info: SourceInfo; out: string; lutFile?: string; text?: ShotText; captions?: ShotText[] }): Promise<void> {
  const cut = (keyframesOnly?: boolean) =>
    ffmpeg(ctx, shotArgs({ clip: s.clip, info: s.info, out: s.out, keyframesOnly, lutFile: s.lutFile, text: s.text, captions: s.captions })).catch((e: unknown) => {
      if (e instanceof JobError && /failed:/.test(e.message)) throw new JobError(`Clip ${s.n} could not be cut. ${e.message}`);
      throw e;
    });
  await cut();
  // Some files decode nothing when only keyframes are read (a single keyframe, an open GOP): read every frame then.
  if (Math.floor(s.clip.speed) >= 30) {
    const got = await check(ctx, s.out).catch(() => null);
    if (!got || !(got.frames >= 1)) await cut(false);
  }
}

/** Whether `file` is a whole segment of this shot: exactly `frames` frames at 1080x1920. */
async function whole(ctx: Ctx, file: string, frames: number): Promise<boolean> {
  const got = await check(ctx, file).catch(() => null);
  return !!got && got.frames === frames && got.width === WIDTH && got.height === HEIGHT;
}

/** Clip i graded clean (no text) into `out`, checked; throws when it does not come out whole. */
async function gradeClean(ctx: Ctx, sources: Sources, clips: readonly RenderClip[], i: number, frames: number, out: string): Promise<void> {
  await gradeShot(ctx, { clip: clips[i], n: i + 1, info: await sources.info(i), out, lutFile: await sources.lut(i) });
  if (!(await whole(ctx, out, frames))) throw new JobError(`Clip ${i + 1} did not come out with ${frames} frames.`);
}

/** Downloads a cached segment to `file`; true only when it is there and whole (a bad one is removed). */
async function fetchCached(ctx: Ctx, url: string, file: string, frames: number): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(stepMs(ctx, FETCH_MS))]) });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      return false;
    }
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));
  } catch {
    if (ctx.signal.aborted) throw new JobError("The job was stopped.");
    await rm(file, { force: true });
    return false;
  }
  if (await whole(ctx, file, frames)) return true;
  await rm(file, { force: true });
  return false;
}

/** Whether a segment is in the cache (a one-byte ranged GET; a failure counts as missing). */
async function inCache(ctx: Ctx, url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { range: "bytes=0-0" }, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(stepMs(ctx, 10_000))]) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    if (ctx.signal.aborted) throw new JobError("The job was stopped.");
    return false;
  }
}

/** Writes a graded segment to the cache; a failure is logged (never a link) and otherwise ignored. */
async function writeCache(ctx: Ctx, url: string, file: string, i: number): Promise<void> {
  try {
    await putFile(ctx, url, file, "video/mp4");
  } catch (err) {
    if (ctx.signal.aborted) return;
    console.log(JSON.stringify({ shotCache: "not written", clip: i + 1, error: err instanceof JobError ? err.message : "error" }));
  }
}

// ---- a render's shots ---------------------------------------------------------------------------------------------------

export interface ShotWork {
  ctx: Ctx;
  job: RenderJob;
  shots: TimelineShot[];
  sources: Sources;
  /** The opening text and captions of shot i (as the first pass would burn them). */
  burnOf(i: number): { text?: ShotText; captions: ShotText[] };
  /** Filled in: the segment of every shot, and the shots' own sound. */
  segments: string[];
  sounds: Array<{ path: string; start: number; seconds: number }>;
}

/**
 * Every shot of a render that uses the cache. Cached segments are read first. Then each of SHOT_CONCURRENCY workers takes
 * a ready shot (text pass, own sound), else a missing shot of its own to grade (and write to the cache), else looks for a
 * helper's segment; a helper's shot still missing STEAL_AFTER_MS after the shots began is graded here (the last first, as
 * helpers go first to last). A clip without cache links is cut with its text in one pass, as in a render without the cache.
 */
export async function cachedShots(w: ShotWork): Promise<ShotCounts> {
  const { ctx, job, shots, sources } = w;
  const clips = job.clips;
  const counts: ShotCounts = { cached: 0, graded: 0 };
  const stealAt = Date.now() + STEAL_AFTER_MS;
  const clean = (i: number) => join(ctx.dir, `clean${pad(i)}.mp4`);
  const seg = (i: number) => join(ctx.dir, `seg${pad(i)}.mp4`);
  const writes: Array<Promise<void>> = [];

  const ready: number[] = [];
  const all = clips.map((_, i) => i);
  await mapLimit(all.filter((i) => clips[i].cache), 4, ctx.controller, async (i) => {
    if (await fetchCached(ctx, clips[i].cache!.get, clean(i), shots[i].frames)) ready.push(i);
  });
  counts.cached = ready.length;
  const missing = all.filter((i) => !ready.includes(i));
  const own = missing.filter((i) => !clips[i].cache?.helper);
  const waiting = new Set(missing.filter((i) => clips[i].cache?.helper));
  const looking = new Set<number>();
  /** Shots whose segment is already final (cut with their text in one pass). */
  const direct = new Set<number>();

  const grade = async (i: number) => {
    counts.graded++;
    const cache = clips[i].cache;
    if (!cache) {
      const burn = w.burnOf(i);
      await gradeShot(ctx, { clip: clips[i], n: i + 1, info: await sources.info(i), out: seg(i), lutFile: await sources.lut(i), text: burn.text, captions: burn.captions });
      direct.add(i);
      return;
    }
    await gradeClean(ctx, sources, clips, i, shots[i].frames, clean(i));
    writes.push(writeCache(ctx, cache.put, clean(i), i));
  };

  const finish = async (i: number) => {
    if (direct.has(i)) w.segments[i] = seg(i);
    else {
      const burn = w.burnOf(i);
      const filters = burnFilters(burn.text, burn.captions);
      if (filters) await ffmpeg(ctx, textPassArgs(clean(i), seg(i), shots[i].frames, filters));
      w.segments[i] = filters ? seg(i) : clean(i);
    }
    const clip = clips[i];
    if (clip.sound && keepsOwnSound(clip, await sources.info(i))) {
      const wav = join(ctx.dir, `snd${pad(i)}.wav`);
      await ffmpeg(ctx, shotSoundArgs(clip, shots[i].seconds, wav));
      w.sounds.push({ path: wav, start: shots[i].start, seconds: shots[i].seconds });
    }
  };

  /** One look for the helpers' segments: true when one arrived. */
  const look = async (): Promise<boolean> => {
    for (const i of [...waiting]) {
      // Another worker may have taken it (to look, or to grade) since the list was made.
      if (!waiting.has(i) || looking.has(i)) continue;
      looking.add(i);
      const got = await fetchCached(ctx, clips[i].cache!.get, clean(i), shots[i].frames).finally(() => looking.delete(i));
      if (got && waiting.delete(i)) {
        counts.cached++;
        ready.push(i);
        return true;
      }
    }
    return false;
  };

  const worker = async () => {
    while (!ctx.signal.aborted) {
      const r = ready.shift();
      if (r !== undefined) {
        await finish(r);
        continue;
      }
      const i = own.shift();
      if (i !== undefined) {
        await grade(i);
        await finish(i);
        continue;
      }
      if (waiting.size === 0) return;
      if (await look()) continue;
      const steal = [...waiting].filter((x) => !looking.has(x)).pop();
      if (steal !== undefined && Date.now() >= stealAt) {
        waiting.delete(steal);
        await grade(steal);
        await finish(steal);
        continue;
      }
      await sleep(CACHE_POLL_MS, undefined, { signal: ctx.signal }).catch(() => undefined);
    }
  };
  await mapLimit(Array.from({ length: SHOT_CONCURRENCY }, (_, k) => k), SHOT_CONCURRENCY, ctx.controller, worker);
  await Promise.all(writes);
  if (ctx.signal.aborted) throw new JobError("The job was stopped.");
  return counts;
}

// ---- a grade job ------------------------------------------------------------------------------------------------------

/**
 * A helper's grade job: each shot not yet in the cache is graded clean and written there. A shot that fails is counted and
 * left (its render grades it itself); only running out of time ends the job early.
 */
export async function gradeJob(job: GradeJob, ctx: Ctx): Promise<{ graded: number; cached: number; failed: number }> {
  const sources = sourcesOf(ctx, job.clips);
  const counts = { graded: 0, cached: 0, failed: 0 };
  await mapLimit(job.clips, SHOT_CONCURRENCY, ctx.controller, async (clip, i) => {
    if (await inCache(ctx, clip.cache!.get)) {
      counts.cached++;
      return;
    }
    const out = join(ctx.dir, `clean${pad(i)}.mp4`);
    try {
      await gradeClean(ctx, sources, job.clips, i, shotFrames(clip.dur, clip.speed), out);
      await putFile(ctx, clip.cache!.put, out, "video/mp4");
      counts.graded++;
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      counts.failed++;
      console.log(JSON.stringify({ jobId: job.jobId, clip: i + 1, error: err instanceof JobError ? err.message : "error" }));
    } finally {
      await rm(out, { force: true });
    }
  });
  return counts;
}
