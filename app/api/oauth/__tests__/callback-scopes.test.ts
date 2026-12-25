import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The scopes the callback records, and whether it lists ad accounts, follow the brand's organization. */
const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { workspaceId: "", saved: [] as Array<{ metaJson?: { scopes?: string[] } }> };
});

vi.mock("@/lib/auth/workspace", () => ({
  guard: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
  requireBrandAdmin: async (brandId: string) => ({ brandId, workspaceId: state.workspaceId, role: "brand_admin" }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => [] }) }),
    insert: () => ({ values: async (row: { metaJson?: { scopes?: string[] } }) => void state.saved.push(row) }),
  },
}));

const { GET } = await import("../meta/callback/route");
const { META_BASE_SCOPES } = await import("@/lib/connections/meta-scopes");

const BRAND = "11111111-1111-4111-8111-111111111111";

async function connect(workspaceId: string) {
  state.workspaceId = workspaceId;
  state.saved = [];
  vi.stubEnv("META_APP_ID", "app");
  vi.stubEnv("META_APP_SECRET", "secret");
  vi.stubEnv("NEXT_PUBLIC_META_COMMENTS_SCOPE", "1");
  vi.stubEnv("NEXT_PUBLIC_META_ADS_SCOPE", "1");
  vi.stubEnv("META_EXTRA_SCOPE_WORKSPACE_IDS", "owner-org");
  const paths: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const { pathname } = new URL(input);
    paths.push(pathname);
    if (pathname.endsWith("/oauth/access_token")) return Response.json({ access_token: "t" });
    if (pathname.endsWith("/me/accounts")) return Response.json({ data: [{ id: "page", name: "P", access_token: "pt", instagram_business_account: { id: "ig" } }] });
    return Response.json({ data: [] });
  }));
  const url = `http://localhost/api/oauth/meta/callback?code=abc&state=${encodeURIComponent(`${BRAND}|n`)}`;
  const res = await GET(new NextRequest(url, { headers: { cookie: "ce_meta_oauth=n" } }));
  return { status: res.status, paths, scopes: state.saved.find((r) => r.metaJson)?.metaJson?.scopes };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Meta sign-in return permissions", () => {
  it("records the optional permissions and lists ad accounts for a listed organization", async () => {
    const out = await connect("owner-org");
    expect(out.status).toBe(307);
    expect(out.scopes).toEqual([...META_BASE_SCOPES, "instagram_manage_comments", "ads_read", "business_management"]);
    expect(out.paths.some((p) => p.endsWith("/me/adaccounts"))).toBe(true);
  });

  it("records the base permissions only and skips ad accounts for any other organization", async () => {
    const out = await connect("other-org");
    expect(out.status).toBe(307);
    expect(out.scopes).toEqual([...META_BASE_SCOPES]);
    expect(out.paths.some((p) => p.endsWith("/me/adaccounts"))).toBe(false);
  });
});
