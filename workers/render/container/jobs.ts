/**
 * The jobs, run inside the container (and by the local end-to-end check): `render` cuts an edited video from
 * library clips, `proxy` makes a small web-playable copy of one clip, `pictures` puts text on a carousel's slides
 * (container/pictures.ts), `prepare` makes a picture the reviewer added into a clean slide (container/prepare.ts),
 * `transcribe` takes the audio out for whisper (container/transcribe.ts) and `grade`, a builder render's helper, grades
 * shots into the cache (container/cached-shots.ts). Both read their sources straight from the
 * presigned links with ffmpeg, write to a scratch folder that is removed afterwards, and PUT one mp4 to the output link.
 * Errors that come back never include a link.
 */
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOB_TIMEOUT_MS, type AnyResult, type GradeResult, type Job, type JobResult, type ProxyJob, type RenderJob, type TranscribeResult } from "../src/contract.ts";
import {
  bedArgs, concatArgs, concatLine, finalizeArgs, FONT_FILE, hasAudioStream, keepsOwnSound, mixArgs, proxyArgs, shotSoundArgs, SHOT_CONCURRENCY, sourceInfoOf, timeline, HEIGHT, WIDTH,
  type SourceInfo,
} from "../src/plan.ts";
import { usesCache, type RenderPhases, type ShotCounts } from "../src/shot-cache.ts";
import type { ReportResult } from "../src/report.ts";
import { layoutCaption, layoutText, type ShotText, type TextLayout } from "../src/text.ts";
import { cachedShots, gradeJob, gradeShot, sourcesOf } from "./cached-shots.ts";
import { JobError, mapLimit } from "./exec.ts";
import { runReport } from "./report.ts";
import { check, fetchLut, ffmpeg, probeJson, putFile, type Ctx, type FileCheck } from "./shared.ts";
import { extractAudio } from "./transcribe.ts";
import { pictures } from "./pictures.ts";
import { prepare } from "./prepare.ts";

export interface RunOptions {
  /** Where scratch folders go (default: the OS temp folder). */
  tmpRoot?: string;
  /** Overall limit; default 25 minutes. */
  timeoutMs?: number;
  log?: (line: Record<string, unknown>) => void;
}

async function probe(ctx: Ctx, url: string, what: string): Promise<SourceInfo> {
  const info = sourceInfoOf(await probeJson(ctx, url, what));
  if (!info) throw new JobError(`${what} has no video.`);
  return info;
}

interface Checked extends FileCheck {
  /** Render jobs: the opening text, the voice-over and the captions were really applied. */
  text?: boolean;
  voice?: boolean;
  captions?: boolean;
  /** Render jobs: bytes of the uploaded sound bed, whether colour LUTs were applied, and the quality report. */
  bedSizeBytes?: number;
  luts?: boolean;
  report?: ReportResult;
  /** Render jobs: seconds per phase, and where the shots came from. */
  phases?: RenderPhases;
  shots?: ShotCounts;
}

/** Seconds since the last mark, per phase (a tenth of a second). */
function phaseClock() {
  const phases: RenderPhases = { probe: 0, shots: 0, assemble: 0, upload: 0, report: 0 };
  let last = Date.now();
  return {
    phases,
    mark(phase: keyof RenderPhases) {
      const now = Date.now();
      phases[phase] = Math.round((now - last) / 100) / 10;
      last = now;
    },
  };
}

type Prepared = Omit<ShotText, "shotStart" | "shotSeconds">;

/** Writes each drawn line of a block to its own file (so no user text ever enters a filter string); null when nothing is drawn. */
async function prepareBlock(layout: TextLayout, ctx: Ctx, name: string): Promise<Prepared | null> {
  if (layout.lines.length === 0 || !(layout.until > layout.from)) return null;
  const files = layout.lines.map((_, i) => join(ctx.dir, `${name}-${i}.txt`));
  await Promise.all(layout.lines.map((line, i) => writeFile(files[i], line.text)));
  return { layout, files, fontFile: process.env.RENDER_FONT_FILE || FONT_FILE };
}

/** The opening text, or null for none. */
const prepareText = (job: RenderJob, ctx: Ctx, cutSeconds: number): Promise<Prepared | null> =>
  job.text ? prepareBlock(layoutText(job.text, cutSeconds), ctx, "text") : Promise.resolve(null);

/** Every caption line that shows inside the cut. */
async function prepareCaptions(job: RenderJob, ctx: Ctx, cutSeconds: number): Promise<Prepared[]> {
  const captions = job.captions;
  if (!captions) return [];
  const blocks = await Promise.all(captions.lines.map((line, i) => prepareBlock(layoutCaption(line, captions, cutSeconds), ctx, `caption${i}`)));
  return blocks.filter((b): b is Prepared => b !== null);
}

async function render(job: RenderJob, ctx: Ctx): Promise<Checked> {
  const clock = phaseClock();
  const { shots, total } = timeline(job.clips);
  // The voice-over is checked first: a recording that cannot be read should fail before any shot is cut.
  if (job.voice && !hasAudioStream(await probeJson(ctx, job.voice.url, "The voice-over recording"))) throw new JobError("The voice-over recording has no sound.");
  const textPlan = await prepareText(job, ctx, total / 30);
  const captionPlans = await prepareCaptions(job, ctx, total / 30);
  const burnOf = (i: number) => ({
    text: textPlan ? { ...textPlan, shotStart: shots[i].start } : undefined,
    captions: captionPlans.map((p) => ({ ...p, shotStart: shots[i].start, shotSeconds: shots[i].seconds })),
  });
  // A builder render with the shot cache probes and fetches LUTs only for the shots it grades (container/cached-shots.ts).
  const cached = usesCache(job);
  // Each distinct original is probed once, however many shots use it.
  const urls = [...new Set(job.clips.map((c) => c.url))];
  const probed = new Map<string, SourceInfo>();
  if (!cached) {
    await mapLimit(urls, 4, ctx.controller, async (url) => {
      const n = job.clips.findIndex((c) => c.url === url) + 1;
      probed.set(url, await probe(ctx, url, `Clip ${n}`));
    });
    job.clips.forEach((c, i) => {
      const info = probed.get(c.url)!;
      if (info.duration > 0 && c.in >= info.duration) throw new JobError(`Clip ${i + 1} starts after the end of its source.`);
    });
  }
  const bedHasAudio = job.audio ? hasAudioStream(await probeJson(ctx, job.audio.url, "The current video")) : false;
  // Each distinct colour LUT is fetched once, whatever number of shots use it.
  const lutFiles = new Map<string, string>();
  const lutUrls = cached ? [] : [...new Set(job.clips.flatMap((c) => (c.lut ? [c.lut.url] : [])))];
  await mapLimit(lutUrls, 4, ctx.controller, async (url, i) => {
    const file = join(ctx.dir, `lut${i + 1}.cube`);
    await fetchLut(ctx, url, file);
    lutFiles.set(url, file);
  });
  clock.mark("probe");

  const segments: string[] = new Array(job.clips.length);
  const sounds: Array<{ path: string; start: number; seconds: number }> = [];
  let counts: ShotCounts = { cached: 0, graded: job.clips.length };
  if (cached) counts = await cachedShots({ ctx, job, shots, sources: sourcesOf(ctx, job.clips), burnOf, segments, sounds });
  else {
    await mapLimit(job.clips, SHOT_CONCURRENCY, ctx.controller, async (clip, i) => {
      const info = probed.get(clip.url)!;
      const n = String(i + 1).padStart(3, "0");
      const seg = join(ctx.dir, `seg${n}.mp4`);
      await gradeShot(ctx, { clip, n: i + 1, info, out: seg, lutFile: clip.lut ? lutFiles.get(clip.lut.url) : undefined, ...burnOf(i) });
      segments[i] = seg;
      if (keepsOwnSound(clip, info)) {
        const wav = join(ctx.dir, `snd${n}.wav`);
        await ffmpeg(ctx, shotSoundArgs(clip, shots[i].seconds, wav));
        sounds.push({ path: wav, start: shots[i].start, seconds: shots[i].seconds });
      }
    });
  }
  sounds.sort((a, b) => a.start - b.start);
  clock.mark("shots");

  const list = join(ctx.dir, "list.txt");
  await writeFile(list, segments.map((s) => concatLine(s)).join("\n") + "\n");
  const joined = join(ctx.dir, "joined.mp4");
  await ffmpeg(ctx, concatArgs(list, joined));
  const mixed = join(ctx.dir, "mixed.mp4");
  const bed = { bedUrl: bedHasAudio ? job.audio!.url : null, bedIn: job.audio?.in, bedGainDb: job.audio?.gainDb, bedFadeOut: job.audio?.fadeOut, voiceUrl: job.voice?.url ?? null, total: total / 30, video: joined };
  await ffmpeg(ctx, mixArgs({ ...bed, sounds, out: mixed }));
  const out = join(ctx.dir, "out.mp4");
  await ffmpeg(ctx, finalizeArgs(mixed, true, out));

  const done = await check(ctx, out);
  if (done.frames !== total) throw new JobError(`The render came out with ${done.frames} frames instead of ${total}.`);
  if (done.width !== WIDTH || done.height !== HEIGHT) throw new JobError(`The render came out ${done.width}x${done.height} instead of ${WIDTH}x${HEIGHT}.`);
  clock.mark("assemble");
  await putFile(ctx, job.output.url, out, job.output.contentType);
  let bedSizeBytes: number | undefined;
  if (job.bedOutput) {
    const m4a = join(ctx.dir, "bed.m4a");
    await ffmpeg(ctx, bedArgs({ ...bed, sounds: [], out: m4a }));
    await putFile(ctx, job.bedOutput.url, m4a, job.bedOutput.contentType);
    bedSizeBytes = (await stat(m4a)).size;
  }
  clock.mark("upload");
  const report = job.report ? await runReport(job.report, out, total / 30, ctx) : undefined;
  clock.mark("report");
  const textApplied = !!textPlan && shots.some((s) => s.start < textPlan.layout.until);
  return {
    ...done, text: textApplied, voice: !!job.voice, captions: captionPlans.length > 0,
    ...(bedSizeBytes !== undefined ? { bedSizeBytes } : {}), ...(lutFiles.size > 0 || (cached && job.clips.some((c) => c.lut)) ? { luts: true } : {}), ...(report ? { report } : {}),
    phases: clock.phases, shots: counts,
  };
}

async function proxy(job: ProxyJob, ctx: Ctx): Promise<Checked> {
  const info = await probe(ctx, job.source.url, "The clip");
  const encoded = join(ctx.dir, "encoded.mp4");
  await ffmpeg(ctx, proxyArgs(job.source.url, info, encoded));
  const out = join(ctx.dir, "proxy.mp4");
  await ffmpeg(ctx, finalizeArgs(encoded, info.hasAudio, out));
  const done = await check(ctx, out);
  if (!(done.frames > 0)) throw new JobError("The clip has no picture to make a proxy from.");
  await putFile(ctx, job.output.url, out, job.output.contentType);
  return done;
}

/** Runs one job to its result. Never throws; the scratch folder is gone when it returns. */
export async function runJob(job: Job, opts: RunOptions = {}): Promise<AnyResult> {
  const started = Date.now();
  const limit = opts.timeoutMs ?? JOB_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, limit);
  const dir = await mkdtemp(join(opts.tmpRoot ?? tmpdir(), "render-"));
  const ctx: Ctx = { dir, signal: controller.signal, controller, deadline: started + limit };
  try {
    const seconds = () => Math.round(((Date.now() - started) / 1000) * 10) / 10;
    if (job.kind === "grade") {
      const graded: GradeResult = { ok: true, ...(await gradeJob(job, ctx)), computeSeconds: seconds() };
      opts.log?.({ jobId: job.jobId, kind: job.kind, ...graded });
      return graded;
    }
    if (job.kind === "transcribe") {
      const extracted: TranscribeResult = { ...(await extractAudio(job, ctx)), computeSeconds: seconds() };
      opts.log?.({ jobId: job.jobId, kind: job.kind, ok: true, seconds: extracted.seconds, computeSeconds: extracted.computeSeconds });
      return extracted;
    }
    if (job.kind === "pictures") {
      const drawn = { ...(await pictures(job, ctx)), computeSeconds: seconds() };
      opts.log?.({ jobId: job.jobId, kind: job.kind, ok: true, pictures: drawn.pictures.length, computeSeconds: drawn.computeSeconds });
      return drawn;
    }
    if (job.kind === "prepare") {
      const made = { ...(await prepare(job, ctx)), computeSeconds: seconds() };
      opts.log?.({ jobId: job.jobId, kind: job.kind, ok: true, pictures: 1, computeSeconds: made.computeSeconds });
      return made;
    }
    const done = job.kind === "render" ? await render(job, ctx) : await proxy(job, ctx);
    const result: JobResult = {
      ok: true,
      seconds: Math.round(done.seconds * 1000) / 1000,
      sizeBytes: done.sizeBytes,
      width: done.width,
      height: done.height,
      computeSeconds: Math.round(((Date.now() - started) / 1000) * 10) / 10,
      ...(job.kind === "render"
        ? {
            text: done.text === true, voice: done.voice === true, captions: done.captions === true,
            // What the opening text was burned with, so the app can tell this worker from one that ignores size and colour.
            textSizePct: done.text === true && job.text ? job.text.sizePct : null, textColor: done.text === true && job.text ? job.text.color : null,
            // And the line widths, so the app can tell it from one that wraps everything at 88%.
            textWidthPct: done.text === true && job.text ? job.text.widthPct : null, captionsWidthPct: done.captions === true && job.captions ? job.captions.widthPct : null,
            ...(done.bedSizeBytes !== undefined ? { bedSizeBytes: done.bedSizeBytes } : {}), ...(done.luts === true ? { luts: true } : {}), ...(done.report ? { report: done.report } : {}),
            ...(done.phases ? { phases: done.phases } : {}), ...(done.shots ? { shots: done.shots } : {}),
          }
        : {}),
    };
    opts.log?.({ jobId: job.jobId, kind: job.kind, ok: true, seconds: result.seconds, sizeBytes: result.sizeBytes, computeSeconds: result.computeSeconds, ...(done.phases ? { phases: done.phases, shots: done.shots } : {}) });
    return result;
  } catch (err) {
    // Never a raw message from anywhere else: it could hold a link.
    const error = timedOut ? "Rendering took too long." : err instanceof JobError ? err.message : `Unexpected error (${(err as Error)?.name ?? "Error"}).`;
    opts.log?.({ jobId: job.jobId, kind: job.kind, ok: false, error, computeSeconds: Math.round(((Date.now() - started) / 1000) * 10) / 10 });
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
