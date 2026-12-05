/**
 * The AI voice script for a cut whose local files are on this machine (platform admin): written once, kept,
 * and only replaced on request. In-memory database and a temporary jobs folder.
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
vi.mock("@/lib/credentials/store", () => ({ getCredentialForBrand: async () => "key" }));
vi.mock("@/lib/reels/render", () => ({ sampleFrames: async () => [] }));
const writeVoiceScript = vi.hoisted(() => vi.fn(async () => "A written line."));
vi.mock("@/lib/reels/voice-script-writer", () => ({ writeVoiceScript, readScriptSources: async () => ({ story: "", transcripts: [] }) }));

import { PATCH } from "../route";
import { POST } from "../voice-script/route";

let db: TestDb;
let a: Seeded;
let ref: string;
let jobs: Awaited<ReturnType<typeof useJobsDir>>;

async function seed(input: LocalCutInput = {}): Promise<void> {
  await db.execute(sql`delete from reel_cuts`);
  ref = await seedLocalCut(db, a, { ...input, cut: { mode: "voice", seconds: 60, ...input.cut } });
}
const saved = async () => (await rowById(db, ref)).cut;
const json = (url: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const ask = (force?: boolean) => POST(json("/api/reels/voice-script", "POST", { ref, force }));

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  state.current = { ...a.user, role: "support" } satisfies Access;
  jobs = await useJobsDir("reels-voice-script-");
  writeVoiceScript.mockClear();
});
afterEach(async () => {
  await jobs.restore();
});

describe("POST /api/reels/voice-script", () => {
  it("writes a script once, saves it with the cut, and gives the saved one back afterwards", async () => {
    await seed();
    const [first, second] = await Promise.all([ask(), ask()]);
    expect(await first.json()).toMatchObject({ script: "A written line." });
    expect(await second.json()).toMatchObject({ script: "A written line." });
    expect((await saved()).voiceScript).toBe("A written line.");
    expect((await (await ask()).json()).script).toBe("A written line.");
    expect(writeVoiceScript).toHaveBeenCalledTimes(1);
  });

  it("keeps the reviewer's edits until they ask for a new script", async () => {
    await seed({ cut: { voiceScript: "A written line." } });
    const res = await PATCH(json("/api/reels", "PATCH", { ref, action: "save_voice_script", voiceScript: "My own words." }));
    expect(res.status).toBe(200);
    expect((await (await ask()).json()).script).toBe("My own words.");
    expect(writeVoiceScript).not.toHaveBeenCalled();
    expect((await (await ask(true)).json()).script).toBe("A written line.");
    expect((await saved()).voiceScript).toBe("A written line.");
  });

  it("does not save a script on a cut that has left review", async () => {
    await seed({ cut: { stage: "final_review" } });
    const res = await PATCH(json("/api/reels", "PATCH", { ref, action: "save_voice_script", voiceScript: "Late." }));
    expect(res.status).toBe(400);
    expect((await saved()).voiceScript).toBeUndefined();
  });
});
