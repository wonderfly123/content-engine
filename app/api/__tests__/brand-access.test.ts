/**
 * Per-person brand access: a staff member limited to some brands of a workspace must never see or
 * reach the workspace's other brands, by any route or server action.
 *
 * The sweep reuses every attempt of the separation test (separation/attacks-*.ts), aimed at the
 * victim's brand by a content partner who belongs to the victim's OWN workspace but is limited to
 * another brand there. Each attempt must be refused (unless it names no brand), leak nothing of the
 * victim brand's and change nothing of it. Two partners: one with a workspace of their own (their
 * home, as for someone who signed in before being added) and one who is staff only.
 * Then the partner's own brand still works, and owner-only actions answer 403.
 */
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";
import { callRoute, ROOT } from "./separation/call";
import { ACTION_ATTACKS, ROUTE_ATTACKS } from "./separation/index";
import { seedCloudReelCut, seedEditorJob, seedReelCut, seedRestrictedStaff, seedStyleVersion, seedWorkspace, snapshot, tableNames, victimStrings, type Seeded, type TestDb } from "./separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.CRON_SECRET = "test-cron-secret";
  for (const key of ["ANTHROPIC_API_KEY", "BLOB_READ_WRITE_TOKEN", "SALESMSG_API_TOKEN", "SALESMSG_TEAM_ID", "SALESMSG_PHONE_NUMBER", "SALESMSG_WEBHOOK_SECRET", "APP_URL", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]) delete process.env[key];
  process.env.VIDEO_JOBS_DIR = "/nonexistent/separation-test-jobs";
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
    throw new Error("Nekter Support only.");
  },
}));
vi.mock("@/lib/auth/user-lookup", () => ({ findUserIdByEmail: async () => null, emailsFor: async () => new Map() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

const REFUSED = [401, 403, 404];
const VICTIM = "00000000-0000-4000-8000-00000000000b";
const PARTNER = "00000000-0000-4000-8000-00000000000c";

let db: TestDb;
let victim: Seeded;
/** The partner's own records (their own workspace's), for the attempts that mix in "own" ids. */
let partnerOwn: Seeded;
let partner: Access;
let allowedBrandId: string;

const as = (who: Access | null) => {
  state.current = who;
};

/** The victim brand's strings. The workspace id is shared with the partner's allowed brand, so it is not one. */
const needles = () => victimStrings(victim).filter((n) => n !== victim.workspaceId);
const leaks = (text: string, sent = "") => needles().filter((n) => text.includes(n) && !sent.includes(n));

async function victimRows(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [table, json] of Object.entries(await snapshot(db))) {
    out[table] = (JSON.parse(json) as unknown[]).map((row) => JSON.stringify(row)).filter((row) => needles().some((n) => row.includes(n)));
  }
  return out;
}

async function setUp(home: "own workspace" | "staff only"): Promise<void> {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  vi.stubGlobal("fetch", async () => {
    throw new Error("the network is off in tests");
  });
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  // The partner's own workspace is made first, so it is their home (oldest membership).
  partnerOwn = await seedWorkspace(db, "Partner", PARTNER);
  victim = await seedWorkspace(db, "VICTIMDATA", VICTIM);
  await seedEditorJob(db, partnerOwn, "Partner");
  await seedEditorJob(db, victim, "VICTIMDATA");
  await seedReelCut(db, partnerOwn, "Partner");
  await seedReelCut(db, victim, "VICTIMDATA");
  await seedCloudReelCut(db, partnerOwn, "Partner");
  await seedCloudReelCut(db, victim, "VICTIMDATA");
  await seedStyleVersion(db, partnerOwn, "Partner");
  await seedStyleVersion(db, victim, "VICTIMDATA");
  if (home === "staff only") {
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.workspaceId, partnerOwn.workspaceId));
  }
  const staff = await seedRestrictedStaff(db, victim, PARTNER);
  partner = staff.user;
  allowedBrandId = staff.allowedBrandId;
}

describe.each(["own workspace", "staff only"] as const)("a partner limited to one brand of the victim's workspace (%s)", (home) => {
  beforeEach(() => setUp(home));

  it.each(ROUTE_ATTACKS.map((a) => [`${a.method} ${a.route}${a.name ? ` (${a.name})` : ""}`, a] as const))("route %s", async (_label, attack) => {
    const request = attack.build(victim, partnerOwn);
    const before = await victimRows();
    as(partner);
    const res = await callRoute(attack.route, attack.method, request);
    const text = await res.text();
    if (!attack.attackerMayPass) expect(REFUSED, `partner got ${res.status}: ${text.slice(0, 300)}`).toContain(res.status);
    expect(leaks(text, attack.echoesRequestIds ? JSON.stringify(request) : "")).toEqual([]);
    expect(await victimRows()).toEqual(before);
  });

  it.each(ACTION_ATTACKS.map((a) => [`${a.file}#${a.action}${a.name ? ` (${a.name})` : ""}`, a] as const))("action %s", async (_label, attack) => {
    const mod = (await import(/* @vite-ignore */ path.join(ROOT, attack.file))) as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const before = await victimRows();
    as(partner);
    let result: unknown;
    try {
      result = await mod[attack.action](...attack.args(victim, partnerOwn));
    } catch (err) {
      result = { ok: false, error: (err as Error).message };
    }
    if (!attack.attackerMayPass) expect(result, "partner's call must fail").toMatchObject({ ok: false });
    expect(leaks(JSON.stringify(result))).toEqual([]);
    expect(await victimRows()).toEqual(before);
  });
});

describe("what the partner can and cannot do (staff only)", () => {
  beforeEach(() => setUp("staff only"));

  const get = async (route: string, query: Record<string, string> = {}, params: Record<string, string> = {}) => {
    as(partner);
    const res = await callRoute(route, "GET", { query, params });
    return { status: res.status, text: await res.text() };
  };

  it("requireBrand: their brand yes, the workspace's other brand 404", async () => {
    as(partner);
    const { requireBrand } = await import("@/lib/auth/workspace");
    await expect(requireBrand(victim.brandId)).rejects.toMatchObject({ status: 404 });
    await expect(requireBrand(allowedBrandId)).resolves.toMatchObject({ brandId: allowedBrandId, role: "editor", brandIds: [allowedBrandId] });
  });

  it("the brand list is only their brand, with their role", async () => {
    const { status, text } = await get("app/api/brands/route.ts");
    expect(status).toBe(200);
    const body = JSON.parse(text) as { brands: Array<{ id: string; role: string }>; role: string };
    expect(body.brands.map((b) => b.id)).toEqual([allowedBrandId]);
    expect(body.brands[0].role).toBe("editor");
    expect(body.role).toBe("editor");
    expect(leaks(text)).toEqual([]);
  });

  it.each([
    ["app/api/assets/route.ts"],
    ["app/api/assets/events/route.ts"],
    ["app/api/posts/route.ts"],
    ["app/api/analytics/topline/route.ts"],
    ["app/api/analytics/posts/route.ts"],
    ["app/api/briefs/route.ts"],
    ["app/api/conversations/route.ts"],
  ])("%s works for their brand and not for the other one", async (route) => {
    expect((await get(route, { brandId: allowedBrandId })).status).toBe(200);
    expect((await get(route, { brandId: victim.brandId })).status).toBe(404);
  });

  it("asset detail: the other brand's asset is 404", async () => {
    expect((await get("app/api/assets/[id]/route.ts", {}, { id: victim.assetId })).status).toBe(404);
  });

  it("starting an upload: past the checks for their brand (storage is off in tests), 404 for the other", async () => {
    as(partner);
    const body = (brandId: string) => ({ body: { brandId, filename: "a.jpg", size: 1000, eventName: "Shoot" } });
    expect(REFUSED).not.toContain((await callRoute("app/api/assets/uploads/route.ts", "POST", body(allowedBrandId))).status);
    expect((await callRoute("app/api/assets/uploads/route.ts", "POST", body(victim.brandId))).status).toBe(404);
  });

  it("lists across brands leave the other brand out", async () => {
    for (const route of ["app/api/alerts/route.ts", "app/api/briefs/route.ts", "app/api/drafts/route.ts"]) {
      const { status, text } = await get(route, route.includes("alerts") ? { scope: "all" } : {});
      expect(status, route).toBe(200);
      expect(leaks(text), route).toEqual([]);
    }
  });

  it("a thread with no brand yet: only their own", async () => {
    await db.update(schema.conversations).set({ brandId: null }).where(eq(schema.conversations.id, victim.conversationId));
    expect((await get("app/api/conversations/[id]/route.ts", {}, { id: victim.conversationId })).status).toBe(404);
    const { text } = await get("app/api/conversations/route.ts", { brandId: allowedBrandId });
    expect(text).not.toContain(victim.conversationId);
  });

  it("owner-only actions answer 403 on their own brand", async () => {
    as(partner);
    const id = { params: { id: allowedBrandId } };
    const attempts: Array<[string, string, Parameters<typeof callRoute>[2]]> = [
      ["app/api/brands/[id]/storage/route.ts", "PUT", { ...id, body: { retention: "after_post" } }],
      ["app/api/brands/[id]/music/route.ts", "POST", { ...id, body: { action: "start", filename: "song.mp3", size: 1000 } }],
      ["app/api/brands/[id]/chats/route.ts", "PATCH", { ...id, body: { enabled: false } }],
      ["app/api/brands/[id]/route.ts", "PATCH", { ...id, body: { name: "Renamed" } }],
      ["app/api/assets/purge/route.ts", "POST", { body: { brandId: allowedBrandId, assetIds: ["11111111-1111-4111-8111-111111111111"], confirm: true } }],
      ["app/api/brands/route.ts", "POST", { body: { description: "A new brand" } }],
      ["app/api/workspace/members/route.ts", "GET", {}],
      ["app/api/workspace/members/[userId]/route.ts", "DELETE", { params: { userId: victim.user.userId } }],
      ["app/api/workspace/members/invites/[id]/route.ts", "DELETE", { params: { id: "11111111-1111-4111-8111-111111111111" } }],
      ["app/api/workspace/members/invites/[id]/resend/route.ts", "POST", { params: { id: "11111111-1111-4111-8111-111111111111" } }],
    ];
    for (const [route, method, request] of attempts) {
      const res = await callRoute(route, method, request);
      expect(res.status, `${method} ${route}`).toBe(403);
    }
    // Day-to-day changes to their own brand still go through.
    expect((await callRoute("app/api/brands/[id]/route.ts", "PATCH", { ...id, body: { description: "New words" } })).status).toBe(200);
  });

  it("owner-only server actions refuse them", async () => {
    as(partner);
    const flow = await import("@/app/onboarding/flow-actions");
    await expect(flow.startOnboarding({ brandName: "Sneaky" } as never)).resolves.toMatchObject({ ok: false });
    await expect(flow.finishSetup(allowedBrandId)).resolves.toMatchObject({ ok: false });
    const conn = await import("@/app/settings/connection-actions");
    await expect(conn.removeConnection({ provider: "anthropic" })).resolves.toMatchObject({ ok: false });
  });
});

describe("brand-list helpers", () => {
  it("membershipReaches and membershipReachesRecord", async () => {
    const { membershipReaches, membershipReachesRecord } = await import("@/lib/auth/workspace");
    expect(membershipReaches({ brandIds: null }, "b1")).toBe(true);
    expect(membershipReaches({ brandIds: ["b1"] }, "b1")).toBe(true);
    expect(membershipReaches({ brandIds: ["b1"] }, "b2")).toBe(false);
    expect(membershipReaches({ brandIds: [] }, "b1")).toBe(false);
    expect(membershipReaches({ brandIds: null }, null)).toBe(false);
    expect(membershipReachesRecord({ brandIds: null }, { brandId: null, madeBy: "x" }, "me")).toBe(true);
    expect(membershipReachesRecord({ brandIds: ["b1"] }, { brandId: "b1", madeBy: "x" }, "me")).toBe(true);
    expect(membershipReachesRecord({ brandIds: ["b1"] }, { brandId: "b2", madeBy: "me" }, "me")).toBe(false);
    expect(membershipReachesRecord({ brandIds: ["b1"] }, { brandId: null, madeBy: "me" }, "me")).toBe(true);
    expect(membershipReachesRecord({ brandIds: ["b1"] }, { brandId: null, madeBy: "x" }, "me")).toBe(false);
  });
});
