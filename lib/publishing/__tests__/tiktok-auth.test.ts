/** TikTok tokens: exchange, refresh with rotation, and what is kept when a refresh fails. In-memory database, fake TikTok. */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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

import { checkTikTokConnections, disconnectTikTok, saveTikTokConnection, tiktokAccountStatus } from "@/lib/connections/tiktok-account";
import { exchangeTikTokCode, freshTikTokConnection } from "../tiktok-auth";

let db: TestDb;
let a: Seeded;
const MIN = 60_000;
const answer = (body: Record<string, unknown>, status = 200) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
const renewed = { access_token: "new-access", refresh_token: "new-refresh", open_id: "open-1", expires_in: 7200, refresh_expires_in: 1000, scope: "user.info.basic,video.publish" };
const sent = (http: ReturnType<typeof answer>, i = 0) => Object.fromEntries(http.mock.calls[i][1]!.body as URLSearchParams);
const row = async () => (await db.select().from(schema.channelConnections).where(and(eq(schema.channelConnections.brandId, a.brandId), eq(schema.channelConnections.channel, "tiktok"))))[0];
const connect = (endsIn: number) =>
  saveTikTokConnection(a.brandId, { openId: "open-1", accessToken: "old-access", refreshToken: "old-refresh", expiresAt: new Date(Date.now() + endsIn), refreshExpiresAt: null, scopes: ["video.publish"] }, { username: "coco", displayName: "Coco" });

beforeEach(async () => {
  vi.stubEnv("TIKTOK_CLIENT_KEY", "key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "secret");
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
});
afterEach(() => vi.unstubAllEnvs());

describe("exchangeTikTokCode", () => {
  it("sends the code with the redirect address and reads the lifetimes TikTok returns", async () => {
    const http = answer(renewed);
    const t = await exchangeTikTokCode({ clientKey: "key", clientSecret: "secret" }, "code*1", "https://app.test/cb", http);
    expect(sent(http)).toEqual({ client_key: "key", client_secret: "secret", code: "code*1", grant_type: "authorization_code", redirect_uri: "https://app.test/cb" });
    expect(t.scopes).toEqual(["user.info.basic", "video.publish"]);
    expect(Math.abs(t.expiresAt.getTime() - Date.now() - 7_200_000)).toBeLessThan(5000);
  });
  it("throws TikTok's error, also when it comes with HTTP 200", async () => {
    await expect(exchangeTikTokCode({ clientKey: "k", clientSecret: "s" }, "c", "https://a.test", answer({ error: "invalid_grant", error_description: "bad code" }))).rejects.toThrow(/invalid_grant/);
  });
});

describe("freshTikTokConnection", () => {
  it("leaves a good token alone", async () => {
    await connect(60 * MIN);
    const http = answer(renewed);
    expect((await freshTikTokConnection(a.brandId, { http }))?.access_token).toBe("old-access");
    expect(http).not.toHaveBeenCalled();
  });
  it("renews a token about to end and keeps the new refresh token", async () => {
    await connect(MIN);
    const http = answer(renewed);
    expect((await freshTikTokConnection(a.brandId, { http }))?.access_token).toBe("new-access");
    expect(sent(http)).toMatchObject({ grant_type: "refresh_token", refresh_token: "old-refresh" });
    expect(await row()).toMatchObject({ accessToken: "new-access", refreshToken: "new-refresh", status: "connected", metaJson: { username: "coco" } });
  });
  it("renews a good token when told to", async () => {
    await connect(60 * MIN);
    expect((await freshTikTokConnection(a.brandId, { force: true, http: answer(renewed) }))?.access_token).toBe("new-access");
  });
  it("marks the connection expired when TikTok refuses the refresh token", async () => {
    await connect(-MIN);
    expect((await freshTikTokConnection(a.brandId, { http: answer({ error: "invalid_grant" }, 400) }))?.status).toBe("expired");
    expect((await row()).status).toBe("expired");
  });
  it("keeps the connection when TikTok is down: the token is used while it lasts", async () => {
    await connect(MIN);
    expect((await freshTikTokConnection(a.brandId, { http: answer({}, 503) }))?.access_token).toBe("old-access");
    await connect(-MIN);
    await expect(freshTikTokConnection(a.brandId, { http: answer({}, 503) })).rejects.toThrow(/could not be renewed/);
    expect(await row()).toMatchObject({ status: "connected", refreshToken: "old-refresh" });
  });
  it("is null with no connection", async () => {
    expect(await freshTikTokConnection(a.brandId)).toBeNull();
  });
});

describe("the brand's TikTok account", () => {
  it("reads as off without the app's credentials", async () => {
    await connect(60 * MIN);
    vi.stubEnv("TIKTOK_CLIENT_KEY", "");
    expect(await tiktokAccountStatus(a.brandId)).toEqual({ enabled: false, status: null, accountName: null });
  });
  it("is stored encrypted, and named", async () => {
    await connect(60 * MIN);
    const raw = JSON.stringify(await db.execute(sql`select access_token, refresh_token from channel_connections where channel = 'tiktok'`));
    expect(raw).not.toMatch(/old-access|old-refresh/);
    expect(await tiktokAccountStatus(a.brandId)).toEqual({ enabled: true, status: "connected", accountName: "@coco" });
  });
  it("is renewed by the hourly check when it would end before the next one", async () => {
    await connect(70 * MIN);
    expect(await checkTikTokConnections(answer(renewed))).toEqual({ checked: 1, expired: 0 });
    expect((await row()).accessToken).toBe("new-access");
  });
  it("disconnects although TikTok would not revoke the token", async () => {
    await connect(60 * MIN);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const http = answer({ error: "invalid_request" }, 400);
    expect(await disconnectTikTok(a.brandId, http)).toEqual({ ok: true, removed: true });
    expect(String(http.mock.calls[0][0])).toMatch(/oauth\/revoke\/$/);
    expect(await row()).toBeUndefined();
    quiet.mockRestore();
    expect(await disconnectTikTok(a.brandId, http)).toEqual({ ok: true, removed: false });
    expect(http).toHaveBeenCalledTimes(1);
  });
});
