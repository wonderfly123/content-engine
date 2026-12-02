/**
 * Retries one network step (an R2 upload or part): up to 3 attempts, exponential backoff with jitter, and only for
 * failures worth another try (HTTP 5xx, 429, 408, or no answer at all). Other 4xx answers fail at once. Re-putting
 * the same key is idempotent, so a retry is safe. Pure apart from the sleep, which is injectable.
 */

/** A failed HTTP step; `status` is null when no answer came back. Never carries a URL. */
export class StepError extends Error {
  constructor(
    public readonly step: string,
    public readonly status: number | null,
  ) {
    super(`${step} failed (${status === null ? "no answer" : `HTTP ${status}`}).`);
    this.name = "StepError";
  }
}

export const isTransient = (err: unknown): boolean => {
  if (err instanceof StepError) return err.status === null || err.status >= 500 || err.status === 429 || err.status === 408;
  // fetch() rejects with a TypeError ("fetch failed") when the connection drops; storage errors carry a status.
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number") return status >= 500 || status === 429 || status === 408;
  return err instanceof TypeError || (err as Error | null)?.name === "TimeoutError" || (err as Error | null)?.name === "AbortError";
};

export const backoffMs = (attempt: number, rand: () => number = Math.random): number => 500 * 2 ** (attempt - 1) + Math.floor(rand() * 400);

export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts || !isTransient(err)) throw err;
      await sleep(backoffMs(attempt));
    }
  }
}
