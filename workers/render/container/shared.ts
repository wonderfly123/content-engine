/**
 * What every job in the container shares (container/jobs.ts, container/report.ts, container/transcribe.ts): the job's
 * context with its deadline, ffmpeg and ffprobe calls inside it, uploads of a result, and the download of a small file.
 * Errors that come back never include a link.
 */
import { readFile, stat, writeFile } from "node:fs/promises";
import { checkArgs, probeArgs } from "../src/plan.ts";
import { JobError, run } from "./exec.ts";

/** One ffmpeg call: a shot, the mix, the proxy. The job's own deadline cuts this short. */
export const STEP_TIMEOUT_MS = 20 * 60_000;
export const PROBE_TIMEOUT_MS = 60_000;
/** Buffered in memory for the PUT (R2 presigned uploads need a Content-Length). */
const MAX_OUTPUT_BYTES = 900 * 1024 * 1024;
const PUT_ATTEMPTS = 3;
/** A colour LUT (.cube) is text: a 65-point one is about 6 MB. */
const MAX_LUT_BYTES = 24 * 1024 * 1024;

export interface Ctx {
  dir: string;
  signal: AbortSignal;
  controller: AbortController;
  deadline: number;
}

export const stepMs = (ctx: Ctx, cap = STEP_TIMEOUT_MS): number => {
  const ms = Math.min(cap, ctx.deadline - Date.now());
  if (ms <= 0) throw new JobError("Rendering took too long.");
  return ms;
};

export const ffmpeg = (ctx: Ctx, args: string[]) => run("ffmpeg", args, { timeoutMs: stepMs(ctx), signal: ctx.signal });

export const ffprobe = (ctx: Ctx, args: string[]) => run("ffprobe", args, { timeoutMs: stepMs(ctx, PROBE_TIMEOUT_MS), signal: ctx.signal });

/** What a finished file holds: its length, picture size, frames (video packets counted) and bytes. */
export interface FileCheck {
  seconds: number;
  width: number;
  height: number;
  frames: number;
  sizeBytes: number;
}

export async function check(ctx: Ctx, file: string): Promise<FileCheck> {
  const out = JSON.parse((await ffprobe(ctx, checkArgs(file))).stdout) as {
    streams?: Array<{ width?: number; height?: number; nb_read_packets?: string }>;
    format?: { duration?: string };
  };
  const v = out.streams?.[0];
  return { seconds: Number(out.format?.duration), width: Number(v?.width), height: Number(v?.height), frames: Number(v?.nb_read_packets), sizeBytes: (await stat(file)).size };
}

export async function probeJson(ctx: Ctx, url: string, what: string): Promise<unknown> {
  try {
    return JSON.parse((await ffprobe(ctx, probeArgs(url))).stdout);
  } catch (err) {
    if (err instanceof JobError && /too long|stopped/.test(err.message)) throw err;
    throw new JobError(`${what} could not be read.`);
  }
}

export async function putFile(ctx: Ctx, url: string, path: string, contentType: string): Promise<void> {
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

/** A colour LUT downloaded to `path`; it must be a .cube with a 3D table. */
export async function fetchLut(ctx: Ctx, url: string, path: string): Promise<void> {
  let text: string;
  try {
    const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(stepMs(ctx, 60_000))]) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new JobError(`A colour LUT could not be downloaded (HTTP ${res.status}).`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_LUT_BYTES) throw new JobError("A colour LUT is too large.");
    text = new TextDecoder().decode(bytes);
  } catch (err) {
    if (err instanceof JobError) throw err;
    if (ctx.signal.aborted) throw new JobError("The job was stopped.");
    throw new JobError(`A colour LUT could not be downloaded (${(err as Error).name}).`);
  }
  if (!/^\s*LUT_3D_SIZE\s+\d+/m.test(text)) throw new JobError("A colour LUT is not a usable .cube file.");
  await writeFile(path, text);
}
