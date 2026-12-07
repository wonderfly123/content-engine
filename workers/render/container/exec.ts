/** Runs ffmpeg and ffprobe for a job: a time limit per call, killed at once when the job is aborted. */
import { execFile } from "node:child_process";
import { safeMessage } from "../src/contract.ts";

/** A failure whose message is safe to send back (it never holds a link). */
export class JobError extends Error {}

export interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

export function run(cmd: string, args: string[], opts: RunOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: Math.max(1000, opts.timeoutMs), maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL", signal: opts.signal }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout, stderr: String(stderr ?? "") });
      if ((err as { name?: string }).name === "AbortError") return reject(new JobError("The job was stopped."));
      if ((err as { killed?: boolean }).killed) return reject(new JobError("Rendering took too long."));
      const tail = String(stderr ?? "").trim().split("\n").pop() || "unknown error";
      reject(new JobError(`${cmd} failed: ${safeMessage(tail)}`));
    });
  });
}

/** Runs `fn` over `items`, at most `limit` at a time. The first failure stops the rest from starting and aborts what runs. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, controller: AbortController, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: unknown;
  const worker = async () => {
    while (!controller.signal.aborted) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        if (failure === undefined) failure = err;
        controller.abort();
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure !== undefined) throw failure;
  return results;
}
