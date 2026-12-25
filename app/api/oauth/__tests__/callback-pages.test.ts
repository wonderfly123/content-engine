import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Which Page gets connected, and where the person lands, for one and several Pages. */
const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  type Row = { channel?: string; externalAccountId?: string; metaJson?: Record<string, unknown> };
  return { saved: [] as Row[], existing: [] as Array<Record<string, unknown>>, brandStatus: "draft" };
});

vi.mock("@/lib/auth/workspace", () => ({
  guard: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
  requireBrandAdmin: async (brandId: string) => ({ brandId, workspaceId: "owner-org", role: "brand_admin" }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: (columns: object) => ({ from: () => ({ where: async () => ("status" in columns ? [{ status: state.brandStatus }] : state.existing) }) }),
    insert: () => ({ values: async (row: object) => void state.saved.push(row) }),
    update: () => ({ set: (row: object) => ({ where: async () => void state.saved.push(row) }) }),
  },
}));

const { GET } = await import("../meta/callback/route");
const { metaAuthUrl, parseMetaState } = await import("@/lib/connections/meta-connect");
const { decodePageChoices, encodePageChoices, META_CHOICES_COOKIE } = await import("@/lib/connections/meta-page-choices");
const { metaConnectMessage } = await import("@/lib/connections/meta-messages");

const BRAND = "11111111-1111-4111-8111-111111111111";
const page = (id: string, ig: string | null = `ig${id}`) => ({
  id,
  name: `Page ${id}`,
  access_token: `secret-token-${id}`,
  ...(ig ? { instagram_business_account: { id: ig } } : {}),
});

async function connect(pages: object[], opts: { pageId?: string; adAccounts?: object[]; fail?: boolean } = {}) {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const { pathname } = new URL(input);
    if (opts.fail) return new Response("nope", { status: 400 });
    if (pathname.endsWith("/oauth/access_token")) return Response.json({ access_token: "secret-user-token" });
    if (pathname.endsWith("/me/accounts")) return Response.json({ data: pages });
    if (pathname.endsWith("/me/adaccounts")) return Response.json({ data: opts.adAccounts ?? [] });
    return Response.json({});
  }));
  const raw = [BRAND, "n", ...(opts.pageId === undefined ? [] : [opts.pageId])].join("|");
  const url = `http://localhost/api/oauth/meta/callback?code=abc&state=${encodeURIComponent(raw)}`;
  const res = await GET(new NextRequest(url, { headers: { cookie: "ce_meta_oauth=n" } }));
  const location = new URL(res.headers.get("location")!);
  const connections = state.saved.filter((r) => r.externalAccountId);
  return { res, location, connections, error: location.searchParams.get("metaError") };
}

beforeEach(() => {
  state.saved = [];
  state.existing = [];
  state.brandStatus = "draft";
  vi.stubEnv("META_APP_ID", "app");
  vi.stubEnv("META_APP_SECRET", "secret");
  vi.stubEnv("NEXT_PUBLIC_META_ADS_SCOPE", "1");
  vi.stubEnv("META_EXTRA_SCOPE_WORKSPACE_IDS", "owner-org");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Meta state", () => {
  it("reads two and three parts", () => {
    expect(parseMetaState(`${BRAND}|n`)).toEqual({ brandId: BRAND, nonce: "n" });
    expect(parseMetaState(`${BRAND}|n|123`)).toEqual({ brandId: BRAND, nonce: "n", pageId: "123" });
  });
  it.each([`${BRAND}|n|abc`, `${BRAND}|n|`, `${BRAND}|n|1 2`, `${BRAND}|n|1|2`, "nope|n", ""])("refuses %j", (raw) => {
    expect(parseMetaState(raw)).toBeNull();
  });
  it("puts the chosen Page in the sign-in link", () => {
    const url = new URL(metaAuthUrl({ brandId: BRAND, appId: "a", redirectUri: "https://x/cb", scopes: ["s1", "s2"], pageId: "55" }, "n"));
    expect(url.searchParams.get("state")).toBe(`${BRAND}|n|55`);
    expect(url.searchParams.get("scope")).toBe("s1,s2");
  });
});

describe("Meta page choices cookie", () => {
  it("fits a long list and refuses another brand's", () => {
    const pages = Array.from({ length: 25 }, (_, i) => ({ id: `1000000000000${i}`, name: "界".repeat(120) }));
    const value = encodePageChoices({ brandId: BRAND, pages });
    expect(value.length).toBeLessThanOrEqual(3800);
    expect(decodePageChoices(value, BRAND)?.pages).toHaveLength(25);
    expect(decodePageChoices(value, "22222222-2222-4222-8222-222222222222")).toBeNull();
    expect(decodePageChoices("not-json", BRAND)).toBeNull();
  });
});

describe("Meta sign-in return Pages", () => {
  it("connects the only Page", async () => {
    const out = await connect([page("1")]);
    expect(out.location.pathname).toBe(`/onboarding/${BRAND}`);
    expect(out.connections.map((c) => c.externalAccountId)).toEqual(["1", "ig1"]);
  });

  it("returns a brand still in onboarding to step 6", async () => {
    const { location } = await connect([page("1")]);
    expect(location.pathname + location.search).toBe(`/onboarding/${BRAND}?step=6&connected=1`);
  });

  it("returns an active brand to Settings > Social accounts", async () => {
    state.brandStatus = "active";
    const { location } = await connect([page("1")]);
    expect(location.pathname + location.search).toBe(`/settings?brandId=${BRAND}&tab=social-accounts&connected=1`);
  });

  it("sends several Pages to the chooser, with no token in the address or the cookie", async () => {
    const out = await connect([page("1"), page("2")]);
    expect(out.res.status).toBe(303);
    expect(out.location.pathname).toBe("/connect/meta/choose");
    expect(out.location.search).toBe(`?brandId=${BRAND}`);
    const cookie = out.res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/i);
    const value = new RegExp(`${META_CHOICES_COOKIE}=([^;]+)`).exec(cookie)![1];
    expect(Buffer.from(value, "base64url").toString()).not.toContain("secret");
    expect(decodePageChoices(value, BRAND)?.pages).toEqual([{ id: "1", name: "Page 1" }, { id: "2", name: "Page 2" }]);
    expect(out.connections).toEqual([]);
  });

  it("connects the Page named in state", async () => {
    const out = await connect([page("1"), page("2")], { pageId: "2" });
    expect(out.connections.map((c) => c.externalAccountId)).toEqual(["2", "ig2"]);
  });

  it.each([[[page("1"), page("2")]], [[page("1")]]])("refuses a Page that is not in the person's list", async (pages) => {
    const out = await connect(pages, { pageId: "9" });
    expect(out.error).toBe("page_missing");
    expect(out.location.pathname).toBe("/settings");
    expect(out.location.searchParams.get("brandId")).toBe(BRAND);
    expect(out.connections).toEqual([]);
  });

  it("says when there are no Pages", async () => {
    expect((await connect([])).error).toBe("no_pages");
  });

  it("connects Facebook and says when the Page has no Instagram account", async () => {
    const out = await connect([page("1", null)]);
    expect(out.error).toBe("no_instagram");
    expect(out.connections.map((c) => c.externalAccountId)).toEqual(["1"]);
  });

  it("says when Meta fails, without the detail in the address", async () => {
    const out = await connect([], { fail: true });
    expect(out.error).toBe("failed");
    expect(out.location.href).not.toContain("nope");
  });

  const ads = [{ id: "act_1", name: "One" }, { id: "act_2", name: "Two" }];
  it("leaves ads unconnected when several ad accounts exist", async () => {
    const out = await connect([page("1")], { adAccounts: ads });
    expect(out.location.pathname).toBe(`/onboarding/${BRAND}`);
    expect(out.connections[0].metaJson?.adAccountId).toBeUndefined();
  });

  it("keeps the ad account already chosen when reconnecting", async () => {
    state.existing = [{ id: "row", metaJson: { adAccountId: "act_2" } }];
    const out = await connect([page("1")], { adAccounts: ads });
    expect(out.connections[0].metaJson?.adAccountId).toBe("act_2");
  });

  it("shows only its own messages", () => {
    expect(metaConnectMessage("no_pages")).toMatch(/No Facebook Pages/);
    expect(metaConnectMessage("toString")).toBeNull();
    expect(metaConnectMessage("<b>hi</b>")).toBeNull();
  });
});
