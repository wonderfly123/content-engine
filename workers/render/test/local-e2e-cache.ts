/**
 * Local end-to-end check of the shot cache (README.md "Shot cache"): needs only ffmpeg and ffprobe (with drawtext) and Node
 * 23.6+. Run it from this folder:  npm run e2e:cache   (or node test/local-e2e-cache.ts)
 *
 * It makes a 4K 10-bit HEVC HLG clip (like an iPhone's) and two small clips, serves them over HTTP with Range support next
 * to a store that answers presigned-style GET (404 while missing) and PUT for the cache, and runs the container's real
 * `runJob` (container/jobs.ts):
 *   1. a builder render of 9 shots with opening text and a caption on an empty cache: every shot graded and cached clean;
 *   2. the same render again: every shot read from the cache, faster, the very same frames;
 *   3. one shot changed: only that one graded;
 *   4. the same cut without the cache (the app's Accept path): the same frame count and the text in the same place;
 *   5. helpers: a render whose shots are partly a grade job's, run at the same time; then one whose helper never comes
 *      (the render grades those shots itself after STEAL_AFTER_MS, about 30 s).
 * The timings of runs 1 and 2 are printed. RENDER_FONT_FILE names a bold font (default: Arial Bold on macOS).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateJob, type GradeResult, type JobResult } from "../src/contract.ts";
import { CACHE_VERSION } from "../src/shot-cache.ts";
import { runJob } from "../container/jobs.ts";

const MAC_FONT = "/System/Library/Fonts/Supplemental/Arial Bold.ttf";
if (!process.env.RENDER_FONT_FILE && existsSync(MAC_FONT)) process.env.RENDER_FONT_FILE = MAC_FONT;

const dir = mkdtempSync(join(tmpdir(), "render-cache-e2e-"));
const sh = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const ff = (...args: string[]) => sh("ffmpeg", ["-v", "error", "-y", ...args]);

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

function makeSources(): void {
  // 12 s of 3840x2160 10-bit HEVC, HLG / bt2020: the 4K decode that dominates a real render.
  ff("-f", "lavfi", "-i", "testsrc2=size=3840x2160:rate=30:duration=12", "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1",
    "-x265-params", "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", join(dir, "hdr4k.mov"));
  // 6 s vertical SDR with a 1000 Hz tone (a shot that keeps its own sound).
  ff("-f", "lavfi", "-i", "testsrc2=size=540x960:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=1000:duration=6",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "vert.mp4"));
  // A flat blue picture: the yellow text stands out on it.
  ff("-f", "lavfi", "-i", "color=c=0x204080:size=540x960:rate=30:duration=6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(dir, "blue.mp4"));
}

// ---- local HTTP: sources with Range, the cache store (GET 404 while missing, PUT), the outputs ---------------------------

const store = new Map<string, Buffer>();
const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  if (req.method === "PUT") {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      store.set(path, Buffer.concat(chunks));
      res.writeHead(200).end();
    });
    return;
  }
  let data: Buffer | undefined;
  if (path.startsWith("/src/")) data = existsSync(join(dir, path.slice(5))) ? readFileSync(join(dir, path.slice(5))) : undefined;
  else data = store.get(path);
  if (!data) return void res.writeHead(404).end();
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  let body = data;
  const headers: Record<string, string | number> = { "accept-ranges": "bytes", "content-type": "video/mp4" };
  let status = 200;
  if (m) {
    const start = m[1] === "" ? Math.max(0, data.length - Number(m[2])) : Number(m[1]);
    const end = m[1] === "" || m[2] === "" ? data.length - 1 : Math.min(Number(m[2]), data.length - 1);
    if (start >= data.length) return void res.writeHead(416, { "content-range": `bytes */${data.length}` }).end();
    body = data.subarray(start, end + 1);
    headers["content-range"] = `bytes ${start}-${end}/${data.length}`;
    status = 206;
  }
  headers["content-length"] = body.length;
  res.writeHead(status, headers).end(body);
});

// ---- pictures --------------------------------------------------------------------------------------------------------

const rgbFrame = (file: string, t: number): Buffer =>
  execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { maxBuffer: 64 * 1024 * 1024 });
/** House yellow #E3A838, loosely. */
const yellow = (r: number, g: number, b: number) => r > 180 && g > 120 && g < 200 && b < 110;
function yellowBox(file: string, t: number): { n: number; cx: number; cy: number } {
  const b = rgbFrame(file, t);
  let n = 0, sx = 0, sy = 0;
  for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) {
    const i = (y * 1080 + x) * 3;
    if (yellow(b[i], b[i + 1], b[i + 2])) { n++; sx += x; sy += y; }
  }
  return { n, cx: n ? sx / n : 0, cy: n ? sy / n : 0 };
}
const frameHashes = (file: string): string =>
  createHash("sha256").update(execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "framemd5", "pipe:1"], { maxBuffer: 64 * 1024 * 1024 })).digest("hex");
const frames = (file: string): number => Number(sh("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]).trim());

// ---- running a job as the container does -------------------------------------------------------------------------------

async function run<T = JobResult>(raw: unknown): Promise<{ result: T; wall: number }> {
  const checked = validateJob(raw, { allowInsecure: true });
  if (!checked.ok) throw new Error(`job rejected: ${checked.error}`);
  const started = Date.now();
  const result = (await runJob(checked.job, { tmpRoot: dir })) as T;
  return { result, wall: Math.round((Date.now() - started) / 100) / 10 };
}

function saveOut(name: string): string {
  const file = join(dir, `${name}.mp4`);
  writeFileSync(file, store.get(`/put/${name}.mp4`) ?? Buffer.alloc(0));
  return file;
}

type Clip = { url: string; in: number; dur: number; speed: number; cropX: number | null; sound: boolean };
const shotsOf = (r: JobResult) => (r.ok ? r.shots : undefined);
const timing = (label: string, r: JobResult, wall: number) =>
  console.log(`      ${label}: ${wall}s wall, ${r.ok ? r.computeSeconds : "-"}s compute, phases ${r.ok ? JSON.stringify(r.phases) : "-"}, shots ${r.ok ? JSON.stringify(r.shots) : "-"}`);

async function main(): Promise<void> {
  console.log("making sources (a 12 s 4K HEVC clip takes a moment)...");
  makeSources();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const src = (name: string) => `${base}/src/${name}`;
  const cacheLinks = (key: string, helper = false) => ({ get: `${base}/cache/${key}.mp4`, put: `${base}/cache/${key}.mp4`, ...(helper ? { helper: true } : {}) });
  const keyOf = (c: Clip) => `${c.url.split("/").pop()}-${c.in}-${c.dur}-${c.speed}-${c.cropX}`;

  // ---- 1 to 3: nine shots, eight of them 4K HDR, opening text and a caption ----
  const clips: Clip[] = [
    { url: src("blue.mp4"), in: 0, dur: 2.5, speed: 1, cropX: null, sound: false }, // the opening text is drawn over this one
    ...[0.5, 2, 3.5, 5, 6.5, 8].map((at, i) => ({ url: src("hdr4k.mov"), in: at, dur: 2, speed: 1, cropX: i % 2 ? 0.3 : null, sound: false })),
    { url: src("vert.mp4"), in: 1, dur: 3, speed: 1.5, cropX: null, sound: true },
    { url: src("hdr4k.mov"), in: 9.5, dur: 2, speed: 1, cropX: 0.7, sound: false },
  ];
  const total = 75 + 6 * 60 + 60 + 60;
  const text = { value: "Cache check", seconds: 2, x: 50, y: 40 };
  const captions = { lines: [{ from: 1, to: 2.4, text: "A caption over the blue shot" }] };
  const job = (id: string, cs: Clip[], cached: boolean) => ({
    kind: "render", jobId: id, owner: "e2e", audio: null, text, captions, output: { url: `${base}/put/${id}.mp4`, contentType: "video/mp4" },
    clips: cs.map((c) => (cached ? { ...c, cache: cacheLinks(keyOf(c)) } : c)), ...(cached ? { cacheVersion: CACHE_VERSION } : {}),
  });

  const first = await run(job("e2e-cache-first", clips, true));
  check("run 1 (empty cache): ok", first.result.ok, first.result.ok ? "" : (first.result as { error: string }).error);
  const firstFile = saveOut("e2e-cache-first");
  check("run 1: every shot graded, none cached", JSON.stringify(shotsOf(first.result)) === JSON.stringify({ cached: 0, graded: 9 }), JSON.stringify(shotsOf(first.result)));
  check(`run 1: exactly ${total} frames`, frames(firstFile) === total, String(frames(firstFile)));
  const keys = [...store.keys()].filter((k) => k.startsWith("/cache/"));
  check("run 1: nine clean segments written to the cache", keys.length === 9, String(keys.length));
  const cleanBlue = join(dir, "clean-blue.mp4");
  writeFileSync(cleanBlue, store.get(`/cache/${keyOf(clips[0])}.mp4`) ?? Buffer.alloc(0));
  check("run 1: the cached segment is clean (no text) and the cut has the text", yellowBox(cleanBlue, 1).n === 0 && yellowBox(firstFile, 1).n > 500, `${yellowBox(cleanBlue, 1).n} / ${yellowBox(firstFile, 1).n} yellow px`);

  const second = await run(job("e2e-cache-second", clips, true));
  check("run 2 (same cut): ok", second.result.ok);
  const secondFile = saveOut("e2e-cache-second");
  check("run 2: every shot read from the cache", JSON.stringify(shotsOf(second.result)) === JSON.stringify({ cached: 9, graded: 0 }), JSON.stringify(shotsOf(second.result)));
  check("run 2: the very same frames as run 1", frameHashes(secondFile) === frameHashes(firstFile));
  check("run 2: faster than run 1", second.wall < first.wall, `${first.wall}s then ${second.wall}s`);

  const swapped = clips.map((c, i) => (i === 3 ? { ...c, in: 4.25 } : c));
  const third = await run(job("e2e-cache-third", swapped, true));
  check("run 3 (one shot changed): only that shot graded", third.result.ok && JSON.stringify(shotsOf(third.result)) === JSON.stringify({ cached: 8, graded: 1 }), JSON.stringify(shotsOf(third.result)));
  check(`run 3: exactly ${total} frames`, frames(saveOut("e2e-cache-third")) === total);

  // ---- 4: the same cut without the cache, as the app's Accept renders it (text burned in the shots' own encode) ----
  const plain = await run({ ...job("e2e-cache-plain", clips, false), owner: undefined, callbackUrl: `${base}/callback` });
  const plainFile = saveOut("e2e-cache-plain");
  check("no cache: ok, every shot graded, same frame count", plain.result.ok && frames(plainFile) === total && shotsOf(plain.result)?.cached === 0, JSON.stringify(shotsOf(plain.result)));
  const a = yellowBox(plainFile, 1);
  const b = yellowBox(firstFile, 1);
  check("text pass: the opening text and caption in the same place and size as in one pass", Math.abs(a.n - b.n) / a.n < 0.1 && Math.abs(a.cx - b.cx) < 3 && Math.abs(a.cy - b.cy) < 3, `${a.n} px at ${a.cx.toFixed(1)},${a.cy.toFixed(1)} vs ${b.n} px at ${b.cx.toFixed(1)},${b.cy.toFixed(1)}`);
  check("text pass: gone after its window in both", yellowBox(plainFile, 2.45).n === 0 && yellowBox(firstFile, 2.45).n === 0);

  // ---- 5: helpers (small clips): a grade job beside the render, then a helper that never comes ----
  const small: Clip[] = [0, 1, 2, 3, 4, 5].map((i) => ({ url: src(i % 2 ? "blue.mp4" : "vert.mp4"), in: i * 0.5, dur: 1.5, speed: 1, cropX: null, sound: i === 4 }));
  const helped = new Set([2, 3, 4, 5]);
  const helperRender = {
    kind: "render", jobId: "e2e-cache-helped", owner: "e2e", audio: null, cacheVersion: CACHE_VERSION, output: { url: `${base}/put/e2e-cache-helped.mp4`, contentType: "video/mp4" },
    clips: small.map((c, i) => ({ ...c, cache: cacheLinks(`h-${i}`, helped.has(i)) })),
  };
  const grade = { kind: "grade", jobId: "e2e-cache-helped-g1", owner: "e2e", cacheVersion: CACHE_VERSION, clips: small.flatMap((c, i) => (helped.has(i) ? [{ ...c, sound: false, cache: cacheLinks(`h-${i}`) }] : [])) };
  const [withHelper, helper] = await Promise.all([run(helperRender), run<GradeResult>(grade)]);
  const hs = shotsOf(withHelper.result);
  check("helpers: the render is ok with the exact frame count", withHelper.result.ok && frames(saveOut("e2e-cache-helped")) === 6 * 45, JSON.stringify(hs));
  check("helpers: the grade job graded its shots into the cache", helper.result.ok && helper.result.graded + helper.result.cached === 4 && helper.result.failed === 0, JSON.stringify(helper.result));
  check("helpers: the render took the helper's segments and graded only its own", !!hs && hs.graded === 2 && hs.cached === 4, JSON.stringify(hs));

  const orphan = { ...helperRender, jobId: "e2e-cache-orphan", output: { url: `${base}/put/e2e-cache-orphan.mp4`, contentType: "video/mp4" }, clips: small.map((c, i) => ({ ...c, cache: cacheLinks(`o-${i}`, helped.has(i)) })) };
  const stolen = await run(orphan);
  const os = shotsOf(stolen.result);
  check("no helper: the render grades the helper's shots itself after the wait", stolen.result.ok && !!os && os.graded === 6 && os.cached === 0 && stolen.wall >= 30 && stolen.wall < 60, `${stolen.wall}s, ${JSON.stringify(os)}`);
  check("no helper: exact frame count", frames(saveOut("e2e-cache-orphan")) === 6 * 45);

  console.log("\nTimings (9 shots, 8 of them from a 4K 10-bit HEVC HLG source, text and a caption):");
  timing("run 1, empty cache", first.result, first.wall);
  timing("run 2, every shot cached", second.result, second.wall);
  timing("run 3, one shot changed", third.result, third.wall);
  timing("no cache (Accept path)", plain.result, plain.wall);
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
  });
