/** Paging the comment list, the waiting count, and bulk send. Instagram is stubbed. */
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { user: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("./separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.user }));

import { fakeInstagram, makeBrand, type FakeInstagram } from "@/lib/comment-replies/__tests__/world";
import { sendDrafts } from "@/lib/comment-replies/bulk";
import type { CommentRepliesPage, CommentRepliesResponse, CommentReplyBulkResponse } from "@/lib/comment-replies/types";
import { db as appDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { POST } from "../brands/[id]/comment-replies/bulk/route";
import { GET } from "../brands/[id]/comment-replies/route";
import type { TestDb } from "./separation/world";

const db = appDb as unknown as TestDb;
const table = schema.instagramCommentReplies;
let ig: FakeInstagram;
let brandId: string;
let otherId: string;
let admin: { userId: string; email: string; role: string; status: string; flags: never[] };
let editor: typeof admin;
let n = 0;

const person = () => {
  const userId = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  return { userId, email: `u${n}@example.test`, role: "user", status: "active", flags: [] as never[] };
};

type Row = Partial<typeof table.$inferInsert>;
const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i));

/** `count` comments, the i-th a minute after the one before, drafted unless `over` says otherwise. */
async function seed(count: number, over: (i: number) => Row = () => ({}), brand = brandId): Promise<string[]> {
  const rows = await db
    .insert(table)
    .values(
      Array.from({ length: count }, (_, i) => ({
        brandId: brand,
        igAccountId: "178",
        commentId: `c${++n}`,
        commentText: "love this",
        replyText: `Thanks ${i}`,
        status: "drafted" as const,
        commentAt: at(i),
        ...over(i),
      })),
    )
    .returning({ id: table.id });
  return rows.map((r) => r.id);
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const list = async (cursor?: string) =>
  GET(new NextRequest(`http://localhost/x${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`), ctx(brandId));
const bulk = (body: unknown, id = brandId) => POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(body) }), ctx(id));
const bulkBody = async (body: unknown) => (await (await bulk(body)).json()) as CommentReplyBulkResponse;
const statusOf = async (id: string) => (await db.select().from(table).where(eq(table.id, id)))[0]!.status;

beforeEach(async () => {
  ig = fakeInstagram();
  vi.stubEnv("NEXT_PUBLIC_META_COMMENTS_SCOPE", "1");
  const brand = await makeBrand(db, `brand-${++n}`);
  const other = await makeBrand(db, `brand-${++n}`);
  brandId = brand.id;
  otherId = other.id;
  admin = person();
  editor = person();
  await db.insert(schema.workspaceMembers).values([
    { workspaceId: brand.workspaceId, userId: admin.userId, role: "organization_admin" },
    { workspaceId: brand.workspaceId, userId: editor.userId, role: "editor" },
  ]);
  state.user = admin;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("paging the comment list", () => {
  it("reaches every comment once, even ones that arrived at the same moment", async () => {
    // Pairs share a time, so a page edge falls inside a pair.
    const ids = await seed(121, (i) => ({ commentAt: at(Math.floor((i + 1) / 2)) }));
    const first = (await (await list()).json()) as CommentRepliesResponse;
    expect(first.activity).toHaveLength(50);
    const seen = first.activity.map((a) => a.id);
    let cursor = first.nextCursor;
    const sizes: number[] = [];
    while (cursor) {
      const res = await list(cursor);
      expect(res.status).toBe(200);
      const page = (await res.json()) as CommentRepliesPage;
      expect(Object.keys(page).sort()).toEqual(["activity", "nextCursor"]);
      sizes.push(page.activity.length);
      seen.push(...page.activity.map((a) => a.id));
      cursor = page.nextCursor;
    }
    expect(sizes).toEqual([50, 21]);
    expect(new Set(seen).size).toBe(121);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it("has no next page when everything fits", async () => {
    await seed(50);
    expect(await (await list()).json()).toMatchObject({ nextCursor: null });
  });

  it("refuses a cursor it did not make", async () => {
    const encode = (s: string) => Buffer.from(s).toString("base64url");
    const id = "00000000-0000-4000-8000-000000000001";
    for (const bad of ["", "nonsense", encode("2026-01-01T00:00:00.000000Z|nope"), encode(`2026-02-30T00:00:00.000000Z|${id}`), encode(`yesterday|${id}`)])
      expect((await list(bad)).status, bad).toBe(400);
  });

  it("counts waiting and ready replies across all pages", async () => {
    await seed(60);
    await seed(3, () => ({ status: "held", replyText: null }));
    await seed(2, () => ({ status: "failed" }));
    await seed(4, () => ({ status: "sent" }));
    await seed(5, () => ({}), otherId);
    expect(await (await list()).json()).toMatchObject({ waiting: 63, ready: 60, asOf: expect.any(String) });
  });
});

describe("bulk send", () => {
  it("posts the named replies, oldest first, and leaves the rest", async () => {
    const [a, b, c] = await seed(3);
    expect(await bulkBody({ action: "send", ids: [b, a] })).toMatchObject({ sent: 2, failed: 0, skipped: 0, remaining: 0, results: [{ id: a, status: "sent" }, { id: b, status: "sent" }] });
    expect(ig.posted.map((p) => p.message)).toEqual(["Thanks 0", "Thanks 1"]);
    expect(await statusOf(c!)).toBe("drafted");
  });

  it("posts only drafted replies, never held or failed ones", async () => {
    const [held] = await seed(1, () => ({ status: "held" }));
    const [failed] = await seed(1, () => ({ status: "failed" }));
    expect(await bulkBody({ action: "send", ids: [held, failed] })).toMatchObject({ sent: 0, skipped: 2 });
    expect(ig.posted).toEqual([]);
    expect(await statusOf(held!)).toBe("held");
    expect(await bulkBody({ action: "send", all: true })).toMatchObject({ results: [], remaining: 0 });
  });

  it("ignores another brand's ids", async () => {
    const [theirs] = await seed(1, () => ({}), otherId);
    expect(await bulkBody({ action: "send", ids: [theirs, "not-an-id"] })).toMatchObject({ results: [], remaining: 0 });
    expect(ig.posted).toEqual([]);
    expect(await statusOf(theirs!)).toBe("drafted");
  });

  it("refuses anyone below brand admin", async () => {
    const [a] = await seed(1);
    state.user = editor;
    expect((await bulk({ action: "send", ids: [a] })).status).toBe(403);
    expect((await bulk({ action: "send", all: true })).status).toBe(403);
    expect(ig.posted).toEqual([]);
  });

  it("carries on past a reply that cannot be posted", async () => {
    const [a, b, c] = await seed(3);
    ig.gone.add((await db.select().from(table).where(eq(table.id, b!)))[0]!.commentId);
    const body = await bulkBody({ action: "send", all: true });
    expect(body).toMatchObject({ sent: 2, skipped: 1, remaining: 0 });
    expect(body.results[1]).toEqual({ id: b, status: "skipped", error: "The comment was deleted." });
    expect(await statusOf(c!)).toBe("sent");
    expect(await statusOf(a!)).toBe("sent");
  });

  it("sends 100 at most per call, and only the drafts that existed when asked", async () => {
    await seed(103, () => ({ decidedAt: at(0) }));
    const [late] = await seed(1, () => ({ decidedAt: at(500), commentAt: at(500) }));
    const until = at(100).toISOString();
    expect(await bulkBody({ action: "send", all: true, until })).toMatchObject({ sent: 100, remaining: 3 });
    expect(await bulkBody({ action: "send", all: true, until })).toMatchObject({ sent: 3, remaining: 0 });
    expect(await statusOf(late!)).toBe("drafted");
  });

  it("stops starting sends at the deadline and reports the rest", async () => {
    const ids = await seed(3);
    expect(await sendDrafts({ brandId, userId: admin.userId, ids, deadlineMs: 0 })).toMatchObject({ results: [], remaining: 3 });
    expect(await sendDrafts({ brandId, userId: admin.userId, deadlineMs: 0 })).toMatchObject({ results: [], remaining: 3 });
  });

  it("refuses a bad body, and a brand that cannot post, without changing anything", async () => {
    const ids = await seed(101);
    for (const body of [{ action: "send" }, { action: "send", ids: [] }, { action: "send", ids }, { action: "send", all: false }, { action: "dismiss", all: true }])
      expect((await bulk(body)).status).toBe(400);
    await db.delete(schema.channelConnections).where(eq(schema.channelConnections.brandId, brandId));
    expect((await bulk({ action: "send", all: true })).status).toBe(409);
    expect(await statusOf(ids[0]!)).toBe("drafted");
  });
});

describe("a first page that reaches a linked comment", () => {
  const through = async (id: string) =>
    (await (await GET(new NextRequest(`http://localhost/x?through=${encodeURIComponent(id)}`), ctx(brandId))).json()) as CommentRepliesResponse;

  it("goes down to it, with the rest after", async () => {
    const ids = await seed(130);
    // ids[0] is the oldest: ids[49] is the 81st newest.
    const page = await through(ids[49]!);
    expect(page.activity).toHaveLength(81);
    expect(page.activity.at(-1)!.id).toBe(ids[49]);
    const next = (await (await list(page.nextCursor!)).json()) as CommentRepliesPage;
    expect(next.activity.map((a) => a.id)).toEqual(ids.slice(0, 49).reverse());
    expect((await through(ids[129]!)).activity).toHaveLength(50);
    expect(await through(ids[0]!)).toMatchObject({ nextCursor: null });
  });

  it("is a normal first page for another brand's id, a missing one or nonsense", async () => {
    await seed(60);
    const [theirs] = await seed(1, () => ({ commentAt: new Date("2025-01-01T00:00:00Z") }), otherId);
    for (const id of [theirs!, "00000000-0000-4000-8000-0000000000ff", "nonsense"]) {
      const page = await through(id);
      expect(page.activity).toHaveLength(50);
      expect(page.activity.map((a) => a.id)).not.toContain(theirs);
    }
  });

  it("stops at 500", async () => {
    const ids = await seed(520);
    expect((await through(ids[0]!)).activity).toHaveLength(500);
  });
});
