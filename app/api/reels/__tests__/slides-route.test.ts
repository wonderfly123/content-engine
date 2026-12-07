/**
 * POST /api/reels/slides: rearranging a carousel's pictures. The new order is saved in place (same version), the first
 * slide's fields and the list picture follow it, and the rules are enforced: an exact permutation, Review and edit or
 * Final review only, nothing for a Viewer, a video or a single picture, and nothing across workspaces. In-memory database; R2 is mocked.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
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
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), presignGet: (key: string) => `https://r2.test/get/${key}` }));

import { POST as slidesRoute } from "../slides/route";
import { GET as mediaRoute } from "../media/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
const as = (user: Access | null) => { state.current = user; };
const post = (body: unknown, id = ref) => slidesRoute(new NextRequest("http://localhost/api/reels/slides", { method: "POST", body: JSON.stringify(body && typeof body === "object" ? { ref: id, ...body } : body), headers: { "content-type": "application/json" } }));
const rowOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0];
const slide = (n: number) => ({ file: `slide-0${n}.jpg`, key: `ws/w/p/slide-0${n}.jpg`, sizeBytes: 10, mediaId: `00000000-0000-4000-8000-00000000010${n}`, width: 1080, height: 1350 });
const names = (cut: { slides?: { file: string }[] }) => cut.slides?.map((s) => s.file);
const setCut = async (over: Record<string, unknown>) => db.update(schema.reelCuts).set({ cut: { ...(await rowOf()).cut, ...over } }).where(eq(schema.reelCuts.id, ref));

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const all = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${all} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ref = await seedReelCut(db, a, "Alpha");
  await seedReelCut(db, b, "Beta");
  await setCut({ kind: "carousel", stage: "cut_review", seconds: 0, slides: [1, 2, 3].map(slide), preview: slide(1).key, final: slide(1).key, mediaId: slide(1).mediaId, thumb: { key: "ws/w/p/thumb.jpg", mediaId: "00000000-0000-4000-8000-000000000199" } });
  as(a.user);
});

describe("POST /api/reels/slides", () => {
  it("saves the new order in place, and the first slide, cover and list picture follow it", async () => {
    const before = await rowOf();
    const res = await post({ order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cut: { slides: string[] } }).cut.slides).toEqual(["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"]);
    const row = await rowOf();
    expect(names(row.cut)).toEqual(["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"]);
    expect(row.cut).toMatchObject({ preview: slide(3).key, final: slide(3).key, mediaId: slide(3).mediaId, thumb: { key: slide(3).key, mediaId: null } });
    expect(row.version).toBe(before.version);
    expect(row.history).toEqual(before.history);
    // The list picture and the first slide now read the same file.
    const thumb = await mediaRoute(new NextRequest(`http://localhost/api/reels/media?ref=${ref}&file=thumb.jpg`));
    expect(thumb.headers.get("location")).toBe(`https://r2.test/get/${slide(3).key}`);
  });

  it("works in Final review", async () => {
    await setCut({ stage: "final_review" });
    expect((await post({ order: ["slide-02.jpg", "slide-01.jpg", "slide-03.jpg"] })).status).toBe(200);
  });

  it("refuses anything that is not exactly the current slides: 400 invalid request", async () => {
    for (const order of [["slide-01.jpg", "slide-02.jpg"], ["slide-01.jpg", "slide-01.jpg", "slide-02.jpg"], ["slide-01.jpg", "slide-02.jpg", "slide-04.jpg"], ["slide-01.jpg", "slide-02.jpg", "../x"], "nope"]) {
      const res = await post({ order });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid request" });
    }
    expect((await post({ order: ["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"], extra: 1 })).status).toBe(400);
    expect(names((await rowOf()).cut)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"]);
  });

  it("refuses a scheduled cut with a plain sentence, and a cut sent to the editor", async () => {
    await setCut({ stage: "scheduled" });
    const scheduled = await post({ order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] });
    expect(scheduled.status).toBe(400);
    expect(await scheduled.json()).toEqual({ error: "Unschedule it first to change the order." });
    await setCut({ stage: "editing" });
    expect((await post({ order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] })).status).toBe(400);
    expect(names((await rowOf()).cut)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"]);
  });

  it("refuses a video and a single picture", async () => {
    await setCut({ kind: "image", slides: [slide(1)] });
    expect((await post({ order: ["slide-01.jpg", "slide-01.jpg"] })).status).toBe(400);
    await setCut({ kind: undefined, slides: undefined });
    expect((await post({ order: ["slide-02.jpg", "slide-01.jpg"] })).status).toBe(400);
  });

  it("refuses a Viewer", async () => {
    await db.update(schema.workspaceMembers).set({ role: "viewer" }).where(eq(schema.workspaceMembers.userId, a.user.userId));
    expect((await post({ order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] })).status).toBe(403);
    expect(names((await rowOf()).cut)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"]);
  });

  it("answers 404 to a member of another workspace, and 400 without a ref", async () => {
    as(b.user);
    expect((await post({ order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] })).status).toBe(404);
    expect(names((await rowOf()).cut)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"]);
    as(a.user);
    expect((await post({ ref: undefined, order: [] }, "")).status).toBeGreaterThanOrEqual(400);
  });
});
