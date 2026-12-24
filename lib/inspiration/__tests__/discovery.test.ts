import { describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@/lib/publishing/business-discovery";
import { fetchCreatorMedia, parseCreatorMedia } from "../discovery";
import { parseHandleInput } from "../handle";
import { sortReels } from "../rank";

const account = (media: unknown[]) => ({ business_discovery: { username: "maker", followers_count: 1000, media: { data: media } } });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("parseCreatorMedia", () => {
  it("keeps reels and videos, and tolerates every other field being absent", () => {
    const parsed = parseCreatorMedia(
      account([
        { id: "1", media_product_type: "REELS" },
        { id: "2", media_type: "VIDEO", like_count: 4, view_count: 900, timestamp: "2026-12-01T10:00:00+0000" },
        { id: "3", media_type: "IMAGE", media_product_type: "FEED" },
        { media_type: "VIDEO" },
        null,
      ]),
      "maker",
    );
    expect(parsed?.reels.map((r) => r.igMediaId)).toEqual(["1", "2"]);
    expect(parsed?.reels[0]).toMatchObject({ viewCount: null, likeCount: null, commentsCount: null, postedAt: null, thumbnailUrl: null, permalink: null });
    expect(parsed?.reels[1]).toMatchObject({ viewCount: 900, likeCount: 4, postedAt: new Date("2026-12-01T10:00:00Z") });
  });
  it("drops links that are not https", () => {
    const parsed = parseCreatorMedia(account([{ id: "1", media_type: "VIDEO", permalink: "javascript:alert(1)", thumbnail_url: "http://x/y.jpg" }]), "maker");
    expect(parsed?.reels[0]).toMatchObject({ permalink: null, thumbnailUrl: null });
  });
  it("has no reels without a media list, and is null without an account", () => {
    expect(parseCreatorMedia({ business_discovery: { username: "maker" } }, "maker")?.reels).toEqual([]);
    expect(parseCreatorMedia({ error: { code: 110 } }, "maker")).toBeNull();
    expect(parseCreatorMedia(null, "maker")).toBeNull();
  });
});

describe("fetchCreatorMedia", () => {
  const input = { igUserId: "178", accessToken: "secret-token", handle: "@Maker" };
  const asked = (fn: ReturnType<typeof vi.fn>, i: number) => decodeURIComponent(String(fn.mock.calls[i][0]));

  it("retries once without the file links when Instagram rejects the field list", async () => {
    const fn = vi.fn().mockResolvedValueOnce(reply({ error: { code: 100 } }, 400)).mockResolvedValueOnce(reply(account([{ id: "1", media_type: "VIDEO" }])));
    const result = await fetchCreatorMedia(input, fn as FetchLike);
    expect(result).toMatchObject({ ok: true, reels: [{ igMediaId: "1" }] });
    expect(asked(fn, 0)).toContain("thumbnail_url,media_url");
    expect(asked(fn, 1)).not.toContain("thumbnail_url");
    expect(asked(fn, 1)).toContain("media.limit(50){");
  });
  const good = () => reply(account([{ id: "1", media_type: "VIDEO" }]));
  it("asks the same full field list again after a passing error", async () => {
    for (const first of [() => reply({ error: { code: 1 } }, 500), () => reply({ error: { code: 2 } }, 500), () => reply("oops", 502)]) {
      const fn = vi.fn().mockResolvedValueOnce(first()).mockResolvedValueOnce(good());
      expect(await fetchCreatorMedia(input, fn as FetchLike)).toMatchObject({ ok: true });
      expect(fn).toHaveBeenCalledTimes(2);
      expect(asked(fn, 1)).toContain("thumbnail_url,media_url");
    }
    const dropped = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(good());
    expect(await fetchCreatorMedia(input, dropped as FetchLike)).toMatchObject({ ok: true });
  });
  it("gives up after the second passing error, without dropping the file links", async () => {
    const fn = vi.fn(async () => reply({ error: { code: 2 } }, 500));
    expect(await fetchCreatorMedia(input, fn as FetchLike)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(asked(fn, 1)).toContain("thumbnail_url,media_url");
  });
  it("never makes more than three requests", async () => {
    const fn = vi.fn()
      .mockResolvedValueOnce(reply({ error: { code: 1 } }, 500))
      .mockResolvedValueOnce(reply({ error: { code: 100 } }, 400))
      .mockImplementation(async () => reply({ error: { code: 1 } }, 500));
    expect(await fetchCreatorMedia(input, fn as FetchLike)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(fn).toHaveBeenCalledTimes(3);
    expect(asked(fn, 2)).not.toContain("thumbnail_url");
  });
  it("stops when the short field list is rejected too", async () => {
    const fn = vi.fn(async () => reply({ error: { code: 100 } }, 400));
    expect(await fetchCreatorMedia(input, fn as FetchLike)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(fn).toHaveBeenCalledTimes(2);
  });
  it("names the failure without retrying a bad token, and never returns the token", async () => {
    const fn = vi.fn(async () => reply({ error: { code: 190, message: "bad secret-token" } }, 400));
    const result = await fetchCreatorMedia(input, fn as FetchLike);
    expect(result).toMatchObject({ ok: false, reason: "auth" });
    expect(JSON.stringify(result)).not.toContain("secret-token");
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("reads an unknown or personal account as not found", async () => {
    const fn = vi.fn(async () => reply({ error: { code: 110 } }, 400));
    expect(await fetchCreatorMedia(input, fn as FetchLike)).toMatchObject({ ok: false, reason: "not_found" });
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("is unavailable when the network fails", async () => {
    const fn = vi.fn(async () => { throw new Error("offline"); });
    expect(await fetchCreatorMedia(input, fn as FetchLike)).toMatchObject({ ok: false, reason: "unavailable" });
  });
});

describe("parseHandleInput", () => {
  it("takes a username or a profile link", () => {
    for (const raw of ["Maker", "@maker", "https://www.instagram.com/maker/?hl=en", "instagram.com/maker/reels/"]) expect(parseHandleInput(raw)).toBe("maker");
  });
  it("refuses post links, other sites and odd text", () => {
    for (const raw of ["https://www.instagram.com/reel/abc123/", "https://instagram.com/p/abc", "https://tiktok.com/@maker", "two words", ""]) expect(parseHandleInput(raw)).toBeNull();
  });
});

describe("sortReels", () => {
  const reels = [
    { id: "hidden-followers", viewCount: 5_000_000, followers: null, postedAt: "2026-12-03" },
    { id: "small-hit", viewCount: 2400, followers: 1000, postedAt: "2026-12-01" },
    { id: "big-flat", viewCount: 90_000, followers: 100_000, postedAt: "2026-12-02" },
  ];
  it("ranks by views per follower, then by views for those without one", () => {
    expect(sortReels(reels, "top").map((r) => r.id)).toEqual(["small-hit", "big-flat", "hidden-followers"]);
  });
  it("ranks newest by date", () => {
    expect(sortReels(reels, "newest").map((r) => r.id)).toEqual(["hidden-followers", "big-flat", "small-hit"]);
  });
});
