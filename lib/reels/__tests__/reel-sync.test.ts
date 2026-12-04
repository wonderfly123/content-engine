/**
 * reel:sync pull/push and the one-time migration against the in-memory database and a temporary jobs folder
 * (R2 mocked): review.json is a working copy of the rows, and what the app writes is what the session reads.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rowById, seedLocalCut, useJobsDir } from "@/app/api/reels/__tests__/local-world";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";
import type { ReelManifest } from "../store";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const r2 = vi.hoisted(() => ({ putObjectFile: vi.fn(async (_key: string, _file: string, _type: string) => ({ size: 1 })) }));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import { migrate } from "../migrate-local";
import { pull, push } from "../reel-sync";
import { patchCut } from "../stores/review";

let db: TestDb;
let a: Seeded;
let ref: string;
let jobs: Awaited<ReturnType<typeof useJobsDir>>;
const lines: string[] = [];
const log = (line: string) => { lines.push(line); };
const cutsDir = () => path.join(jobs.dir, "demo", "_cuts");
const readFile = async (name: string) => JSON.parse(await fs.readFile(path.join(cutsDir(), name), "utf8")) as ReelManifest;
const writeFile = async (name: string, value: unknown) => fs.writeFile(path.join(cutsDir(), name), JSON.stringify(value, null, 2));
const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug });

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  jobs = await useJobsDir("reel-sync-");
  ref = await seedLocalCut(db, a, { cut: { caption: "first", hookOptions: ["Hi"] } });
  lines.length = 0;
  vi.clearAllMocks();
});
afterEach(async () => {
  await jobs.restore();
});

describe("pull", () => {
  it("writes review.json and its base from the rows, with paths and no keys, backing up the old file once", async () => {
    await writeFile("review.json", { job: "demo", brand: a.slug, story: "kept", cuts: [{ id: "a", title: "old", seconds: 1, mode: "music", stage: "cut_review", preview: "previews/a.mp4", editorOnly: 1 }] });
    expect((await pull({ log })).written).toEqual(["demo"]);
    const file = await readFile("review.json");
    expect(file).toMatchObject({ job: "demo", brand: a.slug, story: "kept", cuts: [{ id: "a", title: "A", caption: "first", preview: "previews/a.mp4", edl: "edl/a.tsv", final: "previews/a.mp4", editorOnly: 1 }] });
    expect(JSON.stringify(file)).not.toMatch(/"ws\//);
    expect(await readFile("review.base.json")).toEqual(file);
    const backups = (await fs.readdir(cutsDir())).filter((f) => f.startsWith("review.backup-"));
    expect(backups).toHaveLength(1);
    await pull({ log });
    expect((await fs.readdir(cutsDir())).filter((f) => f.startsWith("review.backup-"))).toHaveLength(1);
  });

  it("refuses to overwrite changes not pushed yet, unless forced, and never drops a new cut", async () => {
    await pull({ log });
    const file = await readFile("review.json");
    file.cuts[0].hookBurned = "Hi";
    file.cuts.push({ id: "b", title: "B", seconds: 10, mode: "music", stage: "cut_review", preview: "previews/b.mp4" });
    await writeFile("review.json", file);
    expect((await pull({ log })).refused).toEqual(["demo"]);
    expect((await readFile("review.json")).cuts[0].hookBurned).toBe("Hi");
    await pull({ log, force: true });
    const forced = await readFile("review.json");
    expect(forced.cuts[0].hookBurned).toBe("");
    expect(forced.cuts.map((c) => c.id)).toEqual(["a", "b"]);
    expect((await readFile("review.base.json")).cuts.map((c) => c.id)).toEqual(["a"]);
  });
});

describe("push", () => {
  it("applies what the session changed, lets the reviewer win their fields, uploads a new final, then refreshes the file", async () => {
    await pull({ log });
    // The reviewer works in the app meanwhile.
    await patchCut(scope(), ref, { action: "save_caption", caption: "reviewer's caption" }, false);
    await patchCut(scope(), ref, { action: "request_changes", note: "Brighter" }, false);
    // The editing session changes the file.
    const file = await readFile("review.json");
    await fs.mkdir(path.join(cutsDir(), "finals"), { recursive: true });
    await fs.writeFile(path.join(cutsDir(), "finals", "a.mp4"), "final-bytes");
    Object.assign(file.cuts[0], { caption: "editor's caption", final: "finals/a.mp4", hookBurned: "Hi", stage: "final_review" });
    await writeFile("review.json", file);

    const dry = await push({ dryRun: true, log });
    expect(dry.jobs[0].cuts[0]).toMatchObject({ action: "update" });
    expect(r2.putObjectFile).not.toHaveBeenCalled();
    expect((await rowById(db, ref)).cut.hookBurned).toBe("");

    const done = await push({ log });
    expect(done.failed).toEqual([]);
    const row = await rowById(db, ref);
    expect(row.cut).toMatchObject({ caption: "reviewer's caption", note: "Brighter", hookBurned: "Hi", stage: "final_review", local: { final: "finals/a.mp4" } });
    expect(r2.putObjectFile).toHaveBeenCalledWith(row.cut.final, path.join(cutsDir(), "finals", "a.mp4"), "video/mp4");
    expect(row.cut.local?.uploaded?.final).toMatchObject({ path: "finals/a.mp4", size: "final-bytes".length });
    // The preview had never been uploaded from this machine (no stamp), so it went up too: preview v2, final v3.
    expect(row.version).toBe(3);
    expect(lines.some((l) => l.includes("conflict caption: row wins"))).toBe(true);
    // The file now says what the rows say, and the base matches it.
    const refreshed = await readFile("review.json");
    expect(refreshed.cuts[0]).toMatchObject({ caption: "reviewer's caption", note: "Brighter", hookBurned: "Hi", final: "finals/a.mp4" });
    expect(await readFile("review.base.json")).toEqual(refreshed);
    // Nothing left to push.
    const again = await push({ dryRun: true, log });
    expect(again.jobs[0].cuts.every((c) => c.action === "none")).toBe(true);
  });

  it("creates a row for a new cut (uploading its preview) and never deletes a row for a cut taken out of the file", async () => {
    await pull({ log });
    const file = await readFile("review.json");
    await fs.writeFile(path.join(cutsDir(), "previews", "b.mp4"), "b-preview");
    file.cuts = [{ id: "b", title: "B", seconds: 12, mode: "music", stage: "cut_review", preview: "previews/b.mp4", hookOptions: ["Yo"] }];
    await writeFile("review.json", file);
    await push({ log });
    const rows = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.brandId, a.brandId));
    const b = rows.find((r) => r.cutId === "b")!;
    expect(b).toMatchObject({ status: "ready", version: 1, job: "demo", uploadedBy: a.user.userId, cut: { title: "B", hookOptions: ["Yo"], local: { preview: "previews/b.mp4" } } });
    expect(b.cut.preview).toMatch(/^ws\//);
    expect(rows.find((r) => r.cutId === "a")?.status).toBe("ready");
    expect(lines.some((l) => l.includes("demo/a: no longer in review.json; NOT deleted"))).toBe(true);
    // The file's order is kept; rows not in it go after.
    expect((await readFile("review.json")).cuts.map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("refuses without a base snapshot", async () => {
    await writeFile("review.json", { job: "demo", brand: a.slug, cuts: [] });
    const r = await push({ log });
    expect(r.jobs).toEqual([]);
    expect(lines.some((l) => l.includes("run reel:sync pull first"))).toBe(true);
  });
});

describe("migrate", () => {
  it("dry run writes nothing; --go adopts the row, creates missing ones, and pulls", async () => {
    // A row the earlier push made (no local paths), and a cut that was never pushed.
    await db.execute(sql`delete from reel_cuts`);
    ref = await seedLocalCut(db, a, { cut: { caption: "pushed" } });
    await db.update(schema.reelCuts).set({ cut: { ...(await rowById(db, ref)).cut, local: undefined } }).where(eq(schema.reelCuts.id, ref));
    await fs.writeFile(path.join(cutsDir(), "previews", "c.mp4"), "c-preview");
    const manifest: ReelManifest = {
      job: "demo",
      brand: a.slug,
      cuts: [
        { id: "a", title: "A", seconds: 30, mode: "music", stage: "cut_review", preview: "previews/a.mp4", edl: "edl/a.tsv", hook: "Hi", hookBurned: "Hi", updatedAt: "2026-01-01T00:00:00Z" },
        { id: "c", title: "C", seconds: 15, mode: "music", stage: "posted", preview: "previews/c.mp4", postId: "p1" },
      ],
      deleted: [{ id: "gone", title: "G", seconds: 1, mode: "music", stage: "cut_review", preview: "previews/g.mp4" }],
    };
    await writeFile("review.json", manifest);

    const dry = await migrate({ go: false, log });
    expect(dry.byAction).toEqual({ update: 1, create: 1, skip: 1 });
    expect((await rowById(db, ref)).cut.local).toBeUndefined();
    expect(await fs.readdir(cutsDir())).not.toContain("review.base.json");

    const done = await migrate({ go: true, log });
    expect(done.failed).toEqual([]);
    const row = await rowById(db, ref);
    expect(row.cut).toMatchObject({ caption: "pushed", hook: "Hi", hookBurned: "Hi", local: { preview: "previews/a.mp4", edl: "edl/a.tsv" } });
    // The stand-in final (the preview key) is gone: the disk cut has no finished file.
    expect(row.cut.final).toBeUndefined();
    const all = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.brandId, a.brandId));
    expect(all.map((r) => r.cutId).sort()).toEqual(["a", "c"]);
    expect(all.find((r) => r.cutId === "c")?.cut).toMatchObject({ stage: "posted", postId: "p1" });
    expect((await readFile("review.json")).cuts.map((c) => c.id)).toEqual(["a", "c"]);
    expect(await readFile("review.base.json")).toBeTruthy();

    // Idempotent: a second run changes nothing and uploads nothing.
    vi.clearAllMocks();
    const again = await migrate({ go: true, log });
    expect(again.byAction).toEqual({ none: 2, skip: 1 });
    expect(r2.putObjectFile).not.toHaveBeenCalled();
  });
});
