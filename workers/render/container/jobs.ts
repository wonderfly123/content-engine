/**
 * The two jobs, run inside the container (and by the local end-to-end check): `render` cuts an edited video from
 * library clips, `proxy` makes a small web-playable copy of one clip. Both read their sources straight from the
 * presigned links with ffmpeg, write to a scratch folder that is removed afterwards, and PUT one mp4 to the output link.
 * Errors that come back never include a link.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOB_TIMEOUT_MS, type Job, type JobResult, type ProxyJob, type RenderJob } from "../src/contract.ts";
import {
  checkArgs, concatArgs, concatLine, finalizeArgs, FONT_FILE, hasAudioStream, keepsOwnSound, mixArgs, probeArgs, proxyArgs, shotArgs, shotSoundArgs, SHOT_CONCURRENCY, sourceInfoOf, timeline, HEIGHT, WIDTH,
  type SourceInfo,
} from "../src/plan.ts";
import { layoutCaption, layoutText, type ShotText, type TextLayout } from "../src/text.ts";
import { JobError, mapLimit, run } from "./exec.ts";

/** One ffmpeg call: a shot, the mix, the proxy. The job's own deadline cuts this short. */
const STEP_TIMEOUT_MS = 20 * 60_000;
const PROBE_TIMEOUT_MS = 60_000;
/** Buffered in memory for the PUT (R2 presigned uploads need a Content-Length). */
const MAX_OUTPUT_BYTES = 900 * 1024 * 1024;
const PUT_ATTEMPTS = 3;

export interface RunOptions {
  /** Where scratch folders go (default: the OS temp folder). */
  tmpRoot?: string;
  /** Overall limit; default 25 minutes. */
  timeoutMs?: number;
  log?: (line: Record<string, unknown>) => void;
}

interface Ctx {
  dir: string;
  signal: AbortSignal;
  controller: AbortController;
  deadline: number;
}

const stepMs = (ctx: Ctx, cap = STEP_TIMEOUT_MS): number => {
  const ms = Math.min(cap, ctx.deadline - Date.now());
  if (ms <= 0) throw new JobError("Rendering took too long.");
  return ms;
};

const ffmpeg = (ctx: Ctx, args: string[]) => run("ffmpeg", args, { timeoutMs: stepMs(ctx), signal: ctx.signal });

async function probeJson(ctx: Ctx, url: string, what: string): Promise<unknown> {
  try {
    return JSON.parse((await run("ffprobe", probeArgs(url), { timeoutMs: stepMs(ctx, PROBE_TIMEOUT_MS), signal: ctx.signal })).stdout);
  } catch (err) {
    if (err instanceof JobError && /too long|stopped/.test(err.message)) throw err;
    throw new JobError(`${what} could not be read.`);
  }
}

async function probe(ctx: Ctx, url: string, what: string): Promise<SourceInfo> {
  const info = sourceInfoOf(await probeJson(ctx, url, what));
  if (!info) throw new JobError(`${what} has no video.`);
  return info;
}

async function putFile(ctx: Ctx, url: string, path: string, contentType: string): Promise<void> {
  const size = (await stat(path)).size;
  if (size > MAX_OUTPUT_BYTES) throw new JobError("The result is too large to upload.");
  let last = "Upload failed.";
  for (let attempt = 1; attempt <= PUT_ATTEMPTS; attempt++) {
    const body = await readFile(path);
    try {
      const res = await fetch(url, { method: "PUT", body, headers: { "content-type": contentType }, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(stepMs(ctx, 10 * 60_000))]) });
      await res.body?.cancel();
      if (res.status === 200 || res.status === 201 || res.status === 204) return;
      last = `Upload failed (HTTP ${res.status}).`;
      if (res.status < 500) break;
    } catch (err) {
      if (ctx.signal.aborted) throw new JobError("The job was stopped.");
      last = `Upload failed (${(err as Error).name}).`;
    }
    if (attempt < PUT_ATTEMPTS) await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
  throw new JobError(last);
}

interface Checked {
  seconds: number;
  width: number;
  height: number;
  frames: number;
  sizeBytes: number;
  /** Render jobs: the opening text, the voice-over and the captions were really applied. */
  text?: boolean;
  voice?: boolean;
  captions?: boolean;
}

async function check(ctx: Ctx, file: string): Promise<Checked> {
  const out = JSON.parse((await run("ffprobe", checkArgs(file), { timeoutMs: stepMs(ctx, PROBE_TIMEOUT_MS), signal: ctx.signal })).stdout) as {
    streams?: Array<{ width?: number; height?: number; nb_read_packets?: string }>;
    format?: { duration?: string };
  };
  const v = out.streams?.[0];
  return { seconds: Number(out.format?.duration), width: Number(v?.width), height: Number(v?.height), frames: Number(v?.nb_read_packets), sizeBytes: (await stat(file)).size };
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
  const { shots, total } = timeline(job.clips);
  // The voice-over is checked first: a recording that cannot be read should fail before any shot is cut.
  if (job.voice && !hasAudioStream(await probeJson(ctx, job.voice.url, "The voice-over recording"))) throw new JobError("The voice-over recording has no sound.");
  const textPlan = await prepareText(job, ctx, total / 30);
  const captionPlans = await prepareCaptions(job, ctx, total / 30);
  // Each distinct original is probed once, however many shots use it.
  const urls = [...new Set(job.clips.map((c) => c.url))];
  const probed = new Map<string, SourceInfo>();
  await mapLimit(urls, 4, ctx.controller, async (url) => {
    const n = job.clips.findIndex((c) => c.url === url) + 1;
    probed.set(url, await probe(ctx, url, `Clip ${n}`));
  });
  job.clips.forEach((c, i) => {
    const info = probed.get(c.url)!;
    if (info.duration > 0 && c.in >= info.duration) throw new JobError(`Clip ${i + 1} starts after the end of its source.`);
  });
  const bedHasAudio = job.audio ? hasAudioStream(await probeJson(ctx, job.audio.url, "The current video")) : false;

  const segments: string[] = new Array(job.clips.length);
  const sounds: Array<{ path: string; start: number; seconds: number }> = [];
  await mapLimit(job.clips, SHOT_CONCURRENCY, ctx.controller, async (clip, i) => {
    const info = probed.get(clip.url)!;
    const n = String(i + 1).padStart(3, "0");
    const seg = join(ctx.dir, `seg${n}.mp4`);
    const cut = (keyframesOnly?: boolean) =>
      ffmpeg(ctx, shotArgs({
        clip, info, out: seg, keyframesOnly,
        text: textPlan ? { ...textPlan, shotStart: shots[i].start } : undefined,
        captions: captionPlans.map((p) => ({ ...p, shotStart: shots[i].start, shotSeconds: shots[i].seconds })),
      })).catch((e: unknown) => {
        if (e instanceof JobError && /failed:/.test(e.message)) throw new JobError(`Clip ${i + 1} could not be cut. ${e.message}`);
        throw e;
      });
    await cut();
    // Some files decode nothing when only keyframes are read (a single keyframe, an open GOP): read every frame then.
    if (Math.floor(clip.speed) >= 30) {
      const got = await check(ctx, seg).catch(() => null);
      if (!got || !(got.frames >= 1)) await cut(false);
    }
    segments[i] = seg;
    if (keepsOwnSound(clip, info)) {
      const wav = join(ctx.dir, `snd${n}.wav`);
      await ffmpeg(ctx, shotSoundArgs(clip, shots[i].seconds, wav));
      sounds.push({ path: wav, start: shots[i].start, seconds: shots[i].seconds });
    }
  });
  sounds.sort((a, b) => a.start - b.start);

  const list = join(ctx.dir, "list.txt");
  await writeFile(list, segments.map((s) => concatLine(s)).join("\n") + "\n");
  const joined = join(ctx.dir, "joined.mp4");
  await ffmpeg(ctx, concatArgs(list, joined));
  const mixed = join(ctx.dir, "mixed.mp4");
  await ffmpeg(ctx, mixArgs({ bedUrl: bedHasAudio ? job.audio!.url : null, sounds, voiceUrl: job.voice?.url ?? null, total: total / 30, video: joined, out: mixed }));
  const out = join(ctx.dir, "out.mp4");
  await ffmpeg(ctx, finalizeArgs(mixed, true, out));

  const done = await check(ctx, out);
  if (done.frames !== total) throw new JobError(`The render came out with ${done.frames} frames instead of ${total}.`);
  if (done.width !== WIDTH || done.height !== HEIGHT) throw new JobError(`The render came out ${done.width}x${done.height} instead of ${WIDTH}x${HEIGHT}.`);
  await putFile(ctx, job.output.url, out, job.output.contentType);
  const textApplied = !!textPlan && shots.some((s) => s.start < textPlan.layout.until);
  return { ...done, text: textApplied, voice: !!job.voice, captions: captionPlans.length > 0 };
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
export async function runJob(job: Job, opts: RunOptions = {}): Promise<JobResult> {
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
          }
        : {}),
    };
    opts.log?.({ jobId: job.jobId, kind: job.kind, ok: true, seconds: result.seconds, sizeBytes: result.sizeBytes, computeSeconds: result.computeSeconds });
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
