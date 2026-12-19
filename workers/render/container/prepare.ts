/**
 * The `prepare` job in the container: one picture downloaded from its link, checked to be a JPEG, PNG, HEIC/HEIF or
 * WebP by its first bytes, a HEIC decoded upright with heif-convert, then turned upright, scaled, cropped around the
 * focus (or kept whole) and written without metadata by ffmpeg (src/prepare.ts), checked for its size and PUT to its output link.
 * Errors that come back never include a link.
 */
import { open, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exifOrientation, heifConvertArgs, prepareArgs, preparedSizeOk, sniffImage, PREPARE_MAX_SOURCE_BYTES, type PrepareJob } from "../src/prepare.ts";
import { pictureCheckArgs } from "../src/pictures.ts";
import type { PicturesResult } from "../src/pictures.ts";
import { JobError, run } from "./exec.ts";
import { ffmpeg, ffprobe, putFile, stepMs, type Ctx } from "./shared.ts";

const HEAD_BYTES = 256 * 1024;

/** The source downloaded to `path`, refused when it is too big. */
async function download(ctx: Ctx, url: string, path: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(stepMs(ctx, 5 * 60_000))]) });
  } catch (err) {
    if (ctx.signal.aborted) throw new JobError("The job was stopped.");
    throw new JobError(`The picture could not be downloaded (${(err as Error).name}).`);
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new JobError(`The picture could not be downloaded (HTTP ${res.status}).`);
  }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > PREPARE_MAX_SOURCE_BYTES) {
    await res.body.cancel();
    throw new JobError("The picture is too large.");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > PREPARE_MAX_SOURCE_BYTES) throw new JobError("The picture is too large.");
    chunks.push(chunk);
  }
  if (total === 0) throw new JobError("The picture is empty.");
  await writeFile(path, Buffer.concat(chunks));
}

async function readHead(path: string): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await file.read(buf, 0, HEAD_BYTES, 0);
    return new Uint8Array(buf.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export async function prepare(job: PrepareJob, ctx: Ctx): Promise<Omit<PicturesResult, "computeSeconds">> {
  const source = join(ctx.dir, "source");
  await download(ctx, job.source.url, source);
  const head = await readHead(source);
  const type = sniffImage(head);
  if (!type) throw new JobError("The picture is not a JPEG, PNG, HEIC or WebP file.");
  let input = source;
  let orientation = 1;
  if (type === "heif") {
    input = join(ctx.dir, "upright.png");
    try {
      await run("heif-convert", heifConvertArgs(source, input), { timeoutMs: stepMs(ctx, 5 * 60_000), signal: ctx.signal });
    } catch (e) {
      if (e instanceof JobError && /failed:/.test(e.message)) throw new JobError("The HEIC picture could not be read.");
      throw e;
    }
  } else if (type === "jpeg") {
    orientation = exifOrientation(head);
  }
  const file = join(ctx.dir, "slide.jpg");
  try {
    await ffmpeg(ctx, prepareArgs(input, job, orientation, file));
  } catch (e) {
    if (e instanceof JobError && /failed:/.test(e.message)) throw new JobError(`The picture could not be read. ${e.message}`);
    throw e;
  }
  const probed = JSON.parse((await ffprobe(ctx, pictureCheckArgs(file))).stdout) as { streams?: Array<{ width?: number; height?: number }> };
  const width = Number(probed.streams?.[0]?.width);
  const height = Number(probed.streams?.[0]?.height);
  if (!preparedSizeOk(job, width, height)) throw new JobError(`The picture came out ${width}x${height} instead of ${job.whole ? "covering " : ""}${job.width}x${job.height}.`);
  await putFile(ctx, job.output.url, file, job.output.contentType);
  return { ok: true, pictures: [{ sizeBytes: (await stat(file)).size, width, height }] };
}
