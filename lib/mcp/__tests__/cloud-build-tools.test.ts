/**
 * The cloud build tools (lib/mcp/tools/cloud-build.ts) and start_cut_upload's from_render: who may call them, that the
 * tools hand the right things to the cloud job code, and that a finished render becomes a cut with no upload (its video
 * and bed are copied inside storage, then finish_cut_upload works unchanged). In-memory database; R2 and the render
 * service are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  delete process.env.APP_URL;
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string) => `https://r2.test/put/${key}`),
  presignGet: vi.fn((key: string) => `https://r2.test/get/${key}`),
  headObject: vi.fn(async (_key: string): Promise<{ size: number; contentType: string | null; etag: string | null } | null> => ({ size: 5000, contentType: null, etag: null })),
  copyObject: vi.fn(async (_src: string, _dst: string) => undefined),
  putObjectText: vi.fn(async () => undefined),
  getObjectText: vi.fn(async (_key: string): Promise<string | null> => null),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const worker = vi.hoisted(() => ({ posts: [] as Array<Record<string, unknown>>, get: { status: 200, body: {} as unknown } }));
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  if (url.startsWith("https://audiocdn.")) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  if (init?.method === "PUT") return new Response(null, { status: 200 });
  if (init?.method === "POST") {
    worker.posts.push(JSON.parse(init.body as string));
    return new Response(null, { status: 202 });
  }
  return new Response(JSON.stringify(worker.get.body), { status: worker.get.status });
});
const epidemic = vi.hoisted(() => ({ link: vi.fn() }));
vi.mock("../tools/music", async () => ({ ...(await vi.importActual<typeof import("../tools/music")>("../tools/music")), musicDownloadLink: epidemic.link }));

import { defaultMcpAccess } from "../access";
import { runTool, type McpDeps, type ToolContext } from "../run-tool";
import { allTools } from "../tools";
import { cloudBuildTools, getCloudJobTool, renderPreviewTool, startAudioUploadTool, transcribeTool } from "../tools/cloud-build";
import { finishCutUpload, startCutUpload } from "../tools/reels";
import { startUpload } from "@/lib/reels/uploads";
import type { OrganizationRole } from "@/lib/auth/roles";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let clip: string;
const ctxOf = (s: Seeded): ToolContext => ({ user: s.user, workspaceId: s.workspaceId, role: "organization_admin", level: "write", brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" } });
const RENDER = "33333333-3333-4333-8333-333333333333";
const doneRender = (over: Record<string, unknown> = {}) => ({ state: "done", result: { ok: true, seconds: 6, sizeBytes: 5000, bedSizeBytes: 5000, ...over } });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const shots = () => [{ asset_id: clip, in: 0, dur: 3, speed: 1 }, { asset_id: clip, in: 4, dur: 6, speed: 2 }];

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  clip = crypto.randomUUID();
  await db.insert(schema.assets).values({ id: clip, brandId: a.brandId, kind: "video", label: "Wide", storageUrl: `r2://ws/${a.workspaceId}/library/${clip}-a.mov`, durationSec: 10 });
  vi.clearAllMocks();
  worker.posts.length = 0;
  worker.get = { status: 200, body: doneRender() };
  r2.headObject.mockImplementation(async () => ({ size: 5000, contentType: null, etag: null }));
});

describe("registration and roles", () => {
  it("lists the four tools once, behind the reels switch, brand-scoped, writes for editors", () => {
    const names = allTools.map((t) => t.name);
    for (const t of cloudBuildTools) expect(names.filter((n) => n === t.name)).toHaveLength(1);
    expect(cloudBuildTools.map((t) => [t.name, t.feature, t.mode, t.mode === "write" ? t.minRole : "-", t.brandScoped])).toEqual([
      ["start_audio_upload", "reels", "write", "editor", true],
      ["render_preview", "reels", "write", "editor", true],
      ["transcribe", "reels", "write", "editor", true],
      ["get_cloud_job", "reels", "read", "-", true],
    ]);
  });

  it("tells a builder what to call next and how long to wait", () => {
    expect(renderPreviewTool.description).toMatch(/get_cloud_job/);
    expect(renderPreviewTool.description).toMatch(/every 15 seconds/);
    expect(renderPreviewTool.description).toMatch(/3 minutes/);
    expect(transcribeTool.description).toMatch(/every 15 seconds/);
    expect(getCloudJobTool.description).toMatch(/from_render/);
    expect(startCutUpload.description).toMatch(/from_render/);
  });

  it("refuses a viewer on the tools that start work and lets a viewer look at a job", async () => {
    const deps = (role: OrganizationRole): McpDeps => ({
      requireUser: async () => a.user,
      requireWorkspace: async () => ({ workspaceId: a.workspaceId, role }),
      requireBrand: async () => ({ id: a.brandId, slug: a.slug, name: "x", workspaceId: a.workspaceId, role }),
      getMcpAccess: async () => ({ ...defaultMcpAccess(), reels: "write" }),
    });
    const run = (tool: (typeof cloudBuildTools)[number], role: OrganizationRole, args: Record<string, unknown>) =>
      runTool({ name: tool.name, feature: tool.feature, mode: tool.mode, minRole: tool.minRole, brandScoped: true }, { brand: a.slug, ...args }, tool.handler as never, deps(role));
    const denied = await run(startAudioUploadTool, "viewer", { content_type: "audio/mp4", size_bytes: 10 });
    expect(denied.isError).toBe(true);
    expect(worker.posts).toHaveLength(0);
    const seen = await run(getCloudJobTool, "viewer", { id: RENDER });
    expect(seen.isError).toBeFalsy();
  });
});

describe("the tools", () => {
  it("start_audio_upload answers with an audio_id and the curl line", async () => {
    const r = (await startAudioUploadTool.handler({ content_type: "audio/mpeg", size_bytes: 2_000_000 } as never, ctxOf(a))) as Record<string, string>;
    expect(r.audio_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.uploadUrl).toContain(`builder/${a.workspaceId}/${a.brandId}/audio/${r.audio_id}.mp3`);
    expect(r.next).toMatch(/curl -X PUT/);
  });

  it("render_preview sends the job and answers with the render_id, the sheets and when to ask again", async () => {
    const r = (await renderPreviewTool.handler({ clips: shots(), cover_at: 5 } as never, ctxOf(a))) as Record<string, any>;
    expect(worker.posts).toHaveLength(1);
    expect(worker.posts[0]).toMatchObject({ kind: "render", jobId: r.render_id, owner: a.brandId });
    expect(r.seconds).toBe(6);
    expect(r.sheets).toHaveLength(2);
    expect(r.next).toMatch(/15 seconds/);
  });

  it("render_preview gets an Epidemic Sound track through the shared music path, with the caller's context", async () => {
    r2.headObject.mockImplementation(async (key: string) => (key.includes("/audio/") ? null : { size: 5000, contentType: null, etag: null }));
    epidemic.link.mockResolvedValue({ downloadUrl: "https://audiocdn.epidemicsound.com/t.mp3?sig=1", id: "x", file: "f", track: {}, left: 5 });
    const rec = crypto.randomUUID();
    const ctx = ctxOf(a);
    await renderPreviewTool.handler({ clips: shots(), music: { recording_id: rec, start: 8 } } as never, ctx);
    expect(epidemic.link).toHaveBeenCalledWith(ctx, rec);
    expect(worker.posts[0].audio).toEqual({ url: `https://r2.test/get/builder/${a.workspaceId}/${a.brandId}/audio/${rec}.mp3`, in: 8 });
  });

  it("transcribe answers with a transcribe_id", async () => {
    const r = (await transcribeTool.handler({ asset_id: clip, from: 1, to: 5 } as never, ctxOf(a))) as Record<string, string>;
    expect(worker.posts[0]).toMatchObject({ kind: "transcribe", jobId: r.transcribe_id });
    expect(r.next).toMatch(/15 seconds/);
  });

  it("get_cloud_job refuses another brand's job (the service answers 404 for a different owner)", async () => {
    worker.get = { status: 404, body: { error: "no" } };
    await expect(getCloudJobTool.handler({ id: RENDER } as never, ctxOf(b))).rejects.toThrow(/No cloud job with that id was found for this brand/);
  });
});

describe("start_cut_upload from_render", () => {
  const B = (s: Seeded, file = "video.mp4") => `builder/${s.workspaceId}/${s.brandId}/${RENDER}/${file}`;

  it("copies the rendered video and bed into the cut, takes seconds and size from the render, and finish_cut_upload works with no upload", async () => {
    const out = (await startCutUpload.handler({ title: "Beach", mode: "music", job: "beach", cut_id: "cut-a", from_render: RENDER } as never, ctxOf(a))) as Record<string, any>;
    expect(out).toMatchObject({ version: 1, copied_from_render: true });
    expect(out).not.toHaveProperty("uploadUrl");
    expect(r2.copyObject).toHaveBeenCalledTimes(2);
    const [[videoSrc, videoDst], [bedSrc, bedDst]] = r2.copyObject.mock.calls;
    expect(videoSrc).toBe(B(a));
    expect(videoDst).toMatch(new RegExp(`^ws/${a.workspaceId}/reels/${out.cut_ref}/v1-[0-9a-f-]{36}\\.mp4$`));
    expect(bedSrc).toBe(B(a, "bed.m4a"));
    expect(bedDst).toMatch(new RegExp(`^ws/${a.workspaceId}/reels/${out.cut_ref}/v1-bed-[0-9a-f-]{36}\\.m4a$`));

    const row = await rowOf(out.cut_ref);
    expect(row.pending).toMatchObject({ seconds: 6, sizeBytes: 5000, bed: { sizeBytes: 5000, contentType: "audio/mp4", key: bedDst } });
    expect(row.pending!.key).toBe(videoDst);

    const done = (await finishCutUpload.handler({ cut_ref: out.cut_ref, clips: shots() } as never, ctxOf(a))) as Record<string, unknown>;
    expect(done).toMatchObject({ cut_ref: out.cut_ref, version: 1 });
    const ready = await rowOf(out.cut_ref);
    expect(ready.status).toBe("ready");
    expect(ready.cut.preview).toBe(videoDst);
    expect(ready.cut.clips?.bed?.key).toBe(bedDst);
  });

  it("refuses a render that has its opening text or captions burned in, and copies nothing", async () => {
    r2.getObjectText.mockImplementation(async () => JSON.stringify({ seconds: 6, sheets: [], hookBurned: true, captionsBurned: false }));
    await expect(startCutUpload.handler({ title: "Beach", mode: "music", from_render: RENDER } as never, ctxOf(a))).rejects.toThrow(/uploaded clean so Accept can render the text/);
    expect(r2.copyObject).not.toHaveBeenCalled();
    r2.getObjectText.mockImplementation(async () => null);
  });

  it("copies only the video when the render has no bed", async () => {
    worker.get = { status: 200, body: doneRender({ bedSizeBytes: null }) };
    const out = (await startCutUpload.handler({ title: "Beach", mode: "music", from_render: RENDER } as never, ctxOf(a))) as Record<string, any>;
    expect(r2.copyObject).toHaveBeenCalledTimes(1);
    expect(out.next).not.toMatch(/sound bed/);
  });

  it("refuses a render that is not done, one that failed, and mixing it with seconds, size or a bed", async () => {
    const start = (extra: Record<string, unknown> = {}) => startCutUpload.handler({ title: "Beach", mode: "music", from_render: RENDER, ...extra } as never, ctxOf(a));
    worker.get = { status: 200, body: { state: "running" } };
    await expect(start()).rejects.toThrow(/still running/);
    worker.get = { status: 200, body: { state: "done", result: { ok: false, error: "boom" } } };
    await expect(start()).rejects.toThrow(/failed \(boom\)/);
    worker.get = { status: 200, body: doneRender() };
    await expect(start({ seconds: 6 })).rejects.toThrow(/leave out seconds, size_bytes and bed/);
    await expect(start({ bed: { size_bytes: 10, content_type: "audio/mp4" } })).rejects.toThrow(/leave out seconds, size_bytes and bed/);
    expect(r2.copyObject).not.toHaveBeenCalled();
  });

  it("refuses another brand's render (its files are not in this brand's prefix, and the service answers 404)", async () => {
    worker.get = { status: 404, body: {} };
    await expect(startCutUpload.handler({ title: "Beach", mode: "music", from_render: RENDER } as never, ctxOf(b))).rejects.toThrow(/No cloud job with that id/);
    expect(r2.copyObject).not.toHaveBeenCalled();
  });

  it("startUpload itself refuses render files outside this brand's builder prefix", async () => {
    const access = { workspaceId: a.workspaceId, brandId: a.brandId, userId: a.user.userId };
    const other = `builder/${b.workspaceId}/${b.brandId}/${RENDER}/video.mp4`;
    await expect(startUpload(access, { title: "x", seconds: 6, sizeBytes: 5000, mode: "music", fromRender: { videoKey: other } })).rejects.toThrow(/does not belong to this brand/);
    await expect(startUpload(access, { title: "x", seconds: 6, sizeBytes: 5000, mode: "music", fromRender: { videoKey: B(a), bedKey: other }, bed: { sizeBytes: 10, contentType: "audio/mp4" } })).rejects.toThrow(/does not belong to this brand/);
    await expect(startUpload(access, { title: "x", seconds: 6, sizeBytes: 5000, mode: "music", fromRender: { videoKey: B(a), bedKey: B(a, "bed.m4a") } })).rejects.toThrow(/must declare it/);
    expect(r2.copyObject).not.toHaveBeenCalled();
  });

  it("keeps the old path as it was: seconds and size_bytes are still needed, and the links still come back", async () => {
    await expect(startCutUpload.handler({ title: "Beach", mode: "music" } as never, ctxOf(a))).rejects.toThrow(/Pass seconds and size_bytes, or from_render/);
    const out = (await startCutUpload.handler({ title: "Beach", mode: "music", seconds: 6, size_bytes: 5000 } as never, ctxOf(a))) as Record<string, any>;
    expect(out.uploadUrl).toMatch(/^https:\/\/r2\.test\/put\/ws\//);
    expect(out.uploadHeaders).toEqual({ "Content-Type": "video/mp4" });
    expect(out.next).toMatch(/curl -X PUT/);
    expect(out).not.toHaveProperty("copied_from_render");
    expect(r2.copyObject).not.toHaveBeenCalled();
  });
});
