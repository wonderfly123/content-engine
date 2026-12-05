/**
 * Sending a cut back with notes pinned to clips: the cut's clip list is on this machine and the caller is the
 * platform admin. In-memory database and a temporary jobs folder.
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

import { PATCH } from "../route";

let db: TestDb;
let a: Seeded;
let ref: string;
let jobs: Awaited<ReturnType<typeof useJobsDir>>;

async function seed(input: LocalCutInput = {}): Promise<void> {
  await db.execute(sql`delete from reel_cuts`);
  ref = await seedLocalCut(db, a, input);
}
const saved = async () => (await rowById(db, ref)).cut;
const sendBack = (body: Record<string, unknown>) =>
  PATCH(new NextRequest("http://localhost/api/reels", { method: "PATCH", body: JSON.stringify({ ref, action: "request_changes", ...body }) }));
const noClipList = { preview: "previews/a.mp4", final: "previews/a.mp4" };

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  state.current = { ...a.user, role: "support" } satisfies Access;
  jobs = await useJobsDir("reels-changes-");
});
afterEach(async () => {
  await jobs.restore();
});

describe("sending a cut back", () => {
  it("saves clip notes with each clip's footage and timecodes", async () => {
    await seed();
    const res = await sendBack({ note: " slower music ", clipNotes: [{ clip: 2, from: 3.5, to: 4.5, text: "Remove this" }, { clip: 1, from: 0, to: 3, text: "Hold this longer" }] });
    expect(res.status).toBe(200);
    const cut = await saved();
    expect(cut).toMatchObject({ changesRequested: true, note: "slower music", stage: "cut_review" });
    expect(cut.clipNotes).toEqual([
      { clip: 1, file: "footage/one.mov", from: 2, to: 5, at: 0, until: 3, whole: true, text: "Hold this longer" },
      { clip: 2, file: "../../generic-build/two.mov", from: 20, to: 40, at: 3.5, until: 4.5, whole: false, text: "Remove this" },
    ]);
  });

  it("accepts clip notes without an overall note, and a finished cut goes back to the editor", async () => {
    await seed({ cut: { stage: "final_review" } });
    expect((await sendBack({ note: "", clipNotes: [{ clip: 1, from: 0, to: 3, text: "Swap this for a different shot" }] })).status).toBe(200);
    const cut = await saved();
    expect(cut).toMatchObject({ changesRequested: true, note: "", stage: "editing" });
    expect(cut.clipNotes).toHaveLength(1);
  });

  it("adds a second send-back to the notes already waiting, without keeping the same note twice", async () => {
    await seed();
    await sendBack({ note: "different song", clipNotes: [{ clip: 2, from: 3, to: 5, text: "x" }] });
    await sendBack({ note: "slower start", clipNotes: [{ clip: 1, from: 0, to: 3, text: "y" }, { clip: 2, from: 3, to: 5, text: "x" }] });
    await sendBack({ note: "different song" });
    const cut = await saved();
    expect(cut.note).toBe("different song\nslower start");
    expect(cut.clipNotes?.map((n) => [n.clip, n.text])).toEqual([[1, "y"], [2, "x"]]);
  });

  it("starts a fresh list once the earlier changes were handled", async () => {
    await seed({ cut: { note: "old", changesRequested: false } });
    await sendBack({ note: "new" });
    expect((await saved()).note).toBe("new");
  });

  it("takes one waiting note back, and the cut stops waiting when none are left", async () => {
    await seed();
    await sendBack({ note: "different song", clipNotes: [{ clip: 1, from: 0, to: 3, text: "y" }] });
    await sendBack({ note: "slower start" });
    const remove = (r: Record<string, unknown>) => sendBack({ action: "remove_note", remove: r });
    expect((await remove({ kind: "overall", index: 0, text: "slower start" })).status).toBe(400);
    expect((await remove({ kind: "overall", index: 0, text: "different song" })).status).toBe(200);
    expect(await saved()).toMatchObject({ note: "slower start", changesRequested: true });
    expect((await remove({ kind: "clip", index: 0, text: "y" })).status).toBe(200);
    expect((await remove({ kind: "overall", index: 0, text: "slower start" })).status).toBe(200);
    const cut = await saved();
    expect(cut).toMatchObject({ note: "", changesRequested: false });
    expect(cut.clipNotes).toBeUndefined();
  });

  it("refuses an empty send-back, a note on a clip that is not there, and clip notes on a cut without a clip list", async () => {
    await seed();
    expect((await sendBack({ note: "  " })).status).toBe(400);
    expect((await sendBack({ clipNotes: [{ clip: 3, from: 0, to: 1, text: "x" }] })).status).toBe(400);
    expect((await saved()).changesRequested).toBeUndefined();
    await seed({ local: noClipList });
    const res = await sendBack({ clipNotes: [{ clip: 1, from: 0, to: 1, text: "x" }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("Notes pinned to clips are not available");
  });
});
