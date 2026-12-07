/**
 * `kind: "transcribe"`, the container's half: the audio of a range as a small mono mp3 plus its volume. The words come
 * from Workers AI in the runner (src/index.ts), which gets the mp3 base64 in this result and never stores it.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { hasAudioStream } from "../src/plan.ts";
import { durationArgs, extractArgs, parseDuration, parseVolume, volumeArgs } from "../src/transcribe.ts";
import type { TranscribeJob, TranscribeResult } from "../src/contract.ts";
import { JobError } from "./exec.ts";
import { ffmpeg, ffprobe, probeJson, type Ctx } from "./shared.ts";

/** Under this many bytes an extraction holds no audio (a range past the end of the clip). */
const EMPTY_MP3_BYTES = 200;

/** Without computeSeconds (runJob adds it). */
export type Extracted = Omit<TranscribeResult, "computeSeconds">;

export async function extractAudio(job: TranscribeJob, ctx: Ctx): Promise<Extracted> {
  const none: Extracted = { ok: true, seconds: 0, hasAudio: false, meanDb: null, maxDb: null };
  if (!hasAudioStream(await probeJson(ctx, job.source.url, "The clip"))) return none;
  const mp3 = join(ctx.dir, "audio.mp3");
  await ffmpeg(ctx, extractArgs(job.source, mp3));
  const size = (await stat(mp3).catch(() => null))?.size ?? 0;
  if (size < EMPTY_MP3_BYTES) return none;
  // A range past the end can leave a file with no audio frames in it: ffprobe cannot read it, which is "no audio", not a failure.
  const seconds = await ffprobe(ctx, durationArgs(mp3)).then((r) => parseDuration(r.stdout), (e: unknown) => {
    if (e instanceof JobError && /failed:/.test(e.message)) return 0;
    throw e;
  });
  if (!(seconds > 0)) return none;
  const volume = parseVolume((await ffmpeg(ctx, volumeArgs(mp3))).stderr);
  return { ok: true, seconds, hasAudio: true, ...volume, audioBase64: (await readFile(mp3)).toString("base64") };
}
