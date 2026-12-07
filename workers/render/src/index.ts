/**
 * Render service on Cloudflare Containers (worker `nekter-render`): cuts an edited video from library clips with
 * ffmpeg, or makes a small web-playable proxy of one clip. See README.md for the full contract.
 *
 *   POST /  Authorization: Bearer <CF_RENDER_SECRET>   { kind: "render" | "proxy" | "transcribe" | "pictures" | "prepare", jobId, ... }   (presigned https links)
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
 *
 * Builder mode: a job with an `owner` may leave callbackUrl out. Its result is then stored as `result:<jobId>` for 24 hours
 * (purged by the alarm) and read with `GET /jobs/<jobId>?owner=<owner>` (same bearer): 200 { state: "queued" | "running" |
 * "done", result? }, 404 when unknown, expired, or the owner differs. A repeated jobId is ignored while its result is stored.
 *
 * Transcribe jobs: the container answers with a small mp3 (base64); the runner calls Workers AI (whisper) in the same step
 * that sees it and concludes with only the transcript, so the audio is never written to storage.
 */
import { bearerMatches, poolSize, runnerName, validateJob, MAX_BODY_CHARS } from "./contract.ts";
import { formerRunners } from "./runtime.ts";
import { RenderRunner, type Env } from "./runner.ts";

export { RenderRunner };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const STATUS_PATH = /^\/jobs\/([^/]+)$/;
const JOB_ID = /^[A-Za-z0-9_-]{8,64}$/;
const OWNER = /^[A-Za-z0-9_-]{1,80}$/;

/** GET /jobs/<jobId>?owner=<owner>: where a builder-mode job stands; 404 for a job that is unknown, expired, or someone else's. */
async function jobStatus(jobId: string, url: URL, env: Env): Promise<Response> {
  const owner = url.searchParams.get("owner") ?? "";
  if (!OWNER.test(owner)) return json(400, { error: 'Add the job\'s "owner" as a query parameter.' });
  if (!JOB_ID.test(jobId)) return json(404, { error: "No such job." });
  const home = runnerName(jobId, poolSize(env.RENDER_POOL_SIZE));
  let status = await env.RENDER_RUNNER.getByName(home).status(jobId, owner);
  // A job accepted before RENDER_POOL_SIZE changed sits on the runner the old size picked: look there too.
  if (!status) {
    for (const name of formerRunners(jobId, home)) {
      status = await env.RENDER_RUNNER.getByName(name).status(jobId, owner);
      if (status) break;
    }
  }
  return status ? json(200, status) : json(404, { error: "No such job." });
}


export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const poll = request.method === "GET" ? STATUS_PATH.exec(new URL(request.url).pathname) : null;
    if (request.method !== "POST" && !poll) return json(405, { error: "Use POST." });
    const secret = env.CF_RENDER_SECRET?.trim();
    if (!secret) return json(500, { error: "The render service has no secret set." });
    if (!(await bearerMatches(request.headers.get("authorization"), secret))) return json(401, { error: "Wrong or missing bearer token." });
    if (poll) return jobStatus(poll[1], new URL(request.url), env);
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
    // Grade jobs are sent by one runner to another (src/fanout.ts), never by a caller.
    if (checked.job.kind === "grade") return json(400, { error: '"kind" must be "render", "proxy", "transcribe", "pictures" or "prepare".' });
    await env.RENDER_RUNNER.getByName(runnerName(checked.job.jobId, poolSize(env.RENDER_POOL_SIZE))).enqueue(checked.job);
    return json(202, { accepted: true, jobId: checked.job.jobId });
  },
} satisfies ExportedHandler<Env>;
