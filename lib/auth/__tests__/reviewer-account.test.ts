import { eq, sql } from "drizzle-orm";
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
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));

import * as schema from "@/lib/db/schema";
import { grantReviewer, parseReviewerArgs } from "../reviewer-account";

let db: TestDb;
let owner: Seeded;
const OWNER = "00000000-0000-4000-8000-00000000000a";
const REVIEWER = "00000000-0000-4000-8000-0000000000aa";

const rows = () => db.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, REVIEWER));
const organizations = async () => (await db.select().from(schema.workspaces)).length;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  owner = await seedWorkspace(db, "Owner", OWNER);
});

describe("parseReviewerArgs", () => {
  it("reads the email (lowercased) and the organization name", () => {
    expect(parseReviewerArgs(["--org", " Meta review ", "--email", "Rev@Example.test"])).toEqual({ email: "rev@example.test", organizationName: "Meta review" });
  });
  it("refuses anything else", () => {
    for (const argv of [[], ["--email", "a@example.test"], ["--email", "nope", "--org", "x"], ["--email", "--org", "x"], ["--email", "a@example.test", "--org", "x", "--password", "y"]]) {
      expect(() => parseReviewerArgs(argv)).toThrow("Usage:");
    }
  });
});

describe("grantReviewer", () => {
  it("creates the organization and adds a brand admin, once however often it runs", async () => {
    const before = await organizations();
    expect(await grantReviewer(REVIEWER, "Meta review")).toMatchObject({ createdOrganization: true, membership: "added", role: "brand_admin", brandNames: [], otherMembers: 0 });
    expect(await grantReviewer(REVIEWER, "meta REVIEW")).toMatchObject({ createdOrganization: false, membership: "unchanged", role: "brand_admin" });
    expect(await organizations()).toBe(before + 1);
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ role: "brand_admin", brandIds: null });
  });

  it("joins an existing organization, raising a lower role and keeping a higher one", async () => {
    const [{ name }] = await db.select({ name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.id, owner.workspaceId));
    await db.insert(schema.workspaceMembers).values({ workspaceId: owner.workspaceId, userId: REVIEWER, role: "viewer" });
    expect(await grantReviewer(REVIEWER, name)).toMatchObject({ createdOrganization: false, membership: "raised", role: "brand_admin", otherMembers: 1 });
    await db.update(schema.workspaceMembers).set({ role: "organization_admin" }).where(eq(schema.workspaceMembers.userId, REVIEWER));
    expect(await grantReviewer(REVIEWER, name)).toMatchObject({ membership: "unchanged", role: "organization_admin" });
  });

  it("refuses a disabled organization and changes nothing", async () => {
    await db.insert(schema.workspaces).values({ name: "Closed", status: "disabled" });
    await expect(grantReviewer(REVIEWER, "Closed")).rejects.toThrow("disabled");
    expect(await rows()).toHaveLength(0);
  });
});
