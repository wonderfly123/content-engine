/**
 * The container's HTTP server (Node runs this file directly with its type stripping). Its Durable Object
 * (src/index.ts RenderRunner) drives it, one job at a time. A job can run for 25 minutes, so nothing waits on a
 * long request: the Durable Object submits, then polls.
 *
 *   GET  /health        -> 200 once the server listens
 *   POST /jobs  <job>   -> 202 { accepted } (the job runs in the background); 409 while another job runs; 400 invalid
 *   GET  /jobs/<jobId>  -> 200 { state: "running" } | { state: "done", result }; 404 when this server never saw the job
 *
 * The container holds no secret and never calls the app: the Durable Object signs and sends the callback.
 * Errors sent back never include a link.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_BODY_CHARS, validateJob, type Job, type JobResult } from "../src/contract.ts";
import { runJob } from "./jobs.ts";

const PORT = Number(process.env.PORT) || 8080;
/** Local checks only: accept http links and local hosts. */
const ALLOW_INSECURE = process.env.RENDER_ALLOW_INSECURE === "1";
/** Finished jobs kept for polling. */
const KEEP_DONE = 20;

const jobs = new Map<string, { state: "running" } | { state: "done"; result: JobResult }>();
let activeJob: string | null = null;

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > MAX_BODY_CHARS) {
        reject(new Error("too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(text));
    req.on("error", reject);
  });
}

function start(job: Job): void {
  activeJob = job.jobId;
  jobs.set(job.jobId, { state: "running" });
  void runJob(job, { log: (line) => console.log(JSON.stringify(line)) }).then((result) => {
    jobs.set(job.jobId, { state: "done", result });
    activeJob = null;
    const done = [...jobs.entries()].filter(([, v]) => v.state === "done");
    for (const [id] of done.slice(0, Math.max(0, done.length - KEEP_DONE))) jobs.delete(id);
  });
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
  const poll = req.method === "GET" ? /^\/jobs\/([A-Za-z0-9_-]{1,64})$/.exec(req.url ?? "") : null;
  if (poll) {
    const entry = jobs.get(poll[1]);
    return entry ? send(res, 200, entry) : send(res, 404, { error: "unknown job" });
  }
  if (req.method !== "POST" || req.url !== "/jobs") return send(res, 404, { error: "not found" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readBody(req));
  } catch {
    return send(res, 400, { error: "invalid job" });
  }
  const checked = validateJob(parsed, { allowInsecure: ALLOW_INSECURE });
  if (!checked.ok) return send(res, 400, { error: checked.error });
  // A job sent again (the Durable Object retried its submit) is accepted without running it twice.
  if (jobs.has(checked.job.jobId)) return send(res, 202, { accepted: true });
  if (activeJob) return send(res, 409, { error: "busy" });
  start(checked.job);
  send(res, 202, { accepted: true });
});

// A scratch folder left by a container that was killed mid-job.
void readdir(tmpdir()).then((names) => Promise.all(names.filter((n) => n.startsWith("render-")).map((n) => rm(join(tmpdir(), n), { recursive: true, force: true })))).catch(() => undefined);

server.listen(PORT, () => console.log(`render server listening on ${PORT}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
