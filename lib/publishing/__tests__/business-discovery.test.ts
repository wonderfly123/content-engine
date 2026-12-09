import { describe, expect, it, vi } from "vitest";
import { lookupBusinessAccount, parseDiscovery, type FetchLike } from "../business-discovery";

const ok = (body: unknown, status = 200): FetchLike => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("parseDiscovery", () => {
  it("reads a business account", () => {
    const body = { business_discovery: { username: "Cocoa.Co", name: "Cocoa Co", profile_picture_url: "https://x/y.jpg", followers_count: 12345, id: "1" }, id: "2" };
    expect(parseDiscovery(body, "cocoa.co")).toEqual({ handle: "cocoa.co", displayName: "Cocoa Co", pictureUrl: "https://x/y.jpg", followers: 12345 });
  });
  it("keeps missing fields as null", () => {
    expect(parseDiscovery({ business_discovery: { username: "a" } }, "a")).toEqual({ handle: "a", displayName: null, pictureUrl: null, followers: null });
  });
  it("is null for an error body, a personal account, an odd shape or a different username", () => {
    expect(parseDiscovery({ error: { message: "Invalid user id", code: 110 } }, "a")).toBeNull();
    expect(parseDiscovery({ id: "2" }, "a")).toBeNull();
    expect(parseDiscovery(null, "a")).toBeNull();
    expect(parseDiscovery("x", "a")).toBeNull();
    expect(parseDiscovery({ business_discovery: { username: "other" } }, "a")).toBeNull();
  });
});

describe("lookupBusinessAccount", () => {
  const input = { igUserId: "178", accessToken: "tok", handle: "@Cocoa.Co" };

  it("asks the Graph API through the brand's account and returns the profile", async () => {
    const fetchImpl = ok({ business_discovery: { username: "cocoa.co", name: "Cocoa Co", followers_count: 10 } });
    const found = await lookupBusinessAccount(input, fetchImpl, "v99.0");
    expect(found).toEqual({ handle: "cocoa.co", displayName: "Cocoa Co", pictureUrl: null, followers: 10 });
    const url = String((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(url).toContain("https://graph.facebook.com/v99.0/178?");
    expect(decodeURIComponent(url)).toContain("business_discovery.username(cocoa.co){username,name,profile_picture_url,followers_count}");
  });

  it("is null when Instagram answers with an error", async () => {
    expect(await lookupBusinessAccount(input, ok({ error: { message: "nope" } }, 400))).toBeNull();
    expect(await lookupBusinessAccount(input, ok({ error: { message: "nope" } }, 200))).toBeNull();
  });
  it("is null when the network fails or the body is not JSON", async () => {
    expect(await lookupBusinessAccount(input, vi.fn(async () => { throw new Error("offline"); }))).toBeNull();
    expect(await lookupBusinessAccount(input, vi.fn(async () => new Response("<html>", { status: 200 })))).toBeNull();
  });
  it("does not call out for a bad username or a missing connection", async () => {
    const fetchImpl = ok({});
    expect(await lookupBusinessAccount({ ...input, handle: "no good" }, fetchImpl)).toBeNull();
    expect(await lookupBusinessAccount({ ...input, accessToken: "" }, fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
