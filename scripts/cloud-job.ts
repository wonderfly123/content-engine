/**
 * The cloud build tools from the shell (render_preview, transcribe, get_cloud_job, start_audio_upload), for use before the
 * app's connector has them or without it. Runs the same code as the tools, against this machine's .env.local.
 *
 *   npx tsx scripts/cloud-job.ts render <brand-slug> <spec.json>
 *       spec.json = render_preview's input (clips, music, voice, hook ..., captions, captions_style, cover_at, report).
 *       music.recording_id (Epidemic Sound) is not available here: upload the track with `audio` and pass music.audio_id.
 *   npx tsx scripts/cloud-job.ts audio <brand-slug> <file.m4a|.mp3|.wav>        -> audio_id
 *   npx tsx scripts/cloud-job.ts transcribe <brand-slug> asset <asset_id> [from] [to]
 *   npx tsx scripts/cloud-job.ts transcribe <brand-slug> render <render_id>
 *   npx tsx scripts/cloud-job.ts get <brand-slug> <id> [--wait] [--download <dir>]
 *       --wait polls every 15 s until the job is done or failed; --download saves the video, bed, sheets and transcript.
 *   [--env <file>] anywhere.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { z } from "zod";
import { startCli } from "./lib/cli-env";

const USAGE = `Usage:
  cloud-job.ts render <brand-slug> <spec.json>
  cloud-job.ts audio <brand-slug> <file.m4a|.mp3|.wav>
  cloud-job.ts transcribe <brand-slug> asset <asset_id> [from] [to]
  cloud-job.ts transcribe <brand-slug> render <render_id>
  cloud-job.ts get <brand-slug> <id> [--wait] [--download <dir>]`;
const AUDIO_TYPES: Record<string, string> = { ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav" };
const POLL_MS = 15_000;

const fail = (message: string): never => { throw new Error(message); };
const flagValue = (argv: string[], name: string): string | undefined => { const i = argv.indexOf(name); return i < 0 ? undefined : (argv.splice(i, 2)[1] ?? fail(`${name} needs a value`)); };
const flag = (argv: string[], name: string): boolean => { const i = argv.indexOf(name); if (i >= 0) argv.splice(i, 1); return i >= 0; };
const num = (v: string | undefined, what: string): number | undefined => (v === undefined ? undefined : Number.isFinite(Number(v)) ? Number(v) : fail(`${what} must be a number`));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const show = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function download(url: string, file: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed for ${basename(file)} (HTTP ${res.status})`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  console.log(`saved ${file}`);
}

/** Saves what a done job holds: a render's video, bed and sheets, or a transcription as transcript.json. */
async function save(view: Record<string, unknown>, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const id = String(view.id);
  if (view.kind === "transcribe") {
    writeFileSync(join(dir, `${id}-transcript.json`), JSON.stringify(view, null, 2));
    console.log(`saved ${join(dir, `${id}-transcript.json`)}`);
    return;
  }
  if (typeof view.video_url === "string") await download(view.video_url, join(dir, `${id}-video.mp4`));
  if (typeof view.bed_url === "string") await download(view.bed_url, join(dir, `${id}-bed.m4a`));
  for (const s of (view.sheets as Array<{ sheet: number; url: string }> | undefined) ?? []) await download(s.url, join(dir, `${id}-sheet-${String(s.sheet).padStart(2, "0")}.jpg`));
}

/** One line saying where a done render's time went: compute seconds, per phase, and the shots cached or graded. */
function timingLine(view: Record<string, unknown>): string {
  const p = view.phases as Record<string, number>;
  const s = view.shots as { cached: number; graded: number; helpers?: number } | undefined;
  const shots = s ? ` (${s.cached} cached, ${s.graded} graded${s.helpers ? `, ${s.helpers} helper containers` : ""})` : "";
  return `compute ${view.compute_seconds ?? "?"} s: probe ${p.probe} s, shots ${p.shots} s${shots}, assemble ${p.assemble} s, upload ${p.upload} s, report ${p.report} s`;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const wait = flag(argv, "--wait");
  const dir = flagValue(argv, "--download");
  const [command, slug, ...rest] = argv;
  if (!command || !slug) return fail(USAGE);

  const { eq } = await import("drizzle-orm");
  const { db, schema } = await import("@/lib/db");
  const [brand] = await db.select({ id: schema.brands.id, slug: schema.brands.slug, name: schema.brands.name, workspaceId: schema.brands.workspaceId }).from(schema.brands).where(eq(schema.brands.slug, slug)).limit(1);
  if (!brand) return fail(`No brand with the slug "${slug}".`);
  const { startAudioUploadTool, renderPreviewTool, transcribeTool, getCloudJobTool } = await import("@/lib/mcp/tools/cloud-build");
  const ctx = {
    user: { userId: "cli", email: "cli@localhost", role: "user", status: "active", flags: [] },
    workspaceId: brand.workspaceId,
    role: "organization_admin",
    level: "write",
    brand: { id: brand.id, slug: brand.slug, name: brand.name, workspaceId: brand.workspaceId, role: "organization_admin" },
  } as never;
  const run = async (tool: { input: z.ZodRawShape; handler: (a: never, c: never) => Promise<unknown> }, args: Record<string, unknown>) =>
    tool.handler(z.object(tool.input).parse({ brand: slug, ...args }) as never, ctx);

  if (command === "render") {
    const [specFile] = rest;
    if (!specFile) return fail(USAGE);
    const spec = JSON.parse(readFileSync(resolve(specFile), "utf8")) as Record<string, unknown>;
    return show(await run(renderPreviewTool, spec));
  }
  if (command === "audio") {
    const [file] = rest;
    if (!file) return fail(USAGE);
    const path = resolve(file);
    const contentType = AUDIO_TYPES[extname(path).toLowerCase()] ?? fail("The audio file must be .m4a, .mp3 or .wav.");
    const started = (await run(startAudioUploadTool, { content_type: contentType, size_bytes: statSync(path).size })) as { audio_id: string; uploadUrl: string };
    const res = await fetch(started.uploadUrl, { method: "PUT", body: readFileSync(path), headers: { "Content-Type": contentType } });
    if (!res.ok) return fail(`Upload failed (HTTP ${res.status}).`);
    return show({ audio_id: started.audio_id });
  }
  if (command === "transcribe") {
    const [what, id, from, to] = rest;
    if (what === "asset" && id) return show(await run(transcribeTool, { asset_id: id, from: num(from, "from"), to: num(to, "to") }));
    if (what === "render" && id) return show(await run(transcribeTool, { render_id: id }));
    return fail(USAGE);
  }
  if (command === "get") {
    const [id] = rest;
    if (!id) return fail(USAGE);
    for (;;) {
      const view = (await run(getCloudJobTool, { id })) as Record<string, unknown>;
      if (view.state === "queued" || view.state === "running") {
        if (!wait) return show(view);
        console.log(`${view.state}...`);
        await sleep(POLL_MS);
        continue;
      }
      show(view);
      if (view.kind === "render" && view.phases) console.log(timingLine(view));
      if (dir && view.state === "done") await save(view, resolve(dir));
      return;
    }
  }
  return fail(USAGE);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
