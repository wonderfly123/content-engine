/**
 * The publish sweep with TikTok and Instagram posts on a real (in-memory) database: a database error never sends a video
 * twice, and TikTok posts never hold up Instagram's.
 */
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import { PublisherError, type PublishCheck, type Publisher } from "@/lib/publishing";
import { TIKTOK_START_UNCONFIRMED } from "@/lib/publishing/tiktok";
import { publishDuePosts, requeueFailedPosts } from "../publish";

const MIN = 60_000;
const tiktok = { privacy: "SELF_ONLY", allowComment: false, allowDuet: false, allowStitch: false, yourBrand: false, brandedContent: false };
let db: TestDb;
let a: Seeded;

async function addPost(channel: "tiktok" | "instagram", over: Partial<typeof schema.posts.$inferInsert> = {}): Promise<string> {
  const [brief] = await db.insert(schema.briefs).values({ brandId: a.brandId, channel, format: "reel", title: "t" }).returning();
  const [draft] = await db.insert(schema.drafts).values({ briefId: brief.id, brandId: a.brandId, channel, format: "reel", caption: "hi", metaJson: channel === "tiktok" ? { tiktok } : {} }).returning();
  const [post] = await db.insert(schema.posts).values({ draftId: draft.id, brandId: a.brandId, channel, status: "queued", scheduledFor: new Date(Date.now() - MIN), ...over }).returning();
  return post.id;
}
const row = async (id: string) => (await db.select().from(schema.posts).where(eq(schema.posts.id, id)))[0];

/** TikTok: one init per publish() call. */
function publisher(check: PublishCheck = { state: "processing" }) {
  const init = vi.fn(async (_p: unknown, _a: unknown, hooks?: { onContainer?: (id: string) => Promise<void> }) => {
    await hooks?.onContainer?.("v1");
    return { externalId: "", url: "", pending: true, containerId: "v1" };
  });
  const checkPublish = vi.fn(async () => check);
  return { init, checkPublish, pub: { publish: init, checkPublish } as unknown as Publisher };
}

/** The database, failing the writes `when` picks: a table's name and what is written. */
function failing(when: (table: "posts" | "events", values: Record<string, unknown>) => boolean) {
  let failed = 0;
  const guard = (table: unknown, values: Record<string, unknown>) => {
    const name = table === schema.posts ? "posts" : table === schema.events ? "events" : null;
    if (name && when(name, values)) { failed++; throw new Error("database is down"); }
  };
  const proxy = new Proxy(db, {
    get(target, key) {
      if (key === "update") return (t: never) => ({ set: (v: never) => { guard(t, v); return target.update(t).set(v); } });
      if (key === "insert") return (t: never) => ({ values: (v: never) => { guard(t, v); return target.insert(t).values(v); } });
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: proxy as never, failures: () => failed };
}

/** The next hours of sweeps and retries, with a working database. */
async function carryOn(pub: Publisher) {
  for (let i = 1; i <= 6; i++) {
    const now = () => new Date(Date.now() + i * 5 * MIN);
    await requeueFailedPosts({ now });
    await publishDuePosts({ getPublisherFor: () => pub, now, sendAlert: vi.fn() });
  }
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  await seedReelCut(db, a, "Alpha", "final_review");
  // The workspace comes with posts of its own.
  await db.delete(schema.posts);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("a database error never sends a TikTok video twice", () => {
  const PUBLISHED: PublishCheck = { state: "published", externalId: "75", url: "https://www.tiktok.com/@coco/video/75" };

  it("recording the hand-over fails after the upload", async () => {
    const id = await addPost("tiktok");
    const p = publisher(PUBLISHED);
    const bad = failing((t, v) => t === "events" && v.note === "container=v1");
    await publishDuePosts({ db: bad.db, getPublisherFor: () => p.pub });
    expect(bad.failures()).toBe(1);
    expect(await row(id)).toMatchObject({ status: "publishing", externalContainerId: "v1", publishAttempts: 0 });
    await carryOn(p.pub);
    expect(p.init).toHaveBeenCalledTimes(1);
    expect((await row(id)).status).toBe("published");
  });

  it("the id is saved once: the database going away after it changes nothing", async () => {
    const id = await addPost("tiktok");
    const p = publisher(PUBLISHED);
    let saves = 0;
    const bad = failing((t, v) => t === "posts" && v.externalContainerId === "v1" && ++saves > 1);
    await publishDuePosts({ db: bad.db, getPublisherFor: () => p.pub });
    expect([saves, bad.failures()]).toEqual([1, 0]);
    await carryOn(p.pub);
    expect(p.init).toHaveBeenCalledTimes(1);
    expect((await row(id)).status).toBe("published");
  });

  it("the publisher throws after the id was saved", async () => {
    const id = await addPost("tiktok");
    const p = publisher(PUBLISHED);
    p.init.mockImplementationOnce(async (_p, _a, hooks) => { await hooks?.onContainer?.("v1"); throw new Error("upload stopped"); });
    await publishDuePosts({ getPublisherFor: () => p.pub });
    expect(await row(id)).toMatchObject({ status: "publishing", externalContainerId: "v1", publishAttempts: 0 });
    await carryOn(p.pub);
    expect(p.init).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the published mark", (t: string, v: Record<string, unknown>) => t === "posts" && v.status === "published", "publishing"],
    ["the event after it", (t: string, v: Record<string, unknown>) => t === "events" && v.toStatus === "published", "published"],
  ])("%s fails after TikTok confirmed", async (_name, when, status) => {
    const id = await addPost("tiktok", { status: "publishing", externalContainerId: "v1" });
    const p = publisher(PUBLISHED);
    const bad = failing(when);
    await publishDuePosts({ db: bad.db, getPublisherFor: () => p.pub });
    expect(bad.failures()).toBe(1);
    expect(await row(id)).toMatchObject({ status, externalContainerId: "v1", publishAttempts: 0 });
    await carryOn(p.pub);
    expect(p.init).not.toHaveBeenCalled();
    expect(await row(id)).toMatchObject({ status: "published", externalPostId: "75" });
  });

  it("an error before the hand-over is still tried again", async () => {
    const id = await addPost("tiktok");
    const p = publisher(PUBLISHED);
    const bad = failing((t, v) => t === "events" && v.toStatus === "publishing");
    await publishDuePosts({ db: bad.db, getPublisherFor: () => p.pub });
    expect(p.init).not.toHaveBeenCalled();
    expect(await row(id)).toMatchObject({ status: "failed", publishAttempts: 1 });
  });

  it("a pull nobody can confirm ends the post", async () => {
    const id = await addPost("tiktok");
    const p = publisher();
    p.init.mockRejectedValue(new PublisherError(TIKTOK_START_UNCONFIRMED, "unconfirmed"));
    await publishDuePosts({ getPublisherFor: () => p.pub, sendAlert: vi.fn() });
    expect(await row(id)).toMatchObject({ status: "failed", publishAttempts: 3, publishError: TIKTOK_START_UNCONFIRMED });
    await carryOn(p.pub);
    expect(p.init).toHaveBeenCalledTimes(1);
  });

  it("with pulling on, a post that stopped with no id ends too", async () => {
    vi.stubEnv("TIKTOK_VERIFIED_URL_PREFIX", "https://media.example.com/");
    const id = await addPost("tiktok", { status: "publishing", updatedAt: new Date(Date.now() - 11 * MIN) });
    const p = publisher();
    await publishDuePosts({ getPublisherFor: () => p.pub, sendAlert: vi.fn() });
    expect(await row(id)).toMatchObject({ status: "failed", publishAttempts: 3 });
  });
});

describe("TikTok never holds up Instagram", () => {
  const instagram = (publish: Publisher["publish"]) => ({ publish }) as unknown as Publisher;

  it("an Instagram post goes out first although 25 older TikTok posts wait", async () => {
    for (let i = 0; i < 25; i++) await addPost("tiktok", { status: "publishing", externalContainerId: `v${i}`, scheduledFor: new Date(Date.now() - 60 * MIN) });
    const id = await addPost("instagram");
    const p = publisher();
    const order: string[] = [];
    p.checkPublish.mockImplementation(async () => { order.push("tiktok"); return { state: "processing" }; });
    const ig = instagram(async () => { order.push("instagram"); return { externalId: "ig1", url: "u" }; });
    const done = await publishDuePosts({ limit: 20, getPublisherFor: (c) => (c === "tiktok" ? p.pub : ig) });
    expect((await row(id)).status).toBe("published");
    expect(order[0]).toBe("instagram");
    expect(done).toEqual({ processed: 26, published: 1, pending: 25, failed: 0 });
  });

  it("sends a few TikTok videos at a time, and waiting ones do not take their places", async () => {
    for (let i = 0; i < 6; i++) await addPost("tiktok", { status: "publishing", externalContainerId: `w${i}`, scheduledFor: new Date(Date.now() - 60 * MIN) });
    for (let i = 0; i < 5; i++) await addPost("tiktok");
    const p = publisher();
    await publishDuePosts({ getPublisherFor: () => p.pub });
    expect(p.init).toHaveBeenCalledTimes(3);
  });

  it("reads each post again before acting: one cancelled, moved or taken meanwhile is left alone", async () => {
    const at = (m: number) => new Date(Date.now() - m * MIN);
    await addPost("instagram", { scheduledFor: at(9) });
    const moved = await addPost("instagram", { scheduledFor: at(8) });
    const taken = await addPost("instagram", { scheduledFor: at(7) });
    const gone = await addPost("instagram", { scheduledFor: at(6) });
    const publish = vi.fn(async () => {
      await db.update(schema.posts).set({ scheduledFor: new Date(Date.now() + 60 * MIN) }).where(eq(schema.posts.id, moved));
      await db.update(schema.posts).set({ status: "publishing", externalContainerId: "c" }).where(eq(schema.posts.id, taken));
      await db.delete(schema.posts).where(eq(schema.posts.id, gone));
      return { externalId: "ig1", url: "u" };
    });
    await publishDuePosts({ getPublisherFor: () => instagram(publish) });
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await row(moved)).status).toBe("queued");
    expect((await row(taken)).status).toBe("publishing");
  });
});
