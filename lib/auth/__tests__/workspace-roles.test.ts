import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

const session = vi.hoisted(() => ({ access: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => session.access }));

import * as schema from "@/lib/db/schema";
import {
  guard,
  requireBrand,
  requireBrandAdmin,
  requireBrandBySlug,
  requireOrganizationAdmin,
  requireOwned,
  requireWorkspace,
  tryBrandWrite,
  tryOrganizationAdmin,
  tryOwnedWrite,
  tryWorkspaceWrite,
  listMemberships,
  OWNER_ONLY,
  tryOwner,
  requireOwner,
  requireBrandOwner,
} from "../workspace";

let db: TestDb;
let org: Seeded;
let secondBrandId: string;
const OWNER = "00000000-0000-4000-8000-00000000000a";
const MEMBER = "00000000-0000-4000-8000-0000000000bb";

type Stored = "organization_admin" | "brand_admin" | "editor" | "viewer" | "owner" | "staff";
const ALL: Stored[] = ["organization_admin", "brand_admin", "editor", "viewer", "owner", "staff"];

async function actAs(role: Stored, brandIds: string[] | null = null) {
  await db.delete(schema.workspaceMembers).where(and(eq(schema.workspaceMembers.workspaceId, org.workspaceId), eq(schema.workspaceMembers.userId, MEMBER)));
  await db.insert(schema.workspaceMembers).values({ workspaceId: org.workspaceId, userId: MEMBER, role: role, brandIds });
  session.access = { userId: MEMBER, email: "member@example.test", role: "user", status: "active" };
}
const outcome = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return 200;
  } catch (e) {
    return (e as { status?: number }).status ?? 500;
  }
};
const req = (method: string) => new Request("http://localhost/api/x", { method });
const viaGuard = (method: string, fn: () => Promise<unknown>, opts?: { viewerMayPost?: boolean }) =>
  guard(async (_r: Request) => {
    await fn();
    return Response.json({ ok: true });
  }, opts)(req(method)).then((r) => r.status);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  org = await seedWorkspace(db, "Org", OWNER);
  const [second] = await db.insert(schema.brands).values({ workspaceId: org.workspaceId, name: "Second", slug: "second", status: "active" }).returning();
  secondBrandId = second.id;
  session.access = null;
});

describe("membership roles are normalised", () => {
  it("reports old owner / staff rows as organization_admin / editor", async () => {
    const seen: Record<string, string> = {};
    for (const stored of ALL) {
      await actAs(stored);
      seen[stored] = (await listMemberships(MEMBER))[0].role;
    }
    expect(seen).toEqual({ organization_admin: "organization_admin", brand_admin: "brand_admin", editor: "editor", viewer: "viewer", owner: "organization_admin", staff: "editor" });
  });
});

describe("requireOrganizationAdmin / tryOrganizationAdmin", () => {
  const allowed: Record<Stored, boolean> = { organization_admin: true, owner: true, brand_admin: false, editor: false, staff: false, viewer: false };
  for (const role of ALL) {
    it(`${role}: ${allowed[role] ? "allowed" : "403"}`, async () => {
      await actAs(role);
      expect(await outcome(() => requireOrganizationAdmin())).toBe(allowed[role] ? 200 : 403);
      expect(Boolean(await tryOrganizationAdmin())).toBe(allowed[role]);
    });
  }
  it("says who may change it", async () => {
    await actAs("editor");
    await expect(requireOrganizationAdmin()).rejects.toThrow("Only an organization admin can change this.");
  });
});

describe("requireBrandAdmin", () => {
  const allowed: Record<Stored, boolean> = { organization_admin: true, owner: true, brand_admin: true, editor: false, staff: false, viewer: false };
  for (const role of ALL) {
    it(`${role}: ${allowed[role] ? "allowed" : "403"}`, async () => {
      await actAs(role);
      expect(await outcome(() => requireBrandAdmin(org.brandId))).toBe(allowed[role] ? 200 : 403);
    });
  }
  it("says who may change it", async () => {
    await actAs("editor");
    await expect(requireBrandAdmin(org.brandId)).rejects.toThrow("Only a brand admin can change this.");
  });
  it("a brand admin with a brand list is a 404 outside it", async () => {
    await actAs("brand_admin", [org.brandId]);
    expect(await outcome(() => requireBrandAdmin(org.brandId))).toBe(200);
    expect(await outcome(() => requireBrandAdmin(secondBrandId))).toBe(404);
  });
});

describe("reads work for every role", () => {
  for (const role of ALL) {
    it(`${role} reaches a brand, by id, slug and record`, async () => {
      await actAs(role);
      expect((await requireBrand(org.brandId)).brandId).toBe(org.brandId);
      expect((await requireBrandBySlug(org.slug)).brandId).toBe(org.brandId);
      expect((await requireOwned(schema.briefs, org.briefId)).brandId).toBe(org.brandId);
      expect((await requireWorkspace()).workspaceId).toBe(org.workspaceId);
    });
  }
});

describe("the Viewer write rule", () => {
  const readers = [
    ["requireWorkspace", () => requireWorkspace()],
    ["requireBrand", () => requireBrand(org.brandId)],
    ["requireBrandBySlug", () => requireBrandBySlug(org.slug)],
    ["requireOwned", () => requireOwned(schema.briefs, org.briefId)],
  ] as const;

  for (const [name, call] of readers) {
    it(`${name}: Viewer GET and HEAD allowed, POST/PUT/PATCH/DELETE refused with 403`, async () => {
      await actAs("viewer");
      expect(await viaGuard("GET", call)).toBe(200);
      expect(await viaGuard("HEAD", call)).toBe(200);
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(await viaGuard(m, call)).toBe(403);
    });
    it(`${name}: Viewer POST allowed with viewerMayPost`, async () => {
      await actAs("viewer");
      expect(await viaGuard("POST", call, { viewerMayPost: true })).toBe(200);
    });
    it(`${name}: Editor and above may POST`, async () => {
      for (const role of ["editor", "staff", "brand_admin", "organization_admin", "owner"] as Stored[]) {
        await actAs(role);
        expect(await viaGuard("POST", call)).toBe(200);
      }
    });
  }

  it("refuses with the Viewer message", async () => {
    await actAs("viewer");
    const res = await guard(async (_r: Request) => {
      await requireBrand(org.brandId);
      return Response.json({});
    })(req("POST"));
    expect(await res.json()).toEqual({ error: "Viewers can look and download, not change things." });
  });

  it("does not leak between concurrent requests", async () => {
    await actAs("viewer");
    const [post, get] = await Promise.all([viaGuard("POST", () => requireBrand(org.brandId)), viaGuard("GET", () => requireBrand(org.brandId))]);
    expect([post, get]).toEqual([403, 200]);
  });

  it("outside guard() there is no method, so reads are allowed (server components)", async () => {
    await actAs("viewer");
    expect(await outcome(() => requireBrand(org.brandId))).toBe(200);
  });
});

describe("server action helpers", () => {
  for (const role of ALL) {
    const viewer = role === "viewer";
    it(`${role}: tryBrandWrite / tryOwnedWrite / tryWorkspaceWrite ${viewer ? "return null" : "return access"}`, async () => {
      await actAs(role);
      expect(Boolean(await tryBrandWrite(org.brandId))).toBe(!viewer);
      expect(Boolean(await tryOwnedWrite(schema.briefs, org.briefId))).toBe(!viewer);
      expect(Boolean(await tryWorkspaceWrite())).toBe(!viewer);
    });
  }
  it("return null when signed out or for a brand that is not theirs", async () => {
    session.access = null;
    expect(await tryBrandWrite(org.brandId)).toBeNull();
    await actAs("editor", [org.brandId]);
    expect(await tryBrandWrite(secondBrandId)).toBeNull();
  });
});

describe("an organization admin with no brand list reaches every brand", () => {
  for (const role of ["organization_admin", "owner"] as Stored[]) {
    it(role, async () => {
      await actAs(role, null);
      expect((await requireBrand(org.brandId)).brandId).toBe(org.brandId);
      expect((await requireBrand(secondBrandId)).brandId).toBe(secondBrandId);
    });
  }
});

describe("deprecated aliases keep working until Task 2", () => {
  it("requireOwner / tryOwner / requireBrandOwner behave as the organization admin guards", async () => {
    await actAs("owner");
    expect(await outcome(() => requireOwner())).toBe(200);
    expect(await tryOwner()).not.toBeNull();
    expect(await outcome(() => requireBrandOwner(org.brandId))).toBe(200);
    await actAs("staff");
    expect(await outcome(() => requireOwner())).toBe(403);
    expect(await tryOwner()).toBeNull();
    expect(await outcome(() => requireBrandOwner(org.brandId))).toBe(403);
    expect(typeof OWNER_ONLY).toBe("string");
  });
});
