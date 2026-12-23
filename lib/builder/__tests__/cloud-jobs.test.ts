/**
 * Cloud jobs for builders (lib/builder): what is refused at the boundary, the job bodies sent to the render service
 * (keys, presigned links, owner, report sheets, hook and captions), transcription sources, and how a polled job is shown.
 * In-memory database; R2 and the render service are mocked.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`),
  headObject: vi.fn(async (_key: string): Promise<{ size: number; contentType: string | null; etag: string | null } | null> => ({ size: 5000, contentType: null, etag: null })),
  putObjectText: vi.fn(async (_key: string, _body: string, _type: string) => undefined),
  getObjectText: vi.fn(async (_key: string): Promise<string | null> => null),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const worker = vi.hoisted(() => ({
  posts: [] as Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }>,
  postStatus: 202,
  postText: "",
  get: { status: 200, body: {} as unknown },
  gets: [] as string[],
  puts: [] as Array<{ url: string; size: number }>,
  track: { status: 200, bytes: new Uint8Array([1, 2, 3, 4]) },
}));
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  if (url.startsWith("https://audiocdn.")) return new Response(worker.track.status === 200 ? worker.track.bytes : null, { status: worker.track.status });
  if (init?.method === "PUT") {
    worker.puts.push({ url, size: (init.body as Uint8Array).byteLength });
    return new Response(null, { status: 200 });
  }
  if (init?.method === "POST") {
    worker.posts.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    return new Response(worker.postText || null, { status: worker.postStatus });
  }
  worker.gets.push(url);
  return new Response(JSON.stringify(worker.get.body), { status: worker.get.status });
});

import { getCloudJob, finishedRender } from "../job-state";
import { startAudioUpload, startPreviewRender, startTranscribe, type BuilderScope, type PreviewInput } from "../cloud-jobs";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let clip: string;
const scopeOf = (s: Seeded): BuilderScope => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug, userId: s.user.userId });
const prefix = (s: Seeded) => `builder/${s.workspaceId}/${s.brandId}/`;
async function libraryVideo(s: { workspaceId: string }, brandId: string, over: Partial<typeof schema.assets.$inferInsert> = {}): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({ id, brandId, kind: "video", label: "Wide shot", storageUrl: `r2://ws/${s.workspaceId}/library/${id}-a.mov`, durationSec: 10, ...over });
  return id;
}
const shots = () => [{ asset_id: clip, in: 0, dur: 3, speed: 1 }, { asset_id: clip, in: 4, dur: 6, speed: 2, crop_x: 0.25, sound: true }];
const preview = (over: Partial<PreviewInput> = {}): PreviewInput => ({ clips: shots(), ...over });
const refusal = async (p: Promise<unknown>) => ((await p.then(() => null, (e: Error) => e)) as Error | null)?.message;
const lastPost = () => worker.posts[worker.posts.length - 1];

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  clip = await libraryVideo(a, a.brandId);
  vi.clearAllMocks();
  worker.posts.length = 0;
  worker.gets.length = 0;
  worker.puts.length = 0;
  worker.track = { status: 200, bytes: new Uint8Array([1, 2, 3, 4]) };
  worker.postStatus = 202;
  worker.postText = "";
  worker.get = { status: 200, body: {} };
  process.env.CF_RENDER_URL = "https://render.test";
  r2.headObject.mockImplementation(async () => ({ size: 5000, contentType: null, etag: null }));
  r2.getObjectText.mockImplementation(async () => null);
});

describe("start_audio_upload", () => {
  it("opens a link under this brand's builder prefix", async () => {
    const r = await startAudioUpload(scopeOf(a), { contentType: "audio/mp4", sizeBytes: 1_000_000 });
    expect(r.audioId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.uploadUrl).toBe(`https://r2.test/put/${prefix(a)}audio/${r.audioId}.m4a?exp=3600`);
    expect(r.uploadHeaders).toEqual({ "Content-Type": "audio/mp4" });
  });

  it("refuses other types and files over 50 MB in plain words", async () => {
    expect(await refusal(startAudioUpload(scopeOf(a), { contentType: "video/mp4", sizeBytes: 10 }))).toMatch(/audio\/mp4 \(\.m4a\), audio\/mpeg/);
    expect(await refusal(startAudioUpload(scopeOf(a), { contentType: "audio/wav", sizeBytes: 51 * 1024 * 1024 }))).toMatch(/over 50 MB/);
    expect(await refusal(startAudioUpload(scopeOf(a), { contentType: "audio/wav", sizeBytes: 0 }))).toMatch(/size in bytes/);
  });
});

describe("render_preview: what is refused", () => {
  it("says so while cloud rendering is not set up, and sends nothing", async () => {
    delete process.env.CF_RENDER_URL;
    expect(await refusal(startPreviewRender(scopeOf(a), preview()))).toMatch(/Cloud rendering is not set up/);
    expect(worker.posts).toHaveLength(0);
  });

  it("treats another brand's, another organization's and archived footage like a missing one", async () => {
    const partner = await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc");
    const otherBrand = await libraryVideo(a, partner.allowedBrandId);
    const otherWorkspace = await libraryVideo(b, b.brandId);
    const archived = await libraryVideo(a, a.brandId, { archived: true });
    for (const id of [otherBrand, otherWorkspace, archived, crypto.randomUUID()]) {
      expect(await refusal(startPreviewRender(scopeOf(a), preview({ clips: [{ asset_id: id, in: 0, dur: 2, speed: 1 }] })))).toMatch(/Clip 1 names asset .* not a video in this brand's library/);
    }
    expect(worker.posts).toHaveLength(0);
  });

  it("refuses a grade that is not on the list, naming the list", async () => {
    const msg = await refusal(startPreviewRender(scopeOf(a), preview({ clips: [{ asset_id: clip, in: 0, dur: 2, speed: 1 }, { asset_id: clip, in: 0, dur: 2, speed: 1, lut: "../../etc/passwd" }] })));
    expect(msg).toMatch(/^Clip 2: lut must be one of dji-dlogm-to-rec709, dji-mavic4pro-dlog-to-rec709, nikon-nlog-to-rec709/);
  });

  it("refuses a shot past the end of its video and a cut with no clips", async () => {
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ clips: [{ asset_id: clip, in: 20, dur: 2, speed: 1 }] })))).toMatch(/^Clip 1/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ clips: [] })))).toMatch(/at least one clip/);
  });

  it("refuses music with both or neither source, and levels out of range", async () => {
    const id = crypto.randomUUID();
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ music: { recordingId: id, audioId: id } })))).toMatch(/exactly one of recording_id/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ music: { start: 3 } })))).toMatch(/exactly one of recording_id/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ music: { audioId: id, gainDb: 12 } })))).toBe("gain_db is -30 to 6.");
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ music: { audioId: id, fadeOut: 9 } })))).toBe("fade_out is 0 to 5 seconds.");
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ music: { audioId: id, start: 4000 } })))).toMatch(/start is 0 to 3600/);
  });

  it("refuses an audio id with no file behind it, or one that is not a uuid", async () => {
    r2.headObject.mockImplementation(async () => null);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ voice: { audioId: crypto.randomUUID() } })))).toMatch(/No audio has arrived/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ voice: { audioId: "nope" } })))).toMatch(/audio_id must be the audio_id start_audio_upload returned/);
    expect(worker.posts).toHaveLength(0);
  });

  it("only looks for uploaded audio inside this brand's own prefix", async () => {
    const id = crypto.randomUUID();
    await startPreviewRender(scopeOf(a), preview({ voice: { audioId: id } }));
    const asked = r2.headObject.mock.calls.map(([k]) => k);
    expect(asked.length).toBeGreaterThan(0);
    for (const k of asked) expect(k.startsWith(prefix(a))).toBe(true);
  });

  it("checks the hook, the captions and the cover with the finish_cut_upload rules", async () => {
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ hook: { hook_seconds: 3 } })))).toMatch(/go with hook/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ hook: { hook: "Hi", hook_color: "pink" } })))).toMatch(/hook_color must be one of/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ captionsStyle: { y: 50 } })))).toMatch(/captions_style goes with captions/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ captions: [{ asset_id: crypto.randomUUID(), from: 0, to: 1, text: "x" }] })))).toMatch(/Caption 1 names asset .* no clip of this cut uses/);
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ coverAt: 99 })))).toMatch(/cover_at is 0 to 6 seconds/);
    expect(worker.posts).toHaveLength(0);
  });

  it("refuses a report for more than 95 shots and allows report: false", async () => {
    const many = Array.from({ length: 96 }, () => ({ asset_id: clip, in: 0, dur: 1, speed: 1 }));
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ clips: many })))).toMatch(/more than 95 shots/);
    const ok = await startPreviewRender(scopeOf(a), preview({ clips: many, report: false }));
    expect(ok.sheets).toEqual([]);
    expect(lastPost().body.report).toBeUndefined();
  });

  it("reports the render service's refusal as a sentence", async () => {
    worker.postStatus = 400;
    worker.postText = "clips[1].dur must be positive";
    expect(await refusal(startPreviewRender(scopeOf(a), preview()))).toBe("The render service refused the job: clips[1].dur must be positive");
  });
});

describe("render_preview: the job sent", () => {
  it("builds a builder job: owner, no callback, keys under the brand's prefix, presigned links, the bed always asked for", async () => {
    const music = crypto.randomUUID();
    const voice = crypto.randomUUID();
    const r = await startPreviewRender(scopeOf(a), preview({
      clips: [{ asset_id: clip, in: 0, dur: 3, speed: 1, lut: "nikon-nlog-to-rec709" }, { asset_id: clip, in: 4, dur: 6, speed: 2, crop_x: 0.25, sound: true, lut: "nikon-nlog-to-rec709" }],
      music: { audioId: music, start: 12.5, gainDb: -6, fadeOut: 2 },
      voice: { audioId: voice },
    }));
    const post = lastPost();
    expect(post.url).toBe("https://render.test");
    expect(post.headers.authorization).toBe("Bearer render-secret");
    const job = post.body as Record<string, any>;
    const dir = `${prefix(a)}${r.renderId}/`;
    expect(job.kind).toBe("render");
    expect(job.jobId).toBe(r.renderId);
    expect(job.owner).toBe(a.brandId);
    expect(job).not.toHaveProperty("callbackUrl");
    const original = `https://r2.test/get/ws/${a.workspaceId}/library/${clip}-a.mov?exp=3600`;
    const lut = "https://r2.test/get/shared/luts/nikon-nlog-to-rec709.cube?exp=3600";
    const shotKeys = (job.clips as Array<{ cache: { get: string } }>).map((c) => c.cache.get.replace(/^https:\/\/r2\.test\/get\//, "").replace(/\?exp=3600$/, ""));
    const cache = (key: string) => ({ get: `https://r2.test/get/${key}?exp=3600`, put: `https://r2.test/put/${key}?exp=3600` });
    expect(job.clips).toEqual([
      { url: original, in: 0, dur: 3, speed: 1, cropX: null, sound: false, lut: { url: lut }, cache: cache(shotKeys[0]) },
      { url: original, in: 4, dur: 6, speed: 2, cropX: 0.25, sound: true, lut: { url: lut }, cache: cache(shotKeys[1]) },
    ]);
    // The shot cache: one key per shot in this brand's area, made from what changes the picture.
    expect(job.cacheVersion).toBe(1);
    for (const k of shotKeys) expect(k).toMatch(new RegExp(`^${prefix(a)}shots/[0-9a-f]{64}\\.mp4$`));
    expect(shotKeys[0]).not.toBe(shotKeys[1]);
    expect(job.audio.in).toBe(12.5);
    expect(job.audio.gainDb).toBe(-6);
    expect(job.audio.fadeOut).toBe(2);
    expect(job.audio.url).toMatch(new RegExp(`^https://r2\\.test/get/${prefix(a)}audio/${music}\\.(m4a|mp3|wav)\\?exp=3600$`));
    expect(job.voice.url).toMatch(new RegExp(`/get/${prefix(a)}audio/${voice}\\.`));
    expect(job.output).toEqual({ url: `https://r2.test/put/${dir}video.mp4?exp=3600`, contentType: "video/mp4" });
    expect(job.bedOutput).toEqual({ url: `https://r2.test/put/${dir}bed.m4a?exp=3600`, contentType: "audio/mp4" });
    expect(r.seconds).toBe(6);
  });

  it("keys each shot's cache by its source, in, dur, speed, crop and grade only: the same shot in another render or with other text has the same key", async () => {
    const keysOf = async (input: PreviewInput) => {
      await startPreviewRender(scopeOf(a), input);
      return (lastPost().body as { clips: Array<{ cache: { put: string }; sound: boolean }> }).clips.map((c) => c.cache.put);
    };
    const base = await keysOf(preview());
    expect(await keysOf(preview({ hook: { hook: "New hook" }, report: false }))).toEqual(base);
    const soundless = await keysOf(preview({ clips: shots().map((c) => ({ ...c, sound: false })) }));
    expect(soundless).toEqual(base);
    const changes: Array<Record<string, unknown>> = [{ in: 0.5 }, { dur: 2.5 }, { speed: 1.5 }, { crop_x: 0.5 }, { lut: "nikon-nlog-to-rec709" }];
    for (const change of changes) {
      const changed = await keysOf(preview({ clips: [{ ...shots()[0], ...change }, shots()[1]] }));
      expect(changed[0], JSON.stringify(change)).not.toBe(base[0]);
      expect(changed[1]).toBe(base[1]);
    }
    const other = await libraryVideo(a, a.brandId);
    expect((await keysOf(preview({ clips: [{ ...shots()[0], asset_id: other }] })))[0]).not.toBe(base[0]);
  });

  it("keys a graded shot by the LUT's content: the same name re-uploaded (a new ETag) makes a new key, an unchanged one the same, and an ungraded shot is not affected", async () => {
    const graded = preview({ clips: [{ ...shots()[0], lut: "nikon-nlog-to-rec709" }, shots()[1]] });
    const keysOf = async (etag: string | null) => {
      r2.headObject.mockImplementation(async (key: string) => ({ size: 5000, contentType: null, etag: key.startsWith("shared/luts/") ? etag : null }));
      await startPreviewRender(scopeOf(a), graded);
      return (lastPost().body as { clips: Array<{ cache: { put: string } }> }).clips.map((c) => c.cache.put);
    };
    const first = await keysOf('"aaa"');
    expect(await keysOf('"aaa"')).toEqual(first);
    const second = await keysOf('"bbb"');
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(r2.headObject).toHaveBeenCalledWith("shared/luts/nikon-nlog-to-rec709.cube");
  });

  it("refuses a lut that is not in storage", async () => {
    r2.headObject.mockImplementation(async (key: string) => (key.startsWith("shared/luts/") ? null : { size: 5000, contentType: null, etag: null }));
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ clips: [{ ...shots()[0], lut: "nikon-nlog-to-rec709" }, shots()[1]] })))).toMatch(/nikon-nlog-to-rec709 is not in storage/);
    expect(worker.posts).toHaveLength(0);
  });

  it("sends no audio, text or captions when none were given, and each shot without a grade has no lut", async () => {
    await startPreviewRender(scopeOf(a), preview());
    const job = lastPost().body as Record<string, any>;
    expect(job.audio).toBeNull();
    for (const k of ["text", "voice", "captions"]) expect(job).not.toHaveProperty(k);
    expect(job.clips.every((c: object) => !("lut" in c))).toBe(true);
  });

  it("maps the hook and the captions the way Accept does (settings to a look, caption windows to seconds of the cut)", async () => {
    const r = await startPreviewRender(scopeOf(a), preview({
      hook: { hook: "Setup day", hook_seconds: 2.5, hook_pos: { x: 40, y: 30 }, hook_size: 9, hook_color: "white" },
      captions: [{ asset_id: clip, from: 0.5, to: 2.5, text: " Hello there " }],
      captionsStyle: { y: 60, color: "black", width: 70 },
    }));
    const job = lastPost().body as Record<string, any>;
    expect(job.text).toEqual({ value: "Setup day", seconds: 2.5, x: 40, y: 30, sizePct: 9, color: "#FFFFFF" });
    expect(job.captions).toEqual({ lines: [{ from: 0.5, to: 2.5, text: "Hello there" }], y: 60, sizePct: 6, color: "#111111", widthPct: 70 });
    expect(r).toMatchObject({ hook: true, captionLines: 1 });
  });

  it("uses the brand's default text colour for text with no colour of its own", async () => {
    await db.update(schema.brands).set({ settingsJson: { textColor: "white" } }).where(sql`id = ${a.brandId}`);
    await startPreviewRender(scopeOf(a), preview({ hook: { hook: "Hi" }, captions: [{ asset_id: clip, from: 0, to: 2, text: "yo" }] }));
    const job = lastPost().body as Record<string, any>;
    expect(job.text).toMatchObject({ value: "Hi", color: "#FFFFFF" });
    expect(job.captions.color).toBe("#FFFFFF");
  });

  it("asks for a report: a sheet per 5 shots and the moments sheet, each PUT under the job's folder, and says what every sheet shows", async () => {
    const r = await startPreviewRender(scopeOf(a), preview({ captions: [{ asset_id: clip, from: 0.5, to: 2.5, text: "Hello" }], coverAt: 5.5 }));
    const job = lastPost().body as Record<string, any>;
    const dir = `${prefix(a)}${r.renderId}/`;
    expect(job.report.sheets).toEqual([
      { url: `https://r2.test/put/${dir}sheet-01.jpg?exp=3600`, times: [0.3, 0.9, 1.5, 2.1, 2.7, 3.3, 3.9, 4.5, 5.1, 5.7], columns: 5 },
      { url: `https://r2.test/put/${dir}sheet-02.jpg?exp=3600`, times: [1, 2.5, 4, 5.5, 1.5], columns: 5 },
    ]);
    expect(r.sheets.map((s) => s.sheet)).toEqual([1, 2]);
    expect(r.sheets[0].description).toMatch(/^Shots 1 to 2: one row per shot/);
    expect(r.sheets[1].description).toMatch(/^Moments/);
    // The same descriptions are kept next to the files for get_cloud_job.
    const [key, body] = r2.putObjectText.mock.calls[0];
    expect(key).toBe(`${dir}meta.json`);
    const style = { y: 70, size: 6, color: "yellow", width: 88 };
    expect(JSON.parse(body)).toEqual({
      seconds: 6, sheets: r.sheets, hookBurned: false, captionsBurned: true, // this render has captions, no hook
      words: {
        text: null,
        captions: { lines: job.captions.lines.map((l: object) => l), ...style },
        source: { lines: [{ assetId: clip, from: 0.5, to: 2.5, text: "Hello" }], on: true, style },
      },
    });
  });

  const noCopyYet = () => r2.headObject.mockImplementation(async (key: string) => (key.includes("/audio/") ? null : { size: 5000, contentType: null, etag: null }));

  it("copies an Epidemic Sound track into this brand's audio area and sends the worker a presigned R2 link, taking the download only after everything else is valid", async () => {
    noCopyYet();
    const recordingLink = vi.fn(async () => "https://audiocdn.epidemicsound.com/x.mp3?sig=1");
    const id = crypto.randomUUID();
    await refusal(startPreviewRender(scopeOf(a), preview({ clips: [], music: { recordingId: id } }), { recordingLink }));
    await refusal(startPreviewRender(scopeOf(a), preview({ music: { recordingId: id }, coverAt: 99 }), { recordingLink }));
    expect(recordingLink).not.toHaveBeenCalled();
    await startPreviewRender(scopeOf(a), preview({ music: { recordingId: id, gainDb: -3 } }), { recordingLink });
    expect(recordingLink).toHaveBeenCalledWith(id);
    const key = `${prefix(a)}audio/${id}.mp3`;
    expect(worker.puts).toEqual([{ url: `https://r2.test/put/${key}?exp=3600`, size: 4 }]);
    expect(lastPost().body.audio).toEqual({ url: `https://r2.test/get/${key}?exp=3600`, gainDb: -3 });
  });

  it("reuses a track already copied for this brand: no download slot, no fetch", async () => {
    const recordingLink = vi.fn(async () => "https://audiocdn.epidemicsound.com/x.mp3");
    const id = crypto.randomUUID();
    r2.headObject.mockImplementation(async (key: string) => ({ size: key.endsWith(`audio/${id}.mp3`) ? 777 : 5000, contentType: null, etag: null }));
    await startPreviewRender(scopeOf(a), preview({ music: { recordingId: id } }), { recordingLink });
    expect(recordingLink).not.toHaveBeenCalled();
    expect(worker.puts).toHaveLength(0);
    expect((lastPost().body.audio as { url: string }).url).toContain(`${prefix(a)}audio/${id}.mp3`);
  });

  it("refuses a track over 50 MB, an empty or failed download and a failed store, sending nothing", async () => {
    noCopyYet();
    const recordingLink = async () => "https://audiocdn.epidemicsound.com/x.mp3";
    const go = () => refusal(startPreviewRender(scopeOf(a), preview({ music: { recordingId: crypto.randomUUID() } }), { recordingLink }));
    worker.track = { status: 200, bytes: new Uint8Array(50 * 1024 * 1024 + 1) };
    expect(await go()).toMatch(/over 50 MB/);
    worker.track = { status: 200, bytes: new Uint8Array(0) };
    expect(await go()).toMatch(/could not be fetched/);
    worker.track = { status: 403, bytes: new Uint8Array(0) };
    expect(await go()).toMatch(/could not be fetched/);
    expect(worker.puts).toHaveLength(0);
    expect(worker.posts).toHaveLength(0);
  });

  it("says so when the render service does not accept the app's key", async () => {
    worker.postStatus = 401;
    expect(await refusal(startPreviewRender(scopeOf(a), preview({ music: { audioId: crypto.randomUUID() } })))).toMatch(/did not accept this app's key/);
  });
});

describe("transcribe", () => {
  it("sends a library clip's part: a presigned original, seconds from..to", async () => {
    const r = await startTranscribe(scopeOf(a), { assetId: clip, from: 2, to: 9.5 });
    expect(lastPost().body).toEqual({
      kind: "transcribe",
      jobId: r.transcribeId,
      owner: a.brandId,
      source: { url: `https://r2.test/get/ws/${a.workspaceId}/library/${clip}-a.mov?exp=3600`, in: 2, dur: 7.5 },
      language: "en",
    });
  });

  it("sends the whole clip when no range is given", async () => {
    await startTranscribe(scopeOf(a), { assetId: clip });
    expect((lastPost().body.source as Record<string, unknown>).in).toBeUndefined();
    expect((lastPost().body.source as Record<string, unknown>).dur).toBeUndefined();
  });

  it("sends a render's video from this brand's builder prefix, after checking it exists", async () => {
    const id = crypto.randomUUID();
    await startTranscribe(scopeOf(a), { renderId: id });
    expect(r2.headObject).toHaveBeenCalledWith(`${prefix(a)}${id}/video.mp4`);
    expect((lastPost().body.source as Record<string, unknown>).url).toBe(`https://r2.test/get/${prefix(a)}${id}/video.mp4?exp=3600`);
    r2.headObject.mockImplementation(async () => null);
    expect(await refusal(startTranscribe(scopeOf(a), { renderId: id }))).toMatch(/No finished render with that render_id belongs to this brand/);
  });

  it("refuses wrong sources and ranges in plain words", async () => {
    expect(await refusal(startTranscribe(scopeOf(a), {}))).toMatch(/exactly one of asset_id/);
    expect(await refusal(startTranscribe(scopeOf(a), { assetId: clip, renderId: crypto.randomUUID() }))).toMatch(/exactly one of asset_id/);
    expect(await refusal(startTranscribe(scopeOf(a), { assetId: await libraryVideo(b, b.brandId) }))).toMatch(/not a video in this brand's library/);
    expect(await refusal(startTranscribe(scopeOf(a), { assetId: clip, from: 5, to: 4 }))).toMatch(/to must be after from/);
    expect(await refusal(startTranscribe(scopeOf(a), { assetId: clip, from: 0, to: 901 }))).toMatch(/at most 900 seconds/);
    expect(await refusal(startTranscribe(scopeOf(a), { assetId: clip, from: 0, to: 0.1 }))).toMatch(/at least 0.3 seconds/);
    expect(await refusal(startTranscribe(scopeOf(a), { assetId: clip, from: 30 }))).toMatch(/past the end of that video/);
    expect(await refusal(startTranscribe(scopeOf(a), { renderId: "nope" }))).toMatch(/render_id must be the render_id/);
    expect(worker.posts).toHaveLength(0);
  });
});

describe("get_cloud_job", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("asks the render service for this brand's job with the bearer", async () => {
    worker.get = { status: 200, body: { state: "running" } };
    const r = await getCloudJob(scopeOf(a), id);
    expect(r).toMatchObject({ state: "running" });
    expect(String(r.next)).toMatch(/15 seconds/);
    expect(worker.gets).toEqual([`https://render.test/jobs/${id}?owner=${a.brandId}`]);
  });

  it("shows a queued job", async () => {
    worker.get = { status: 200, body: { state: "queued" } };
    expect(await getCloudJob(scopeOf(a), id)).toMatchObject({ state: "queued" });
  });

  it("refuses an unknown, expired or other brand's job with one sentence (404)", async () => {
    worker.get = { status: 404, body: { error: "unknown job" } };
    expect(await refusal(getCloudJob(scopeOf(a), id))).toMatch(/No cloud job with that id was found for this brand/);
    expect(await refusal(getCloudJob(scopeOf(a), "not-an-id"))).toMatch(/render_id or transcribe_id/);
  });

  it("says when the service cannot be reached or answers nonsense", async () => {
    worker.get = { status: 502, body: {} };
    expect(await refusal(getCloudJob(scopeOf(a), id))).toMatch(/HTTP 502/);
    worker.get = { status: 200, body: { hello: 1 } };
    expect(await refusal(getCloudJob(scopeOf(a), id))).toMatch(/does not understand/);
    worker.get = { status: 200, body: { state: "done", result: { ok: true, weird: 1 } } };
    expect(await refusal(getCloudJob(scopeOf(a), id))).toMatch(/not in a form this app understands/);
  });

  it("shows a failed job's reason", async () => {
    worker.get = { status: 200, body: { state: "done", result: { ok: false, error: "clip 2 could not be read" } } };
    expect(await getCloudJob(scopeOf(a), id)).toMatchObject({ state: "failed", error: "clip 2 could not be read" });
  });

  it("gives a done render's links (an hour), report and what each sheet shows", async () => {
    r2.getObjectText.mockImplementation(async () => JSON.stringify({ seconds: 6, sheets: [{ sheet: 1, description: "Shots 1 to 2" }, { sheet: 2, description: "Moments" }] }));
    worker.get = {
      status: 200,
      body: { state: "done", result: { ok: true, seconds: 6, sizeBytes: 5000, width: 1080, height: 1920, bedSizeBytes: 800, luts: true, report: { black: [{ from: 0, to: 0.2 }], freeze: [], lufs: -14.2, truePeak: -1.1, sheets: 2 } } },
    };
    const r = await getCloudJob(scopeOf(a), id);
    const dir = `https://r2.test/get/${prefix(a)}${id}/`;
    expect(r).toMatchObject({
      state: "done",
      kind: "render",
      seconds: 6,
      video_url: `${dir}video.mp4?exp=3600`,
      bed_url: `${dir}bed.m4a?exp=3600`,
      report: { black: [{ from: 0, to: 0.2 }], freeze: [], lufs: -14.2, true_peak: -1.1 },
      luts_applied: true,
    });
    expect(r.sheets).toEqual([
      { sheet: 1, url: `${dir}sheet-01.jpg?exp=3600`, shows: "Shots 1 to 2" },
      { sheet: 2, url: `${dir}sheet-02.jpg?exp=3600`, shows: "Moments" },
    ]);
  });

  it("says where a done render's time went: compute seconds, phases and the shots cached or graded", async () => {
    const phases = { probe: 1.2, shots: 20.5, assemble: 3.1, upload: 1, report: 2.4 };
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 6, sizeBytes: 5000, computeSeconds: 28.4, phases, shots: { cached: 9, graded: 2, helpers: 1 } } } };
    expect(await getCloudJob(scopeOf(a), id)).toMatchObject({ state: "done", compute_seconds: 28.4, phases, shots: { cached: 9, graded: 2, helpers: 1 } });
    // A malformed timing is left out rather than failing the result.
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 6, sizeBytes: 5000, phases: { probe: "x" }, shots: { cached: -1 } } } };
    const r = await getCloudJob(scopeOf(a), id);
    expect(r.state).toBe("done");
    expect(r).not.toHaveProperty("phases");
    expect(r).not.toHaveProperty("shots");
  });

  it("leaves out the bed and the sheets a render did not make", async () => {
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 6, sizeBytes: 5000 } } };
    const r = await getCloudJob(scopeOf(a), id);
    expect(r).not.toHaveProperty("bed_url");
    expect(r).not.toHaveProperty("sheets");
  });

  it("gives a done transcription's text and segments", async () => {
    const segments = [{ from: 0, to: 2, text: "Hello there", words: [{ word: "Hello", from: 0, to: 1 }, { word: "there", from: 1, to: 2 }] }];
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 2, hasAudio: true, meanDb: -20, maxDb: -3, text: "Hello there", segments } } };
    expect(await getCloudJob(scopeOf(a), id)).toMatchObject({ state: "done", kind: "transcribe", text: "Hello there", segments, hasAudio: true, meanDb: -20 });
  });
});

describe("a finished render becoming a cut", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  it("is checked in storage: whole video, whole bed", async () => {
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 6.2, sizeBytes: 5000, bedSizeBytes: 800 } } };
    r2.headObject.mockImplementation(async (key: string) => ({ size: key.endsWith("bed.m4a") ? 800 : 5000, contentType: null, etag: null }));
    expect(await finishedRender(scopeOf(a), id)).toEqual({ seconds: 6.2, sizeBytes: 5000, videoKey: `${prefix(a)}${id}/video.mp4`, bed: { key: `${prefix(a)}${id}/bed.m4a`, sizeBytes: 800 }, words: null });
    r2.headObject.mockImplementation(async () => ({ size: 4999, contentType: null, etag: null }));
    expect(await refusal(finishedRender(scopeOf(a), id))).toMatch(/not in storage whole/);
  });

  it("is refused when the render burned in words it has no record of (an older meta.json), and allowed when neither", async () => {
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 6, sizeBytes: 5000 } } };
    const meta = (m: object) => r2.getObjectText.mockImplementation(async () => JSON.stringify({ seconds: 6, sheets: [], ...m }));
    meta({ hookBurned: true, captionsBurned: false });
    expect(await refusal(finishedRender(scopeOf(a), id))).toMatch(/no record of the exact words.*Render it again/);
    meta({ hookBurned: false, captionsBurned: true });
    expect(await refusal(finishedRender(scopeOf(a), id))).toMatch(/no record of the exact words/);
    meta({ hookBurned: false, captionsBurned: false });
    expect(await refusal(finishedRender(scopeOf(a), id))).toBeUndefined();
  });

  it("is refused while running, when failed, and for a transcription", async () => {
    worker.get = { status: 200, body: { state: "running" } };
    expect(await refusal(finishedRender(scopeOf(a), id))).toMatch(/still running/);
    worker.get = { status: 200, body: { state: "done", result: { ok: false, error: "boom" } } };
    expect(await refusal(finishedRender(scopeOf(a), id))).toMatch(/failed \(boom\)/);
    worker.get = { status: 200, body: { state: "done", result: { ok: true, seconds: 1, text: "", segments: [] } } };
    expect(await refusal(finishedRender(scopeOf(a), id))).toMatch(/transcription, not a render/);
  });
});
