/**
 * A person whose only organization is disabled (paused by Nekter Support) is told so, instead of falling through as "not a
 * member". Nothing is opened up by it: their data stays unreachable exactly as before.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
const session = vi.hoisted(() => ({ current: null as unknown, view: null as string | null }));
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => session.current }));
vi.mock("@/lib/auth/support-view", () => ({ activeView: async () => session.view }));

import * as schema from "@/lib/db/schema";
import { AccessError, listBrandIds, requireBrand, requireWorkspace, tryWorkspace, visibleBrandIds } from "../workspace";
import { PAUSED_MESSAGE, pausedOrganizations, pausedPageState, pausedRedirect } from "../paused";

let db: TestDb;
let paused: Seeded;
let active: Seeded;
let both: Seeded;

const as = (a: Access | null) => {
  session.current = a;
  session.view = null;
};
const disable = (s: Seeded) => db.update(schema.workspaces).set({ status: "disabled" }).where(eq(schema.workspaces.id, s.workspaceId));

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  paused = await seedWorkspace(db, "Paused", "00000000-0000-4000-8000-0000000000a1");
  active = await seedWorkspace(db, "Active", "00000000-0000-4000-8000-0000000000b1");
  both = await seedWorkspace(db, "Both", "00000000-0000-4000-8000-0000000000c1");
  await disable(paused);
  // `both` belongs to its own active organization and, as a second membership, to the disabled one.
  await db.insert(schema.workspaceMembers).values({ workspaceId: paused.workspaceId, userId: both.user.userId, role: "editor" });
  as(null);
});

describe("pausedOrganizations", () => {
  it("names the disabled organizations a person belongs to, and only theirs", async () => {
    expect(await pausedOrganizations(paused.user.userId)).toEqual(["Paused workspace"]);
    expect(await pausedOrganizations(active.user.userId)).toEqual([]);
    expect(await pausedOrganizations(both.user.userId)).toEqual(["Paused workspace"]);
    expect(await pausedOrganizations("00000000-0000-4000-8000-0000000000ff")).toEqual([]);
  });
});

describe("pausedPageState (what /paused shows)", () => {
  it("is login when signed out, paused for a person whose only organization is paused, and the dashboard for everyone else", async () => {
    expect(await pausedPageState()).toEqual({ kind: "login" });
    as(paused.user);
    expect(await pausedPageState()).toEqual({ kind: "paused", organizations: ["Paused workspace"], email: paused.user.email });
    as(active.user);
    expect(await pausedPageState()).toEqual({ kind: "dashboard" });
    as(both.user);
    expect(await pausedPageState()).toEqual({ kind: "dashboard" });
    // Re-enabled: no longer paused.
    await db.update(schema.workspaces).set({ status: "active" }).where(eq(schema.workspaces.id, paused.workspaceId));
    as(paused.user);
    expect(await pausedPageState()).toEqual({ kind: "dashboard" });
  });

  it("is never shown to someone with no organization at all", async () => {
    as({ userId: "00000000-0000-4000-8000-0000000000ee", email: "new@example.test", role: "user", status: "active", flags: [] });
    expect(await pausedPageState()).toEqual({ kind: "dashboard" });
  });
});

describe("pausedRedirect (the app layout's check)", () => {
  it("sends only a person whose every organization is paused to /paused", async () => {
    expect(await pausedRedirect()).toBeNull();
    as(paused.user);
    expect(await pausedRedirect()).toBe("/paused");
    as(active.user);
    expect(await pausedRedirect()).toBeNull();
    as(both.user);
    expect(await pausedRedirect()).toBeNull();
  });

  it("leaves Nekter Support alone while it is viewing an organization", async () => {
    as({ ...paused.user, role: "support" });
    session.view = paused.workspaceId;
    expect(await pausedRedirect()).toBeNull();
  });
});

describe("a paused organization stays closed", () => {
  it("answers 403 with the paused message where it used to say not a member, and still reaches nothing", async () => {
    as(paused.user);
    await expect(requireWorkspace()).rejects.toMatchObject({ status: 403, message: PAUSED_MESSAGE });
    expect(await tryWorkspace()).toBeNull();
    await expect(requireBrand(paused.brandId)).rejects.toMatchObject({ status: 404 });
    expect(await listBrandIds()).toEqual([]);
    expect(await visibleBrandIds(paused.user.userId)).toEqual([]);
  });

  it("keeps the old answer for a person who belongs to no organization", async () => {
    as({ userId: "00000000-0000-4000-8000-0000000000ee", email: "new@example.test", role: "user", status: "active", flags: [] });
    const err = await requireWorkspace().catch((e) => e as AccessError);
    expect(err).toMatchObject({ status: 403, message: "You are not a member of an organization." });
  });

  it("does not let a member of an active organization reach the paused one", async () => {
    as(both.user);
    await expect(requireBrand(paused.brandId)).rejects.toMatchObject({ status: 404 });
    expect(await listBrandIds()).toEqual([both.brandId]);
    expect((await requireWorkspace()).workspaceId).toBe(both.workspaceId);
  });
});

describe("the paused page", () => {
  const source = readFileSync(path.resolve(__dirname, "../../../app/paused/page.tsx"), "utf8");
  it("says the message and links the support address", () => {
    expect(PAUSED_MESSAGE).toBe("This organization is paused. Contact Nekter Support.");
    expect(source).toContain("PAUSED_MESSAGE");
    expect(source).toMatch(/mailto:\$\{SITE\.supportEmail\}/);
  });
  it("is where the app layout sends a paused person", () => {
    const layout = readFileSync(path.resolve(__dirname, "../../../app/(brand)/layout.tsx"), "utf8");
    expect(layout).toContain("pausedRedirect");
    expect(layout).toMatch(/redirect\(/);
  });
});
