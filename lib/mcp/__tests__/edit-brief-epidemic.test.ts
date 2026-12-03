/** get_edit_brief says whether Epidemic Sound is usable for the brand, and never carries the key. */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/editor/submit", () => ({ musicForJob: async () => [] }));
vi.mock("@/lib/editor/style-store", () => ({ brandStyleFile: async () => null }));

import { buildEditBrief } from "../edit-brief";

const KEY = "es-key-SECRET-789";
let db: TestDb;
let a: Seeded;
let b: Seeded;
const brief = (s: Seeded) => buildEditBrief({ id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId });

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
});

describe("epidemicSound in the edit brief", () => {
  it("is false with no key, true with a working one, false once the key is marked bad", async () => {
    expect((await brief(a)).epidemicSound).toBe(false);
    await db.insert(schema.workspaceCredentials).values({ workspaceId: a.workspaceId, provider: "epidemic_sound", secret: KEY });
    const ok = await brief(a);
    expect(ok.epidemicSound).toBe(true);
    expect(JSON.stringify(ok)).not.toContain(KEY);
    await db.update(schema.workspaceCredentials).set({ status: "failing" }).where(eq(schema.workspaceCredentials.workspaceId, a.workspaceId));
    expect((await brief(a)).epidemicSound).toBe(false);
  });

  it("follows the brand's own workspace, not another's", async () => {
    await db.insert(schema.workspaceCredentials).values({ workspaceId: b.workspaceId, provider: "epidemic_sound", secret: KEY });
    expect((await brief(a)).epidemicSound).toBe(false);
    expect((await brief(b)).epidemicSound).toBe(true);
  });
});
