/**
 * Time limits, retries and the runner pool, shared by the Worker (src/index.ts) and the container. Pure: no Cloudflare or
 * Node imports. Re-exported by src/contract.ts, so callers import them from there.
 */

// ---- time limits and retries ---------------------------------------------------------------------------------

/** One whole job, from the container's first byte read to the last byte written: 25 minutes. */
export const JOB_TIMEOUT_MS = 25 * 60_000;
/** Times a job is submitted when the container itself fails or loses it (not when a clip is bad). */
export const MAX_RUN_ATTEMPTS = 2;
/** The whole start of a container (start, idle timeout, health check) must finish within 150 s, or the start counts as failed. */
export const START_TIMEOUT_MS = 150_000;
/** Failed starts a job rides out before giving up; they do not use up MAX_RUN_ATTEMPTS (a slow image rollout can take 15 to 20 minutes). */
export const MAX_START_WAITS = 6;
/** Wait between two start tries: 6 waits of 30 s plus 7 tries of at most 150 s stay inside the app's 30-minute render timeout. */
export const START_WAIT_MS = 30_000;
/** One alarm step may not run longer than this (a little above its own 3-minute budget); the runner logs it and moves on. */
export const STEP_LIMIT_MS = 200_000;
/** Times the callback is tried while the app answers 5xx or cannot be reached. */
export const MAX_CALLBACK_ATTEMPTS = 6;

/** Rejects with `onTimeout()` when `work` has not settled after `ms`. The timer is cleared either way, and a late result or rejection of `work` is ignored. */
export function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Wait before try number `attempt + 1`: 2 s, 4 s, 8 s ... capped at 5 minutes. */
export const retryDelayMs = (attempt: number): number => Math.min(5 * 60_000, 2000 * 2 ** Math.max(0, attempt - 1));

/** Which of the `size` runners takes a job: a stable hash of the job id, so a resent job lands on the same runner. */
export function runnerName(jobId: string, size: number): string {
  const n = Math.max(1, Math.floor(size) || 1);
  let h = 2166136261;
  for (let i = 0; i < jobId.length; i++) h = Math.imul(h ^ jobId.charCodeAt(i), 16777619) >>> 0;
  return `runner-${h % n}`;
}

/** The other runners a job could be on under any pool size from 1 to 32, each once, smallest pool first. */
export function formerRunners(jobId: string, home: string): string[] {
  const names = new Set<string>();
  for (let size = 1; size <= 32; size++) names.add(runnerName(jobId, size));
  names.delete(home);
  return [...names];
}

export const INSTANCE_TYPES = ["lite", "standard-1", "standard-2", "standard-3", "standard-4"] as const;
export type InstanceType = (typeof INSTANCE_TYPES)[number];

/** The instance type from the Worker's RENDER_INSTANCE var; anything unknown is standard-4 (4 vCPU, 12 GiB). */
export const instanceType = (value: string | undefined): InstanceType => (INSTANCE_TYPES as readonly string[]).includes(value?.trim() ?? "") ? (value!.trim() as InstanceType) : "standard-4";

/** The pool size from the Worker's RENDER_POOL_SIZE var: 1 to 32, default 2 (each runner is a 4 vCPU container). */
export const poolSize = (value: string | undefined): number => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 32 ? n : 2;
};
