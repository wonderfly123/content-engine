/**
 * A video uploaded with its words already in it: an untouched Accept renders nothing, a changed one renders once with
 * the right words. Both ways in: a cloud render (`from_render`, through the real meta.json) and an uploaded file
 * finished with `words_in_video`. Accept is posted as the review screen posts it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import * as schema from "@/lib/db/schema";
import type { Access } from "@/lib/auth/access";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";

const state = vi.hoisted(() => {
  process.env.TOKEN_ENCRYPTION_KEY = "1".repeat(64);
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  process.env.VIDEO_JOBS_DIR = "/nonexistent/burned-words-jobs";
  return { current: null as unknown, files: new Map<string, string>(), render: {} as Record<string, unknown> };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
vi.mock("@/lib/storage/r2", async () => ({
  ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")),
  presignPut: vi.fn((key: string) => `https://r2.test/put/${key}`),
  presignGet: vi.fn((key: string) => `https://r2.test/get/${key}`),
  headObject: vi.fn(async () => ({ size: 5000, contentType: "video/mp4", etag: '"e"' })),
  copyObject: vi.fn(async () => undefined),
  putObjectText: vi.fn(async (key: string, body: string) => void state.files.set(key, body)),
  getObjectText: vi.fn(async (key: string) => state.files.get(key) ?? null),
}));
const worker = vi.hoisted(() => ({
  fetch: vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? new Response(null, { status: 202 }) : new Response(JSON.stringify({ state: "done", result: state.render }), { status: 200 })),
}));
vi.stubGlobal("fetch", worker.fetch);

import { startPreviewRender } from "@/lib/builder/cloud-jobs";
import type { ToolContext } from "@/lib/mcp/run-tool";
import { finishCutUpload, startCutUpload } from "@/lib/mcp/tools/reels";
import { signWorkerBody } from "@/lib/media/worker-signature";
import { revertCloudClips } from "@/lib/reels/cloud-render";
import { placementOf } from "@/lib/reels/hook-placement";
import { hookStyleOf, textPalette } from "@/lib/reels/text-style";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { POST as callback } from "@/app/api/media/render/route";
import { POST as acceptRoute } from "../accept/route";
import { POST as clipsPost } from "../clips/route";
import { POST as voiceRoute } from "../voice/route";
import { GET as listRoute, PATCH as patchRoute } from "../route";

let db: TestDb;
let a: Seeded;
let clip: string;
const ctx = (): ToolContext => ({ user: a.user, workspaceId: a.workspaceId, role: "organization_admin", level: "write", brand: { id: a.brandId, slug: a.slug, name: "x", workspaceId: a.workspaceId, role: "organization_admin" } });
const shots = () => [{ asset_id: clip, in: 2, dur: 3, speed: 1 }, { asset_id: clip, in: 8, dur: 3, speed: 1 }];
const lines = () => [{ asset_id: clip, from: 2.2, to: 3.4, text: "We poured it" }, { asset_id: clip, from: 3.6, to: 4.8, text: "in one day" }];
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const posts = () => worker.fetch.mock.calls.filter((c) => c[1]?.method === "POST").map((c) => JSON.parse(c[1]!.body as string) as Record<string, any>);
const viewOf = async (ref: string): Promise<ReelCutView> =>
  ((await (await listRoute(new NextRequest(`http://localhost/api/reels?brand=${a.slug}`))).json()) as { cuts: ReelCutView[] }).cuts.find((c) => c.ref === ref)!;

const json = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
/** The render service reporting the job as made, with everything it asked for. */
async function land(job: Record<string, any>) {
  const raw = JSON.stringify({ jobId: job.jobId, kind: "render", ok: true, seconds: 6, sizeBytes: 5000, width: 1080, height: 1920, computeSeconds: 1, text: Boolean(job.text), voice: Boolean(job.voice), captions: Boolean(job.captions), ...styleReport(job) });
  const res = await callback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
  expect(res.status).toBe(200);
}

/** Accept as Review and edit posts it, with the reviewer's changes on top. */
async function accept(ref: string, over: Record<string, string> = {}) {
  const cut = await viewOf(ref);
  const placement = cut.hookSeconds === undefined && !cut.hookPos ? { seconds: 3, x: 50, y: 20 } : placementOf(cut, cut.seconds);
  const style = hookStyleOf(cut, textPalette(cut.brand, cut.textColor));
  const fields = {
    ref, voice: "0", hook: cut.hook ?? cut.hookBurned ?? "",
    hookSeconds: String(placement.seconds), hookX: String(placement.x), hookY: String(placement.y),
    hookSize: String(style.size), hookColor: style.color, hookWidth: String(style.width), ...over,
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const res = await acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
  expect(res.status, await res.clone().text()).toBe(200);
}

type Words = { hook?: Record<string, unknown>; captions?: boolean };

/** A cloud render with these words, sent for review. */
async function fromRender(words: Words, finish: Record<string, unknown> = {}): Promise<string> {
  const scope = { workspaceId: a.workspaceId, brandId: a.brandId, userId: a.user.userId, slug: a.slug };
  const job = await startPreviewRender(scope, {
    clips: shots(),
    ...(words.hook ? { hook: words.hook } : {}),
    ...(words.captions ? { captions: lines() } : {}),
  } as never);
  state.render = { ok: true, seconds: 6, sizeBytes: 5000, text: Boolean(words.hook), captions: Boolean(words.captions), ...styleReport(posts().at(-1)!) };
  const started = (await startCutUpload.handler({ title: "Talk", mode: "music", from_render: job.renderId } as never, ctx())) as { cut_ref: string };
  await finishCutUpload.handler({ cut_ref: started.cut_ref, clips: shots(), ...finish } as never, ctx());
  return started.cut_ref;
}
/** What the render service says it drew with (job-state checks it, as an Accept render's callback is checked). */
const styleReport = (job: Record<string, any>) => ({
  textSizePct: job.text ? (job.text.sizePct ?? 7) : null,
  textColor: job.text ? (job.text.color ?? "#E3A838") : null,
  textWidthPct: job.text ? (job.text.widthPct ?? 88) : null,
  captionsWidthPct: job.captions ? (job.captions.widthPct ?? 88) : null,
});

/** A file uploaded from the computer with the words already in it. */
async function uploaded(words: Words, finish: Record<string, unknown> = { words_in_video: true }): Promise<string> {
  const started = (await startCutUpload.handler({ title: "Talk", mode: "music", seconds: 6, size_bytes: 5000 } as never, ctx())) as { cut_ref: string };
  await finishCutUpload.handler({ cut_ref: started.cut_ref, clips: shots(), ...words.hook, ...(words.captions ? { captions: lines() } : {}), ...finish } as never, ctx());
  return started.cut_ref;
}

const whiteBrand = () => db.update(schema.brands).set({ settingsJson: { textColor: "white" } }).where(sql`id = ${a.brandId}`);
const HOOK = { hook: "Day one" };
const STYLED = { hook: "Day one", hook_seconds: 2.5, hook_pos: { x: 40, y: 30 }, hook_size: 9, hook_color: "black", hook_width: 70 };

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  clip = crypto.randomUUID();
  await db.insert(schema.assets).values({ id: clip, brandId: a.brandId, kind: "video", label: "Talking", storageUrl: `r2://ws/${a.workspaceId}/library/${clip}-a.mov`, durationSec: 20 });
  state.current = a.user;
  state.files.clear();
  vi.clearAllMocks();
});

describe.each([["a cloud render", fromRender], ["words_in_video", uploaded]] as const)("%s", (_name, send) => {
  const cases: Array<[string, Words, boolean]> = [
    ["a hook with everything left out", { hook: HOOK }, false],
    ["a hook with everything left out, white brand", { hook: HOOK }, true],
    ["captions alone", { captions: true }, false],
    ["a styled hook and captions", { hook: STYLED, captions: true }, false],
    ["a hook and captions, white brand", { hook: HOOK, captions: true }, true],
  ];
  it.each(cases)("goes to Final review without rendering: %s", async (_label, words, white) => {
    if (white) await whiteBrand();
    const ref = await send(words);
    const before = (await rowOf(ref)).cut;
    expect(Boolean(before.clips!.burned)).toBe(Boolean(words.hook));
    expect(Boolean(before.clips!.burnedCaptions)).toBe(Boolean(words.captions));
    expect(before.hookBurned).toBe(words.hook ? "Day one" : "");
    const view = await viewOf(ref);
    expect(view.textBurned).toBe(Boolean(words.hook));
    if (words.captions) expect(view.captions!.burned).toBe(true);
    const sent = posts().length;
    await accept(ref);
    expect(posts()).toHaveLength(sent);
    expect((await rowOf(ref)).cut.stage).toBe("final_review");
  });

  const changes: Array<[string, Record<string, string>, (job: Record<string, any>) => void]> = [
    ["other words", { hook: "Day two" }, (j) => expect(j.text).toMatchObject({ value: "Day two" })],
    ["moved", { hookY: "60" }, (j) => expect(j.text).toMatchObject({ value: "Day one", y: 60 })],
    ["restyled", { hookSize: "10" }, (j) => expect(j.text).toMatchObject({ sizePct: 10 })],
    ["text removed", { hook: "" }, (j) => expect(j.text ?? null).toBeNull()],
  ];
  it.each(changes)("renders once when the opening text is %s", async (_label, fields, check) => {
    const ref = await send({ hook: HOOK, captions: true });
    const sent = posts().length;
    await accept(ref, fields);
    expect(posts()).toHaveLength(sent + 1);
    const job = posts().at(-1)!;
    check(job);
    expect(job.captions.lines.map((l: { text: string }) => l.text)).toEqual(["We poured it", "in one day"]);
  });

  it.each([
    ["edited", { on: true, texts: ["We built it", "in one day"] }, ["We built it", "in one day"]],
    ["off", { on: false, texts: ["We poured it", "in one day"] }, null],
  ] as const)("renders once when the captions are %s", async (_label, draft, expected) => {
    const ref = await send({ hook: HOOK, captions: true });
    const { captions } = await viewOf(ref);
    const res = await patchRoute(new NextRequest("http://localhost/api/reels", { method: "PATCH", body: JSON.stringify({ ref, action: "save_captions", captions: { on: draft.on, texts: draft.texts, style: captions!.style } }), headers: { "content-type": "application/json" } }));
    expect(res.status, await res.clone().text()).toBe(200);
    const sent = posts().length;
    await accept(ref);
    expect(posts()).toHaveLength(sent + 1);
    const job = posts().at(-1)!;
    expect(job.text).toMatchObject({ value: "Day one" });
    expect(job.captions ? job.captions.lines.map((l: { text: string }) => l.text) : null).toEqual(expected);
  });
});

describe("edits to a video that has its words", () => {
  it("renders once for a voice-over, with the same words once", async () => {
    const ref = await fromRender({ hook: HOOK, captions: true });
    const sent = posts().length;
    expect((await voiceRoute(json("/api/reels/voice", { ref, contentType: "audio/webm;codecs=opus", sizeBytes: 5000 }))).status).toBe(200);
    await accept(ref, { voice: "1" });
    expect(posts()).toHaveLength(sent + 1);
    const job = posts().at(-1)!;
    expect(job.voice).toBeTruthy();
    expect(job.text).toMatchObject({ value: "Day one" });
    expect(job.captions.lines.map((l: { text: string }) => l.text)).toEqual(["We poured it", "in one day"]);
  });

  it("renders a clip edit once with the words once, and the Accept after it renders nothing", async () => {
    const ref = await uploaded({ hook: STYLED, captions: true });
    const sent = posts().length;
    const res = await clipsPost(json("/api/reels/clips", { ref, clips: [{ file: clip, in: 2, dur: 4, speed: 1 }] }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(posts()).toHaveLength(sent + 1);
    const job = posts().at(-1)!;
    expect(job.text).toMatchObject({ value: "Day one", seconds: 2.5, x: 40, y: 30, sizePct: 9 });
    expect(job.captions.lines.map((l: { text: string }) => l.text)).toEqual(["We poured it", "in one day"]);
    await land(job);
    await accept(ref);
    expect(posts()).toHaveLength(sent + 1);
    expect((await rowOf(ref)).cut.stage).toBe("final_review");
  });

  it("renders nothing for an Accept that sends only the words, as accept_cut does", async () => {
    const ref = await fromRender({ hook: STYLED, captions: true });
    const sent = posts().length;
    const form = new FormData();
    for (const [k, v] of Object.entries({ ref, voice: "0", hook: "Day one" })) form.set(k, v);
    expect((await acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }))).status).toBe(200);
    expect(posts()).toHaveLength(sent);
    expect((await rowOf(ref)).cut.stage).toBe("final_review");
  });

  it("resets the words when the same cut is uploaded again", async () => {
    const first = await uploaded({ hook: HOOK, captions: true });
    const again = await uploaded({}, {});
    expect(again).toBe(first);
    const { cut } = await rowOf(again);
    expect(cut.hookBurned).toBe("");
    expect(cut.clips!.burned).toBeUndefined();
    expect(cut.clips!.burnedCaptions).toBeUndefined();
  });
});

describe("a finish that says something else than the render has", () => {
  it("keeps the render's words as what is in the video and takes finish's as the settings, so Accept renders them", async () => {
    const ref = await fromRender({ hook: HOOK }, { hook: "Day two" });
    const { cut } = await rowOf(ref);
    expect(cut).toMatchObject({ hook: "Day two", hookBurned: "Day one" });
    const sent = posts().length;
    await accept(ref);
    expect(posts()).toHaveLength(sent + 1);
    expect(posts().at(-1)!.text).toMatchObject({ value: "Day two" });
  });
});

describe("uploads without words_in_video", () => {
  it("record nothing as burned, and Accept renders as before", async () => {
    const ref = await uploaded({ hook: HOOK, captions: true }, {});
    const { cut } = await rowOf(ref);
    expect(cut.hookBurned).toBe("");
    expect(cut.clips!.burned).toBeUndefined();
    expect(cut.clips!.burnedCaptions).toBeUndefined();
    const sent = posts().length;
    await accept(ref);
    expect(posts()).toHaveLength(sent + 1);
  });

  it("refuses words_in_video without clips or without words, in a plain sentence", async () => {
    await expect(uploaded({}, { words_in_video: true })).rejects.toThrow(/words_in_video says/);
    await expect(uploaded({ hook: HOOK }, { words_in_video: true, clips: undefined })).rejects.toThrow(/words_in_video says/);
  });
});

describe("Back to the original cut", () => {
  it("records the uploader's own words as in the video again", async () => {
    const ref = await fromRender({ hook: HOOK, captions: true });
    const first = (await rowOf(ref)).cut;
    await accept(ref, { hook: "Day two" });
    const job = posts().at(-1)!;
    await land(job);
    const landed = (await rowOf(ref)).cut;
    expect(landed.hookBurned).toBe("Day two");
    expect(landed.clips!.original).toMatchObject({ hookBurned: "Day one", burned: first.clips!.burned, burnedCaptions: first.clips!.burnedCaptions });
    const reopened = landed; // sent back to Review and edit
    await db.update(schema.reelCuts).set({ status: "ready", cut: { ...reopened, stage: "cut_review" } }).where(eq(schema.reelCuts.id, ref));
    await revertCloudClips({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug }, ref, true);
    const back = (await rowOf(ref)).cut;
    expect(back.hookBurned).toBe("Day one");
    expect(back.clips!.burned).toEqual(first.clips!.burned);
    expect(back.clips!.burnedCaptions).toEqual(first.clips!.burnedCaptions);
  });
});
