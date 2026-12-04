/**
 * The container's HTTP server (Node runs this file directly with its type stripping). Its Durable Object
 * (src/index.ts FramesRunner) sends one job at a time:
 *
 *   GET  /health  -> 200 once the server listens
 *   POST /frames  { sourceUrl, sheetUrl, thumbUrl } -> { ok, durationSec?, width?, height?, error? }
 *
 * The work is app.py `frames`: ffprobe the presigned link, one frame per slice letterboxed into the same box,
 * tiled into the contact sheet, a 540 px thumbnail from the middle, both PUT to their presigned links. The
 * container holds no secret and never calls the app: the Durable Object signs and sends the callback.
 * Errors sent back never include a link.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { displayedSizeOf, durationOf, frameArgs, JOB_TIMEOUT_MS, planFrames, probeArgs, safeMessage, STEP_TIMEOUT_MS, thumbArgs, tileArgs, type FramesResult } from "../src/plan.ts";

const PORT = Number(process.env.PORT) || 8080;
const MAX_REQUEST_CHARS = 64 * 1024;

/** A failure whose message is safe to send back. */
class JobError extends Error {}

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: Math.max(1000, timeoutMs), maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout });
      if ((err as { killed?: boolean }).killed) return reject(new JobError("Taking frames took too long."));
      const tail = String(stderr ?? "").trim().split("\n").pop() || "unknown error";
      reject(new JobError(`${cmd} failed: ${safeMessage(tail)}`));
    });
  });
}

async function putJpeg(url: string, path: string, deadline: number): Promise<void> {
  const body = await readFile(path);
  let res: Response;
  try {
    res = await fetch(url, { method: "PUT", body, headers: { "content-type": "image/jpeg" }, signal: AbortSignal.timeout(Math.min(STEP_TIMEOUT_MS, Math.max(1000, deadline - Date.now()))) });
  } catch (err) {
    throw new JobError(`Upload failed (${(err as Error).name}).`);
  }
  await res.body?.cancel();
  if (res.status !== 200 && res.status !== 201) throw new JobError(`Upload failed (HTTP ${res.status}).`);
}

export async function takeFrames(job: { sourceUrl: string; sheetUrl: string; thumbUrl: string }): Promise<FramesResult> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  const left = () => {
    const ms = Math.min(STEP_TIMEOUT_MS, deadline - Date.now());
    if (ms <= 0) throw new JobError("Taking frames took too long.");
    return ms;
  };
  const tmp = await mkdtemp(join(tmpdir(), "frames-"));
  try {
    let probe: unknown;
    try {
      probe = JSON.parse((await run("ffprobe", probeArgs(job.sourceUrl), left())).stdout);
    } catch (err) {
      if (err instanceof JobError && /too long/.test(err.message)) throw err;
      throw new JobError("The file could not be read as a video.");
    }
    const duration = durationOf(probe);
    if (duration <= 0) throw new JobError("The clip has no length.");
    const plan = planFrames(duration);
    for (let i = 0; i < plan.times.length; i++) await run("ffmpeg", frameArgs(job.sourceUrl, plan.times[i], plan.box, join(tmp, `f${i}.jpg`)), left());
    const sheet = join(tmp, "sheet.jpg");
    const thumb = join(tmp, "thumb.jpg");
    await run("ffmpeg", tileArgs(join(tmp, "f%d.jpg"), plan.tile, sheet), Math.min(60_000, left()));
    await run("ffmpeg", thumbArgs(job.sourceUrl, duration, thumb), left());
    await putJpeg(job.sheetUrl, sheet, deadline);
    await putJpeg(job.thumbUrl, thumb, deadline);
    // The displayed size (rotation applied), so the app can fill what the browser did not record.
    return { ok: true, durationSec: duration, ...displayedSizeOf(probe) };
  } catch (err) {
    // Never a raw message from anywhere else: it could hold a link.
    return { ok: false, error: err instanceof JobError ? err.message : `Unexpected error (${(err as Error)?.name ?? "Error"}).` };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > MAX_REQUEST_CHARS) {
        reject(new Error("too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(text));
    req.on("error", reject);
  });
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

let busy = false;

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
  if (req.method !== "POST" || req.url !== "/frames") return send(res, 404, { error: "not found" });
  // The Durable Object sends one job at a time; a second one at once means something is wrong upstream.
  if (busy) return send(res, 409, { error: "busy" });
  busy = true;
  try {
    const job = JSON.parse(await readBody(req)) as Record<string, unknown>;
    const urls = ["sourceUrl", "sheetUrl", "thumbUrl"].map((k) => job[k]);
    if (!urls.every((u) => typeof u === "string" && /^https?:\/\//.test(u))) return send(res, 400, { error: "invalid job" });
    const result = await takeFrames({ sourceUrl: urls[0] as string, sheetUrl: urls[1] as string, thumbUrl: urls[2] as string });
    console.log(JSON.stringify({ ok: result.ok, durationSec: result.durationSec, width: result.width, height: result.height, error: result.error }));
    send(res, 200, result);
  } catch {
    send(res, 400, { error: "invalid job" });
  } finally {
    busy = false;
  }
});

server.listen(PORT, () => console.log(`frames server listening on ${PORT}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
