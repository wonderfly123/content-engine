/**
 * "View as an organization" (lib/auth/support-view.ts), on real routes against an in-memory database.
 *
 * A Nekter Support person with an open view acts as a Viewer of the viewed organization with every brand, and of nothing
 * else. Nobody else gets anything from a support_views row: not an ordinary user, not a connector token, not a view that
 * ended or is older than an hour.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";
import { VIEWER_READ_ONLY } from "@/lib/auth/roles";
import { callRoute } from "./separation/call";
import { ACTION_ATTACKS } from "./separation/index";
import { routes as brandAttacks } from "./separation/attacks-brands";
import { routes as conversationAttacks } from "./separation/attacks-conversations";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "./separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.R2_ACCOUNT_ID = "testaccount";
  process.env.R2_ACCESS_KEY_ID = "testkey";
  process.env.R2_SECRET_ACCESS_KEY = "testsecret";
  process.env.R2_BUCKET = "test-bucket";
  return { current: null as unknown };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("./separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({
  getAccess: async () => state.current,
  requireSupport: async () => {
    const access = state.current as Access | null;
    if (!access || access.status !== "active" || access.role !== "support") throw new Error("Nekter Support only.");
    return access;
  },
}));
vi.mock("@/lib/auth/user-lookup", () => ({ findUserIdByEmail: async () => null, emailsFor: async (ids: string[]) => new Map(ids.map((id) => [id, `${id.slice(0, 4)}@support.test`])) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

const SUPPORT = "00000000-0000-4000-8000-0000000000a1";
const ORDINARY = "00000000-0000-4000-8000-0000000000a2";
const VIEWED_OWNER = "00000000-0000-4000-8000-0000000000b1";
const REFUSED = [401, 403, 404];

let db: TestDb;
let home: Seeded;
let viewed: Seeded;
let other: Seeded;

const support = (extra: Partial<Access> = {}): Access => ({ userId: SUPPORT, email: "support@example.test", role: "support", status: "active", flags: [], ...extra });
const actAs = (access: Access | null) => {
  state.current = access;
};
const call = (route: string, method: string, request: Parameters<typeof callRoute>[2] = {}) => callRoute(route, method, request);
const status = async (route: string, method: string, request: Parameters<typeof callRoute>[2] = {}) => (await call(route, method, request)).status;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const openView = (userId: string, workspaceId: string, startedAt = new Date(), endedAt: Date | null = null) => db.insert(schema.supportViews).values({ supportUserId: userId, workspaceId, startedAt, endedAt });
const brandOf = (s: Seeded) => ({ params: { id: s.brandId } });
const viewRows = () => db.select().from(schema.supportViews);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  vi.stubGlobal("fetch", async () => {
    throw new Error("the network is off in tests");
  });
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  home = await seedWorkspace(db, "Home", SUPPORT);
  viewed = await seedWorkspace(db, "Viewed", VIEWED_OWNER);
  other = await seedWorkspace(db, "Other", ORDINARY);
  actAs(null);
});

describe("Support with an open view", () => {
  beforeEach(async () => {
    await openView(SUPPORT, viewed.workspaceId);
    actAs(support());
  });

  it("reads a brand of the viewed organization", async () => {
    const res = await call("app/api/brands/[id]/route.ts", "GET", brandOf(viewed));
    expect(res.status).toBe(200);
  });

  it("lists only the viewed organization's brands, not their own", async () => {
    const res = await call("app/api/brands/route.ts", "GET");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { brands: { id: string; role: string }[]; role: string };
    expect(json.brands.map((b) => b.id)).toEqual([viewed.brandId]);
    expect(json.brands[0].role).toBe("viewer");
    expect(json.role).toBe("viewer");
  });

  it("cannot reach their own organization's brand, nor a third organization's, while viewing", async () => {
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(home))).toBe(404);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(other))).toBe(404);
  });

  it("reads a thread of the viewed organization", async () => {
    expect(await status("app/api/conversations/[id]/route.ts", "GET", { params: { id: viewed.conversationId } })).toBe(200);
    expect(await status("app/api/conversations/[id]/route.ts", "GET", { params: { id: home.conversationId } })).toBe(404);
  });

  it("is refused every write in the viewed organization with the Viewer message", async () => {
    const writes: [string, string, Parameters<typeof callRoute>[2]][] = [
      ["app/api/brands/[id]/route.ts", "PATCH", { params: { id: viewed.brandId }, body: { description: "Changed" } }],
      ["app/api/drafts/[id]/approve/route.ts", "POST", { params: { id: viewed.draftId } }],
      ["app/api/posts/[id]/route.ts", "DELETE", { params: { id: viewed.postId } }],
      ["app/api/assets/[id]/route.ts", "DELETE", { params: { id: viewed.assetId } }],
    ];
    for (const [route, method, request] of writes) {
      const res = await call(route, method, request);
      expect(res.status, `${method} ${route}`).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe(VIEWER_READ_ONLY);
    }
    const [brand] = await db.select().from(schema.brands).where(eq(schema.brands.id, viewed.brandId));
    expect(brand.description).toBe("Viewed description");
  });

  it("is refused organization-admin routes", async () => {
    expect(await status("app/api/brands/route.ts", "POST", { body: { description: "A new brand for tests" } })).toBe(403);
    expect(await status("app/api/workspace/mcp-access/route.ts", "PUT", { body: {} })).toBe(403);
    expect(await status("app/api/workspace/members/route.ts", "GET")).toBe(403);
  });

  it("cannot write through a server action", async () => {
    const attack = ACTION_ATTACKS.find((a) => a.action === "saveProfile")!;
    const mod = (await import(/* @vite-ignore */ `${process.cwd()}/${attack.file}`)) as Record<string, (...args: unknown[]) => Promise<{ ok: boolean }>>;
    const result = await mod.saveProfile(...attack.args(viewed, home)).catch((err: Error) => ({ ok: false, error: err.message }));
    expect(result.ok).toBe(false);
    const [brand] = await db.select().from(schema.brands).where(eq(schema.brands.id, viewed.brandId));
    expect(brand.name).toBe("Viewed brand");
  });

  it("still works when the viewed organization is disabled", async () => {
    await db.update(schema.workspaces).set({ status: "disabled" }).where(eq(schema.workspaces.id, viewed.workspaceId));
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(200);
  });

  it("DELETE /api/support/view works while viewing, and the view is over after it", async () => {
    expect(await status("app/api/support/view/route.ts", "DELETE")).toBe(200);
    const [row] = await viewRows();
    expect(row.endedAt).not.toBeNull();
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(home))).toBe(200);
  });

  it("GET /api/support/view names the organization and the minutes left", async () => {
    const res = await call("app/api/support/view/route.ts", "GET");
    const json = (await res.json()) as { view: { organization: string; minutesLeft: number; startedAt: string } };
    expect(json.view.organization).toBe("Viewed workspace");
    expect(json.view.minutesLeft).toBeGreaterThan(55);
    expect(json.view.minutesLeft).toBeLessThanOrEqual(60);
  });
});

describe("Support with no view", () => {
  beforeEach(() => actAs(support()));

  it("sees another organization's brand as not found, exactly as today, and their own as theirs", async () => {
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(home))).toBe(200);
    expect(await status("app/api/conversations/[id]/route.ts", "GET", { params: { id: viewed.conversationId } })).toBe(404);
  });

  it("GET /api/support/view answers { view: null }", async () => {
    const json = (await (await call("app/api/support/view/route.ts", "GET")).json()) as { view: unknown };
    expect(json.view).toBeNull();
  });

  // The separation suite's attacks, with Nekter Support (no view) as the attacker: Support grants nothing on organizations.
  // The one exception is the Chats switch, which is Nekter Support's on every brand (lib/auth/__tests__/chats.test.ts).
  const supportSwitch = (a: { route: string; method: string }) => a.route === "app/api/brands/[id]/chats/route.ts" && a.method === "PATCH";
  const attacks = [...brandAttacks, ...conversationAttacks].filter((a) => !a.attackerMayPass && !a.route.startsWith("app/api/support/") && !supportSwitch(a));
  it.each(attacks.map((a) => [`${a.method} ${a.route}${a.name ? ` (${a.name})` : ""}`, a] as const))("is refused: %s", async (_label, attack) => {
    const res = await call(attack.route, attack.method, attack.build(viewed, home));
    expect(REFUSED, `got ${res.status}: ${(await res.text()).slice(0, 200)}`).toContain(res.status);
    expect(await viewRows()).toEqual([]);
  });
});

describe("a support_views row gives nothing unless every condition holds", () => {
  it("an ordinary user with a row for their id gets nothing (404), and the database is not asked", async () => {
    await openView(ORDINARY, viewed.workspaceId);
    actAs({ userId: ORDINARY, email: "o@example.test", role: "user", status: "active", flags: [] });
    const select = vi.spyOn(db, "select");
    const { activeView } = await import("@/lib/auth/support-view");
    expect(await activeView({ userId: ORDINARY, role: "user", status: "active" })).toBeNull();
    expect(select).not.toHaveBeenCalled();
    select.mockRestore();
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(other))).toBe(200);
  });

  it("a demoted Support person (now a user) with a row gets nothing", async () => {
    await openView(SUPPORT, viewed.workspaceId);
    actAs(support({ role: "user" }));
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
  });

  it("a disabled Support person gets nothing", async () => {
    await openView(SUPPORT, viewed.workspaceId);
    actAs(support({ status: "disabled" }));
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(403);
  });

  it("a view older than 60 minutes gives nothing; one inside the hour works", async () => {
    actAs(support());
    await openView(SUPPORT, viewed.workspaceId, minutesAgo(61));
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(home))).toBe(200);
    await db.delete(schema.supportViews);
    await openView(SUPPORT, viewed.workspaceId, minutesAgo(59));
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(200);
  });

  it("an ended view gives nothing", async () => {
    await openView(SUPPORT, viewed.workspaceId, minutesAgo(5), minutesAgo(1));
    actAs(support());
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
  });

  it("a connector token (client id set) for Support with an open view gets nothing", async () => {
    await openView(SUPPORT, viewed.workspaceId);
    actAs(support({ clientId: "claude-connector" }));
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(home))).toBe(200);
  });

  it("another Support person's view does not apply to me", async () => {
    await openView("00000000-0000-4000-8000-0000000000a9", viewed.workspaceId);
    actAs(support());
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
  });
});

describe("the view routes", () => {
  it("each start writes one row, and a second start ends the first", async () => {
    actAs(support());
    const first = await call("app/api/support/view/route.ts", "POST", { body: { workspaceId: viewed.workspaceId } });
    expect(first.status).toBe(201);
    expect(await viewRows()).toHaveLength(1);
    const second = await call("app/api/support/view/route.ts", "POST", { body: { workspaceId: other.workspaceId } });
    expect(second.status).toBe(201);
    const rows = await viewRows();
    expect(rows).toHaveLength(2);
    const open = rows.filter((r) => r.endedAt === null);
    expect(open).toHaveLength(1);
    expect(open[0].workspaceId).toBe(other.workspaceId);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(other))).toBe(200);
    expect(await status("app/api/brands/[id]/route.ts", "GET", brandOf(viewed))).toBe(404);
  });

  it("starts a view of a disabled organization, and refuses one that does not exist or a bad body", async () => {
    actAs(support());
    await db.update(schema.workspaces).set({ status: "disabled" }).where(eq(schema.workspaces.id, viewed.workspaceId));
    expect(await status("app/api/support/view/route.ts", "POST", { body: { workspaceId: viewed.workspaceId } })).toBe(201);
    expect(await status("app/api/support/view/route.ts", "POST", { body: { workspaceId: "11111111-1111-4111-8111-111111111111" } })).toBe(404);
    expect(await status("app/api/support/view/route.ts", "POST", { body: { workspaceId: "nope" } })).toBe(400);
    expect(await viewRows()).toHaveLength(1);
  });

  it("only Support can call them", async () => {
    for (const who of [null, { userId: ORDINARY, email: "o@example.test", role: "user", status: "active", flags: [] } satisfies Access]) {
      actAs(who);
      const calls: [string, string, Parameters<typeof callRoute>[2]][] = [
        ["app/api/support/view/route.ts", "POST", { body: { workspaceId: viewed.workspaceId } }],
        ["app/api/support/view/route.ts", "GET", {}],
        ["app/api/support/view/route.ts", "DELETE", {}],
        ["app/api/support/views/route.ts", "GET", {}],
      ];
      for (const [route, method, request] of calls) expect(REFUSED, `${method} ${route} as ${who ? "user" : "nobody"}`).toContain(await status(route, method, request));
    }
    expect(await viewRows()).toEqual([]);
  });

  it("a user cannot end Support's view", async () => {
    await openView(SUPPORT, viewed.workspaceId);
    actAs({ userId: ORDINARY, email: "o@example.test", role: "user", status: "active", flags: [] });
    await call("app/api/support/view/route.ts", "DELETE");
    expect((await viewRows())[0].endedAt).toBeNull();
  });

  it("GET /api/support/views lists the log, newest first, with who and which organization", async () => {
    await openView(SUPPORT, viewed.workspaceId, minutesAgo(30), minutesAgo(20));
    await openView(SUPPORT, other.workspaceId, minutesAgo(5));
    actAs(support());
    const res = await call("app/api/support/views/route.ts", "GET");
    expect(res.status).toBe(200);
    const { views } = (await res.json()) as { views: { who: string; organization: string; endedAt: string | null }[] };
    expect(views.map((v) => v.organization)).toEqual(["Other workspace", "Viewed workspace"]);
    expect(views[0].endedAt).toBeNull();
    expect(views[1].endedAt).not.toBeNull();
    expect(views[0].who).toContain("@support.test");
  });
});
