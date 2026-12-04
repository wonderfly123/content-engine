/**
 * Nekter frames service on Cloudflare Containers: the same contract as the Modal frames endpoint
 * (workers/optimize/app.py `frames_submit` / `frames`), so the app can point at either.
 *
 *   POST /  Authorization: Bearer <FRAMES_SECRET>
 *     { jobId, assetId, sourceUrl, sheetUrl, thumbUrl, callbackUrl }   (presigned links, https only)
 *   -> 202 { accepted: true, jobId }   403 { error: "forbidden" }   400 { error: "invalid job" }
 *
 * Accepting a job only stores it: the Worker hands it to one of FRAMES_POOL_SIZE Durable Objects (FramesRunner),
 * which writes it to its own storage and sets an alarm, then answers. The alarm does the work, so a caller that
 * goes away loses nothing. A runner takes its jobs one at a time: it starts its container (ffmpeg, container/
 * server.ts), waits for it, sends it the job, then POSTs { jobId, assetId, ok, durationSec?, error?, width?, height? } to the
 * callback, signed X-Nekter-Signature = hex HMAC-SHA256(raw body, FRAMES_SECRET), the same as Modal.
 *
 * Retries: a container that fails or cannot be reached is asked again (MAX_FRAME_ATTEMPTS); a clip that cannot be
 * read is reported at once, as on Modal. A callback the app answers with 5xx, or that cannot be sent, is tried
 * again with backoff (MAX_CALLBACK_ATTEMPTS). Alarms run at least once, so a runner restarted mid-job (a deploy)
 * picks the job up again from storage.
 */
import { DurableObject } from "cloudflare:workers";
import {
  bearerMatches, callbackBody, instanceType, MAX_BODY_CHARS, MAX_CALLBACK_ATTEMPTS, MAX_FRAME_ATTEMPTS, JOB_TIMEOUT_MS, poolSize, retryDelayMs, runnerName, safeMessage, signBody, SIGNATURE_HEADER, validFramesJob, validPixels,
  type FramesJob, type FramesResult,
} from "./plan";

export interface Env {
  FRAMES_RUNNER: DurableObjectNamespace<FramesRunner>;
  /** Worker secret: the bearer token callers send and the callback's signing key (the app's CF_FRAMES_SECRET). */
  FRAMES_SECRET?: string;
  /** How many runners (and so containers at most) work at once. */
  FRAMES_POOL_SIZE?: string;
  /** Container instance type for each runner. */
  FRAMES_INSTANCE?: string;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return json(405, { error: "method not allowed" });
    const secret = env.FRAMES_SECRET?.trim();
    if (!secret) return json(500, { error: "not configured" });
    if (!(await bearerMatches(request.headers.get("authorization"), secret))) return json(403, { error: "forbidden" });
    let job: FramesJob | null = null;
    try {
      const raw = await request.text();
      job = raw.length <= MAX_BODY_CHARS ? validFramesJob(JSON.parse(raw)) : null;
    } catch {
      job = null;
    }
    if (!job) return json(400, { error: "invalid job" });
    await env.FRAMES_RUNNER.getByName(runnerName(job.jobId, poolSize(env.FRAMES_POOL_SIZE))).enqueue(job);
    return json(202, { accepted: true, jobId: job.jobId });
  },
} satisfies ExportedHandler<Env>;

// ---- the runner ------------------------------------------------------------------------------------------

const PORT = 8080;
/** How long an idle container stays up after its last job, so a batch reuses a warm one. */
const IDLE_MS = 60_000;
const READY_TRIES = 150;
const READY_WAIT_MS = 200;

interface Entry {
  job: FramesJob;
  /** "frames": take the pictures; "callback": tell the app. */
  stage: "frames" | "callback";
  attempts: number;
  callbackAttempts: number;
  /** Not before this time (ms); a retry waits. */
  notBefore: number;
  result?: FramesResult;
}

/** A failure of the container itself (not of the clip): worth asking again. */
class ContainerError extends Error {}

export class FramesRunner extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    // A runner restarted while its container runs: set the idle timeout again (it is not kept across restarts).
    if (container?.running) void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(IDLE_MS));
  }

  /** Stores the job (once per job id) and makes sure the alarm will run. */
  async enqueue(job: FramesJob): Promise<void> {
    const idKey = `id:${job.jobId}`;
    if (await this.ctx.storage.get(idKey)) return;
    const key = `job:${String(Date.now()).padStart(15, "0")}:${job.jobId}`;
    const entry: Entry = { job, stage: "frames", attempts: 0, callbackAttempts: 0, notBefore: 0 };
    await this.ctx.storage.put({ [key]: entry, [idKey]: key });
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  /** One step of the earliest job that is due; then the alarm is set for whatever is left. Never throws. */
  async alarm(): Promise<void> {
    try {
      const due = await this.nextDue();
      if (due) await this.step(due.key, due.entry);
    } catch (err) {
      console.error(`frames runner step failed: ${safeMessage(String((err as Error)?.message ?? err))}`);
    } finally {
      await this.scheduleNext();
    }
  }

  private async pending(): Promise<Map<string, Entry>> {
    return this.ctx.storage.list<Entry>({ prefix: "job:", limit: 500 });
  }

  private async nextDue(): Promise<{ key: string; entry: Entry } | null> {
    const now = Date.now();
    for (const [key, entry] of await this.pending()) if (entry.notBefore <= now) return { key, entry };
    return null;
  }

  private async scheduleNext(): Promise<void> {
    let at = Infinity;
    for (const entry of (await this.pending()).values()) at = Math.min(at, entry.notBefore);
    if (at !== Infinity) await this.ctx.storage.setAlarm(Math.max(Date.now(), at));
  }

  private async finish(key: string, entry: Entry): Promise<void> {
    await this.ctx.storage.delete([key, `id:${entry.job.jobId}`]);
  }

  private async step(key: string, entry: Entry): Promise<void> {
    if (entry.stage === "frames") {
      // Counted before the work, so a runner that dies mid-job does not try forever.
      entry.attempts++;
      await this.ctx.storage.put(key, entry);
      try {
        entry.result = await this.takeFrames(entry.job);
      } catch (err) {
        if (entry.attempts < MAX_FRAME_ATTEMPTS) {
          entry.notBefore = Date.now() + retryDelayMs(entry.attempts);
          await this.ctx.storage.put(key, entry);
          return;
        }
        entry.result = { ok: false, error: err instanceof ContainerError ? err.message : "The frames service failed." };
      }
      entry.stage = "callback";
      entry.notBefore = 0;
      await this.ctx.storage.put(key, entry);
      console.log(JSON.stringify({ jobId: entry.job.jobId, ok: entry.result.ok, durationSec: entry.result.durationSec, width: entry.result.width, height: entry.result.height, error: entry.result.error, attempts: entry.attempts }));
    }
    const delivered = await this.callback(entry);
    entry.callbackAttempts++;
    if (delivered || entry.callbackAttempts >= MAX_CALLBACK_ATTEMPTS) {
      if (!delivered) console.error(`callback for job ${entry.job.jobId} given up after ${entry.callbackAttempts} tries`);
      await this.finish(key, entry);
      return;
    }
    entry.notBefore = Date.now() + retryDelayMs(entry.callbackAttempts);
    await this.ctx.storage.put(key, entry);
  }

  /** True when the app answered below 500 (a refusal is logged, not retried, as on Modal). */
  private async callback(entry: Entry): Promise<boolean> {
    const body = callbackBody(entry.job, entry.result ?? { ok: false });
    const signature = await signBody(this.env.FRAMES_SECRET?.trim() ?? "", body);
    try {
      const res = await fetch(entry.job.callbackUrl, { method: "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature }, signal: AbortSignal.timeout(30_000) });
      await res.body?.cancel();
      if (res.status >= 300 && res.status < 500) console.error(`callback refused: HTTP ${res.status}`);
      return res.status < 500;
    } catch (err) {
      console.error(`callback attempt failed: ${(err as Error).name}`);
      return false;
    }
  }

  private async takeFrames(job: FramesJob): Promise<FramesResult> {
    this.starting ??= this.startContainer().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
    let res: Response;
    try {
      res = await this.ctx.container!.getTcpPort(PORT).fetch("http://container/frames", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourceUrl: job.sourceUrl, sheetUrl: job.sheetUrl, thumbUrl: job.thumbUrl }),
        // The container stops itself at JOB_TIMEOUT_MS; this only catches a container that stopped answering.
        signal: AbortSignal.timeout(JOB_TIMEOUT_MS + 60_000),
      });
    } catch (err) {
      throw new ContainerError(`The frames container could not be reached (${(err as Error).name}).`);
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      throw new ContainerError(`The frames container failed (HTTP ${res.status}).`);
    }
    const out = (await res.json()) as FramesResult;
    return out.ok
      ? {
          ok: true,
          durationSec: typeof out.durationSec === "number" ? out.durationSec : undefined,
          width: validPixels(out.width) ? out.width : undefined,
          height: validPixels(out.height) ? out.height : undefined,
        }
      : { ok: false, error: safeMessage(out.error ?? "Taking frames failed.") };
  }

  private async startContainer(): Promise<void> {
    const container = this.ctx.container;
    if (!container) throw new ContainerError("No container is configured for the frames runner.");
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: instanceType(this.env.FRAMES_INSTANCE),
        // ffmpeg reads the presigned source and PUTs the pictures to R2: it needs the Internet. It holds no secret.
        enableInternet: true,
      });
      this.ctx.waitUntil(container.monitor().catch((err: unknown) => console.error(`frames container stopped: ${(err as Error)?.message ?? err}`)));
    }
    await container.setInactivityTimeout(IDLE_MS);
    const port = container.getTcpPort(PORT);
    for (let i = 0; i < READY_TRIES; i++) {
      try {
        const res = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await res.body?.cancel();
        if (res.ok) return;
      } catch {
        // not listening yet
      }
      await scheduler.wait(READY_WAIT_MS);
    }
    throw new ContainerError("The frames container did not start.");
  }
}
