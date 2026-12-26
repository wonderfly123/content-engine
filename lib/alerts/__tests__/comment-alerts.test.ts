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

describe("comments listed under the alert", () => {
  it("are the five newest waiting ones of that brand, shortened", async () => {
    const mine = await makeBrand(db, "Previews");
    const theirs = await makeBrand(db, "Elsewhere");
    const add = (brandId: string, minute: number, status: "drafted" | "held" | "sent", commentText: string) =>
      db.insert(table).values({ brandId, igAccountId: "178", commentId: `p${++n}`, commentAt: new Date(Date.UTC(2026, 0, 1, 0, minute)), status, commentText, fromUsername: `u${minute}`, replyText: "secret draft" });
    for (let i = 0; i < 7; i++) await add(mine.id, i, i === 6 ? "held" : "drafted", i === 5 ? "x".repeat(400) : `comment ${i}`);
    await add(mine.id, 30, "sent", "done");
    await add(theirs.id, 40, "drafted", "not yours");

    const [alert, ...rest] = await alerts([mine.id]);
    expect(rest).toEqual([]);
    expect(alert!.waiting).toBe(7);
    expect(alert!.comments!.map((c) => c.username)).toEqual(["u6", "u5", "u4", "u3", "u2"]);
    expect(alert!.comments![0]).toEqual({ id: expect.any(String), username: "u6", text: "comment 6", status: "held" });
    expect(Array.from(alert!.comments![1]!.text)).toHaveLength(120);
    expect(JSON.stringify(alert)).not.toMatch(/not yours|secret draft/);
  });
});
