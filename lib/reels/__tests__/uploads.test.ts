/**
 * Cuts uploaded through the connector into the Reels review pipeline (lib/reels/uploads.ts and the tools in
 * lib/mcp/tools/reels.ts): nothing shows until the file has arrived, Chats on or off does not matter, the same
 * job and cut id becomes the next version in the same row, a scheduled or posted cut refuses a new version,
 * and list_cuts reports the reviewer's note and trim. In-memory database; R2 is mocked.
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
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  presignGet: vi.fn((key: string) => `https://r2.test/get/${key}`),
  headObject: vi.fn(async (): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 5000, contentType: "video/mp4", etag: '"e"' })),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import type { BrandAccess } from "@/lib/editor/external-cut";
import type { ToolContext } from "@/lib/mcp/run-tool";
import { finishCutUpload, listCutsTool, startCutUpload } from "@/lib/mcp/tools/reels";
import { listUploadedCuts } from "@/lib/reels/stores/cloud";
import { acceptCut, patchCut } from "@/lib/reels/stores/review";
import { finishUpload, startUpload, type StartUploadInput } from "@/lib/reels/uploads";
import { workspaceStorageBytes } from "@/lib/limits/storage";

let db: TestDb;
let a: Seeded;
let b: Seeded;
const accessOf = (s: Seeded): BrandAccess => ({ workspaceId: s.workspaceId, brandId: s.brandId, userId: s.user.userId });
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const details = (over: Partial<StartUploadInput> = {}): StartUploadInput => ({ title: "Beach setup", seconds: 24, sizeBytes: 5000, mode: "music", caption: "Sunny", job: "alpha-2026-12-01-beach", cutId: "cut-a", ...over });
const ctxOf = (s: Seeded): ToolContext => ({ user: s.user, workspaceId: s.workspaceId, role: "organization_admin", level: "write", brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" } });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const upload = async (s: Seeded, over: Partial<StartUploadInput> = {}) => {
  const started = await startUpload(accessOf(s), details(over));
  return { started, done: await finishUpload(accessOf(s), started.cutRef) };
};
async function schedulePost(rowId: string, s: Seeded, status: "queued" | "published"): Promise<string> {
  const [brief] = await db.insert(schema.briefs).values({ brandId: s.brandId, channel: "instagram", format: "reel", title: "t" }).returning({ id: schema.briefs.id });
  const [draft] = await db.insert(schema.drafts).values({ briefId: brief.id, brandId: s.brandId, channel: "instagram", format: "reel", caption: "c", status: "scheduled" }).returning({ id: schema.drafts.id });
  const [post] = await db.insert(schema.posts).values({ draftId: draft.id, brandId: s.brandId, channel: "instagram", status, scheduledFor: new Date(Date.now() + 86_400_000) }).returning({ id: schema.posts.id });
  const row = await rowOf(rowId);
  await db.update(schema.reelCuts).set({ cut: { ...row.cut, stage: "scheduled", postId: post.id, scheduledFor: new Date(Date.now() + 86_400_000).toISOString() } }).where(eq(schema.reelCuts.id, rowId));
  return post.id;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  vi.clearAllMocks();
});

describe("starting and finishing an upload", () => {
  it("shows nothing until the file has arrived, then puts version 1 on Review and edit, ready to go straight to Final review", async () => {
    const started = await startUpload(accessOf(a), details());
    expect(started.version).toBe(1);
    expect(started.uploadUrl).toMatch(new RegExp(`^https://r2\\.test/put/ws/${a.workspaceId}/reels/${started.cutRef}/v1-[0-9a-f-]+\\.mp4\\?exp=3600$`));
    expect((await rowOf(started.cutRef)).status).toBe("pending");
    expect(await listUploadedCuts(scopeOf(a))).toEqual([]);

    const done = await finishUpload(accessOf(a), started.cutRef);
    expect(done).toEqual({ cutRef: started.cutRef, version: 1, reviewUrl: "https://app.nekter.io/instagram/cuts" });
    const row = await rowOf(started.cutRef);
    expect(row).toMatchObject({ status: "ready", version: 1, pending: null, job: "alpha-2026-12-01-beach", cutId: "cut-a", brandId: a.brandId });
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "", hookBurned: "", caption: "Sunny", title: "Beach setup", seconds: 24 });
    expect(row.cut.final).toBe(row.cut.preview);

    // The file counts against the workspace's storage through its media row.
    const [media] = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.id, row.cut.mediaId!));
    expect(media).toMatchObject({ kind: "preview", r2Key: row.cut.preview, sizeBytes: 5000, conversationId: null, brandId: a.brandId });
    expect(await workspaceStorageBytes(a.workspaceId)).toBeGreaterThanOrEqual(5000);

    const [listed] = await listUploadedCuts(scopeOf(a));
    expect(listed).toMatchObject({ ref: started.cutRef, id: "cut-a", job: "alpha-2026-12-01-beach", preview: "preview", final: "final", version: 1 });
    expect(JSON.stringify(listed)).not.toContain("ws/");

    // Accepted with no trim and no note: straight to Final review.
    expect((await acceptCut(scopeOf(a), started.cutRef, { keep: null, voice: false, hook: "", placement: null, audio: null }, false)).stage).toBe("final_review");
  });

  it("works with Chats off for the brand, and makes no thread", async () => {
    await db.update(schema.brands).set({ settingsJson: { chatsEnabled: false } }).where(eq(schema.brands.id, a.brandId));
    const { done } = await upload(a);
    expect(done.version).toBe(1);
    expect((await db.select().from(schema.conversations).where(eq(schema.conversations.workspaceId, a.workspaceId))).map((c) => c.closedReason)).not.toContain("upload_pending");
  });

  it("is safe to finish twice: same answer, one media row", async () => {
    const { started, done } = await upload(a);
    expect(await finishUpload(accessOf(a), started.cutRef)).toEqual(done);
    expect(await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.kind, "preview")).then((r) => r.filter((m) => m.conversationId === null))).toHaveLength(1);
  });

  it("refuses a file that is missing or the wrong size, and keeps the cut hidden", async () => {
    const started = await startUpload(accessOf(a), details());
    r2.headObject.mockResolvedValueOnce(null);
    await expect(finishUpload(accessOf(a), started.cutRef)).rejects.toThrow(/No video has arrived/);
    r2.headObject.mockResolvedValueOnce({ size: 4000, contentType: "video/mp4", etag: '"e"' });
    await expect(finishUpload(accessOf(a), started.cutRef)).rejects.toThrow(/4000 bytes but size_bytes said 5000/);
    expect(await listUploadedCuts(scopeOf(a))).toEqual([]);
  });

  it("refuses names that could be paths, and a cover past the end", async () => {
    await expect(startUpload(accessOf(a), details({ job: "../etc" }))).rejects.toThrow(/job may only use/);
    await expect(startUpload(accessOf(a), details({ cutId: "a/b" }))).rejects.toThrow(/cut_id may only use/);
    await expect(startUpload(accessOf(a), details({ coverAt: 30 }))).rejects.toThrow(/cover_at/);
    expect(r2.presignPut).not.toHaveBeenCalled();
  });

  it("never reaches another brand's cut", async () => {
    const theirs = await startUpload(accessOf(b), details());
    await expect(finishUpload(accessOf(a), theirs.cutRef)).rejects.toThrow(/belongs to this brand/);
    expect((await rowOf(theirs.cutRef)).status).toBe("pending");
    // The same job and cut id in two brands are two rows.
    const mine = await startUpload(accessOf(a), details());
    expect(mine.cutRef).not.toBe(theirs.cutRef);
  });
});

describe("a new version of the same cut", () => {
  it("replaces the old one in the same row: back to Review and edit, note and trim cleared, the old file kept in history", async () => {
    const { started } = await upload(a);
    const firstKey = (await rowOf(started.cutRef)).cut.preview;
    await acceptCut(scopeOf(a), started.cutRef, { keep: [{ from: 1, to: 20 }], voice: false, hook: "", placement: null, audio: null }, false);
    await patchCut(scopeOf(a), started.cutRef, { action: "request_changes", note: "Shorter opening" }, false);
    expect((await rowOf(started.cutRef)).cut).toMatchObject({ stage: "editing", changesRequested: true });

    const again = await upload(a, { caption: "", seconds: 19 });
    expect(again.started.cutRef).toBe(started.cutRef);
    expect(again.done.version).toBe(2);
    const row = await rowOf(started.cutRef);
    expect(row.version).toBe(2);
    expect(row.cut).toMatchObject({ stage: "cut_review", seconds: 19, caption: "Sunny" });
    expect(row.cut.note).toBeUndefined();
    expect(row.cut.edits).toBeUndefined();
    expect(row.cut.changesRequested).toBeUndefined();
    expect(row.cut.preview).not.toBe(firstKey);
    expect(row.history).toEqual([expect.objectContaining({ version: 1, key: firstKey })]);
    expect(await listUploadedCuts(scopeOf(a))).toHaveLength(1);
  });

  it("without job and cut_id, a title with \" v2\" lands on the same cut", async () => {
    const first = await upload(a, { job: undefined, cutId: undefined, title: "Beach setup" });
    const second = await upload(a, { job: undefined, cutId: undefined, title: "Beach setup v2" });
    expect(second.started.cutRef).toBe(first.started.cutRef);
    expect(await rowOf(first.started.cutRef)).toMatchObject({ job: "uploads", cutId: "beach-setup", version: 2 });
  });

  it("is refused while the cut is scheduled, and while it is posted; allowed once its post is off the calendar", async () => {
    const { started } = await upload(a);
    const postId = await schedulePost(started.cutRef, a, "queued");
    await expect(startUpload(accessOf(a), details())).rejects.toThrow(/is scheduled\. Unschedule it first/);

    await db.update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId));
    await expect(startUpload(accessOf(a), details())).rejects.toThrow(/already posted/);

    await db.delete(schema.posts).where(eq(schema.posts.id, postId));
    expect((await startUpload(accessOf(a), details())).version).toBe(2);
  });

  it("is refused at finish when the cut was scheduled while the file was uploading", async () => {
    const { started } = await upload(a);
    const next = await startUpload(accessOf(a), details());
    await schedulePost(started.cutRef, a, "queued");
    await expect(finishUpload(accessOf(a), next.cutRef)).rejects.toThrow(/Unschedule it first/);
    expect((await rowOf(started.cutRef)).version).toBe(1);
  });
});

describe("the connector tools", () => {
  const text = (v: unknown) => v as Record<string, unknown>;

  it("upload with cut_ref, then list_cuts shows the note, the trim in seconds and the status, with no storage keys", async () => {
    const started = text(await startCutUpload.handler({ brand: a.slug, title: "Opening day", seconds: 20, size_bytes: 5000, mode: "voice", job: "alpha-job", cut_id: "c1", cover_at: 2 } as never, ctxOf(a)));
    expect(started).toMatchObject({ cut_ref: expect.any(String), version: 1 });
    expect(String(started.next)).toContain("finish_cut_upload with cut_ref");
    const done = text(await finishCutUpload.handler({ brand: a.slug, cut_ref: started.cut_ref } as never, ctxOf(a)));
    expect(done.review_url).toBe("https://app.nekter.io/instagram/cuts");

    const list = async () => text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect((await list())[0]).toMatchObject({ place: "review", cutRef: started.cut_ref, title: "Opening day", version: 1, stage: "cut_review", status: "waiting for review", note: null, trim: null });

    const ref = started.cut_ref as string;
    await patchCut(scopeOf(a), ref, { action: "request_changes", note: "Brighter start" }, false);
    expect((await list())[0]).toMatchObject({ status: "changes requested", note: "Brighter start" });

    await acceptCut(scopeOf(a), ref, { keep: [{ from: 1.5, to: 5 }, { from: 7, to: 20 }], voice: false, hook: "", placement: null, audio: null }, false);
    const [trimmed] = await list();
    expect(trimmed).toMatchObject({ stage: "editing", status: "changes requested", note: null });
    expect(trimmed.trim).toMatchObject({ start: 1.5, end: 20, removed: [{ from: 5, to: 7 }], seconds: 16.5 });
    expect(String((trimmed.trim as { summary: string }).summary)).toBe("Keep 1.5s to 20s, and cut out 5s to 7s. New length 16.5s.");
    expect(JSON.stringify(await list())).not.toMatch(/ws\/|r2Key|mediaId/);
  });

  it("merges uploaded cuts with older Chats threads, newest first, and reports scheduled and posted", async () => {
    const { started } = await upload(a);
    const postId = await schedulePost(started.cutRef, a, "queued");
    const cuts = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect(cuts.find((c) => c.place === "review")).toMatchObject({ status: "scheduled", scheduledFor: expect.any(String) });
    expect(cuts.some((c) => c.place === "chat")).toBe(true);

    await db.update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId));
    const after = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect(after.find((c) => c.place === "review")).toMatchObject({ stage: "posted", status: "posted" });
  });

  it("lists only the brand it was checked against, and finish needs a cut_ref", async () => {
    await upload(b);
    const cuts = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect(cuts.filter((c) => c.place === "review")).toEqual([]);
    await expect(finishCutUpload.handler({ brand: a.slug } as never, ctxOf(a))).rejects.toThrow(/cut_ref/);
  });
});
