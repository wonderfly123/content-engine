/**
 * Local end-to-end check of the render service: needs only ffmpeg and ffprobe (and Node 23.6+, which runs this file
 * as is). Run it from this folder:  node test/local-e2e.ts
 *
 * It makes small sources (a 4K 10-bit HEVC HLG landscape clip, a vertical SDR clip whose audio is a 1000 Hz tone, a
 * sideways-stored clip, a bed with a 220 Hz tone), serves them over HTTP with Range support, then runs the real
 * `runJob` of container/jobs.ts for a render job and a proxy job against those links, with a local PUT sink for the
 * output and a local callback sink. The callback is built and signed with the Worker's own code (src/contract.ts,
 * src/callback.ts). ffprobe and a Goertzel analysis of the decoded audio check the results. Text and captions are checked
 * by sampling pixels: a larger white opening text in its box, a caption only inside its window and at its height, and a
 * job without the size, colour and captions fields rendering frame for frame like one that spells out today's look.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliverCallback } from "../src/callback.ts";
import { callbackBody, validateJob, type Job, type JobResult, type TranscribeResult } from "../src/contract.ts";
import { cleanResult } from "../src/result.ts";
import { mapWhisper } from "../src/transcribe.ts";
import { runJob } from "../container/jobs.ts";

const SECRET = "local-e2e-secret";
const dir = mkdtempSync(join(tmpdir(), "render-e2e-"));
const sh = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const ff = (...args: string[]) => sh("ffmpeg", ["-v", "error", "-y", ...args]);
const probe = (file: string, entries: string, select?: string): Record<string, any> => JSON.parse(sh("ffprobe", ["-v", "error", ...(select ? ["-select_streams", select] : []), "-show_entries", entries, "-print_format", "json", file]));

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

// ---- sources -----------------------------------------------------------------------------------------------------

/** E2E_ONLY=builder runs just the bed, LUT, report and transcribe checks (small sources; the 4K HEVC clip is slow to make on a busy machine). */
const ONLY_BUILDER = process.env.E2E_ONLY === "builder";

function makeSources(): void {
  if (!ONLY_BUILDER) makeHdrSource();
  makeOtherSources();
}

function makeHdrSource(): void {
  // 4 s of 3840x2160 10-bit HEVC, HLG / bt2020, with a 330 Hz tone (it must not be heard: sound is off for it).
  ff("-f", "lavfi", "-i", "testsrc2=size=3840x2160:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=330:duration=4",
    "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1",
    "-x265-params", "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", "-c:a", "aac", join(dir, "hdr.mov"));
}

function makeOtherSources(): void {
  // 6 s vertical SDR with a 1000 Hz tone.
  ff("-f", "lavfi", "-i", "testsrc2=size=540x960:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=1000:duration=6",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "vert.mp4"));
  // A landscape clip stored sideways: the file says "rotate 90", so it is displayed 1080x1920.
  ff("-f", "lavfi", "-i", "color=c=black:size=1920x1080:rate=30:duration=3,geq=lum='X*255/W':cb=128:cr=128", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(dir, "flat.mp4"));
  ff("-display_rotation:v:0", "90", "-i", join(dir, "flat.mp4"), "-c", "copy", join(dir, "side.mp4"));
  // The voice-over, as a browser's MediaRecorder makes it: 2 s of a 700 Hz tone in webm/opus.
  ff("-f", "lavfi", "-i", "sine=frequency=700:duration=2", "-c:a", "libopus", join(dir, "voice.webm"));
  // A flat blue picture (white, yellow and near-black text all stand out on it).
  ff("-f", "lavfi", "-i", "color=c=0x204080:size=540x960:rate=30:duration=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(dir, "blue.mp4"));
  // A second bed that changes: 4 s of 220 Hz, then 16 s of 440 Hz (a start 5 s in must hear only 440 Hz).
  ff("-f", "lavfi", "-i", "sine=frequency=220:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=16", "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1[a]", "-map", "[a]", "-c:a", "aac", join(dir, "bed2.m4a"));
  // Colour LUTs: the identity, and one that inverts every channel (a 2-point 3D table, red varies fastest).
  const cube = (f: (v: number) => number) => `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${f(r)} ${f(g)} ${f(b)}`))).join("\n")}\n`;
  writeFileSync(join(dir, "identity.cube"), cube((v) => v));
  writeFileSync(join(dir, "invert.cube"), cube((v) => 1 - v));
  // The bed: the cut's current video, 20 s with a 220 Hz tone.
  ff("-f", "lavfi", "-i", "color=c=gray:size=270x480:rate=30:duration=20", "-f", "lavfi", "-i", "sine=frequency=220:duration=20",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "bed.mp4"));
}

// ---- local HTTP: sources with Range, a PUT sink, a callback sink ------------------------------------------------------

const stats = new Map<string, { requests: number; ranged: number; bytes: number }>();
const puts = new Map<string, Buffer>();
const callbacks: Array<{ raw: string; signature: string | undefined }> = [];

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (req.method === "PUT") {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      puts.set(url.pathname, Buffer.concat(chunks));
      res.writeHead(200).end();
    });
    return;
  }
  if (req.method === "POST") {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      callbacks.push({ raw: Buffer.concat(chunks).toString("utf8"), signature: req.headers["x-nekter-signature"] as string | undefined });
      res.writeHead(200).end();
    });
    return;
  }
  let data: Buffer;
  try {
    data = readFileSync(join(dir, url.pathname.replace(/^\/src\//, "")));
  } catch {
    return void res.writeHead(404).end();
  }
  const st = stats.get(url.pathname) ?? { requests: 0, ranged: 0, bytes: 0 };
  st.requests++;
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
    st.ranged++;
  }
  st.bytes += req.method === "HEAD" ? 0 : body.length;
  stats.set(url.pathname, st);
  headers["content-length"] = body.length;
  res.writeHead(status, headers).end(req.method === "HEAD" ? undefined : body);
});

// ---- audio analysis ------------------------------------------------------------------------------------------------

function decodeAudio(file: string): Float32Array {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-map", "0:a:0", "-f", "f32le", "-ac", "1", "-ar", "48000", "pipe:1"], { maxBuffer: 256 * 1024 * 1024 });
  return new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
}

/** Power of one frequency in samples [from, to) seconds (Goertzel). */
function tonePower(pcm: Float32Array, hz: number, from: number, to: number): number {
  const a = Math.floor(from * 48000);
  const b = Math.min(pcm.length, Math.floor(to * 48000));
  const k = 2 * Math.cos((2 * Math.PI * hz) / 48000);
  let s1 = 0;
  let s2 = 0;
  for (let i = a; i < b; i++) {
    const s = pcm[i] + k * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return (s1 * s1 + s2 * s2 - k * s1 * s2) / ((b - a) * (b - a));
}

// ---- pictures -------------------------------------------------------------------------------------------------------

/** One decoded frame as RGB. */
const rgbFrame = (file: string, t: number): Buffer =>
  execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { maxBuffer: 64 * 1024 * 1024 });

/** The pixels of a frame that pass `test`: how many, their centroid, and the width and height of their bounding box. */
function pixels(file: string, t: number, test: (r: number, g: number, b: number) => boolean): { n: number; cx: number; cy: number; w: number; h: number } {
  const b = rgbFrame(file, t);
  let n = 0, sx = 0, sy = 0, x0 = 1080, x1 = -1, y0 = 1920, y1 = -1;
  for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) {
    const i = (y * 1080 + x) * 3;
    if (!test(b[i], b[i + 1], b[i + 2])) continue;
    n++; sx += x; sy += y;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { n, cx: n ? sx / n : 0, cy: n ? sy / n : 0, w: n ? x1 - x0 + 1 : 0, h: n ? y1 - y0 + 1 : 0 };
}

/** A hash of every decoded video frame: two files with the same hash show the same pictures. */
const frameHashes = (file: string): string =>
  createHash("sha256").update(execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "framemd5", "pipe:1"], { maxBuffer: 64 * 1024 * 1024 })).digest("hex");

// ---- running a job the way the container and the runner do -----------------------------------------------------------

async function runAndCallback(raw: unknown): Promise<{ job: Job; result: JobResult; body: string }> {
  const checked = validateJob(raw, { allowInsecure: true });
  if (!checked.ok) throw new Error(`job rejected: ${checked.error}`);
  const result = (await runJob(checked.job, { tmpRoot: dir })) as JobResult;
  const body = callbackBody(checked.job, result);
  const delivered = await deliverCallback(checked.job.callbackUrl ?? "", SECRET, body);
  check(`${checked.job.kind} ${checked.job.jobId}: callback delivered`, delivered);
  return { job: checked.job, result, body };
}

/** Only what the mp4 format itself writes is left: its brands, language und, handler names, vendor id. */
const metadataStripped = (meta: Record<string, any>): boolean =>
  Object.keys(meta.format?.tags ?? {}).every((k) => ["major_brand", "minor_version", "compatible_brands"].includes(k)) &&
  (meta.streams as Array<{ tags?: Record<string, string> }>).every((s) => Object.keys(s.tags ?? {}).every((k) => ["language", "handler_name", "vendor_id"].includes(k)));

const keyframeGaps = (file: string): { first: number; maxGap: number; count: number } => {
  const packets = probe(file, "packet=flags", "v:0").packets as Array<{ flags: string }>;
  const keys = packets.map((p, i) => (p.flags.startsWith("K") ? i : -1)).filter((i) => i >= 0);
  return { first: keys[0], maxGap: Math.max(...keys.map((k, i) => (i === 0 ? 0 : k - keys[i - 1])), packets.length - 1 - keys[keys.length - 1]), count: keys.length };
};

function faststart(file: string): boolean {
  const b = readFileSync(file);
  const moov = b.indexOf("moov");
  const mdat = b.indexOf("mdat");
  return moov > 0 && mdat > 0 && moov < mdat;
}

/** The sound bed, colour LUTs and the quality report of a render, and the container half of a transcribe job. */
async function builderChecks(runAndCallback: (raw: unknown) => Promise<{ job: Job; result: JobResult; body: string }>, base: string, src: (name: string) => string, callbackUrl: string): Promise<void> {
  const blue = { url: src("blue.mp4"), in: 0, dur: 1, speed: 1, cropX: null, sound: false };
  const sheetUrl = (n: number) => `${base}/put/sheet-${n}.jpg`;
  const r = await runAndCallback({
    kind: "render", jobId: "e2e-builder-0001", callbackUrl, output: { url: `${base}/put/builder.mp4`, contentType: "video/mp4" },
    clips: [{ ...blue, lut: { url: src("identity.cube") } }, { ...blue, in: 1, lut: { url: src("invert.cube") } }],
    audio: { url: src("bed2.m4a"), in: 5, gainDb: -6, fadeOut: 1 }, bedOutput: { url: `${base}/put/builder-bed.m4a`, contentType: "audio/mp4" },
    report: { sheets: [{ url: sheetUrl(1), times: [0.2, 0.8, 1.2, 1.8], columns: 2 }, { url: sheetUrl(2), times: [0, 1, 1.9], columns: 3 }] },
  });
  check("builder render: ok", r.result.ok, r.result.ok ? `${r.result.computeSeconds}s compute` : (r.result as { error: string }).error);
  if (!r.result.ok) return;
  const body = JSON.parse(r.body);
  const bed = puts.get("/put/builder-bed.m4a") ?? Buffer.alloc(0);
  check("builder render: callback carries luts, bedSizeBytes and the report", body.luts === true && body.bedSizeBytes === bed.length && bed.length > 1000 && body.report?.sheets === 2, r.body.slice(-300));
  check("report: blue is not black, a still picture is frozen, loudness measured", body.report.black.length === 0 && body.report.freeze.length >= 1 && body.report.freeze[0].from < 0.2 && typeof body.report.lufs === "number" && typeof body.report.truePeak === "number", JSON.stringify(body.report));
  const out = join(dir, "builder-out.mp4");
  const bedFile = join(dir, "builder-bed.m4a");
  writeFileSync(out, puts.get("/put/builder.mp4") ?? Buffer.alloc(0));
  writeFileSync(bedFile, bed);
  // The LUTs: the inverting one gives the opposite of the identity one, per channel (both go through the same conversion).
  const mid = (t: number) => { const f = rgbFrame(out, t); const i = (960 * 1080 + 540) * 3; return [f[i], f[i + 1], f[i + 2]]; };
  const id = mid(0.5);
  const inv = mid(1.5);
  check("luts: identity keeps the blue, inverting gives its opposite", id[2] > id[0] + 40 && inv[0] > inv[2] + 40 && id.every((v, k) => Math.abs(v + inv[k] - 255) < 20), `${id} vs ${inv}`);
  // The bed file: AAC m4a of the cut's length, 440 Hz (it starts 5 s in), 6 dB down, fading out over the last second; the cut has the same bed.
  const a = probe(bedFile, "stream=codec_name,sample_rate,channels:format=duration", "a:0");
  check("bed output: AAC 48 kHz stereo m4a as long as the cut", a.streams[0]?.codec_name === "aac" && a.streams[0].sample_rate === "48000" && a.streams[0].channels === 2 && Math.abs(Number(a.format.duration) - 2) < 0.1, JSON.stringify(a));
  const pcm = decodeAudio(bedFile);
  const first = { p440: tonePower(pcm, 440, 0.1, 0.8), p220: tonePower(pcm, 220, 0.1, 0.8) };
  const ref = tonePower(decodeAudio(join(dir, "bed2.m4a")), 440, 6, 6.7);
  check("bed output: the bed starts 5 s in (440 Hz, no 220 Hz)", first.p440 > 1e-6 && first.p220 < first.p440 * 0.01, JSON.stringify(first));
  check("bed output: gain -6 dB (about a quarter of the power)", first.p440 / ref > 0.18 && first.p440 / ref < 0.34, `${(10 * Math.log10(first.p440 / ref)).toFixed(1)} dB`);
  check("bed output: fades out over the last second", tonePower(pcm, 440, 1.6, 1.95) < first.p440 * 0.35, `${tonePower(pcm, 440, 1.6, 1.95)} vs ${first.p440}`);
  check("the cut itself has the same bed", tonePower(decodeAudio(out), 440, 0.1, 0.8) > 1e-6 && tonePower(decodeAudio(out), 220, 0.1, 0.8) < first.p440 * 0.01);
  // The sheets: JPEG, 216x384 frames tiled; sheet 1 is 2x2 with blue on top and orange below.
  const dims = (n: number) => { const f = join(dir, `sheet-${n}.jpg`); writeFileSync(f, puts.get(`/put/sheet-${n}.jpg`) ?? Buffer.alloc(0)); return { f, s: probe(f, "stream=codec_name,width,height", "v:0").streams[0] }; };
  const s1 = dims(1);
  const s2 = dims(2);
  check("sheets: 2x2 (432x768) and 3x1 (648x384) JPEGs", s1.s.codec_name === "mjpeg" && s1.s.width === 432 && s1.s.height === 768 && s2.s.width === 648 && s2.s.height === 384, JSON.stringify([s1.s, s2.s]));
  const px = execFileSync("ffmpeg", ["-v", "error", "-i", s1.f, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { maxBuffer: 16 * 1024 * 1024 });
  const at = (x: number, y: number) => { const i = (y * 432 + x) * 3; return [px[i], px[i + 1], px[i + 2]]; };
  check("sheets: frames in the order of the times (blue, blue / orange, orange)", at(100, 100)[2] > at(100, 100)[0] && at(324, 100)[2] > at(324, 100)[0] && at(100, 484)[0] > at(100, 484)[2] && at(324, 484)[0] > at(324, 484)[2], JSON.stringify([at(100, 100), at(324, 484)]));

  // ---- transcribe, the container's half: a small mono mp3 of the range and its volume; Workers AI is not available here ----
  const t = await runJob({ kind: "transcribe", jobId: "e2e-transcribe-01", owner: "e2e", source: { url: src("vert.mp4"), in: 1, dur: 3 }, language: "en" }, { tmpRoot: dir }) as TranscribeResult;
  check("transcribe: ok, 3 s of audio, volume measured", t.ok && t.hasAudio && Math.abs(t.seconds - 3) < 0.2 && typeof t.meanDb === "number" && typeof t.maxDb === "number" && (t.maxDb as number) < 0, JSON.stringify({ ...t, audioBase64: undefined }));
  const mp3 = join(dir, "t.mp3");
  writeFileSync(mp3, Buffer.from(t.audioBase64 ?? "", "base64"));
  const m = probe(mp3, "stream=codec_name,sample_rate,channels,bit_rate", "a:0").streams[0];
  check("transcribe: mono 16 kHz mp3 at 32 kbit/s holding the 1000 Hz tone", m?.codec_name === "mp3" && m.sample_rate === "16000" && m.channels === 1 && Math.abs(Number(m.bit_rate) - 32000) < 4000 && tonePower(decodeAudio(mp3), 1000, 0.3, 2.5) > 1e-6, JSON.stringify(m));
  const none = await runJob({ kind: "transcribe", jobId: "e2e-transcribe-02", owner: "e2e", source: { url: src("flat.mp4"), in: 0 }, language: "en" }, { tmpRoot: dir }) as TranscribeResult;
  check("transcribe: a clip with no audio stream says so and holds no audio", none.ok && !none.hasAudio && none.seconds === 0 && none.meanDb === null && !none.audioBase64, JSON.stringify(none));
  const late = await runJob({ kind: "transcribe", jobId: "e2e-transcribe-03", owner: "e2e", source: { url: src("vert.mp4"), in: 50, dur: 3 }, language: "en" }, { tmpRoot: dir }) as TranscribeResult | { ok: false; error: string };
  check("transcribe: a range past the end is ok with no audio", late.ok && !late.hasAudio && late.seconds === 0, JSON.stringify({ ...late, audioBase64: undefined }));
  // What the runner does next, with whisper's answer stubbed: only the transcript is concluded and sent.
  const final = cleanResult({ ...t, ...mapWhisper({ text: " Hi there", segments: [{ start: 0.2, end: 1, text: " Hi there", words: [{ word: " Hi", start: 0.2, end: 0.5 }, { word: " there", start: 0.5, end: 1 }] }] }) });
  const tBody = callbackBody({ jobId: "e2e-transcribe-01", kind: "transcribe" }, final);
  check("transcribe: the concluded body has the transcript and never the audio", /"text":"Hi there","segments":\[\{"from":0.2,"to":1,"text":"Hi there","words":\[\{"word":"Hi"/.test(tBody) && !tBody.includes(t.audioBase64 ?? "?") && !("audioBase64" in JSON.parse(tBody)), tBody.slice(0, 200));
}

async function main(): Promise<void> {
  makeSources();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const src = (name: string) => `${base}/src/${name}`;
  const callbackUrl = `${base}/callback`;
  if (ONLY_BUILDER) return builderChecks(runAndCallback, base, src, callbackUrl);

  // ---- render: four shots, a bed, one shot with its own sound ----
  const clips = [
    { url: src("hdr.mov"), in: 0.5, dur: 2, speed: 1, cropX: 0.3, sound: false }, // 60 frames, 0.0 to 2.0 s
    { url: src("vert.mp4"), in: 1, dur: 3, speed: 1.5, cropX: null, sound: true }, // 60 frames, 2.0 to 4.0 s, own sound
    { url: src("side.mp4"), in: 0, dur: 1, speed: 1, cropX: null, sound: false }, // 30 frames, 4.0 to 5.0 s
    { url: src("hdr.mov"), in: 0, dur: 3.6, speed: 40, cropX: null, sound: false }, // 3 frames; keyframes only decode nothing here: falls back
    { url: src("vert.mp4"), in: 0, dur: 3, speed: 30, cropX: null, sound: false }, // 3 frames, keyframes only
  ];
  const expectedFrames = 60 + 60 + 30 + 3 + 3;
  const render = await runAndCallback({
    kind: "render", jobId: "e2e-render-0001", clips, audio: { url: src("bed.mp4") },
    output: { url: `${base}/put/render.mp4`, contentType: "video/mp4" }, callbackUrl,
  });
  check("render: ok", render.result.ok, render.result.ok ? `${render.result.seconds}s, ${render.result.computeSeconds}s compute` : (render.result as { error: string }).error);
  const outFile = join(dir, "render-out.mp4");
  writeFileSync(outFile, puts.get("/put/render.mp4") ?? Buffer.alloc(0));
  if (render.result.ok) {
    const v = probe(outFile, "stream=codec_name,profile,width,height,r_frame_rate,pix_fmt,color_space,color_primaries,color_transfer", "v:0");
    const s = v.streams[0];
    check("render: H.264 high, 1080x1920, 30 fps", s.codec_name === "h264" && s.profile === "High" && s.width === 1080 && s.height === 1920 && s.r_frame_rate === "30/1", JSON.stringify([s.profile, s.width, s.height, s.r_frame_rate]));
    check("render: yuv420p, bt709 tags", s.pix_fmt === "yuv420p" && s.color_space === "bt709" && s.color_primaries === "bt709" && s.color_transfer === "bt709", JSON.stringify([s.pix_fmt, s.color_space, s.color_primaries, s.color_transfer]));
    const counted = sh("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", outFile]).trim();
    check(`render: exactly ${expectedFrames} frames`, counted === String(expectedFrames), `counted ${counted}`);
    const a = probe(outFile, "stream=codec_name,sample_rate,channels", "a:0").streams[0];
    check("render: AAC 48 kHz stereo", a?.codec_name === "aac" && a.sample_rate === "48000" && a.channels === 2, JSON.stringify(a));
    const dur = Number(probe(outFile, "format=duration").format.duration);
    check("render: length is frames / 30", Math.abs(dur - expectedFrames / 30) < 0.1, `${dur}s`);
    const meta = probe(outFile, "format_tags:stream_tags");
    check("render: metadata stripped", metadataStripped(meta), JSON.stringify(meta));
    check("render: faststart (moov before mdat)", faststart(outFile));
    check("render: no x264 version string in the file", !readFileSync(outFile).includes("x264 - core"));

    const pcm = decodeAudio(outFile);
    const win = (from: number, to: number) => ({ p220: tonePower(pcm, 220, from, to), p1000: tonePower(pcm, 1000, from, to), p1500: tonePower(pcm, 1500, from, to), p330: tonePower(pcm, 330, from, to) });
    const before = win(0.4, 1.8);
    const inside = win(2.3, 3.7);
    const after = win(4.2, 5.0);
    check("audio: bed (220 Hz) alone before the sound shot", before.p220 > 1e-6 && before.p1000 < before.p220 * 0.01, JSON.stringify(before));
    check("audio: the shot's own 1000 Hz tone is at 2.0 to 4.0 s, pitch kept at speed 1.5", inside.p1000 > inside.p220 * 3 && inside.p1000 > inside.p1500 * 100, JSON.stringify(inside));
    check("audio: the bed is lowered under it (about 8 dB)", inside.p220 < before.p220 * 0.45 && inside.p220 > before.p220 * 0.1, `${(10 * Math.log10(inside.p220 / before.p220)).toFixed(1)} dB`);
    check("audio: bed alone again after it", after.p220 > before.p220 * 0.5 && after.p1000 < after.p220 * 0.01, JSON.stringify(after));
    check("audio: a shot without sound:true does not leak its own audio (330 Hz)", before.p330 < before.p220 * 0.01 && after.p330 < after.p220 * 0.01);
    check("audio: no tone starts before 2.0 s (position on the timeline)", win(1.0, 1.9).p1000 < before.p220 * 0.01 && win(4.1, 5.0).p1000 < before.p220 * 0.01);

    // Ranged reads: ffmpeg seeked into the sources with Range requests.
    const h = stats.get("/src/hdr.mov");
    check("sources were read with Range requests", !!h && h.ranged > 0, JSON.stringify(h));
    // Pictures: the HDR shot is tonemapped (not washed out), the crop took the left of the landscape clip, rotation honoured.
    const gray = (t: number): Buffer => execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", outFile, "-frames:v", "1", "-vf", "scale=8:8:flags=area,format=gray", "-f", "rawvideo", "pipe:1"]);
    check("picture: shots are not black", [0.5, 1.5, 3, 4.5].every((t) => gray(t).reduce((a, x) => a + x, 0) / 64 > 20));
    // The sideways clip (a left-to-right gradient stored rotated): after rotation the gradient runs down the frame, so rows differ and columns do not.
    const g = gray(4.5);
    const spread = (get: (i: number, j: number) => number) => Math.max(...Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => get(i, j))).map((row) => Math.max(...row) - Math.min(...row)));
    check("picture: rotation metadata honoured (the gradient runs down the frame)", spread((i, j) => g[j * 8 + i]) > 3 * spread((i, j) => g[i * 8 + j]), `down the frame it changes by ${spread((i, j) => g[j * 8 + i])}, across by ${spread((i, j) => g[i * 8 + j])}`);
  }
  const rBody = JSON.parse(render.body);
  check("render callback body has the contract's keys", ["jobId", "kind", "ok", "seconds", "sizeBytes", "width", "height", "computeSeconds", "text", "voice"].every((k) => k in rBody) && rBody.text === false && rBody.voice === false && rBody.kind === "render" && rBody.width === 1080 && rBody.height === 1920 && rBody.sizeBytes === puts.get("/put/render.mp4")?.length, render.body);

  // ---- render with no bed and no sound shots: a silent AAC track ----
  const quiet = await runAndCallback({ kind: "render", jobId: "e2e-render-0002", clips: [clips[2]], audio: null, output: { url: `${base}/put/quiet.mp4`, contentType: "video/mp4" }, callbackUrl });
  writeFileSync(join(dir, "quiet-out.mp4"), puts.get("/put/quiet.mp4") ?? Buffer.alloc(0));
  const qa = quiet.result.ok ? probe(join(dir, "quiet-out.mp4"), "stream=codec_name,channels,sample_rate", "a:0").streams[0] : null;
  check("silent render: AAC track present", qa?.codec_name === "aac" && qa.channels === 2 && qa.sample_rate === "48000", JSON.stringify(qa));
  if (quiet.result.ok) {
    const peak = decodeAudio(join(dir, "quiet-out.mp4")).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    check("silent render: the track is silent", peak < 0.001, `peak ${peak}`);
  }

  // ---- render with opening text and a voice-over ----
  // Two grey shots (a left-to-right gradient, so any yellow pixel is text): 1.5 s each, text for 2.5 s so it runs into the second shot.
  const flat = [
    { url: src("side.mp4"), in: 0, dur: 1.5, speed: 1, cropX: null, sound: false },
    { url: src("side.mp4"), in: 1, dur: 1.5, speed: 1, cropX: null, sound: false },
  ];
  const textJob = await runAndCallback({
    kind: "render", jobId: "e2e-render-0004", clips: flat, audio: { url: src("bed.mp4") },
    text: { value: "Day one\nHELLO", seconds: 2.5, x: 50, y: 40 }, voice: { url: src("voice.webm") },
    output: { url: `${base}/put/text.mp4`, contentType: "video/mp4" }, callbackUrl,
  });
  check("text render: ok", textJob.result.ok, textJob.result.ok ? `${textJob.result.seconds}s` : (textJob.result as { error: string }).error);
  const textFile = join(dir, "text-out.mp4");
  writeFileSync(textFile, puts.get("/put/text.mp4") ?? Buffer.alloc(0));
  if (textJob.result.ok) {
    const counted = sh("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", textFile]).trim();
    check("text render: exactly 90 frames", counted === "90", `counted ${counted}`);
    const rgb = (t: number): Buffer => execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", textFile, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { maxBuffer: 64 * 1024 * 1024 });
    /** Pixels near #E3A838: their count, centroid, and the rows they sit on. */
    const yellow = (t: number) => {
      const b = rgb(t);
      let n = 0, sx = 0, sy = 0;
      const rows = new Map<number, number>();
      for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) {
        const i = (y * 1080 + x) * 3;
        if (Math.abs(b[i] - 0xe3) < 40 && Math.abs(b[i + 1] - 0xa8) < 40 && Math.abs(b[i + 2] - 0x38) < 50) {
          n++; sx += x; sy += y; rows.set(y, (rows.get(y) ?? 0) + 1);
        }
      }
      return { n, cx: n ? sx / n : 0, cy: n ? sy / n : 0, rows: [...rows.keys()].sort((a, c) => a - c) };
    };
    const inside = yellow(1.0);
    const clusters = inside.rows.reduce<number[][]>((acc, r) => (acc.length && r - acc[acc.length - 1][acc[acc.length - 1].length - 1] <= 4 ? acc[acc.length - 1].push(r) : acc.push([r]), acc), []);
    check("text: yellow #E3A838 pixels at 1.0 s", inside.n > 3000, `${inside.n} pixels`);
    check("text: centred on x 50% and y 40%", Math.abs(inside.cx - 540) < 20 && Math.abs(inside.cy - 768) < 60, `centroid ${inside.cx.toFixed(0)},${inside.cy.toFixed(0)}`);
    check("text: two lines", clusters.length === 2, `${clusters.length} bands of rows`);
    // HELLO has a flat bottom: its ink ends within a few pixels of the baseline (see src/text.ts).
    const baseline2 = clusters[1]?.[clusters[1].length - 1] ?? 0;
    check("text: second line's baseline where text.ts puts it", Math.abs(baseline2 - 842) <= 3, `ink ends at row ${baseline2}`);
    check("text: still shown in the second shot (window offset by its start) at 2.2 s", yellow(2.2).n > 3000);
    check("text: gone after the window at 2.7 s", yellow(2.7).n === 0, `${yellow(2.7).n} pixels`);
    if (process.env.E2E_FRAME_OUT) ff("-ss", "1.0", "-i", textFile, "-frames:v", "1", "-q:v", "2", process.env.E2E_FRAME_OUT);

    const pcm = decodeAudio(textFile);
    const during = { p700: tonePower(pcm, 700, 0.3, 1.7), p220: tonePower(pcm, 220, 0.3, 1.7) };
    const later = { p700: tonePower(pcm, 700, 2.3, 2.9), p220: tonePower(pcm, 220, 2.3, 2.9) };
    check("voice: the 700 Hz tone plays from 0 and is over after its 2 s (the rest is padded with silence)", during.p700 > 1e-5 && later.p700 < during.p700 * 0.01, JSON.stringify({ during: during.p700, later: later.p700 }));
    check("voice: the bed (220 Hz) drops under it and comes back", during.p220 < later.p220 * 0.5 && later.p220 > 1e-6, `${(10 * Math.log10(during.p220 / later.p220)).toFixed(1)} dB under the voice`);
    check("text render: AAC 48 kHz stereo, length 3 s", (() => {
      const a = probe(textFile, "stream=codec_name,sample_rate,channels", "a:0").streams[0];
      return a?.codec_name === "aac" && a.sample_rate === "48000" && a.channels === 2 && Math.abs(Number(probe(textFile, "format=duration").format.duration) - 3) < 0.1;
    })());
    const tBody = JSON.parse(textJob.body);
    check("text render callback says text: true, voice: true, in the house look", tBody.ok === true && tBody.text === true && tBody.voice === true && tBody.captions === false && tBody.textSizePct === 7 && tBody.textColor === "#E3A838" && tBody.textWidthPct === 88 && tBody.captionsWidthPct === null && Object.keys(tBody).slice(-8).join() === "computeSeconds,text,voice,captions,textSizePct,textColor,textWidthPct,captionsWidthPct", textJob.body);

    // The same job spelling out today's size, colour and line width renders the very same frames: absent fields mean today's look.
    const explicit = await runAndCallback({
      kind: "render", jobId: "e2e-render-0005", clips: flat, audio: { url: src("bed.mp4") },
      text: { value: "Day one\nHELLO", seconds: 2.5, x: 50, y: 40, sizePct: 7, widthPct: 88, color: "#E3A838" }, voice: { url: src("voice.webm") },
      output: { url: `${base}/put/text-explicit.mp4`, contentType: "video/mp4" }, callbackUrl,
    });
    const explicitFile = join(dir, "text-explicit.mp4");
    writeFileSync(explicitFile, puts.get("/put/text-explicit.mp4") ?? Buffer.alloc(0));
    check("text render: a job without size, colour and width draws frame for frame what one with 7, #E3A838 and 88 draws", explicit.result.ok && frameHashes(textFile) === frameHashes(explicitFile));
  }

  // ---- render with a larger white opening text and a near-black caption over two blue shots ----
  const blue = [
    { url: src("blue.mp4"), in: 0, dur: 1, speed: 1, cropX: null, sound: false }, // 0.0 to 1.0 s
    { url: src("blue.mp4"), in: 1, dur: 1, speed: 1, cropX: null, sound: false }, // 1.0 to 2.0 s
  ];
  const styled = await runAndCallback({
    kind: "render", jobId: "e2e-render-0006", clips: blue, audio: null,
    text: { value: "BIG", seconds: 1.5, x: 50, y: 30, sizePct: 12, color: "#FFFFFF" },
    // One caption across the cut between the two shots, one after the cut (never drawn), one with characters ffmpeg could misread.
    captions: { lines: [{ from: 0.8, to: 1.6, text: "IT'S 100%: YES, GO \\ OK" }, { from: 5, to: 6, text: "never" }], y: 75, sizePct: 6, color: "#111111" },
    output: { url: `${base}/put/styled.mp4`, contentType: "video/mp4" }, callbackUrl,
  });
  check("styled render: ok", styled.result.ok, styled.result.ok ? `${styled.result.seconds}s` : (styled.result as { error: string }).error);
  const styledFile = join(dir, "styled-out.mp4");
  writeFileSync(styledFile, puts.get("/put/styled.mp4") ?? Buffer.alloc(0));
  if (styled.result.ok) {
    const white = (t: number) => pixels(styledFile, t, (r, g, b) => r > 215 && g > 215 && b > 215);
    const dark = (t: number) => pixels(styledFile, t, (r, g, b) => r < 45 && g < 45 && b < 45);
    const big = white(0.4);
    // 12% of 1080 = 130 px: capital letters about 0.72 of that tall; "BIG" advances 130 * 1.778 = 231 px in Helvetica metrics (its ink a little less).
    check("styled: white text at 0.4 s, centred on x 50% and y 30%", big.n > 4000 && Math.abs(big.cx - 540) < 25 && Math.abs(big.cy - 576) < 40, `${big.n} pixels, centroid ${big.cx.toFixed(0)},${big.cy.toFixed(0)}`);
    check("styled: the text is the larger size (ink about 94 px tall, about 231 px wide)", big.h > 80 && big.h < 110 && big.w > 185 && big.w < 245, `ink box ${big.w}x${big.h}`);
    check("styled: no yellow anywhere (the colour was not ignored)", pixels(styledFile, 0.4, (r, g, b) => Math.abs(r - 0xe3) < 30 && Math.abs(g - 0xa8) < 30 && Math.abs(b - 0x38) < 40).n === 0);
    check("styled: no caption before its window (0.5 s)", dark(0.5).n === 0, `${dark(0.5).n} pixels`);
    const inA = dark(0.9);
    const inB = dark(1.4);
    check("styled: the caption shows at 0.9 s in the first shot, centred at y 75%", inA.n > 1500 && Math.abs(inA.cx - 540) < 25 && Math.abs(inA.cy - 1440) < 40, `${inA.n} pixels, centroid ${inA.cx.toFixed(0)},${inA.cy.toFixed(0)}`);
    check("styled: and still at 1.4 s in the second shot (window moved by the shot's start)", inB.n > 1500 && Math.abs(inB.cy - 1440) < 40, `${inB.n} pixels`);
    check("styled: the caption is gone after its window (1.8 s)", dark(1.8).n === 0, `${dark(1.8).n} pixels`);
    check("styled: the opening text is gone after its 1.5 s (1.8 s)", white(1.8).n === 0, `${white(1.8).n} pixels`);
    const sBody = JSON.parse(styled.body);
    check("styled render callback confirms captions, size 12 and #FFFFFF", sBody.text === true && sBody.captions === true && sBody.textSizePct === 12 && sBody.textColor === "#FFFFFF", styled.body);
    if (process.env.E2E_FRAME_OUT) ff("-ss", "1.0", "-i", styledFile, "-frames:v", "1", "-q:v", "2", process.env.E2E_FRAME_OUT.replace(/(\.\w+)?$/, "-styled$1"));
  }

  // ---- the same opening text and caption at the usual width and in a narrow box: fewer words per line, so narrower and taller ----
  const boxed = async (name: string, widths: { text?: number; captions?: number }) => {
    const r = await runAndCallback({
      kind: "render", jobId: `e2e-width-${name}`, clips: [blue[0]], audio: null,
      text: { value: "HELLO THERE", seconds: 1, x: 50, y: 30, ...(widths.text ? { widthPct: widths.text } : {}) },
      captions: { lines: [{ from: 0, to: 1, text: "WE POURED THE WHOLE SLAB IN ONE DAY" }], y: 75, sizePct: 6, color: "#111111", ...(widths.captions ? { widthPct: widths.captions } : {}) },
      output: { url: `${base}/put/width-${name}.mp4`, contentType: "video/mp4" }, callbackUrl,
    });
    const file = join(dir, `width-${name}.mp4`);
    writeFileSync(file, puts.get(`/put/width-${name}.mp4`) ?? Buffer.alloc(0));
    const yellowInk = (r0: number, g: number, b: number) => Math.abs(r0 - 0xe3) < 40 && Math.abs(g - 0xa8) < 40 && Math.abs(b - 0x38) < 50;
    return { r, body: JSON.parse(r.body), text: pixels(file, 0.5, yellowInk), caption: pixels(file, 0.5, (r0, g, b) => r0 < 45 && g < 45 && b < 45) };
  };
  const wideBox = await boxed("wide", {});
  const narrowBox = await boxed("narrow", { text: 30, captions: 40 });
  check("width: both renders ok", wideBox.r.result.ok && narrowBox.r.result.ok);
  if (wideBox.r.result.ok && narrowBox.r.result.ok) {
    const t = `wide ${wideBox.text.w}x${wideBox.text.h}, narrow ${narrowBox.text.w}x${narrowBox.text.h}`;
    // "HELLO THERE" is 536 px at 76 px: one line at 950 px, two at 324 px.
    check("width: the opening text in a 30% box is narrower and taller (two lines)", narrowBox.text.w < wideBox.text.w * 0.7 && narrowBox.text.h > wideBox.text.h * 1.8 && narrowBox.text.w <= 324, t);
    check("width: and still centred on x 50%", Math.abs(narrowBox.text.cx - 540) < 25 && Math.abs(wideBox.text.cx - 540) < 25, t);
    const c = `wide ${wideBox.caption.w}x${wideBox.caption.h}, narrow ${narrowBox.caption.w}x${narrowBox.caption.h}`;
    check("width: the caption in a 40% box is narrower and taller", narrowBox.caption.w < wideBox.caption.w * 0.75 && narrowBox.caption.h > wideBox.caption.h * 1.5 && narrowBox.caption.w <= 432, c);
    check("width: the callbacks echo the widths applied (88 when the job did not say)", wideBox.body.textWidthPct === 88 && wideBox.body.captionsWidthPct === 88 && narrowBox.body.textWidthPct === 30 && narrowBox.body.captionsWidthPct === 40, `${wideBox.r.body} ${narrowBox.r.body}`);
  }

  // ---- a voice-over that cannot be used fails the job before anything is cut ----
  for (const [name, voice, want] of [["no sound", "flat.mp4", "The voice-over recording has no sound."], ["missing", "nothing.webm", "The voice-over recording could not be read."]] as const) {
    const r = await runAndCallback({ kind: "render", jobId: `e2e-voice-${name.replace(" ", "")}`, clips: [flat[0]], audio: null, voice: { url: src(voice) }, output: { url: `${base}/put/never.mp4`, contentType: "video/mp4" }, callbackUrl });
    check(`voice (${name}): the job fails with a plain sentence`, !r.result.ok && r.result.error === want, JSON.stringify(r.result));
  }

  await builderChecks(runAndCallback, base, src, callbackUrl);

  // ---- render that fails: an unreachable clip -> ok:false, one plain sentence, no link ----
  const failed = await runAndCallback({ kind: "render", jobId: "e2e-render-0003", clips: [{ url: src("missing.mov"), in: 0, dur: 1, speed: 1, cropX: null, sound: false }], audio: null, output: { url: `${base}/put/never.mp4`, contentType: "video/mp4" }, callbackUrl });
  const fBody = JSON.parse(failed.body);
  check("failed render: ok false, short sentence, no link", fBody.ok === false && typeof fBody.error === "string" && fBody.error.length < 200 && !/https?:|127\.0\.0\.1/.test(fBody.error), failed.body);
  check("failed render: nothing was uploaded", !puts.has("/put/never.mp4"));

  // ---- proxy: the 4K HDR clip, and the sideways clip ----
  const proxy = await runAndCallback({ kind: "proxy", jobId: "e2e-proxy-0001", source: { url: src("hdr.mov") }, output: { url: `${base}/put/proxy.mp4`, contentType: "video/mp4" }, callbackUrl });
  const proxyFile = join(dir, "proxy-out.mp4");
  writeFileSync(proxyFile, puts.get("/put/proxy.mp4") ?? Buffer.alloc(0));
  if (proxy.result.ok) {
    const s = probe(proxyFile, "stream=codec_name,profile,width,height,r_frame_rate,pix_fmt,color_space,color_primaries,color_transfer", "v:0").streams[0];
    check("proxy: H.264 main, long edge 960, even sizes", s.codec_name === "h264" && s.profile === "Main" && s.width === 960 && s.height === 540, JSON.stringify([s.profile, s.width, s.height]));
    check("proxy: SDR bt709 yuv420p, at most 30 fps", s.pix_fmt === "yuv420p" && s.color_space === "bt709" && s.color_transfer === "bt709" && eval(s.r_frame_rate) <= 30, JSON.stringify([s.pix_fmt, s.color_space, s.color_transfer, s.r_frame_rate]));
    const k = keyframeGaps(proxyFile);
    check("proxy: a keyframe every 15 frames", k.first === 0 && k.maxGap <= 15 && k.count >= 8, JSON.stringify(k));
    const a = probe(proxyFile, "stream=codec_name,bit_rate,channels", "a:0").streams[0];
    check("proxy: AAC about 96k", a?.codec_name === "aac" && Number(a.bit_rate) > 60000 && Number(a.bit_rate) < 130000, JSON.stringify(a));
    check("proxy: faststart, no metadata", faststart(proxyFile) && metadataStripped(probe(proxyFile, "format_tags:stream_tags")), JSON.stringify(probe(proxyFile, "format_tags:stream_tags")));
    const pBody = JSON.parse(proxy.body);
    check("proxy callback body has the contract's keys", pBody.kind === "proxy" && pBody.width === 960 && pBody.height === 540 && pBody.sizeBytes === puts.get("/put/proxy.mp4")?.length && "computeSeconds" in pBody, proxy.body);
  } else check("proxy: ok", false, proxy.result.error);
  const side = await runAndCallback({ kind: "proxy", jobId: "e2e-proxy-0002", source: { url: src("side.mp4") }, output: { url: `${base}/put/side.mp4`, contentType: "video/mp4" }, callbackUrl });
  check("proxy: rotation applied (sideways clip comes out 540x960)", side.result.ok && side.result.width === 540 && side.result.height === 960, JSON.stringify(side.result));

  // ---- the callbacks: signature = hex HMAC-SHA256(raw body, secret) in X-Nekter-Signature ----
  check("callbacks: every one verifies", callbacks.length >= 5 && callbacks.every((c) => c.signature === createHmac("sha256", SECRET).update(c.raw, "utf8").digest("hex")), `${callbacks.length} received`);
  check("callbacks: a wrong secret does not verify", callbacks[0].signature !== createHmac("sha256", "other").update(callbacks[0].raw, "utf8").digest("hex"));
  check("callbacks: none holds a link or a secret", callbacks.every((c) => !/https?:\/\/|local-e2e-secret/.test(c.raw)));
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
