/**
 * POST /api/reels/accept for a cut whose local files are on this machine, as the platform admin: the full first
 * review (trim, voice-over, opening text and its placement). In-memory database and a temporary jobs folder.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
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

import { POST } from "../accept/route";

let db: TestDb;
let a: Seeded;
let ref: string;
let jobs: Awaited<ReturnType<typeof useJobsDir>>;

async function seed(input: LocalCutInput = {}): Promise<void> {
  await db.execute(sql`delete from reel_cuts`);
  ref = await seedLocalCut(db, a, input);
}
const saved = async () => (await rowById(db, ref)).cut;

function accept(fields: Record<string, string>, audio?: Blob): Promise<Response> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref, voice: "0", hook: "", ...fields })) form.set(k, v);
  if (audio) form.set("audio", audio, "voiceover");
  return POST(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  state.current = { ...a.user, role: "support" } satisfies Access;
  jobs = await useJobsDir("reels-accept-");
});
afterEach(async () => {
  await jobs.restore();
});

describe("POST /api/reels/accept", () => {
  it("sends an untouched cut with a finished file straight to final review", async () => {
    await seed();
    expect((await accept({})).status).toBe(200);
    expect(await saved()).toMatchObject({ stage: "final_review", mode: "music", hook: "" });
  });

  it("hands edits and opening text to the editor", async () => {
    await seed();
    const res = await accept({ hook: " Watch this ", edits: JSON.stringify([{ from: 2, to: 10 }, { from: 14, to: 28 }]) });
    expect(res.status).toBe(200);
    expect(await saved()).toMatchObject({ stage: "editing", hook: "Watch this", edits: { keep: [{ from: 2, to: 10 }, { from: 14, to: 28 }], seconds: 22 } });
  });

  it("saves the opening text placement", async () => {
    await seed();
    const res = await accept({ hook: "Watch this", hookSeconds: "5", hookX: "30.04", hookY: "70" });
    expect(res.status).toBe(200);
    expect(await saved()).toMatchObject({ hookSeconds: 5, hookPos: { x: 30, y: 70 } });
  });

  it("sends a changed placement back to the editor even when the burned text is unchanged", async () => {
    await seed({ cut: { hookBurned: "Watch this", hookSeconds: 3, hookPos: { x: 50, y: 20 } } });
    expect((await accept({ hook: "Watch this", hookSeconds: "3", hookX: "50", hookY: "40" })).status).toBe(200);
    expect(await saved()).toMatchObject({ stage: "editing", hookPos: { x: 50, y: 40 } });
  });

  it("keeps the old behaviour when the placement is the same (missing stored values count as the defaults)", async () => {
    await seed({ cut: { hookBurned: "Watch this" } });
    expect((await accept({ hook: "Watch this", hookSeconds: "3", hookX: "50", hookY: "20" })).status).toBe(200);
    expect(await saved()).toMatchObject({ stage: "final_review" });
  });

  it("saves a voice-over in the job folder and marks the cut voice-led", async () => {
    await seed({ cut: { stage: "voiceover", mode: "voice" } });
    const res = await accept({ voice: "1" }, new Blob(["audio"], { type: "audio/webm;codecs=opus" }));
    expect(res.status).toBe(200);
    const cut = await saved();
    expect(cut).toMatchObject({ stage: "editing", mode: "voice", local: { voiceover: "vo/a-take1.webm" } });
    expect(await fs.readFile(path.join(jobs.dir, "demo", "_cuts", "vo", "a-take1.webm"), "utf8")).toBe("audio");
    // The view says a recording is attached, never where.
    const body = JSON.stringify(await res.json());
    expect(body).toContain('"recorded":true');
    expect(body).not.toContain("vo/");
  });

  it("keeps the caption written in the first review", async () => {
    await seed({ cut: { caption: "Written while reviewing" } });
    expect((await accept({ hook: "New text" })).status).toBe(200);
    expect(await saved()).toMatchObject({ stage: "editing", caption: "Written while reviewing" });
    await seed({ cut: { caption: "Written while reviewing" } });
    expect((await accept({})).status).toBe(200);
    expect(await saved()).toMatchObject({ stage: "final_review", caption: "Written while reviewing" });
  });

  it("hands a cut with no finished file to the editor", async () => {
    await seed({ cut: { final: undefined }, local: { preview: "previews/a.mp4", edl: "edl/a.tsv" } });
    expect((await accept({})).status).toBe(200);
    expect((await saved()).stage).toBe("editing");
  });

  it("refuses a voice-over choice with no recording, bad edits, and cuts in the wrong stage", async () => {
    await seed();
    expect((await accept({ voice: "1" })).status).toBe(400);
    expect((await accept({ edits: JSON.stringify([{ from: 5, to: 2 }]) })).status).toBe(400);
    expect((await saved()).stage).toBe("cut_review");
    await seed({ cut: { stage: "final_review" } });
    expect((await accept({})).status).toBe(400);
  });
});
