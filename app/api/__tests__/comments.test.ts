import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as unknown[][] }));

// Each select takes the next prepared result: first the post, then the brand's connection.
vi.mock("@/lib/db", () => {
  const chain = { from: () => chain, where: () => chain, limit: async () => state.rows.shift() ?? [] };
  return { db: { select: () => chain }, schema: {} };
});
vi.mock("@/lib/auth/workspace", () => ({
  guard: (handler: unknown) => handler,
  requireOwned: async () => ({ brandId: "b1", workspaceId: "w1" }),
}));
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/analytics/instagram-engagement", async () => ({
  ...(await vi.importActual<typeof import("@/lib/analytics/instagram-engagement")>("@/lib/analytics/instagram-engagement")),
  listInstagramComments: vi.fn(),
}));

import { NextRequest } from "next/server";
import { InstagramReadError, listInstagramComments } from "@/lib/analytics/instagram-engagement";
import { clearCommentsCache, COMMENTS_CACHE_MS } from "@/lib/analytics/post-comments";
import { COMMENTS_NOT_AVAILABLE, NEEDS_PERMISSION } from "@/lib/mcp/tools/engagement";
import { GET } from "../comments/[postId]/route";

const graph = vi.mocked(listInstagramComments);
const post = { id: "p1", brandId: "b1", channel: "instagram", externalPostId: "178" };
const conn = { status: "connected", accessToken: "test-token", metaJson: { scopes: ["instagram_manage_comments"] } };
const comment = (id: string, timestamp: string) => ({ id, username: "guest", text: "nice", timestamp, likeCount: 1, replies: [] });

async function call(...rows: unknown[][]) {
  state.rows = rows;
  const res = await GET(new NextRequest("http://localhost/api/comments/p1"), { params: Promise.resolve({ postId: "p1" }) });
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  // The brand's organization is one that may be asked for the comments permission.
  vi.stubEnv("NEXT_PUBLIC_META_COMMENTS_SCOPE", "1");
  vi.stubEnv("META_EXTRA_SCOPE_WORKSPACE_IDS", "w1");
  clearCommentsCache();
  graph.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("GET /api/comments/[postId]", () => {
  it("returns the post's comments newest first, in the shape both clients read", async () => {
    graph.mockResolvedValue([comment("old", "2026-12-01T10:00:00+0000"), comment("new", "2026-12-02T10:00:00+0000")]);
    const { status, body } = await call([post], [conn]);
    expect(status).toBe(200);
    expect(body.error).toBeNull();
    expect(body.data.comments.map((c: { id: string }) => c.id)).toEqual(["new", "old"]);
    expect(body.data.comments[0]).toEqual({ id: "new", username: "guest", text: "nice", at: "2026-12-02T10:00:00.000Z", likes: 1, replies: [] });
    expect(body.data.reason).toBeUndefined();
    expect(graph).toHaveBeenCalledWith({ mediaId: "178", accessToken: "test-token", maxItems: 100 });
  });

  it("follows Instagram's paging and stops at the newest 100", async () => {
    const real = await vi.importActual<typeof import("@/lib/analytics/instagram-engagement")>("@/lib/analytics/instagram-engagement");
    graph.mockImplementation(real.listInstagramComments);
    let page = 0;
    const fetchMock = vi.fn(async (_url: string) => {
      const n = page++;
      const data = Array.from({ length: 50 }, (_, i) => ({ id: `c${n}-${i}`, username: "guest", text: "hi", timestamp: "2026-12-01T10:00:00+0000" }));
      return new Response(JSON.stringify({ data, paging: { next: `https://graph.facebook.com/next${n}` } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { body } = await call([post], [conn]);
    vi.unstubAllGlobals();
    expect(body.data.comments).toHaveLength(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]![0]).toContain("/178/comments?");
    expect(fetchMock.mock.calls[1]![0]).toBe("https://graph.facebook.com/next0");
  });

  it("answers an unpublished post with an empty list and no Instagram call", async () => {
    const { status, body } = await call([{ ...post, externalPostId: null }]);
    expect(status).toBe(200);
    expect(body.data).toEqual({ comments: [], reason: "This post has not been published yet." });
    expect(graph).not.toHaveBeenCalled();
  });

  it("answers a platform that is not supported with an empty list", async () => {
    const { body } = await call([{ ...post, channel: "facebook" }]);
    expect(body.data.comments).toEqual([]);
    expect(body.data.reason).toMatch(/Instagram posts/);
    expect(graph).not.toHaveBeenCalled();
  });

  it("turns a permission refusal into a reason, not a failure", async () => {
    graph.mockRejectedValue(new InstagramReadError("(#10) Application does not have permission for this action", "oauth_exception", 400));
    const { status, body } = await call([post], [{ ...conn, metaJson: { scopes: [] } }]);
    expect(status).toBe(200);
    expect(body.data).toEqual({ comments: [], reason: NEEDS_PERMISSION });
  });

  it("says why when the permission is missing and Instagram answers with nothing", async () => {
    graph.mockResolvedValue([]);
    const { body } = await call([post], [{ ...conn, metaJson: {} }]);
    expect(body.data).toEqual({ comments: [], reason: NEEDS_PERMISSION });
  });

  it("does not ask an unlisted organization to reconnect", async () => {
    vi.stubEnv("META_EXTRA_SCOPE_WORKSPACE_IDS", "");
    graph.mockResolvedValue([]);
    const { body } = await call([post], [{ ...conn, metaJson: {} }]);
    expect(body.data).toEqual({ comments: [], reason: COMMENTS_NOT_AVAILABLE });
  });

  it("does not fail when the network does, or when nothing is connected", async () => {
    graph.mockRejectedValue(new TypeError("fetch failed"));
    expect((await call([post], [conn])).body.data.reason).toMatch(/could not be reached/);
    clearCommentsCache();
    expect((await call([post], [])).body.data.reason).toMatch(/no connected Instagram/);
  });

  it("asks Instagram once per post per minute", async () => {
    vi.useFakeTimers();
    graph.mockResolvedValue([comment("c1", "2026-12-01T10:00:00+0000")]);
    await call([post], [conn]);
    const second = await call([post]);
    expect(second.body.data.comments).toHaveLength(1);
    expect(graph).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(COMMENTS_CACHE_MS);
    await call([post], [conn]);
    expect(graph).toHaveBeenCalledTimes(2);
  });

  it("answers 404 when the post is not the brand's", async () => {
    expect((await call([])).status).toBe(404);
  });
});
