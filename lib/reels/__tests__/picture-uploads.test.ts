/**
 * Carousels and single picture posts sent through the connector (lib/reels/picture-uploads.ts and the tools in
 * lib/mcp/tools/carousels.ts): the pictures land on Review and edit only after every check passes, the kind never
 * changes, and every refusal leaves the row, its history and the media rows exactly as they were.
 * In-memory database; R2 is faked (head by key) and the ranged read is injected.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.APP_URL;
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const store = vi.hoisted(() => new Map<string, { size: number; bytes: Buffer }>());
const room = vi.hoisted(() => ({ full: false }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  presignGet: vi.fn((key: string) => `https://r2.test/get/${key}`),
  headObject: vi.fn(async (key: string): Promise<{ size: number; contentType: string; etag: string } | null> => {
    const f = store.get(key);
    return f ? { size: f.size, contentType: "image/jpeg", etag: '"e"' } : null;
  }),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
vi.mock("@/lib/limits/storage", async () => {
  const actual = await vi.importActual<typeof import("@/lib/limits/storage")>("@/lib/limits/storage");
  return { ...actual, storageRoom: async (ws: string) => (room.full ? { usedBytes: 10, limitBytes: 10, full: true } : actual.storageRoom(ws)) };
});

import type { BrandAccess } from "@/lib/editor/external-cut";
import type { ToolContext } from "@/lib/mcp/run-tool";
import { finishCarouselUpload, startCarouselUpload } from "@/lib/mcp/tools/carousels";
import { listCutsTool } from "@/lib/mcp/tools/reels";
import { MAX_SLIDE_BYTES, finishPictureUpload, startPictureUpload, type PictureDeps, type StartPictureUploadInput } from "@/lib/reels/picture-uploads";
import { listUploadedCuts } from "@/lib/reels/stores/cloud";
import { acceptCut, patchCut } from "@/lib/reels/stores/review";
import { finishUpload, startUpload } from "@/lib/reels/uploads";

let db: TestDb;
let a: Seeded;
let b: Seeded;
const accessOf = (s: Seeded): BrandAccess => ({ workspaceId: s.workspaceId, brandId: s.brandId, userId: s.user.userId });
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const ctxOf = (s: Seeded): ToolContext => ({ user: s.user, workspaceId: s.workspaceId, role: "organization_admin", level: "write", brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" } });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
// The seeded workspaces already have media rows: count only what the tests add.
let baseMedia = 0;
const mediaCount = async () => (await db.select().from(schema.mediaObjects)).length - baseMedia;
const addedMedia = async () => (await db.select().from(schema.mediaObjects)).filter((m) => m.filename.startsWith("post-") || m.filename.startsWith("video-") || m.filename.startsWith("pictures-") || /-v\d+(-slide-\d+\.jpg|-thumb\.jpg|\.mp4)$/.test(m.filename));

// Hand-built JPEGs: SOI, a JFIF segment, optional extra segments, a frame header (SOF0), padding and a scan marker.
const u16 = (n: number) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
const jfif = segment(0xe0, Buffer.concat([Buffer.from("JFIF\0"), Buffer.alloc(9)]));
function jpeg(width: number, height: number, opts: { extra?: Buffer; pad?: number; noSize?: boolean } = {}): Buffer {
  const sof = segment(0xc0, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([1, 1, 0x11, 0])]));
  return Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, opts.extra ?? Buffer.alloc(0), opts.noSize ? Buffer.alloc(0) : sof, Buffer.from([0xff, 0xda, 0, 2]), Buffer.alloc(opts.pad ?? 3000, 7)]);
}
const EXIF = segment(0xe1, Buffer.from("Exif\0\0GPS"));
const XMP = segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0"));
const IPTC = segment(0xed, Buffer.from("Photoshop 3.0\0"));

const deps: PictureDeps = { readHead: async (key, bytes) => (store.get(key)?.bytes ?? Buffer.alloc(0)).subarray(0, bytes) };
const keyOf = (url: string) => url.replace(/^https:\/\/r2\.test\/put\//, "").replace(/\?exp=\d+$/, "");

interface Begun {
  started: Awaited<ReturnType<typeof startPictureUpload>>;
  keys: Record<string, string>;
}
/** Starts an upload of `n` good slides (1080x1350, each a different size) and puts the files in the fake bucket; `over` replaces files by name. */
async function begin(n: number, over: Record<string, { bytes?: Buffer; size?: number } | null> = {}, extra: Partial<StartPictureUploadInput> = {}, s = a): Promise<Begun> {
  const good = (i: number) => jpeg(1080, 1350, { pad: 3000 + i * 10 });
  const declared = Array.from({ length: n }, (_, i) => (over[`slide-0${i + 1}.jpg`]?.bytes ?? good(i)).length);
  const started = await startPictureUpload(accessOf(s), { title: "Beach day", slideSizes: declared, caption: "Sunny", job: "alpha-2026-12-01-beach", cutId: "post-a", ...extra });
  const keys: Record<string, string> = {};
  for (const f of started.files) {
    keys[f.file] = keyOf(f.uploadUrl);
    const o = over[f.file];
    if (o === null) continue; // not uploaded
    const i = Number(/slide-0?(\d+)/.exec(f.file)?.[1] ?? 0) - 1;
    const bytes = o?.bytes ?? (f.file === "thumb.jpg" ? jpeg(512, 640, { pad: 1000 }) : good(i));
    store.set(keys[f.file], { size: o?.size ?? bytes.length, bytes });
  }
  return { started, keys };
}
const done = async (n: number, over: Parameters<typeof begin>[1] = {}, extra: Partial<StartPictureUploadInput> = {}) => {
  const b0 = await begin(n, over, extra);
  return { ...b0, finished: await finishPictureUpload(accessOf(a), b0.started.cutRef, deps) };
};

/** Everything a refusal must leave alone. */
const snap = async (id: string) => {
  const r = await rowOf(id);
  return { snapshot: JSON.stringify({ cut: r.cut, version: r.version, status: r.status, history: r.history, pending: r.pending }), media: await mediaCount() };
};
async function expectNothingWritten(id: string, work: () => Promise<unknown>, message: RegExp) {
  const before = await snap(id);
  await expect(work()).rejects.toThrow(message);
  expect(await snap(id)).toEqual(before);
}
async function schedulePost(rowId: string, s: Seeded, status: "queued" | "published"): Promise<string> {
  const [brief] = await db.insert(schema.briefs).values({ brandId: s.brandId, channel: "instagram", format: "reel", title: "t" }).returning({ id: schema.briefs.id });
  const [draft] = await db.insert(schema.drafts).values({ briefId: brief.id, brandId: s.brandId, channel: "instagram", format: "reel", caption: "c", status: "scheduled" }).returning({ id: schema.drafts.id });
  const [post] = await db.insert(schema.posts).values({ draftId: draft.id, brandId: s.brandId, channel: "instagram", status, scheduledFor: new Date(Date.now() + 86_400_000) }).returning({ id: schema.posts.id });
  const row = await rowOf(rowId);
  await db.update(schema.reelCuts).set({ cut: { ...row.cut, stage: "scheduled", postId: post.id, scheduledFor: new Date(Date.now() + 86_400_000).toISOString() } }).where(eq(schema.reelCuts.id, rowId));
  return post.id;
}
async function videoRow(cutId = "post-a"): Promise<string> {
  const v = await startUpload(accessOf(a), { title: "Video", seconds: 20, sizeBytes: 5000, mode: "music", job: "alpha-2026-12-01-beach", cutId });
  store.set(keyOf(v.uploadUrl), { size: 5000, bytes: Buffer.alloc(10) });
  await finishUpload(accessOf(a), v.cutRef);
  return v.cutRef;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  baseMedia = (await db.select().from(schema.mediaObjects)).length;
  store.clear();
  room.full = false;
  vi.clearAllMocks();
});

describe("a carousel and a single picture post", () => {
  it("starts with links for every slide and the thumb, the exact commands, and shows nothing until finish", async () => {
    const { started } = await begin(3);
    expect(started).toMatchObject({ version: 1, kind: "carousel" });
    expect(started.files.map((f) => f.file)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg", "thumb.jpg"]);
    expect(started.files[0]).toMatchObject({ uploadHeaders: { "Content-Type": "image/jpeg" } });
    const [first, , , thumbLink] = started.files;
    expect(first.uploadUrl).toMatch(new RegExp(`^https://r2\\.test/put/ws/${a.workspaceId}/reels/${started.cutRef}/v1-[0-9a-f-]{36}/slide-01\\.jpg\\?exp=3600$`));
    expect(keyOf(first.uploadUrl).split("/").slice(0, -1)).toEqual(keyOf(thumbLink.uploadUrl).split("/").slice(0, -1));
    expect(started.prepare).toHaveLength(4);
    expect(started.prepare[1]).toBe('ffmpeg -hide_banner -loglevel error -y -i "<image-02>" -map_metadata -1 -frames:v 1 -vf "scale=1080:1350:force_original_aspect_ratio=increase,crop=\'trunc(min(iw,4096)/2)*2\':\'trunc(min(ih,4096)/2)*2\'" -q:v 2 -update 1 "<dir>/slide-02.jpg"');
    expect(started.prepare[3]).toBe('ffmpeg -hide_banner -loglevel error -y -i "<image-01>" -map_metadata -1 -frames:v 1 -vf "scale=512:640:force_original_aspect_ratio=increase,crop=512:640" -q:v 4 -update 1 "<dir>/thumb.jpg"');
    expect(started.upload[3]).toBe(`curl -fsS -X PUT --upload-file "<dir>/thumb.jpg" -H "Content-Type: image/jpeg" "${thumbLink.uploadUrl}"`);
    const row = await rowOf(started.cutRef);
    expect(row).toMatchObject({ status: "pending", version: 0 });
    expect(row.pending).toMatchObject({ kind: "carousel", version: 1, mode: "music", seconds: 0, coverAt: null, music: null });
    expect(row.pending?.slides).toHaveLength(3);
    expect(row.pending?.key).toBe(row.pending?.slides?.[0].key);
    expect(row.pending?.sizeBytes).toBe(row.pending!.slides!.reduce((n, s) => n + s.sizeBytes, 0));
    expect(await listUploadedCuts(scopeOf(a))).toEqual([]);
  });

  it("puts a carousel of 3 on Review and edit only, with media rows for each slide and the thumb", async () => {
    const { started, keys, finished } = await done(3, {}, { hookOptions: ["Swipe"] });
    expect(finished).toEqual({ cutRef: started.cutRef, version: 1, kind: "carousel", slideCount: 3, reviewUrl: "https://app.nekter.io/instagram/cuts" });
    const row = await rowOf(started.cutRef);
    expect(row).toMatchObject({ status: "ready", version: 1, pending: null, history: [] });
    expect(row.cut).toMatchObject({ kind: "carousel", stage: "cut_review", seconds: 0, mode: "music", hook: "", hookBurned: "", hookOptions: ["Swipe"], caption: "Sunny", coverAt: 0, title: "Beach day" });
    expect(row.cut.preview).toBe(keys["slide-01.jpg"]);
    expect(row.cut.final).toBe(keys["slide-01.jpg"]);
    expect(row.cut.slides?.map((s) => [s.file, s.key, s.width, s.height])).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"].map((f) => [f, keys[f], 1080, 1350]));
    expect(row.cut.thumb?.key).toBe(keys["thumb.jpg"]);
    expect(row.cut.postId).toBeUndefined();
    expect(row.cut.approval).toBeUndefined();

    const media = await addedMedia();
    expect(media).toHaveLength(4);
    expect(media.map((m) => m.r2Key).sort()).toEqual(Object.values(keys).sort());
    expect(media.every((m) => m.kind === "preview" && m.contentType === "image/jpeg" && m.conversationId === null && m.brandId === a.brandId)).toBe(true);
    expect(media.find((m) => m.r2Key === keys["slide-02.jpg"])).toMatchObject({ filename: "post-a-v1-slide-02.jpg", sizeBytes: row.cut.slides![1].sizeBytes });
    expect(row.cut.mediaId).toBe(media.find((m) => m.r2Key === keys["slide-01.jpg"])!.id);
    expect(row.cut.slides!.every((s) => s.mediaId && media.some((m) => m.id === s.mediaId))).toBe(true);

    const [view] = await listUploadedCuts(scopeOf(a));
    expect(view).toMatchObject({ kind: "carousel", slides: ["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"] });
    expect(JSON.stringify(view)).not.toContain("ws/");
  });

  it("makes a single picture post from one picture", async () => {
    const { started, finished } = await done(1);
    expect(finished).toMatchObject({ kind: "image", slideCount: 1, version: 1 });
    expect(started.kind).toBe("image");
    const row = await rowOf(started.cutRef);
    expect(row.cut).toMatchObject({ kind: "image", stage: "cut_review" });
    expect(row.cut.slides).toHaveLength(1);
    expect(await mediaCount()).toBe(2);
  });

  it("is safe to finish twice: same answer, nothing changed", async () => {
    const { started, finished } = await done(2);
    const before = await snap(started.cutRef);
    expect(await finishPictureUpload(accessOf(a), started.cutRef, deps)).toEqual(finished);
    expect(await snap(started.cutRef)).toEqual(before);
  });

  it("takes a new version of a carousel in the same row, keeping the old slides in history", async () => {
    const first = await done(3);
    const old = (await rowOf(first.started.cutRef)).cut;
    const again = await done(2, {}, { caption: "" });
    expect(again.started.cutRef).toBe(first.started.cutRef);
    expect(again.finished).toMatchObject({ version: 2, kind: "carousel", slideCount: 2 });
    const row = await rowOf(first.started.cutRef);
    expect(row.version).toBe(2);
    expect(row.cut.slides).toHaveLength(2);
    expect(row.cut.caption).toBe("Sunny");
    expect(row.history).toEqual([{ version: 1, key: old.preview, mediaId: old.mediaId, replacedAt: expect.any(String), slides: old.slides, thumb: old.thumb }]);
    expect(row.history[0].slides).toHaveLength(3);
    expect(await mediaCount()).toBe(4 + 3);
    expect(await listUploadedCuts(scopeOf(a))).toHaveLength(1);
  });

  it("takes a new version of a single picture post, and a changed note and approval do not carry over", async () => {
    const first = await done(1);
    await patchCut(scopeOf(a), first.started.cutRef, { action: "request_changes", note: "Brighter" }, false);
    const again = await done(1);
    expect(again.finished.version).toBe(2);
    const row = await rowOf(first.started.cutRef);
    expect(row.cut).toMatchObject({ kind: "image", stage: "cut_review" });
    expect(row.cut.note).toBeUndefined();
    expect(row.cut.changesRequested).toBeUndefined();
    expect(row.history[0].slides).toHaveLength(1);
  });

  it("is reviewed without editing: accept goes straight to Final review, a trim or opening text is refused, clip notes are refused, a plain note works", async () => {
    const { started } = await done(2);
    const ref = started.cutRef;
    const none = { keep: null, voice: false, hook: "", placement: null, audio: null };
    await expectNothingWritten(ref, () => acceptCut(scopeOf(a), ref, { ...none, keep: [{ from: 0, to: 1 }] }, false), /cannot be trimmed/);
    await expectNothingWritten(ref, () => acceptCut(scopeOf(a), ref, { ...none, hook: "Look" }, false), /cannot be trimmed/);
    await expectNothingWritten(ref, () => acceptCut(scopeOf(a), ref, { ...none, voice: true }, false), /cannot be trimmed/);
    await expectNothingWritten(ref, () => patchCut(scopeOf(a), ref, { action: "request_changes", clipNotes: [{ file: "x.mp4", from: 0, to: 1, text: "no" }] as never }, false), /not available for a carousel/);
    expect((await patchCut(scopeOf(a), ref, { action: "request_changes", note: "Swap slide 2" }, false)).stage).toBe("cut_review");
    expect((await patchCut(scopeOf(a), ref, { action: "save_caption", caption: "New words" }, false)).caption).toBe("New words");
    expect((await acceptCut(scopeOf(a), ref, none, false)).stage).toBe("final_review");
    expect((await rowOf(ref)).cut).toMatchObject({ stage: "final_review", changesRequested: false, caption: "New words" });
  });
});

describe("the connector tools", () => {
  const text = (v: unknown) => v as Record<string, unknown>;

  it("send pictures with cut_ref, and list_cuts shows kind and slideCount with no seconds, trim or storage key", async () => {
    const good = jpeg(1080, 1350);
    const started = text(await startCarouselUpload.handler({ brand: a.slug, title: "Opening", slide_sizes: [good.length, good.length], job: "alpha-job", cut_id: "c1", caption: "Hi" } as never, ctxOf(a)));
    expect(started).toMatchObject({ cut_ref: expect.any(String), kind: "carousel", version: 1 });
    expect(String(started.next)).toContain("finish_carousel_upload with cut_ref");
    for (const f of started.files as Array<{ file: string; uploadUrl: string }>) store.set(keyOf(f.uploadUrl), { size: f.file === "thumb.jpg" ? 900 : good.length, bytes: f.file === "thumb.jpg" ? jpeg(512, 640, { pad: 700 }) : good });
    // The tool uses the real ranged read (a fetch of a presigned link): give it a fetch over the fake bucket.
    vi.stubGlobal("fetch", async (url: string) => {
      const f = store.get(String(url).replace("https://r2.test/get/", ""));
      return f ? new Response(new Uint8Array(f.bytes), { status: 206 }) : new Response("", { status: 404 });
    });
    try {
      const finished = text(await finishCarouselUpload.handler({ brand: a.slug, cut_ref: started.cut_ref } as never, ctxOf(a)));
      expect(finished).toMatchObject({ kind: "carousel", slide_count: 2, version: 1, review_url: "https://app.nekter.io/instagram/cuts" });
    } finally {
      vi.unstubAllGlobals();
    }
    const cuts = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    const mine = cuts.find((c) => c.place === "review")!;
    expect(mine).toMatchObject({ kind: "carousel", slideCount: 2, title: "Opening", stage: "cut_review", status: "waiting for review", caption: "Hi" });
    expect(mine).not.toHaveProperty("seconds");
    expect(mine).not.toHaveProperty("trim");
    expect(JSON.stringify(cuts)).not.toMatch(/ws\/|r2Key|mediaId/);
  });

  it("list_cuts still shows a video with kind video, seconds and trim", async () => {
    await videoRow();
    const cuts = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect(cuts.find((c) => c.place === "review")).toMatchObject({ kind: "video", seconds: 20, trim: null });
  });

});

describe("refusals at start", () => {
  const sizes = (slideSizes: number[]) => startPictureUpload(accessOf(a), { title: "T", slideSizes });
  it("no slides, more than ten, a size of 0, a slide over 8 MiB, a title that is empty", async () => {
    await expect(sizes([])).rejects.toThrow(/at least one picture/);
    await expect(sizes(Array(11).fill(1000))).rejects.toThrow(/at most 10 pictures/);
    await expect(sizes([1000, 0])).rejects.toThrow(/size in bytes/);
    await expect(sizes([MAX_SLIDE_BYTES + 1])).rejects.toThrow(/over 8 MB/);
    await expect(startPictureUpload(accessOf(a), { title: " ", slideSizes: [1000] })).rejects.toThrow(/title/);
    await expect(startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000], job: "../x" })).rejects.toThrow(/job may only use/);
    expect(await db.select().from(schema.reelCuts)).toHaveLength(0);
    expect(r2.presignPut).not.toHaveBeenCalled();
  });

  it("a workspace that is out of storage", async () => {
    room.full = true;
    await expect(sizes([1000])).rejects.toThrow(/out of storage/);
    expect(await db.select().from(schema.reelCuts)).toHaveLength(0);
    expect(r2.presignPut).not.toHaveBeenCalled();
  });

  it("pictures onto a video row", async () => {
    const ref = await videoRow();
    await expectNothingWritten(ref, () => startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000], job: "alpha-2026-12-01-beach", cutId: "post-a" }), /That cut is a video, so pictures cannot replace it/);
    expect(r2.presignPut).toHaveBeenCalledTimes(1); // only the video's own link
  });

  it("three pictures onto an image row, and one picture onto a carousel row", async () => {
    const image = await done(1);
    await expectNothingWritten(image.started.cutRef, () => startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000, 1000, 1000], job: "alpha-2026-12-01-beach", cutId: "post-a" }), /single picture post, so it takes exactly one picture; you sent 3/);
    const carousel = await done(3, {}, { cutId: "post-b" });
    await expectNothingWritten(carousel.started.cutRef, () => startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000], job: "alpha-2026-12-01-beach", cutId: "post-b" }), /carousel, so it takes two or more pictures; you sent 1/);
  });

  it("a video onto a picture row", async () => {
    const carousel = await done(2);
    await expectNothingWritten(carousel.started.cutRef, () => startUpload(accessOf(a), { title: "V", seconds: 10, sizeBytes: 5000, mode: "music", job: "alpha-2026-12-01-beach", cutId: "post-a" }), /a carousel, so a video cannot replace it. Send pictures with start_carousel_upload/);
    const image = await done(1, {}, { cutId: "post-c" });
    await expectNothingWritten(image.started.cutRef, () => startUpload(accessOf(a), { title: "V", seconds: 10, sizeBytes: 5000, mode: "music", job: "alpha-2026-12-01-beach", cutId: "post-c" }), /single picture post, so a video cannot replace it/);
  });

  it("a cut that is scheduled or posted", async () => {
    const { started } = await done(2);
    const postId = await schedulePost(started.cutRef, a, "queued");
    await expectNothingWritten(started.cutRef, () => startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000, 1000], job: "alpha-2026-12-01-beach", cutId: "post-a" }), /is scheduled\. Unschedule it first/);
    await db.update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId));
    await expectNothingWritten(started.cutRef, () => startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000, 1000], job: "alpha-2026-12-01-beach", cutId: "post-a" }), /already posted/);
  });
});

describe("refusals at finish", () => {
  const finish = (ref: string) => () => finishPictureUpload(accessOf(a), ref, deps);

  it("another brand's or workspace's cut_ref reads as missing, and a made-up one too", async () => {
    const theirs = await begin(2, {}, {}, b);
    await expect(finishPictureUpload(accessOf(a), theirs.started.cutRef, deps)).rejects.toMatchObject({ status: 404 });
    await expect(finishPictureUpload({ ...accessOf(a), brandId: b.brandId }, (await begin(1)).started.cutRef, deps)).rejects.toThrow(/belongs to this brand/);
    await expect(finishPictureUpload(accessOf(a), "00000000-0000-4000-8000-000000000001", deps)).rejects.toMatchObject({ status: 404 });
    expect((await rowOf(theirs.started.cutRef)).status).toBe("pending");
    expect(await mediaCount()).toBe(0);
  });

  it("an upload started more than a day ago", async () => {
    const { started } = await begin(2);
    const row = await rowOf(started.cutRef);
    await db.update(schema.reelCuts).set({ pending: { ...row.pending!, startedAt: new Date(Date.now() - 25 * 3600_000).toISOString() } }).where(eq(schema.reelCuts.id, row.id));
    await expectNothingWritten(started.cutRef, finish(started.cutRef), /more than a day ago/);
  });

  it("a missing slide and a missing thumb", async () => {
    const one = await begin(3, { "slide-02.jpg": null });
    await expectNothingWritten(one.started.cutRef, finish(one.started.cutRef), /slide-02\.jpg has not arrived yet\. Run its upload line again, then call finish_carousel_upload/);
    const two = await begin(2, { "thumb.jpg": null }, { cutId: "post-b" });
    await expectNothingWritten(two.started.cutRef, finish(two.started.cutRef), /thumb\.jpg has not arrived yet/);
  });

  it("a slide whose size differs from the declared one", async () => {
    const { started } = await begin(2, { "slide-02.jpg": { size: 4000 } });
    await expectNothingWritten(started.cutRef, finish(started.cutRef), /slide-02\.jpg that arrived is 4000 bytes but slide_sizes said/);
  });

  it("a thumb outside its bounds", async () => {
    const small = await begin(1, { "thumb.jpg": { bytes: jpeg(512, 640, { pad: 63 }) } });
    await expectNothingWritten(small.started.cutRef, finish(small.started.cutRef), /thumb\.jpg is 100 bytes/);
    const big = await begin(1, { "thumb.jpg": { size: 3 * 1024 * 1024 } }, { cutId: "post-b" });
    await expectNothingWritten(big.started.cutRef, finish(big.started.cutRef), /thumb\.jpg is 3145728 bytes/);
  });

  it.each([
    ["EXIF on a slide", { "slide-01.jpg": { bytes: jpeg(1080, 1350, { extra: EXIF }) } }, /slide-01\.jpg carries embedded metadata \(Exif segment\)\. Run the prepare commands again on the original pictures/],
    ["XMP on the thumb", { "thumb.jpg": { bytes: jpeg(512, 640, { extra: XMP }) } }, /thumb\.jpg carries embedded metadata \(XMP packet\)/],
    ["IPTC on a slide", { "slide-02.jpg": { bytes: jpeg(1080, 1350, { extra: IPTC }) } }, /slide-02\.jpg carries embedded metadata \(IPTC block\)/],
    ["a slide that is not a JPEG", { "slide-02.jpg": { bytes: Buffer.alloc(3000, 9) } }, /slide-02\.jpg is not a JPEG/],
    ["a thumb that is not a JPEG", { "thumb.jpg": { bytes: Buffer.alloc(3000, 9) } }, /thumb\.jpg is not a JPEG/],
    ["a slide whose size cannot be read", { "slide-01.jpg": { bytes: jpeg(1080, 1350, { noSize: true }) } }, /size of slide-01\.jpg could not be read/],
    ["a side over 4096", { "slide-01.jpg": { bytes: jpeg(1080, 4200) }, "slide-02.jpg": { bytes: jpeg(1080, 4200) } }, /slide-01\.jpg is 1080 by 4200, which does not fit the portrait post \(1080 by 1350\)\. Each picture must be at least 1080 wide and at least 1350 tall, with no side over 4096\./],
    ["a ratio too wide that does not cover the frame", { "slide-01.jpg": { bytes: jpeg(2000, 1000) }, "slide-02.jpg": { bytes: jpeg(2000, 1000) } }, /slide-01\.jpg is 2000 by 1000, which does not fit the portrait post/],
    ["slides of different sizes, one too short", { "slide-02.jpg": { bytes: jpeg(1080, 1080) } }, /slide-02\.jpg is 1080 by 1080, which does not fit the portrait post/],
  ] as Array<[string, Record<string, { bytes: Buffer }>, RegExp]>)("%s", async (_label, over, message) => {
    const { started } = await begin(2, over);
    await expectNothingWritten(started.cutRef, finish(started.cutRef), message);
    expect(await rowOf(started.cutRef)).toMatchObject({ status: "pending", version: 0 });
  });

  it("a refusal on a new version leaves the earlier version in review untouched", async () => {
    const first = await done(2);
    const { started } = await begin(2, { "slide-02.jpg": { bytes: jpeg(1080, 1350, { extra: EXIF }) } });
    expect(started.cutRef).toBe(first.started.cutRef);
    await expectNothingWritten(started.cutRef, finish(started.cutRef), /embedded metadata/);
    expect(await rowOf(started.cutRef)).toMatchObject({ version: 1, status: "ready", history: [] });
  });

  it("a cut that became scheduled or posted between start and finish", async () => {
    const first = await done(2);
    const next = await begin(2);
    const postId = await schedulePost(first.started.cutRef, a, "queued");
    await expectNothingWritten(next.started.cutRef, finish(next.started.cutRef), /Unschedule it first/);
    await db.update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId));
    await expectNothingWritten(next.started.cutRef, finish(next.started.cutRef), /already posted/);
    expect((await rowOf(first.started.cutRef)).version).toBe(1);
  });

  it("a newer upload started while the files were being checked", async () => {
    const first = await begin(2);
    let restarted = false;
    const racing: PictureDeps = {
      readHead: async (key, bytes) => {
        if (!restarted) {
          restarted = true;
          await startPictureUpload(accessOf(a), { title: "Beach day", slideSizes: [3000, 3000], job: "alpha-2026-12-01-beach", cutId: "post-a" });
        }
        return deps.readHead(key, bytes);
      },
    };
    const before = await snap(first.started.cutRef);
    await expect(finishPictureUpload(accessOf(a), first.started.cutRef, racing)).rejects.toThrow(/newer upload of this cut was started meanwhile/);
    const after = await snap(first.started.cutRef);
    expect(after.media).toBe(before.media);
    expect(await rowOf(first.started.cutRef)).toMatchObject({ status: "pending", version: 0 });
  });
});

describe("a video and a picture upload crossing", () => {
  it("finish_cut_upload refuses a picture upload and finish_carousel_upload refuses a video upload, writing nothing", async () => {
    const pictures = await begin(2);
    await expectNothingWritten(pictures.started.cutRef, () => finishUpload(accessOf(a), pictures.started.cutRef), /Finish it with finish_carousel_upload/);

    const v = await startUpload(accessOf(a), { title: "V", seconds: 10, sizeBytes: 5000, mode: "music", job: "alpha-2026-12-01-beach", cutId: "video-b" });
    store.set(keyOf(v.uploadUrl), { size: 5000, bytes: Buffer.alloc(10) });
    await expectNothingWritten(v.cutRef, () => finishPictureUpload(accessOf(a), v.cutRef, deps), /That upload is a video\. Finish it with finish_cut_upload/);
    expect(await mediaCount()).toBe(0);
    expect((await finishUpload(accessOf(a), v.cutRef)).version).toBe(1);
  });

  it("finishing a finished video as pictures refuses too (nothing pending)", async () => {
    const ref = await videoRow();
    await expectNothingWritten(ref, () => finishPictureUpload(accessOf(a), ref, deps), /cannot be finished/);
  });
});

describe("slide text sent as settings", () => {
  const text = (v: unknown) => v as Record<string, unknown>;
  it("is kept by slide file name with defaults filled in, lands on the cut at finish, and a revision replaces it", async () => {
    const { started } = await done(3, {}, { slideText: [{ slide: 1, text: " Hook\r\nline " }, { slide: 3, text: "Save it", x: 30, y: 80, size: 9, width: 60, color: "white" }] });
    const fallback = (await rowOf(started.cutRef)).cut.slideText!["slide-01.jpg"].color;
    expect((await rowOf(started.cutRef)).cut.slideText).toEqual({
      "slide-01.jpg": { text: "Hook\nline", x: 50, y: 15, size: 7, width: 88, color: fallback },
      "slide-03.jpg": { text: "Save it", x: 30, y: 80, size: 9, width: 60, color: "white" },
    });
    await done(2);
    expect((await rowOf(started.cutRef)).cut.slideText).toBeUndefined();
  });

  it("refuses a slide that is not sent, a slide twice, bad ranges and colours, and long words, through the connector too", async () => {
    const start = (slideText: unknown) => startPictureUpload(accessOf(a), { title: "T", slideSizes: [1000, 1000], slideText } as StartPictureUploadInput);
    await expect(start([{ slide: 3, text: "x" }])).rejects.toThrow(/names slide 3, but you are sending 2 pictures/);
    await expect(start([{ slide: 1, text: "x" }, { slide: 1, text: "y" }])).rejects.toThrow(/slide 1 twice/);
    await expect(start([{ slide: 1, text: "x", y: 99 }])).rejects.toThrow(/slide_text\.y is 5 to 95/);
    await expect(start([{ slide: 1, text: "x", color: "#fff" }])).rejects.toThrow(/slide_text\.color must be one of/);
    await expect(start([{ slide: 1, text: "x".repeat(121) }])).rejects.toThrow(/under 120 characters/);
    await expect(start([{ slide: 1, text: "  " }])).rejects.toThrow(/leave the slide out/);
    await expect(start([{ slide: 1, text: "x", font: "Comic" }])).rejects.toThrow();
    expect(await db.select().from(schema.reelCuts)).toHaveLength(0);
    const tool = text(await startCarouselUpload.handler({ brand: a.slug, title: "T", slide_sizes: [1000, 1000], slide_text: [{ slide: 2, text: "Two" }] } as never, ctxOf(a)));
    expect((await rowOf(String(tool.cut_ref))).pending).toMatchObject({ slideText: { "slide-02.jpg": { text: "Two" } } });
  });
});

describe("whole pictures", () => {
  const sized = (sizes: Array<[number, number]>) => Object.fromEntries(sizes.map(([w, h], i) => [`slide-0${i + 1}.jpg`, { bytes: jpeg(w, h, { pad: 3000 + i }) }]));
  it("takes slides of different sizes that each cover the portrait frame, and keeps a focus as a first frame", async () => {
    const { finished } = await done(3, sized([[1080, 1350], [1080, 1440], [2400, 1350]]), { focus: [{ x: 0.2, y: 0.2 }, null, { x: 0.7, y: 0.9 }] });
    const row = await rowOf(finished.cutRef);
    expect(row.cut.postFrame).toEqual({ width: 1080, height: 1350 });
    expect(row.cut.slides!.map((s) => [s.width, s.height])).toEqual([[1080, 1350], [1080, 1440], [2400, 1350]]);
    // Slide 1 fills the frame (nothing to move), slide 3 has room across only.
    expect(row.cut.slideFrame).toEqual({ "slide-03.jpg": { zoom: 1, x: 0.7, y: 0.5 } });
  });
  it("an older editor's same-size slides keep their shape; a shape asked for is used and its commands match", async () => {
    const legacy = await done(2, sized([[1080, 1080], [1080, 1080]]));
    expect((await rowOf(legacy.finished.cutRef)).cut.postFrame).toEqual({ width: 1080, height: 1080 });
    const square = await begin(2, sized([[1440, 1080], [1080, 1080]]), { cutId: "post-sq", shape: "square" });
    expect(square.started.prepare[0]).toContain('-vf "scale=1080:1080:force_original_aspect_ratio=increase,crop=');
    expect(square.started.prepare[2]).toContain("scale=512:512:force_original_aspect_ratio=increase,crop=512:512");
    await finishPictureUpload(accessOf(a), square.started.cutRef, deps, { focus: [{ x: 1, y: 0 }] });
    expect((await rowOf(square.started.cutRef)).cut).toMatchObject({ postFrame: { width: 1080, height: 1080 }, slideFrame: { "slide-01.jpg": { zoom: 1, x: 0.625, y: 0.5 } } });
  });
});
