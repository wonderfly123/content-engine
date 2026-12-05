/**
 * A cut finished on someone's own computer and uploaded through the connector: the limits on what
 * is accepted, the hidden state until the file has arrived, one brand never reaching another's
 * upload, finishing twice, and what the thread shows afterwards. In-memory database; R2 is mocked.
 */
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  headObject: vi.fn(async (): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 5000, contentType: "video/mp4", etag: '"e"' })),
}));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return { ...actual, ...r2 };
});

import { GET as threadRoute } from "@/app/api/conversations/[id]/route";
import { listCuts } from "@/lib/editor/cut-list";
import { currentCut } from "@/lib/editor/approval";
import { finishExternalCut, startExternalCut, type BrandAccess } from "@/lib/editor/external-cut";
import { listThreads } from "@/lib/conversations/store";
import { MAX_FINAL_BYTES } from "@/lib/editor/phone-final";
import { finishCutUpload, listCutsTool, startCutUpload } from "@/lib/mcp/tools/reels";
import type { ToolContext } from "@/lib/mcp/run-tool";

let db: TestDb;
let a: Seeded;
let b: Seeded;
const accessOf = (s: Seeded): BrandAccess => ({ workspaceId: s.workspaceId, brandId: s.brandId, userId: s.user.userId });
const details = (over: Record<string, unknown> = {}) => ({ title: "Cider stand opening", seconds: 24.5, sizeBytes: 5000, mode: "music" as const, caption: "Opening day", hookOptions: ["Come hungry"], ...over });
const ctxOf = (s: Seeded): ToolContext => ({
  user: s.user,
  workspaceId: s.workspaceId,
  role: "organization_admin",
  level: "write",
  brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" },
});
const rowsOf = async (conversationId: string) => ({
  thread: (await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId)))[0],
  job: (await db.select().from(schema.editorJobs).where(eq(schema.editorJobs.conversationId, conversationId)))[0],
});

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  state.current = a.user;
  vi.clearAllMocks();
});

describe("starting an upload", () => {
  it("gives a one-hour link under the job's own storage and shows nothing yet", async () => {
    const r = await startExternalCut(accessOf(a), details());
    const key = `ws/${a.workspaceId}/conv/${r.conversationId}/preview/${r.jobId}/uploaded-cut.mp4`;
    expect(r.uploadUrl).toBe(`https://r2.test/put/${key}?exp=3600`);
    expect(r.uploadHeaders).toEqual({ "Content-Type": "video/mp4" });
    expect(Date.parse(r.expiresAt)).toBeGreaterThan(Date.now());

    const { thread, job } = await rowsOf(r.conversationId);
    // Parked: not queued or running (nothing sweeps it), not open (texts and the list skip it).
    expect(job).toMatchObject({ status: "failed", model: "external", kind: "first_cut", brandId: a.brandId });
    expect(thread).toMatchObject({ status: "closed", closedReason: "upload_pending", kind: "reel", startedVia: "app", title: "Cider stand opening" });
    expect((await listThreads(a.workspaceId, a.brandId, a.user.userId)).map((t) => t.id)).not.toContain(r.conversationId);
    expect((await listCuts(accessOf(a))).map((c) => c.conversationId)).not.toContain(r.conversationId);
  });

  it("refuses what is not an mp4 of a sensible size and length", async () => {
    const refuse = (over: Record<string, unknown>) => expect(startExternalCut(accessOf(a), details(over))).rejects.toThrow();
    await refuse({ contentType: "video/quicktime" });
    await refuse({ sizeBytes: MAX_FINAL_BYTES + 1 });
    await refuse({ sizeBytes: 0 });
    await refuse({ seconds: 0 });
    await refuse({ seconds: 601 });
    await refuse({ mode: "silent" });
    await refuse({ title: "  " });
    await refuse({ hookOptions: Array(21).fill("x") });
    expect(r2.presignPut).not.toHaveBeenCalled();
    expect(await db.select().from(schema.conversations).where(eq(schema.conversations.workspaceId, a.workspaceId)).then((r) => r.filter((c) => c.closedReason === "upload_pending"))).toHaveLength(0);
  });

  it("refuses when the workspace has no room for the file", async () => {
    await db.update(schema.workspaces).set({ storageLimitBytes: 1000 }).where(eq(schema.workspaces.id, a.workspaceId));
    await expect(startExternalCut(accessOf(a), details())).rejects.toThrow(/out of storage/);
  });

  it("says in a plain sentence when Chats is off for the brand", async () => {
    await db.update(schema.brands).set({ settingsJson: { chatsEnabled: false } }).where(eq(schema.brands.id, a.brandId));
    await expect(startExternalCut(accessOf(a), details())).rejects.toThrow(/Chats are turned off for this brand.*turn Chats on/);
    expect(r2.presignPut).not.toHaveBeenCalled();
  });
});

describe("finishing an upload", () => {
  it("shows the cut in the thread, ready to approve, once the file is whole", async () => {
    const r = await startExternalCut(accessOf(a), details());
    const done = await finishExternalCut(accessOf(a), r);
    expect(done.conversationId).toBe(r.conversationId);
    expect(done.reviewUrl).toBe(`https://app.nekter.io/chats/${r.conversationId}`);

    const { thread, job } = await rowsOf(r.conversationId);
    expect(thread).toMatchObject({ status: "open", closedReason: null });
    expect(job.status).toBe("done");
    const [cut] = job.manifest!.cuts;
    expect(cut).toMatchObject({ id: "cut-1", title: "Cider stand opening", seconds: 24.5, mode: "music", edl: [], caption: "Opening day", hookOptions: ["Come hungry"] });
    const [media] = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.id, cut.preview.mediaId));
    expect(media).toMatchObject({ kind: "preview", status: "ready", sizeBytes: 5000, conversationId: r.conversationId, brandId: a.brandId, uploadedBy: a.user.userId });
    expect(media.r2Key).toBe(cut.preview.key);

    // The existing screens: the thread loader plays it, the thread list has it, review stage is "ready".
    const shown = await (await threadRoute(new NextRequest("http://localhost/api/x"), { params: Promise.resolve({ id: r.conversationId }) })).json();
    expect(shown.editor.running).toBe(false);
    expect(shown.messages).toHaveLength(1);
    expect(shown.messages[0].editor).toMatchObject({ id: r.jobId, status: "done", approvable: true });
    expect(shown.messages[0].editor.cuts[0]).toMatchObject({ previewId: media.id, seconds: 24.5, shots: [] });
    expect((await listThreads(a.workspaceId, a.brandId, a.user.userId)).map((t) => t.id)).toContain(r.conversationId);
    expect((await currentCut(r.conversationId))?.stage).toBe("ready");
  });

  it("is safe to call twice: same answer, one media row, one message", async () => {
    const r = await startExternalCut(accessOf(a), details());
    const first = await finishExternalCut(accessOf(a), r);
    const second = await finishExternalCut(accessOf(a), r);
    expect(second).toEqual(first);
    expect(await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.conversationId, r.conversationId))).toHaveLength(1);
    expect(await db.select().from(schema.conversationMessages).where(eq(schema.conversationMessages.conversationId, r.conversationId))).toHaveLength(1);
  });

  it("refuses a file that is missing or the wrong size, and keeps the thread hidden", async () => {
    const r = await startExternalCut(accessOf(a), details());
    r2.headObject.mockResolvedValueOnce(null);
    await expect(finishExternalCut(accessOf(a), r)).rejects.toThrow(/No video has arrived/);
    r2.headObject.mockResolvedValueOnce({ size: 4000, contentType: "video/mp4", etag: '"e"' });
    await expect(finishExternalCut(accessOf(a), r)).rejects.toThrow(/4000 bytes but size_bytes said 5000/);
    const { thread, job } = await rowsOf(r.conversationId);
    expect(thread.status).toBe("closed");
    expect(job).toMatchObject({ status: "failed", manifest: null });
    // The same upload can still be finished once the file is right.
    await finishExternalCut(accessOf(a), r);
    expect((await rowsOf(r.conversationId)).job.status).toBe("done");
  });

  it("refuses another brand's ids, and ids that do not match each other", async () => {
    const mine = await startExternalCut(accessOf(a), details());
    const theirs = await startExternalCut(accessOf(b), details());
    await expect(finishExternalCut(accessOf(b), mine)).rejects.toThrow(/belongs to this brand/);
    await expect(finishExternalCut(accessOf(a), theirs)).rejects.toThrow(/belongs to this brand/);
    await expect(finishExternalCut(accessOf(a), { conversationId: theirs.conversationId, jobId: mine.jobId })).rejects.toThrow(/belongs to this brand/);
    expect((await rowsOf(mine.conversationId)).job.status).toBe("failed");
    // A cloud-edited job of the same brand is not an upload either.
    await expect(finishExternalCut(accessOf(a), { conversationId: a.conversationId, jobId: a.jobId })).rejects.toThrow(/belongs to this brand/);
  });

  it("refuses an upload started more than a day ago", async () => {
    const r = await startExternalCut(accessOf(a), details());
    await db.update(schema.editorJobs).set({ createdAt: new Date(Date.now() - 25 * 3600 * 1000) }).where(eq(schema.editorJobs.id, r.jobId));
    await expect(finishExternalCut(accessOf(a), r)).rejects.toThrow(/more than a day ago/);
  });
});

describe("the connector tools", () => {
  const text = (v: unknown) => v as Record<string, unknown>;

  it("start_cut_upload no longer makes a thread, even with Chats on (lib/reels/__tests__/uploads.test.ts covers the new flow)", async () => {
    const started = text(await startCutUpload.handler({ brand: a.slug, title: "Opening day", seconds: 20, size_bytes: 5000, mode: "voice" } as never, ctxOf(a)));
    expect(started.cut_ref).toEqual(expect.any(String));
    expect(started).not.toHaveProperty("conversation_id");
    expect((await db.select().from(schema.conversations).where(eq(schema.conversations.workspaceId, a.workspaceId))).filter((c) => c.closedReason === "upload_pending")).toHaveLength(0);
  });

  it("an upload started the old way (a thread) can still be finished and listed, with the reviewer's notes", async () => {
    const started = await startExternalCut(accessOf(a), { ...details(), title: "Opening day", mode: "voice" });
    const done = text(await finishCutUpload.handler({ brand: a.slug, conversation_id: started.conversationId, job_id: started.jobId } as never, ctxOf(a)));
    expect(done.review_url).toBe(`https://app.nekter.io/chats/${started.conversationId}`);

    let listed = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect(listed[0]).toMatchObject({ place: "chat", conversationId: started.conversationId, source: "uploaded", status: "waiting for review", title: "Opening day", notes: [] });
    expect(JSON.stringify(listed)).not.toMatch(/ws\/|r2Key|preview\//);

    await db.insert(schema.conversationMessages).values({ conversationId: started.conversationId, direction: "in", channel: "app", body: "Cut the first two seconds", authorUserId: a.user.userId, createdAt: new Date(Date.now() + 1000) });
    listed = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as Array<Record<string, unknown>>;
    expect(listed[0]).toMatchObject({ status: "changes requested", notes: [{ text: "Cut the first two seconds" }] });
  });

  it("only touches the brand it was checked against", async () => {
    const theirs = await startExternalCut(accessOf(b), details());
    // Alpha's checked brand, Beta's ids.
    await expect(finishCutUpload.handler({ brand: a.slug, conversation_id: theirs.conversationId, job_id: theirs.jobId } as never, ctxOf(a))).rejects.toThrow(/belongs to this brand/);
    await finishExternalCut(accessOf(b), theirs);
    const listed = text(await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a))).cuts as unknown[];
    expect(listed.some((c) => (c as { conversationId: string }).conversationId === theirs.conversationId)).toBe(false);
  });
});

describe("an uploaded cut that names its Epidemic Sound track", () => {
  const REC = "bc654f2f-4b61-4278-8f98-2cfb5c3aad7b";
  const music = { source: "epidemic_sound" as const, recording_id: REC, title: "Summer Knot (Instrumental)", artist: "American Legion", file: "es-summer-knot-instrumental-bc654f2f.mp3", start: 12.5 };

  it("shows the track on the cut and leaves the library alone (the server has no audio to keep)", async () => {
    const before = await db.select().from(schema.musicTracks);
    const r = await startExternalCut(accessOf(a), details({ music }));
    await finishExternalCut(accessOf(a), r);
    const { job } = await rowsOf(r.conversationId);
    expect(job.manifest!.cuts[0]!.music).toEqual({ title: music.title, start: 12.5, silent: null, source: "epidemic_sound", recordingId: REC, artist: "American Legion" });
    expect(await db.select().from(schema.musicTracks)).toEqual(before);
    // The thread still loads, with the title and no "without music" copy.
    const shown = await (await threadRoute(new NextRequest("http://localhost/api/x"), { params: Promise.resolve({ id: r.conversationId }) })).json();
    expect(shown.messages[0].editor.cuts[0].music).toEqual({ title: music.title, silentId: null });
  });

  it("without music the cut has none, as before", async () => {
    const r = await startExternalCut(accessOf(a), details());
    await finishExternalCut(accessOf(a), r);
    expect((await rowsOf(r.conversationId)).job.manifest!.cuts[0]!.music).toBeNull();
  });

  it("the tool checks the track: a recording id, a file that belongs to it, a source it knows", async () => {
    const input = z.object(startCutUpload.input);
    const base = { brand: "x", title: "t", seconds: 10, size_bytes: 5000, mode: "music" as const };
    expect(input.safeParse({ ...base, music }).success).toBe(true);
    expect(input.parse({ ...base, music: { ...music, start: undefined } }).music?.start).toBe(0);
    for (const bad of [{ ...music, recording_id: "nope" }, { ...music, file: "es-other-11111111.mp3" }, { ...music, file: "../x.mp3" }, { ...music, source: "spotify" }]) {
      expect(input.safeParse({ ...base, music: bad }).success, JSON.stringify(bad)).toBe(false);
    }
    const out = (await startCutUpload.handler({ brand: a.slug, title: "t", seconds: 10, size_bytes: 5000, mode: "music", music } as never, ctxOf(a))) as { cut_ref: string };
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, out.cut_ref));
    expect(row.pending?.music).toMatchObject({ recordingId: REC, title: music.title });
  });
});
