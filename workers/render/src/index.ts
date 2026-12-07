/**
 * Render service on Cloudflare Containers (worker `nekter-render`): cuts an edited video from library clips with
 * ffmpeg, or makes a small web-playable proxy of one clip. See README.md for the full contract.
 *
 *   POST /  Authorization: Bearer <CF_RENDER_SECRET>   { kind: "render" | "proxy", jobId, ... }   (presigned https links)
 *   -> 202 { accepted: true, jobId }   401 { error }   400 { error: "<plain sentence>" }
 *
 * Accepting a job only stores it: the Worker hands it to one of RENDER_POOL_SIZE Durable Objects (RenderRunner), which
 * writes it to its own storage and sets an alarm, then answers. The alarm does the work, so a caller that goes away
 * loses nothing. A runner takes its jobs one at a time: it starts its container (container/server.ts), submits the
 * job, polls it every few seconds (a render can take 25 minutes, far longer than one request or alarm should wait),
 * then POSTs the result to callbackUrl, signed X-Nekter-Signature = hex HMAC-SHA256(raw body, CF_RENDER_SECRET), the
 * same scheme as the frames service. A callback is always sent: on success, on a bad clip, on timeout.
 *
 * Retries: a container that fails, restarts or cannot be reached is asked again (MAX_RUN_ATTEMPTS); a clip that cannot
 * be read is reported at once. A container that does not start within START_TIMEOUT_MS is stopped and tried again
 * after START_WAIT_MS, up to MAX_START_WAITS times, without using a run attempt. Every call to the container and every
 * body read has its own time limit, and one alarm step is cut off at STEP_LIMIT_MS, so an alarm cannot hang. A callback the app answers with 5xx, or that cannot be sent, is tried again with
 * backoff (MAX_CALLBACK_ATTEMPTS). A repeated jobId while the first is still stored is ignored, so it never starts a
 * second run. Alarms run at least once, so a runner restarted mid-job picks the job up again from storage.
 */
import { DurableObject } from "cloudflare:workers";
import { deliverCallback } from "./callback.ts";
import {
  bearerMatches, callbackBody, instanceType, JOB_TIMEOUT_MS, MAX_BODY_CHARS, MAX_CALLBACK_ATTEMPTS, MAX_RUN_ATTEMPTS, MAX_START_WAITS, poolSize, retryDelayMs, runnerName, safeMessage,
  START_TIMEOUT_MS, START_WAIT_MS, STEP_LIMIT_MS, validateJob, withTimeout,
  type Job, type JobResult,
} from "./contract.ts";

export interface Env {
  RENDER_RUNNER: DurableObjectNamespace<RenderRunner>;
  /** Worker secret: the bearer token callers send and the callback's signing key (the app's CF_RENDER_SECRET). */
  CF_RENDER_SECRET?: string;
  /** How many runners (and so containers at most) work at once. */
  RENDER_POOL_SIZE?: string;
  /** Container instance type for each runner. */
  RENDER_INSTANCE?: string;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return json(405, { error: "Use POST." });
    const secret = env.CF_RENDER_SECRET?.trim();
    if (!secret) return json(500, { error: "The render service has no secret set." });
    if (!(await bearerMatches(request.headers.get("authorization"), secret))) return json(401, { error: "Wrong or missing bearer token." });
    let raw: string;
    try {
      raw = await request.text();
    } catch {
      return json(400, { error: "The request body could not be read." });
    }
    if (raw.length > MAX_BODY_CHARS) return json(400, { error: "The job is too large." });
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json(400, { error: "The body must be JSON." });
    }
    const checked = validateJob(parsed);
    if (!checked.ok) return json(400, { error: checked.error });
    await env.RENDER_RUNNER.getByName(runnerName(checked.job.jobId, poolSize(env.RENDER_POOL_SIZE))).enqueue(checked.job);
    return json(202, { accepted: true, jobId: checked.job.jobId });
  },
} satisfies ExportedHandler<Env>;

// ---- the runner ------------------------------------------------------------------------------------------------

const PORT = 8080;
/** How long an idle container stays up after its last job, so a batch reuses a warm one. Also covers the gap between polls. */
const IDLE_MS = 90_000;
const READY_TRIES = 150;
const READY_WAIT_MS = 200;
/** One health check, its body included. */
const HEALTH_MS = 2_000;
/** Setting the idle timeout, and stopping a half-started container. */
const CONTAINER_CALL_MS = 10_000;
/** A request to the container with its body: a submit, and a poll. */
const SUBMIT_REQUEST_MS = 30_000;
const POLL_REQUEST_MS = 20_000;
const POLL_MS = 5_000;
/** Polls that fail in a row before the container counts as lost. */
const MAX_POLL_FAILS = 12;
/** Waits for a container that is busy with another job (only after a runner lost its state). */
const MAX_BUSY_WAITS = 180;
/** The container stops itself at JOB_TIMEOUT_MS; this is the grace before the runner gives up on it. */
const POLL_GRACE_MS = 90_000;

interface Entry {
  job: Job;
  /** "submit": hand it to the container; "poll": wait for it; "callback": tell the app. */
  stage: "submit" | "poll" | "callback";
  attempts: number;
  callbackAttempts: number;
  pollFails: number;
  busyWaits: number;
  /** Failed container starts so far (absent on entries stored before this field existed). They do not count as attempts. */
  startWaits?: number;
  /** Not before this time (ms); a retry waits. */
  notBefore: number;
  /** When the container accepted the job (ms). */
  startedAt?: number;
  result?: JobResult;
}

/** A failure of the container itself (not of the clip): worth asking again. */
class ContainerError extends Error {}
/** The container did not come up in time: waited out separately, without using a run attempt. */
class ContainerStartError extends ContainerError {
  constructor() {
    super("The render container did not start.");
  }
}
class StepLimitError extends Error {}

export class RenderRunner extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    // A runner restarted while its container runs: set the idle timeout again (it is not kept across restarts).
    if (container?.running) void ctx.blockConcurrencyWhile(() => this.setIdle(container));
  }

  /** Stores the job (once per job id while it is stored) and makes sure the alarm will run. */
  async enqueue(job: Job): Promise<void> {
    const idKey = `id:${job.jobId}`;
    if (await this.ctx.storage.get(idKey)) return;
    const key = `job:${String(Date.now()).padStart(15, "0")}:${job.jobId}`;
    const entry: Entry = { job, stage: "submit", attempts: 0, callbackAttempts: 0, pollFails: 0, busyWaits: 0, startWaits: 0, notBefore: 0 };
    await this.ctx.storage.put({ [key]: entry, [idKey]: key });
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  /** One step of the job that is due and first in line; then the alarm is set for whatever is left. Never throws. */
  async alarm(): Promise<void> {
    try {
      const due = await this.nextDue();
      if (due) {
        try {
          await withTimeout(this.step(due.key, due.entry), STEP_LIMIT_MS, () => new StepLimitError("A render runner step ran past its time limit."));
        } catch (err) {
          if (err instanceof StepLimitError) await this.deferAfterLimit(due.key);
          throw err;
        }
      }
    } catch (err) {
      console.error(`render runner step failed: ${safeMessage(String((err as Error)?.message ?? err))}`);
    } finally {
      await this.scheduleNext();
    }
  }

  /** After a step was cut off: the stored job keeps what the step saved before its awaits; it only waits a poll interval before the next look. */
  private async deferAfterLimit(key: string): Promise<void> {
    try {
      const entry = await this.ctx.storage.get<Entry>(key);
      if (!entry) return;
      entry.notBefore = Math.max(entry.notBefore, Date.now() + POLL_MS);
      await this.save(key, entry);
    } catch {
      // the next alarm looks again
    }
  }

  private async pending(): Promise<Map<string, Entry>> {
    return this.ctx.storage.list<Entry>({ prefix: "job:", limit: 500 });
  }

  /** Callbacks first (cheap), then the job the container is working on, then the next job to submit once the container is free. */
  private async nextDue(): Promise<{ key: string; entry: Entry } | null> {
    const now = Date.now();
    const all = [...(await this.pending())].map(([key, entry]) => ({ key, entry }));
    const due = all.filter((x) => x.entry.notBefore <= now);
    const running = all.some((x) => x.entry.stage === "poll");
    return due.find((x) => x.entry.stage === "callback") ?? due.find((x) => x.entry.stage === "poll") ?? (running ? undefined : due.find((x) => x.entry.stage === "submit")) ?? null;
  }

  private async scheduleNext(): Promise<void> {
    const all = [...(await this.pending()).values()];
    if (all.length === 0) return;
    const running = all.some((e) => e.stage === "poll");
    // While a job runs, queued submits wait for it: their own notBefore does not matter yet.
    const at = Math.min(...all.filter((e) => !(running && e.stage === "submit")).map((e) => e.notBefore), Infinity);
    if (at !== Infinity) await this.ctx.storage.setAlarm(Math.max(Date.now(), at));
  }

  private async finish(key: string, entry: Entry): Promise<void> {
    await this.ctx.storage.delete([key, `id:${entry.job.jobId}`]);
  }

  private async save(key: string, entry: Entry): Promise<void> {
    await this.ctx.storage.put(key, entry);
  }

  /** Moves the job to its callback with `result`. */
  private async conclude(key: string, entry: Entry, result: JobResult): Promise<void> {
    entry.result = result;
    entry.stage = "callback";
    entry.notBefore = 0;
    await this.save(key, entry);
    const r = result.ok ? { ok: true, seconds: result.seconds, sizeBytes: result.sizeBytes, computeSeconds: result.computeSeconds } : { ok: false, error: result.error };
    console.log(JSON.stringify({ jobId: entry.job.jobId, kind: entry.job.kind, attempts: entry.attempts, ...r }));
  }

  /** The job was lost or the container failed: ask again, or give up with `message` once the tries are used. */
  private async retryOrFail(key: string, entry: Entry, message: string): Promise<void> {
    if (entry.attempts < MAX_RUN_ATTEMPTS) {
      entry.stage = "submit";
      entry.pollFails = 0;
      entry.notBefore = Date.now() + retryDelayMs(entry.attempts);
      await this.save(key, entry);
      return;
    }
    await this.conclude(key, entry, { ok: false, error: message });
  }

  private async step(key: string, entry: Entry): Promise<void> {
    if (entry.stage === "submit") return this.submit(key, entry);
    if (entry.stage === "poll") return this.poll(key, entry);
    // Counted before the delivery, like a run attempt, so a step that is cut off still uses up a try.
    entry.callbackAttempts++;
    await this.save(key, entry);
    const delivered = await this.callback(entry);
    if (delivered || entry.callbackAttempts >= MAX_CALLBACK_ATTEMPTS) {
      if (!delivered) console.error(`callback for job ${entry.job.jobId} given up after ${entry.callbackAttempts} tries`);
      await this.finish(key, entry);
      return;
    }
    entry.notBefore = Date.now() + retryDelayMs(entry.callbackAttempts);
    await this.save(key, entry);
  }

  private async submit(key: string, entry: Entry): Promise<void> {
    // Counted before the work, so a runner that dies mid-job does not try forever.
    entry.attempts++;
    await this.save(key, entry);
    let status: number;
    try {
      status = await this.containerFetch("/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry.job) });
    } catch (err) {
      if (err instanceof ContainerStartError) return this.waitForStart(key, entry);
      return this.retryOrFail(key, entry, err instanceof ContainerError ? err.message : "The render service failed.");
    }
    if (status === 202) {
      entry.stage = "poll";
      entry.startedAt = Date.now();
      entry.pollFails = 0;
      entry.notBefore = Date.now() + POLL_MS;
      await this.save(key, entry);
    } else if (status === 409 && entry.busyWaits < MAX_BUSY_WAITS) {
      // The container still holds another job (this runner lost its record of it): wait, without using a try.
      entry.attempts--;
      entry.busyWaits++;
      entry.notBefore = Date.now() + 10_000;
      await this.save(key, entry);
    } else {
      await this.retryOrFail(key, entry, `The render container refused the job (HTTP ${status}).`);
    }
  }

  /** The container did not start: give the attempt back and try again in START_WAIT_MS, or conclude once the waits are used. */
  private async waitForStart(key: string, entry: Entry): Promise<void> {
    entry.attempts = Math.max(0, entry.attempts - 1);
    const waits = entry.startWaits ?? 0;
    if (waits >= MAX_START_WAITS) return this.conclude(key, entry, { ok: false, error: "The render service could not start. Try again in a few minutes." });
    entry.startWaits = waits + 1;
    entry.stage = "submit";
    entry.notBefore = Date.now() + START_WAIT_MS;
    await this.save(key, entry);
  }

  private async poll(key: string, entry: Entry): Promise<void> {
    if (Date.now() - (entry.startedAt ?? 0) > JOB_TIMEOUT_MS + POLL_GRACE_MS) return this.conclude(key, entry, { ok: false, error: "Rendering took too long." });
    // A container that is no longer running lost the job with it.
    if (!this.ctx.container?.running) return this.retryOrFail(key, entry, "The render service restarted while rendering.");
    let res: { status: number; body?: unknown } | undefined;
    try {
      res = await this.request(`/jobs/${entry.job.jobId}`, {}, POLL_REQUEST_MS, true);
    } catch {
      res = undefined;
    }
    if (res?.status === 200 && res.body && typeof res.body === "object") {
      const body = res.body as { state?: string; result?: JobResult };
      if (body.state === "done" && body.result) return this.conclude(key, entry, cleanResult(body.result));
      entry.pollFails = 0;
      entry.notBefore = Date.now() + POLL_MS;
      return this.save(key, entry);
    }
    // 404: the container never saw the job (it restarted). No answer for a minute: it is gone.
    if (res?.status === 404 || ++entry.pollFails >= MAX_POLL_FAILS) return this.retryOrFail(key, entry, "The render service restarted while rendering.");
    entry.notBefore = Date.now() + POLL_MS;
    await this.save(key, entry);
  }

  /** True when the app answered below 500 (a refusal is logged, not retried). */
  private async callback(entry: Entry): Promise<boolean> {
    const body = callbackBody(entry.job, entry.result ?? { ok: false, error: "Rendering failed." });
    return deliverCallback(entry.job.callbackUrl, this.env.CF_RENDER_SECRET?.trim() ?? "", body, (m) => console.error(m));
  }

  /** One request to the container with its time limit; the body is read (as JSON) or dropped inside the same limit. Throws on any failure. */
  private async request(path: string, init: RequestInit, ms: number, readJson: boolean): Promise<{ status: number; body?: unknown }> {
    const abort = new AbortController();
    const work = (async () => {
      const res = await this.ctx.container!.getTcpPort(PORT).fetch(`http://container${path}`, { ...init, signal: abort.signal });
      if (readJson && res.status === 200) return { status: res.status, body: (await res.json()) as unknown };
      await res.body?.cancel();
      return { status: res.status };
    })();
    try {
      return await withTimeout(work, ms, () => new Error("TimeoutError"));
    } finally {
      abort.abort();
    }
  }

  /** Status of one request to the container, with the container started first. */
  private async containerFetch(path: string, init: RequestInit): Promise<number> {
    this.starting ??= this.startContainer().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
    try {
      return (await this.request(path, init, SUBMIT_REQUEST_MS, false)).status;
    } catch (err) {
      throw new ContainerError(`The render container could not be reached (${(err as Error).name}).`);
    }
  }

  /** The idle timeout, bounded; a failure is logged and the container is used as it is. */
  private async setIdle(container: Container): Promise<void> {
    try {
      await withTimeout(container.setInactivityTimeout(IDLE_MS), CONTAINER_CALL_MS, () => new Error("TimeoutError"));
    } catch (err) {
      console.error(`render container idle timeout not set: ${(err as Error)?.name ?? "error"}`);
    }
  }

  /** Starts the container and waits for its health check, all within START_TIMEOUT_MS; a start that fails is stopped before the next try. */
  private async startContainer(): Promise<void> {
    const container = this.ctx.container;
    if (!container) throw new ContainerError("No container is configured for the render runner.");
    const cancelled = { value: false };
    try {
      await withTimeout(this.bringUp(container, cancelled), START_TIMEOUT_MS, () => new ContainerStartError());
    } catch (err) {
      cancelled.value = true;
      try {
        await withTimeout(container.destroy(), CONTAINER_CALL_MS, () => new Error("TimeoutError"));
      } catch {
        // already gone, or it does not answer: the next start tries again
      }
      throw err instanceof ContainerStartError ? err : new ContainerStartError();
    }
  }

  private async bringUp(container: Container, cancelled: { value: boolean }): Promise<void> {
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: instanceType(this.env.RENDER_INSTANCE),
        // ffmpeg reads the presigned sources and PUTs the result: it needs the Internet. It holds no secret.
        enableInternet: true,
      });
      this.ctx.waitUntil(container.monitor().catch((err: unknown) => console.error(`render container stopped: ${(err as Error)?.message ?? err}`)));
    }
    const port = container.getTcpPort(PORT);
    for (let i = 0; i < READY_TRIES && !cancelled.value; i++) {
      const abort = new AbortController();
      try {
        const check = (async () => {
          const res = await port.fetch("http://container/health", { signal: abort.signal });
          await res.body?.cancel();
          return res.ok;
        })();
        if (await withTimeout(check, HEALTH_MS, () => new Error("TimeoutError"))) {
          // Only now that it answers: the idle timeout is not allowed to hold up readiness.
          await this.setIdle(container);
          return;
        }
      } catch {
        // not listening yet
      } finally {
        abort.abort();
      }
      await scheduler.wait(READY_WAIT_MS);
    }
    throw new ContainerStartError();
  }
}

/** The container's result with only the known fields and a link-free message. */
function cleanResult(r: JobResult): JobResult {
  return r.ok
    ? {
        ok: true, seconds: Number(r.seconds), sizeBytes: Number(r.sizeBytes), width: Number(r.width), height: Number(r.height), computeSeconds: Number(r.computeSeconds),
        text: r.text === true, voice: r.voice === true, captions: r.captions === true,
        textSizePct: typeof r.textSizePct === "number" && Number.isFinite(r.textSizePct) ? r.textSizePct : null,
        textColor: typeof r.textColor === "string" && /^#[0-9A-F]{6}$/.test(r.textColor) ? r.textColor : null,
        textWidthPct: typeof r.textWidthPct === "number" && Number.isFinite(r.textWidthPct) ? r.textWidthPct : null,
        captionsWidthPct: typeof r.captionsWidthPct === "number" && Number.isFinite(r.captionsWidthPct) ? r.captionsWidthPct : null,
      }
    : { ok: false, error: safeMessage(String(r.error ?? "Rendering failed.")) || "Rendering failed." };
}
