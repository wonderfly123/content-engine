/** Settings saves, queueing, the worker, posting and the sweep, against the in-memory database. Instagram and Claude are stubbed. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const claude = vi.hoisted(() => {
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { complete: vi.fn() };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/credentials/clients", () => ({ completerForBrand: async () => claude }));

import type { TestDb } from "@/app/api/__tests__/separation/world";
import type { StoredCommentReplySettings } from "../types";
import { db as appDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { dismissReply, listReplyActivity, sendReplyNow } from "../admin";
import { recentCorrections, rejectedDrafts } from "../corrections";
import { queueNewComments } from "../ingest";
import { processCommentReplies } from "../process";
import { replyBlocker, saveCommentReplySettings, settingsOf, brandRow } from "../settings";
import { sweepComments } from "../sweep";
import { addComment, ago, answer, fakeInstagram, makeBrand, NOW, type FakeInstagram } from "./world";

const db = appDb as unknown as TestDb;
const table = schema.instagramCommentReplies;
let ig: FakeInstagram;

const rows = () => db.select().from(table).orderBy(table.commentId);
const only = async () => (await rows())[0]!;
const run = (minutes = 0) => processCommentReplies({ now: new Date(NOW.getTime() + minutes * 60_000) });
const stored = async (brandId: string) => (await brandRow(brandId))!;

beforeEach(async () => {
  const tables = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`)).rows as Array<{ tablename: string }>;
  await db.execute(sql.raw(`truncate table ${tables.map((t) => `"${t.tablename}"`).join(", ")} cascade`));
  ig = fakeInstagram();
  claude.complete.mockReset();
  claude.complete.mockResolvedValue(answer("reply", "So glad you like it!"));
  vi.stubEnv("NEXT_PUBLIC_META_COMMENTS_SCOPE", "1");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("saving settings", () => {
  it("stamps enabledAt only when going from off to on, and leaves other settings alone", async () => {
    const { id } = await makeBrand(db, "alpha", { settings: { enabled: false, enabledAt: undefined } });
    const at = async () => settingsOf(await stored(id)).enabledAt;
    await saveCommentReplySettings(id, { guidance: "  Say cheers.  " }, ago(50));
    expect(await at()).toBeNull();
    await saveCommentReplySettings(id, { enabled: true }, ago(40));
    expect(await at()).toBe(ago(40).toISOString());
    expect(await saveCommentReplySettings(id, { enabled: true, mode: "auto" }, ago(30))).toEqual({ enabled: true, mode: "auto", guidance: "Say cheers." });
    expect(await at()).toBe(ago(40).toISOString());
    await saveCommentReplySettings(id, { enabled: false }, ago(20));
    await saveCommentReplySettings(id, { enabled: true }, ago(10));
    expect(await at()).toBe(ago(10).toISOString());
    expect((await stored(id)).settingsJson.textColor).toBe("white");
  });

  it("refuses guidance that is too long", async () => {
    const { id } = await makeBrand(db, "alpha");
    await expect(saveCommentReplySettings(id, { guidance: "a".repeat(2001) })).rejects.toThrow();
  });

  it("names what is missing, Instagram first", async () => {
    expect(await replyBlocker(await stored((await makeBrand(db, "a", { connected: false, key: false })).id))).toMatch(/Connect Instagram/);
    expect(await replyBlocker(await stored((await makeBrand(db, "b", { scopes: [], key: false })).id))).toMatch(/permission|not turned on/);
    expect(await replyBlocker(await stored((await makeBrand(db, "c", { key: false })).id))).toMatch(/Claude key/);
    expect(await replyBlocker(await stored((await makeBrand(db, "d")).id))).toBeNull();
  });
});

describe("queueing", () => {
  it("takes only others' top-level comments from after the switch and within a day, once", async () => {
    const { id } = await makeBrand(db, "alpha");
    const old = await makeBrand(db, "long-on", { settings: { enabledAt: ago(5000).toISOString() } });
    const off = await makeBrand(db, "off", { settings: { enabled: false } });
    const draft = await makeBrand(db, "draft", { status: "draft" });
    await addComment(db, id, "good");
    await addComment(db, id, "ours", { fromUs: true });
    await addComment(db, id, "reply", { parentCommentId: "good" });
    await addComment(db, id, "before", { receivedAt: ago(121) });
    await addComment(db, old.id, "stale", { receivedAt: ago(25 * 60) });
    await addComment(db, off.id, "switched-off");
    await addComment(db, draft.id, "not-active");
    expect(await queueNewComments(NOW)).toBe(1);
    expect(await queueNewComments(NOW)).toBe(0);
    expect((await rows()).map((r) => [r.commentId, r.status])).toEqual([["good", "pending"]]);
  });
});

describe("the worker", () => {
  async function one(settings: StoredCommentReplySettings = {}) {
    const brand = await makeBrand(db, "alpha", { settings });
    await addComment(db, brand.id, "c1");
    return brand;
  }

  it("does nothing under the global stop", async () => {
    await one();
    vi.stubEnv("COMMENT_REPLIES_DISABLED", "1");
    expect(await run()).toMatchObject({ disabled: true, queued: 0 });
    expect(await rows()).toEqual([]);
  });

  it("drafts in review mode, from the live text, with the model and tokens", async () => {
    await one();
    expect(await run()).toMatchObject({ queued: 1, drafted: 1 });
    expect(await only()).toMatchObject({ status: "drafted", replyText: "So glad you like it!", commentText: "love this (edited)", model: "claude-opus-4-7", inputTokens: 120, outputTokens: 30 });
    expect(claude.complete.mock.calls[0]![0].maxTokens).toBe(400);
    expect(ig.posted).toEqual([]);
  });

  it("queues in auto mode 45 to 180 seconds ahead, then posts it once", async () => {
    await one({ mode: "auto" });
    expect(await run()).toMatchObject({ scheduled: 1, sent: 0 });
    const delay = ((await only()).sendAfter!.getTime() - NOW.getTime()) / 1000;
    expect(delay).toBeGreaterThanOrEqual(45);
    expect(delay).toBeLessThanOrEqual(180);
    expect(await run(4)).toMatchObject({ sent: 1 });
    await run(5);
    expect(ig.posted).toEqual([{ commentId: "c1", message: "So glad you like it!" }]);
    expect(await only()).toMatchObject({ status: "sent", replyCommentId: "reply-1", sentBy: null });
  });

  it.each([
    ["hold", answer("hold", "", "A complaint."), "held", "A complaint."],
    ["skip", answer("skip", "", "Spam."), "skipped", "Spam."],
    ["a reply with a link", answer("reply", "See alpha.com"), "held", "The reply had a link in it."],
  ])("stores a %s", async (_name, said, status, reason) => {
    await one({ mode: "auto" });
    claude.complete.mockResolvedValue(said);
    await run();
    expect(await only()).toMatchObject({ status, reason, replyText: null });
  });

  it("skips a comment the brand already answered, or one that was deleted", async () => {
    const { id } = await one();
    await addComment(db, id, "c2", { fromId: "901", fromUsername: "kim" });
    ig.threads.set("c1", [{ id: "r1", username: "alpha", text: "thanks", from: { id: "178" } }]);
    ig.gone.add("c2");
    await run();
    expect((await rows()).map((r) => [r.status, r.reason])).toEqual([["skipped", "Already answered."], ["skipped", "The comment was deleted."]]);
    expect(claude.complete).not.toHaveBeenCalled();
  });

  it("skips what was waiting when the brand is switched off", async () => {
    const { id } = await one();
    await queueNewComments(NOW);
    await saveCommentReplySettings(id, { enabled: false });
    await run();
    expect(await only()).toMatchObject({ status: "skipped", reason: "Comment replies were turned off." });
  });

  it("leaves a blocked comment waiting for a day, then gives up with the reason", async () => {
    await makeBrand(db, "alpha", { key: false }).then((b) => addComment(db, b.id, "c1"));
    expect(await run()).toMatchObject({ waiting: 1 });
    expect((await only()).status).toBe("pending");
    await run(25 * 60);
    expect(await only()).toMatchObject({ status: "skipped", reason: "Add a Claude key in Settings > AI keys first." });
  });

  it("fails after three tries", async () => {
    await one();
    claude.complete.mockRejectedValue(new Error("secret details"));
    expect(await run(0)).toMatchObject({ retry: 1 });
    await run(2);
    expect(await run(4)).toMatchObject({ failed: 1 });
    expect(await only()).toMatchObject({ status: "failed", attempts: 3, reason: "Something went wrong reading this comment." });
  });

  it("answers one person at most twice on a post", async () => {
    const { id } = await one();
    await addComment(db, id, "c2");
    await addComment(db, id, "c3");
    claude.complete.mockResolvedValueOnce(answer("reply", "One")).mockResolvedValueOnce(answer("reply", "Two"));
    expect(await run()).toMatchObject({ drafted: 2, skipped: 1 });
  });

  it("reads a claim left by a run that died", async () => {
    await one();
    await queueNewComments(NOW);
    await db.update(table).set({ status: "deciding", updatedAt: ago(6) });
    expect(await run()).toMatchObject({ recovered: 1, drafted: 1 });
  });
});

describe("posting", () => {
  async function queued(over: Partial<typeof table.$inferInsert> = {}, settings: StoredCommentReplySettings = { mode: "auto" }) {
    const brand = await makeBrand(db, "alpha", { settings });
    await db.insert(table).values({ brandId: brand.id, igAccountId: "178", commentId: "c1", mediaId: "p1", commentAt: ago(30), status: "queued", replyText: "Cheers!", sendAfter: ago(1), updatedAt: ago(1), ...over });
    return brand;
  }

  it("skips a deleted comment", async () => {
    await queued();
    ig.gone.add("c1");
    await run();
    expect(await only()).toMatchObject({ status: "skipped", reason: "The comment was deleted." });
    expect(ig.posted).toEqual([]);
  });

  it("goes back to a draft when the mode changed", async () => {
    await queued({}, { mode: "review" });
    await run();
    expect((await only()).status).toBe("drafted");
    expect(ig.posted).toEqual([]);
  });

  it("retries a rate limit and fails on the third try", async () => {
    await queued();
    ig.sendError = { status: 400, error: { code: 4, message: "limit" } };
    await run(0);
    expect(await only()).toMatchObject({ status: "queued", attempts: 1, sendAfter: new Date(NOW.getTime() + 300_000) });
    await run(6);
    await run(12);
    expect((await only()).status).toBe("failed");
  });

  it("fails at once when Instagram refuses the sign-in", async () => {
    await queued();
    ig.sendError = { status: 400, error: { code: 190, message: "expired" } };
    await run();
    expect(await only()).toMatchObject({ status: "failed", reason: expect.stringMatching(/Reconnect Instagram/) });
  });

  it("does not send a stuck row again when the reply did arrive", async () => {
    await queued({ status: "sending", updatedAt: ago(6) });
    ig.threads.set("c1", [{ id: "r9", username: "alpha", text: "Cheers!", from: { id: "178" } }]);
    await run();
    expect(await only()).toMatchObject({ status: "sent", replyCommentId: "r9" });
    expect(ig.posted).toEqual([]);
  });

  it("sends a stuck row once when the thread has no reply", async () => {
    await queued({ status: "sending", updatedAt: ago(6) });
    await run();
    expect(ig.posted).toHaveLength(1);
    expect((await only()).status).toBe("sent");
  });

  it("lets an admin send their own words or dismiss, on their own brand only, once", async () => {
    const { id } = await queued({ status: "held", replyText: null }, {});
    const replyId = (await only()).id;
    const other = await makeBrand(db, "beta");
    await expect(sendReplyNow({ brandId: other.id, replyId, text: "hi", userId: "u1" })).rejects.toMatchObject({ status: 404 });
    await expect(sendReplyNow({ brandId: id, replyId, userId: "u1" })).rejects.toMatchObject({ status: 400 });
    expect(await sendReplyNow({ brandId: id, replyId, text: " Visit alpha.com ", userId: "u1" })).toMatchObject({ status: "sent", reply: "Visit alpha.com" });
    expect(await only()).toMatchObject({ sentBy: "u1" });
    await expect(dismissReply({ brandId: id, replyId })).rejects.toMatchObject({ status: 409 });
    expect(ig.posted).toHaveLength(1);
  });

  it("shows claims as pending or queued, with the post's link", async () => {
    const { id } = await queued({ status: "sending" });
    expect((await listReplyActivity(id)).activity[0]).toMatchObject({ status: "queued", reply: "Cheers!", reason: null, postUrl: null });
  });
});

describe("learning", () => {
  it("keeps the model's words, learns from a changed send and a dismissal, and passes both to the next prompt", async () => {
    const { id } = await makeBrand(db, "alpha");
    await addComment(db, id, "c1");
    await addComment(db, id, "c2", { fromId: "901", fromUsername: "kim" });
    claude.complete.mockResolvedValueOnce(answer("reply", "Thank you so much!!")).mockResolvedValueOnce(answer("reply", "Amazing, right?"));
    await run();
    const [first, second] = await rows();
    await sendReplyNow({ brandId: id, replyId: first!.id, text: "Cheers!", userId: "u1" });
    await dismissReply({ brandId: id, replyId: second!.id });
    expect((await rows())[0]).toMatchObject({ draftText: "Thank you so much!!", replyText: "Cheers!", sentBy: "u1" });
    expect(await recentCorrections(id)).toEqual([{ comment: "love this (edited)", draft: "Thank you so much!!", sent: "Cheers!" }]);
    expect(await rejectedDrafts(id)).toEqual(["Amazing, right?"]);

    await addComment(db, id, "c3", { fromId: "902", fromUsername: "lee" });
    await run(1);
    const { user } = claude.complete.mock.calls.at(-1)![0];
    expect(user).toContain("Thank you so much!!");
    expect(user).toContain("Amazing, right?");
  });

  it("learns nothing from a draft sent as it was", async () => {
    const { id } = await makeBrand(db, "alpha");
    await addComment(db, id, "c1");
    await run();
    await sendReplyNow({ brandId: id, replyId: (await only()).id, userId: "u1" });
    expect(await recentCorrections(id)).toEqual([]);
  });
});

describe("the sweep", () => {
  it("saves only recent comments the brand has not answered, and carries on past a brand that fails", async () => {
    const { id } = await makeBrand(db, "alpha");
    await makeBrand(db, "broken").then((b) => db.update(schema.channelConnections).set({ metaJson: { igBusinessId: "666", scopes: ["instagram_manage_comments"] } }).where(eq(schema.channelConnections.brandId, b.id)));
    const at = (minutes: number) => ago(minutes).toISOString().replace(".000Z", "+0000");
    ig.fetch.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname.includes("666")) return new Response(JSON.stringify({ error: { message: "no https://x?access_token=abc" } }), { status: 500 });
      if (url.pathname.endsWith("/media")) return new Response(JSON.stringify({ data: [{ id: "p1", timestamp: at(60), comments_count: 4 }] }));
      return new Response(
        JSON.stringify({
          data: [
            { id: "new", username: "sam", text: "hi", timestamp: at(10), from: { id: "900" } },
            { id: "answered", username: "kim", text: "hi", timestamp: at(10), replies: { data: [{ id: "r", from: { id: "178" } }] } },
            { id: "old", username: "lee", text: "hi", timestamp: at(500) },
            { id: "mine", username: "alpha", text: "hi", timestamp: at(10) },
          ],
        }),
      );
    });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(await sweepComments({ now: NOW })).toMatchObject({ brands: 2, comments: 2, failed: 1 });
    const saved = await db.select().from(schema.instagramCommentEvents).where(eq(schema.instagramCommentEvents.brandId, id)).orderBy(schema.instagramCommentEvents.commentId);
    expect(saved.map((r) => [r.commentId, r.fromUs, r.fromId])).toEqual([["mine", true, null], ["new", false, "900"]]);
    expect(saved[1]!.receivedAt).toEqual(ago(10));
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("abc");
  });
});

describe("the migration", () => {
  it("creates the table and can be run again", async () => {
    await db.execute(sql.raw("DROP TABLE instagram_comment_replies"));
    const file = readFileSync(path.resolve(__dirname, "../../../drizzle/0040_comment_replies.sql"), "utf8");
    const statements = file.replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
    for (const statement of [...statements, ...statements]) await db.execute(sql.raw(statement));
    const { id } = await makeBrand(db, "alpha");
    await addComment(db, id, "c1");
    expect(await queueNewComments(NOW)).toBe(1);
  });
});
