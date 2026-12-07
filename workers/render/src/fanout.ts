/**
 * Helpers for a builder render (README.md "Shot cache"): before the render is submitted to its own container, its runner
 * looks which shots are missing from the cache (a one-byte ranged GET of each segment's presigned link) and sends grade jobs
 * for some of them to other runners (src/shot-cache.ts planHelpers). The render goes on at once either way: its container
 * waits for the helpers' segments and grades any that do not come. Never throws; a helper that cannot be sent is left out.
 */
import { runnerName, withTimeout, type RenderJob } from "./contract.ts";
import type { RenderRunner } from "./runner.ts";
import { gradeJob, helperRunners, markHelped, mayHelp, planHelpers } from "./shot-cache.ts";

/** One cache look-up. */
const CHECK_MS = 5_000;
/** Handing a grade job to another runner. */
const SEND_MS = 10_000;

/** Whether the segment is in the cache: any 2xx to a one-byte ranged GET. A failure counts as missing. */
async function cached(url: string): Promise<boolean> {
  const abort = new AbortController();
  try {
    const look = (async () => {
      const res = await fetch(url, { headers: { range: "bytes=0-0" }, signal: abort.signal });
      await res.body?.cancel();
      return res.ok;
    })();
    return await withTimeout(look, CHECK_MS, () => new Error("TimeoutError"));
  } catch {
    return false;
  } finally {
    abort.abort();
  }
}

/** The render with the helpers' shots marked, and how many grade jobs were sent. */
export async function sendHelpers(runners: DurableObjectNamespace<RenderRunner>, job: RenderJob, pool: number): Promise<{ job: RenderJob; helpers: number }> {
  if (!mayHelp(job) || pool < 2) return { job, helpers: 0 };
  const present = await Promise.all(job.clips.map((c) => (c.cache ? cached(c.cache.get) : Promise.resolve(true))));
  const plan = planHelpers(job.clips, present.flatMap((p, i) => (p ? [] : [i])), pool);
  if (plan.helpers.length === 0) return { job, helpers: 0 };
  const names = helperRunners(runnerName(job.jobId, pool), pool, plan.helpers.length);
  const sent = await Promise.all(
    plan.helpers.map(async (shots, h) => {
      try {
        await withTimeout(runners.getByName(names[h]).enqueue(gradeJob(job, shots, h)), SEND_MS, () => new Error("TimeoutError"));
        return shots;
      } catch (err) {
        console.error(`grade job ${h + 1} for ${job.jobId} not sent: ${(err as Error)?.name ?? "error"}`);
        return [];
      }
    }),
  );
  return { job: markHelped(job, sent.flat()), helpers: sent.filter((s) => s.length > 0).length };
}
