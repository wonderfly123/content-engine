import { vi } from "vitest";

// The tool file imports the app's access code and database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { afterEach, describe, expect, it } from "vitest";
import { InstagramReadError, listInstagramComments, listInstagramConversations, listInstagramMediaCommentCounts, listInstagramTaggedMedia } from "@/lib/analytics/instagram-engagement";
import { META_BASE_SCOPES, META_COMMENTS_SCOPE, META_MESSAGES_SCOPE, metaScopes } from "@/lib/connections/meta-scopes";
import { allTools } from "../tools";
import { engagementTools, explainGraphError, listDirectMessages, NEEDS_MESSAGES_PERMISSION, NEEDS_PERMISSION, shapeComment } from "../tools/engagement";

const respond = (body: unknown, status = 200) => vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
afterEach(() => vi.unstubAllGlobals());

describe("engagement tools", () => {
  it("are read only, brand scoped, behind Analytics, and registered", () => {
    expect(engagementTools.map((t) => `${t.name}:${t.feature}/${t.mode}/${t.brandScoped}`)).toEqual(["list_comments:analytics/read/true", "list_tagged_posts:analytics/read/true", "list_direct_messages:analytics/read/true"]);
    const names = new Set(allTools.map((t) => t.name));
    for (const t of engagementTools) {
      expect(names.has(t.name)).toBe(true);
      expect(t.description.length).toBeLessThan(420);
    }
  });

  it("shapes a comment: cuts long text, caps replies, carries the post", () => {
    const replies = Array.from({ length: 7 }, (_, i) => ({ id: `r${i}`, username: "us", text: "thanks", timestamp: "2026-12-20T00:00:00+0000" }));
    const out = shapeComment({ id: "c1", username: "guest", text: "x".repeat(600), timestamp: "2026-12-19T00:00:00+0000", likeCount: 2, replies }, { link: "https://www.instagram.com/reel/abc/", caption: "cap" });
    expect(out.text).toHaveLength(500);
    expect(out.textTruncated).toBe(true);
    expect(out.replyCount).toBe(7);
    expect(out.replies).toHaveLength(5);
    expect(out.postLink).toBe("https://www.instagram.com/reel/abc/");
  });

  it("explains a missing permission, a rate limit and an expired connection; rethrows anything else", () => {
    const denied = new InstagramReadError("(#10) Application does not have permission for this action", "oauth_exception", 400);
    expect(explainGraphError(denied, [...META_BASE_SCOPES])).toEqual({ error: NEEDS_PERMISSION });
    expect(explainGraphError(denied, [...META_BASE_SCOPES, META_COMMENTS_SCOPE])).toEqual({ error: NEEDS_PERMISSION });
    expect(explainGraphError(new InstagramReadError("slow down", "rate_limit", 429), []).error).toMatch(/rate limiting/);
    expect(explainGraphError(new InstagramReadError("Session has expired", "oauth_exception", 401), [META_COMMENTS_SCOPE]).error).toMatch(/expired/);
    expect(() => explainGraphError(new Error("boom"), [])).toThrow("boom");
  });
});

describe("direct messages", () => {
  it("are refused to anyone below brand admin, before anything is read", async () => {
    const ctx = { role: "editor", brand: { id: "b1", slug: "alpha" } } as never;
    expect(await listDirectMessages.handler({} as never, ctx)).toEqual({ error: "Only a brand admin can read direct messages." });
  });
  it("explain a missing messages permission in their own words", () => {
    const denied = new InstagramReadError("(#200) Requires instagram_manage_messages permission", "oauth_exception", 400);
    expect(explainGraphError(denied, [...META_BASE_SCOPES], { scope: META_MESSAGES_SCOPE, message: NEEDS_MESSAGES_PERMISSION })).toEqual({ error: NEEDS_MESSAGES_PERMISSION });
  });
  it("read conversations through the Page, marking which messages are ours", async () => {
    const fetchImpl = respond({ data: [{ id: "t1", updated_time: "2026-12-23T10:00:00+0000", participants: { data: [{ id: "178", username: "us" }, { id: "9", username: "planner" }] }, messages: { data: [{ id: "m2", created_time: "t2", from: { id: "9", username: "planner" }, message: "what dates?" }, { id: "m1", created_time: "t1", from: { id: "178", username: "us" }, message: "hi" }] } }] });
    vi.stubGlobal("fetch", fetchImpl);
    const out = await listInstagramConversations({ pageId: "555", igAccountId: "178", accessToken: "tok" });
    expect(out[0]!.participants).toEqual([{ id: "9", username: "planner" }]);
    expect(out[0]!.messages.map((m) => [m.fromUs, m.text])).toEqual([[false, "what dates?"], [true, "hi"]]);
    const url = decodeURIComponent(String(fetchImpl.mock.calls[0]![0]));
    expect(url).toContain("/555/conversations?");
    expect(url).toContain("platform=instagram");
  });
});

describe("Meta scopes", () => {
  it("asks for the comments permission only when the switch is on", () => {
    expect(metaScopes(undefined, undefined)).toEqual([...META_BASE_SCOPES]);
    expect(metaScopes("0", undefined)).not.toContain(META_COMMENTS_SCOPE);
    expect(metaScopes("1")).toContain(META_COMMENTS_SCOPE);
    expect(metaScopes("1")).not.toContain(META_MESSAGES_SCOPE);
    expect(metaScopes(undefined, "1")).toEqual([...META_BASE_SCOPES, META_MESSAGES_SCOPE, "pages_manage_metadata"]);
  });
});

describe("Graph helpers for comments and tags", () => {
  it("reads comments with their replies", async () => {
    const fetchImpl = respond({ data: [{ id: "c1", username: "guest", text: "so good", timestamp: "t1", like_count: 3, replies: { data: [{ id: "r1", username: "us", text: "thank you", timestamp: "t2" }] } }, { id: "c2" }] });
    vi.stubGlobal("fetch", fetchImpl);
    const out = await listInstagramComments({ mediaId: "m1", accessToken: "tok" });
    expect(out).toEqual([
      { id: "c1", username: "guest", text: "so good", timestamp: "t1", likeCount: 3, replies: [{ id: "r1", username: "us", text: "thank you", timestamp: "t2" }] },
      { id: "c2", username: "", text: "", timestamp: "", likeCount: 0, replies: [] },
    ]);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain("/m1/comments?");
  });

  it("lists recent posts with comment counts, leaving stories out", async () => {
    vi.stubGlobal("fetch", respond({ data: [{ id: "a", permalink: "https://i/a", timestamp: "t", comments_count: 2, media_product_type: "REELS" }, { id: "s", media_product_type: "STORY" }] }));
    expect(await listInstagramMediaCommentCounts({ accountId: "178", accessToken: "tok" })).toEqual([{ id: "a", caption: "", permalink: "https://i/a", timestamp: "t", commentsCount: 2 }]);
  });

  it("lists posts that tag the account", async () => {
    const fetchImpl = respond({ data: [{ id: "t1", username: "planner", caption: "with @us", permalink: "https://i/t1", timestamp: "t", media_type: "IMAGE", like_count: 9 }] });
    vi.stubGlobal("fetch", fetchImpl);
    expect(await listInstagramTaggedMedia({ accountId: "178", accessToken: "tok" })).toEqual([{ id: "t1", username: "planner", caption: "with @us", permalink: "https://i/t1", timestamp: "t", mediaType: "IMAGE", likeCount: 9, commentsCount: null }]);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain("/178/tags?");
  });

  it("raises Instagram's refusal as an InstagramReadError", async () => {
    vi.stubGlobal("fetch", respond({ error: { type: "OAuthException", code: 10, message: "(#10) no permission" } }, 400));
    await expect(listInstagramComments({ mediaId: "m1", accessToken: "tok" })).rejects.toBeInstanceOf(InstagramReadError);
  });
});
