/** The comments alert against the in-memory database: who it is for, what it counts and when it goes. */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import type { TestDb } from "@/app/api/__tests__/separation/world";
import { makeBrand } from "@/lib/comment-replies/__tests__/world";
import { db as appDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { listSystemAlerts } from "../system-alerts";

const db = appDb as unknown as TestDb;
const table = schema.instagramCommentReplies;
let n = 0;

async function comments(brandId: string, ...statuses: Array<typeof table.$inferInsert.status>) {
  await db.insert(table).values(statuses.map((status) => ({ brandId, igAccountId: "178", commentId: `c${++n}`, commentAt: new Date("2026-01-01T00:00:00Z"), status })));
}

const alerts = async (brandIds: string[]) => (await listSystemAlerts({ brandIds })).filter((a) => a.kind === "comments_waiting");

describe("comments waiting alert", () => {
  it("is one per brand, counting only drafted and held, and goes when nothing waits", async () => {
    const { id } = await makeBrand(db, "Alpha");
    await comments(id, "drafted", "drafted", "held", "sent", "failed", "pending", "queued");
    expect(await alerts([id])).toEqual([
      expect.objectContaining({ id: `comments_waiting:${id}`, brandId: id, title: "Alpha: 3 comments waiting for a reply", at: new Date("2026-01-01T00:00:00Z") }),
    ]);
    await db.update(table).set({ status: "sent" }).where(eq(table.brandId, id));
    expect(await alerts([id])).toEqual([]);
  });

  it("says one comment", async () => {
    const { id } = await makeBrand(db, "Solo");
    await comments(id, "held");
    expect((await alerts([id]))[0]!.title).toBe("Solo: 1 comment waiting for a reply");
  });

  it("leaves out other brands, brands with replies off and archived brands", async () => {
    const mine = await makeBrand(db, "Mine");
    const theirs = await makeBrand(db, "Theirs");
    const off = await makeBrand(db, "Off", { settings: { enabled: false } });
    const archived = await makeBrand(db, "Gone", { status: "archived" });
    for (const brand of [mine, theirs, off, archived]) await comments(brand.id, "drafted");
    expect((await alerts([mine.id, off.id, archived.id])).map((a) => a.brandId)).toEqual([mine.id]);
  });
});
