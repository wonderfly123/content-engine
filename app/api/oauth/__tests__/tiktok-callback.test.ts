import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { save: vi.fn(), moves: vi.fn(async () => false), notes: [] as string[] };
});
vi.mock("@/lib/auth/workspace", () => ({
  guard: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
  requireBrandAdmin: async (brandId: string) => ({ brandId, role: "brand_admin" }),
}));
vi.mock("@/lib/connections/tiktok-account", () => ({ saveTikTokConnection: h.save, movesWaitingPosts: h.moves }));
vi.mock("@/lib/db", () => ({ db: { insert: () => ({ values: async (v: { note: string }) => { h.notes.push(v.note); } }) }, schema: { channelConnections: {} } }));

const { GET: start } = await import("../tiktok/start/route");
const { GET: callback } = await import("../tiktok/callback/route");
const { parseTikTokState } = await import("@/lib/connections/tiktok-connect");

const BRAND = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "https://app.example.com";
const tokens = { access_token: "secret-access", refresh_token: "secret-refresh", open_id: "o1", expires_in: 86400, refresh_expires_in: 31536000, scope: "user.info.basic,video.publish" };
const http = vi.fn<typeof fetch>();
const comeBack = (query: Record<string, string>, cookie?: string) =>
  callback(new NextRequest(`${ORIGIN}/api/oauth/tiktok/callback?${new URLSearchParams(query)}`, { headers: cookie ? { cookie: `ce_tiktok_oauth=${cookie}` } : undefined }));
const errorOf = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("tiktokError");

beforeEach(() => {
  vi.stubEnv("TIKTOK_CLIENT_KEY", "key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "secret");
  vi.stubEnv("TIKTOK_REDIRECT_URI", "");
  h.save.mockReset();
  h.notes.length = 0;
  http.mockReset().mockImplementation(async (url) =>
    String(url).endsWith("/oauth/token/") ? Response.json(tokens)
      : String(url).includes("creator_info") ? Response.json({ data: { creator_username: "coco", creator_nickname: "Coco" }, error: { code: "ok" } })
      : Response.json({ data: {}, error: { code: "scope_not_authorized" } }, { status: 401 }));
  vi.stubGlobal("fetch", http);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("TikTok sign-in start", () => {
  it("goes to TikTok with the scopes, the callback and the value it put in the cookie", async () => {
    const res = await start(new NextRequest(`${ORIGIN}/api/oauth/tiktok/start?brandId=${BRAND}`));
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://www.tiktok.com/v2/auth/authorize/");
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_key: "key", response_type: "code", scope: "user.info.basic,video.publish", redirect_uri: `${ORIGIN}/api/oauth/tiktok/callback` });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    const state = parseTikTokState(to.searchParams.get("state"));
    expect(state?.brandId).toBe(BRAND);
    expect(cookie).toContain(`ce_tiktok_oauth=${state?.nonce}`);
    expect(to.href).not.toContain("secret");
  });
  it("goes back to Settings while the credentials are not set", async () => {
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "");
    expect(errorOf(await start(new NextRequest(`${ORIGIN}/api/oauth/tiktok/start?brandId=${BRAND}`)))).toBe("not_configured");
  });
});

describe("TikTok sign-in return", () => {
  it.each([
    ["this browser never started a sign-in", `${BRAND}|abc`, undefined, "expired"],
    ["the value is not the one this browser set", `${BRAND}|attacker`, "mine", "expired"],
    ["the link carries no value", BRAND, "mine", "expired"],
    ["the state is not ours", "nonsense", "mine", "invalid"],
  ])("is refused when %s, before anything is exchanged", async (_name, state, cookie, error) => {
    expect(errorOf(await comeBack({ code: "c", state }, cookie))).toBe(error);
    expect(http).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });
  it("says so when the person said no", async () => {
    expect(errorOf(await comeBack({ error: "access_denied", state: `${BRAND}|mine` }, "mine"))).toBe("denied");
  });
  it("saves the connection and uses up the cookie", async () => {
    const res = await comeBack({ code: "c", state: `${BRAND}|mine` }, "mine");
    expect(errorOf(res)).toBeNull();
    expect(res.headers.get("location")).toContain("tab=social-accounts");
    expect(res.headers.get("set-cookie")).toMatch(/ce_tiktok_oauth=;/);
    expect(h.save).toHaveBeenCalledWith(BRAND, expect.objectContaining({ openId: "o1", refreshToken: "secret-refresh" }), { username: "coco", displayName: null });
  });
  it("does not connect an account that did not allow posting", async () => {
    http.mockImplementation(async () => Response.json({ ...tokens, scope: "user.info.basic" }));
    expect(errorOf(await comeBack({ code: "c", state: `${BRAND}|mine` }, "mine"))).toBe("no_posting");
    expect(h.save).not.toHaveBeenCalled();
  });
  it("does not swap the account while posts are scheduled for the connected one", async () => {
    h.moves.mockResolvedValueOnce(true);
    expect(errorOf(await comeBack({ code: "c", state: `${BRAND}|mine` }, "mine"))).toBe("other_account");
    expect(h.save).not.toHaveBeenCalled();
  });
  it("reports a failed exchange without writing a token anywhere", async () => {
    http.mockImplementation(async () => Response.json({ error: "invalid_grant", error_description: "used" }, { status: 400 }));
    expect(errorOf(await comeBack({ code: "c", state: `${BRAND}|mine` }, "mine"))).toBe("failed");
    expect(h.notes.join()).toMatch(/invalid_grant/);
    expect(h.notes.join()).not.toMatch(/secret/);
  });
});
