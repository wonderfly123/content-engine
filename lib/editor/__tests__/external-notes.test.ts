/**
 * A note typed on a cut that was uploaded from someone's computer: saved for them, no cloud edit,
 * one fixed reply. Approving stays as it was, and a normal cloud thread (or one where the reviewer
 * added clips of their own) still starts an edit. In-memory database; R2 and the worker are mocked.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedEditorJob, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return { ...actual, presignGet: (key: string) => `https://r2.test/get/${key}`, presignPut: (key: string) => `https://r2.test/put/${key}` };
});

import { handleInbound } from "@/lib/conversations/handle";
import { EXTERNAL_MODEL } from "@/lib/editor/external-marks";
import { EXTERNAL_NOTE_REPLY } from "@/lib/editor/external-notes";
import { REPLIES } from "@/lib/editor/submit";

let db: TestDb;
let a: Seeded;
let fetchMock: ReturnType<typeof vi.fn>;

const send = (body: string, id: string) =>
  handleInbound({ workspaceId: a.workspaceId, userId: a.user.userId, channel: "app", body, threadId: a.conversationId, providerMessageId: id });
const jobs = () => db.select().from(schema.editorJobs).where(eq(schema.editorJobs.conversationId, a.conversationId));
const external = () => db.update(schema.editorJobs).set({ model: EXTERNAL_MODEL }).where(eq(schema.editorJobs.conversationId, a.conversationId));
/** The seeded thread starts with one raw clip; an uploaded cut has none of its own. */
const dropClips = () =>
  db.update(schema.mediaObjects).set({ deletedAt: new Date() }).where(and(eq(schema.mediaObjects.conversationId, a.conversationId), eq(schema.mediaObjects.kind, "raw")));

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  state.current = a.user;
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  process.env.MODAL_EDITOR_URL = "https://nekter--editor-submit.modal.run";
  process.env.MODAL_EDITOR_SECRET = "test-editor-secret";
  process.env.APP_URL = "https://app.test";
  await seedEditorJob(db, a, "Alpha");
});

afterEach(() => {
  for (const k of ["MODAL_EDITOR_URL", "MODAL_EDITOR_SECRET", "APP_URL"]) delete process.env[k];
});

describe("a note on a cut uploaded from someone's computer", () => {
  it("is saved, answered once with the fixed reply, and starts no job", async () => {
    await external();
    await dropClips();
    const result = await send("make the hook shorter", "n1");
    expect(result.reply).toBe(EXTERNAL_NOTE_REPLY);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await jobs()).toHaveLength(1);
    const messages = await db.select().from(schema.conversationMessages).where(eq(schema.conversationMessages.conversationId, a.conversationId));
    expect(messages.filter((m) => m.direction === "in" && m.body === "make the hook shorter")).toHaveLength(1);
    expect(messages.filter((m) => m.direction === "out" && m.body === EXTERNAL_NOTE_REPLY)).toHaveLength(1);
    expect(messages.some((m) => m.body === REPLIES.needClips)).toBe(false);
  });

  it("still approves with yes", async () => {
    await external();
    await dropClips();
    const result = await send("yes", "n2");
    expect(result.reply).toBe("Approved. Pick when it posts below the cut.");
    expect((await jobs())[0].status).toBe("approved");
  });

  it("goes to the cloud editor when the thread has clips of its own", async () => {
    await external();
    const result = await send("make the hook shorter", "n3");
    expect(result.reply).not.toBe(EXTERNAL_NOTE_REPLY);
  });
});

describe("a note on a normal cloud thread", () => {
  it("is still sent to the editor", async () => {
    const result = await send("make the hook shorter", "n4");
    expect(result.reply).not.toBe(EXTERNAL_NOTE_REPLY);
    expect(await jobs()).toHaveLength(2);
  });

  it("with no clips still gets the need-clips reply", async () => {
    await dropClips();
    const result = await send("make the hook shorter", "n5");
    expect(result.reply).toBe(REPLIES.needClips);
  });
});
