/**
 * The AI voice-over and deleting a cut, for a cut whose local files are on this machine (platform admin).
 * In-memory database and a temporary jobs folder.
 */
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import { rowById, seedLocalCut, useJobsDir, type LocalCutInput } from "./local-world";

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
const generateVoiceover = vi.hoisted(() => vi.fn(async (_text: string) => Buffer.from("RIFFwav")));
vi.mock("@/lib/reels/ai-voice", () => ({ generateVoiceover }));

import { DELETE } from "../route";
import { POST } from "../voice-ai/route";

let db: TestDb;
let a: Seeded;
let ref: string;
let jobs: Awaited<ReturnType<typeof useJobsDir>>;

async function seed(input: LocalCutInput = {}): Promise<void> {
  await db.execute(sql`delete from reel_cuts`);
  ref = await seedLocalCut(db, a, { ...input, cut: { mode: "voice", seconds: 60, ...input.cut } });
}
const json = (url: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const speak = (text: string) => POST(json("/api/reels/voice-ai", "POST", { ref, text }));

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  state.current = { ...a.user, role: "support" } satisfies Access;
  jobs = await useJobsDir("reels-voice-ai-");
  generateVoiceover.mockClear();
});
afterEach(async () => {
  await jobs.restore();
});

describe("POST /api/reels/voice-ai", () => {
  it("returns the spoken script as WAV audio without touching the cut", async () => {
    await seed();
    const before = await rowById(db, ref);
    const res = await speak(" There's a cider stand in my kitchen. ");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("audio/wav");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("RIFFwav");
    expect(generateVoiceover).toHaveBeenCalledWith("There's a cider stand in my kitchen.");
    expect(await rowById(db, ref)).toEqual(before);
  });

  it("refuses empty text, unfilled brackets and cuts that are not in review", async () => {
    await seed();
    expect((await speak("")).status).toBe(400);
    expect((await speak("It took [how long].")).status).toBe(400);
    await seed({ cut: { stage: "final_review" } });
    expect((await speak("Hello.")).status).toBe(400);
    expect(generateVoiceover).not.toHaveBeenCalled();
  });

  it("reports a failed generation as an error", async () => {
    await seed();
    generateVoiceover.mockRejectedValueOnce(new Error("The AI voice failed: boom"));
    const res = await speak("Hello.");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "The AI voice failed: boom" });
  });
});

describe("DELETE /api/reels", () => {
  it("takes a cut in review out of review (the row is kept, marked deleted) and refuses later stages", async () => {
    await seed();
    expect((await DELETE(json("/api/reels", "DELETE", { ref }))).status).toBe(200);
    expect(await rowById(db, ref)).toMatchObject({ status: "deleted", cut: { id: "a", title: "A" } });
    await seed({ cut: { stage: "scheduled" } });
    expect((await DELETE(json("/api/reels", "DELETE", { ref }))).status).toBe(400);
  });
});
