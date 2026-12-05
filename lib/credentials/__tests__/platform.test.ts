import { sql } from "drizzle-orm";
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
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => session.current }));

import * as schema from "@/lib/db/schema";
import {
  anthropicKeyFor,
  COVERED_PURPOSES,
  KEY_PURPOSES,
  monthlyAllowanceUsd,
  monthSpendUsd,
  platformCovers,
  platformWorkspaceId,
  sharedKeyMode,
  recordPlatformUsage,
  RESEARCH_RUN_CAP,
  usageCostUsd,
  type Env,
} from "../platform";
import { recordCredentialCheck, removeCredential } from "../store";
import { connectionsForCaller } from "../view";
import { startResearchMeter } from "@/lib/onboarding/research-meter";

let db: TestDb;
let platform: Seeded;
let keyless: Seeded;
let owned: Seeded;
let env: Env;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  platform = await seedWorkspace(db, "Platform", "00000000-0000-4000-8000-00000000000a");
  keyless = await seedWorkspace(db, "Keyless", "00000000-0000-4000-8000-00000000000b");
  owned = await seedWorkspace(db, "Owned", "00000000-0000-4000-8000-00000000000c");
  await removeCredential(keyless.workspaceId, "anthropic");
  env = { PLATFORM_KEY_WORKSPACE_ID: platform.workspaceId };
});

const spend = (workspaceId: string, usd: number, purpose = "asset_tagging", createdAt?: Date) =>
  db.insert(schema.platformKeyUsage).values({ workspaceId, purpose, model: "claude-haiku-4-5", costUsd: usd.toFixed(6), ...(createdAt ? { createdAt } : {}) });

describe("config", () => {
  it("is off unless PLATFORM_KEY_WORKSPACE_ID is a uuid", () => {
    expect(platformWorkspaceId({})).toBeNull();
    expect(platformWorkspaceId({ PLATFORM_KEY_WORKSPACE_ID: "  " })).toBeNull();
    expect(platformWorkspaceId({ PLATFORM_KEY_WORKSPACE_ID: "not-a-uuid" })).toBeNull();
    expect(platformWorkspaceId(env)).toBe(platform.workspaceId);
  });

  it("reads the monthly allowance, defaulting to 5", () => {
    expect(monthlyAllowanceUsd({})).toBe(5);
    expect(monthlyAllowanceUsd({ PLATFORM_KEY_MONTHLY_USD: "12.5" })).toBe(12.5);
    expect(monthlyAllowanceUsd({ PLATFORM_KEY_MONTHLY_USD: "-1" })).toBe(5);
    expect(monthlyAllowanceUsd({ PLATFORM_KEY_MONTHLY_USD: "lots" })).toBe(5);
  });

  it("covers only the four small jobs", () => {
    expect([...COVERED_PURPOSES].sort()).toEqual(["asset_tagging", "brand_research", "conversation_naming", "event_name"]);
  });

  it("prices Sonnet 5.5 research on the Sonnet 5 row", () => {
    expect(usageCostUsd({ model: "claude-sonnet-5-5", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12);
  });
});

describe("anthropicKeyFor", () => {
  it("uses the workspace's own working key first", async () => {
    expect(await anthropicKeyFor(owned.workspaceId, "asset_tagging", env)).toEqual({ key: "Owned-anthropic-key", paidBy: "workspace" });
    expect(await anthropicKeyFor(owned.workspaceId, "editor", env)).toEqual({ key: "Owned-anthropic-key", paidBy: "workspace" });
  });

  it("falls back to the platform key for covered purposes only", async () => {
    for (const p of COVERED_PURPOSES) expect(await anthropicKeyFor(keyless.workspaceId, p, env)).toEqual({ key: "Platform-anthropic-key", paidBy: "platform" });
    for (const p of KEY_PURPOSES.filter((x) => !COVERED_PURPOSES.includes(x))) expect(await anthropicKeyFor(keyless.workspaceId, p, env)).toBeNull();
  });

  it("is off when the env var is unset", async () => {
    for (const p of KEY_PURPOSES) expect(await anthropicKeyFor(keyless.workspaceId, p, {})).toBeNull();
    expect(await platformCovers(keyless.workspaceId, "brand_research", {})).toBe(false);
  });

  it("keeps a failing own key for uncovered purposes, and covers it for covered ones", async () => {
    await recordCredentialCheck(owned.workspaceId, "anthropic", "rejected");
    expect(await anthropicKeyFor(owned.workspaceId, "editor", env)).toEqual({ key: "Owned-anthropic-key", paidBy: "workspace" });
    expect(await anthropicKeyFor(owned.workspaceId, "asset_tagging", env)).toEqual({ key: "Platform-anthropic-key", paidBy: "platform" });
  });

  it("returns null once the month's allowance is spent, and counts only this month", async () => {
    await spend(keyless.workspaceId, 4.99);
    expect((await anthropicKeyFor(keyless.workspaceId, "asset_tagging", env))?.paidBy).toBe("platform");
    await spend(keyless.workspaceId, 0.02);
    expect(await anthropicKeyFor(keyless.workspaceId, "asset_tagging", env)).toBeNull();
    expect(await anthropicKeyFor(keyless.workspaceId, "brand_research", env)).toBeNull();
    expect(await platformCovers(keyless.workspaceId, "asset_tagging", env)).toBe(false);
    // A raised allowance lets it through again.
    expect((await anthropicKeyFor(keyless.workspaceId, "asset_tagging", { ...env, PLATFORM_KEY_MONTHLY_USD: "10" }))?.paidBy).toBe("platform");
  });

  it("ignores last month's spend", async () => {
    const lastMonth = new Date();
    lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1, 1);
    await spend(keyless.workspaceId, 50, "asset_tagging", lastMonth);
    expect(await monthSpendUsd(keyless.workspaceId)).toBe(0);
    expect((await anthropicKeyFor(keyless.workspaceId, "asset_tagging", env))?.paidBy).toBe("platform");
  });

  it("allows at most three research runs ever, while tagging continues", async () => {
    for (let i = 0; i < RESEARCH_RUN_CAP; i++) {
      expect((await anthropicKeyFor(keyless.workspaceId, "brand_research", env))?.paidBy).toBe("platform");
      await spend(keyless.workspaceId, 0.01, "brand_research");
    }
    expect(await anthropicKeyFor(keyless.workspaceId, "brand_research", env)).toBeNull();
    expect(await platformCovers(keyless.workspaceId, "brand_research", env)).toBe(false);
    expect((await anthropicKeyFor(keyless.workspaceId, "asset_tagging", env))?.paidBy).toBe("platform");
  });

  it("leaves the platform workspace itself unchanged", async () => {
    expect(await anthropicKeyFor(platform.workspaceId, "editor", env)).toEqual({ key: "Platform-anthropic-key", paidBy: "workspace" });
    await removeCredential(platform.workspaceId, "anthropic");
    expect(await anthropicKeyFor(platform.workspaceId, "asset_tagging", env)).toBeNull();
    expect(await platformCovers(platform.workspaceId, "asset_tagging", env)).toBe(false);
  });

  it("returns null when the platform key is missing or failing", async () => {
    await recordCredentialCheck(platform.workspaceId, "anthropic", "rejected");
    expect(await anthropicKeyFor(keyless.workspaceId, "asset_tagging", env)).toBeNull();
    await removeCredential(platform.workspaceId, "anthropic");
    expect(await platformCovers(keyless.workspaceId, "asset_tagging", env)).toBe(false);
  });
});

describe("PLATFORM_ANTHROPIC_KEY (the shared key kept in the environment)", () => {
  const SHARED = "Env-shared-key-value";
  let envMode: Env;
  beforeEach(() => {
    envMode = { PLATFORM_ANTHROPIC_KEY: SHARED };
  });

  it("names the mode without ever returning the key", () => {
    expect(sharedKeyMode({})).toBe("off");
    expect(sharedKeyMode({ PLATFORM_KEY_WORKSPACE_ID: platform.workspaceId })).toBe("workspace");
    expect(sharedKeyMode(envMode)).toBe("env");
    expect(sharedKeyMode({ PLATFORM_ANTHROPIC_KEY: "   " })).toBe("off");
    // The environment key wins when both are set.
    expect(sharedKeyMode({ ...envMode, PLATFORM_KEY_WORKSPACE_ID: platform.workspaceId })).toBe("env");
    expect(JSON.stringify(sharedKeyMode(envMode))).not.toContain(SHARED);
  });

  it("pays for covered purposes of a workspace with no key, and records them as the platform's", async () => {
    for (const p of COVERED_PURPOSES) expect(await anthropicKeyFor(keyless.workspaceId, p, envMode)).toEqual({ key: SHARED, paidBy: "platform" });
    for (const p of KEY_PURPOSES.filter((x) => !COVERED_PURPOSES.includes(x))) expect(await anthropicKeyFor(keyless.workspaceId, p, envMode)).toBeNull();
    expect(await platformCovers(keyless.workspaceId, "asset_tagging", envMode)).toBe(true);
  });

  it("makes no organization special: the one that used to hold the key is capped and recorded like any other", async () => {
    await removeCredential(platform.workspaceId, "anthropic");
    expect(await anthropicKeyFor(platform.workspaceId, "asset_tagging", envMode)).toEqual({ key: SHARED, paidBy: "platform" });
    await spend(platform.workspaceId, 5.01);
    expect(await anthropicKeyFor(platform.workspaceId, "asset_tagging", envMode)).toBeNull();
    expect(await platformCovers(platform.workspaceId, "asset_tagging", envMode)).toBe(false);
  });

  it("still prefers an organization's own working key, and caps the month and research runs", async () => {
    expect(await anthropicKeyFor(owned.workspaceId, "asset_tagging", envMode)).toEqual({ key: "Owned-anthropic-key", paidBy: "workspace" });
    expect(await platformCovers(owned.workspaceId, "asset_tagging", envMode)).toBe(false);
    await spend(keyless.workspaceId, 5);
    expect(await anthropicKeyFor(keyless.workspaceId, "asset_tagging", envMode)).toBeNull();
    for (let i = 0; i < RESEARCH_RUN_CAP; i++) await spend(owned.workspaceId, 0.01, "brand_research");
    await recordCredentialCheck(owned.workspaceId, "anthropic", "rejected");
    expect(await anthropicKeyFor(owned.workspaceId, "brand_research", envMode)).toEqual({ key: "Owned-anthropic-key", paidBy: "workspace" });
  });

  it("does not depend on any stored key: a missing workspace key changes nothing", async () => {
    await removeCredential(platform.workspaceId, "anthropic");
    expect((await anthropicKeyFor(keyless.workspaceId, "event_name", { ...envMode, PLATFORM_KEY_WORKSPACE_ID: platform.workspaceId }))?.paidBy).toBe("platform");
  });

  it("is never written to the database or put in a log", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await anthropicKeyFor(keyless.workspaceId, "asset_tagging", envMode);
    await recordPlatformUsage({ workspaceId: keyless.workspaceId, purpose: "asset_tagging", model: "claude-haiku-4-5", inputTokens: 10, outputTokens: 1 });
    const rows = JSON.stringify(await db.select().from(schema.platformKeyUsage));
    expect(rows).not.toContain(SHARED);
    expect(JSON.stringify([...log.mock.calls, ...info.mock.calls])).not.toContain(SHARED);
    log.mockRestore();
    info.mockRestore();
  });
});

describe("recording", () => {
  it("prices a call with the tagging price table", async () => {
    await recordPlatformUsage({ workspaceId: keyless.workspaceId, purpose: "asset_tagging", model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0 });
    expect(await monthSpendUsd(keyless.workspaceId)).toBe(1);
  });

  it("reserves a research run up front and settles it with real usage", async () => {
    const meter = await startResearchMeter(keyless.workspaceId);
    expect(meter).not.toBeNull();
    expect(await monthSpendUsd(keyless.workspaceId)).toBeGreaterThan(0.5);
    const call = meter!.wrap(async () => ({ content: [], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 2 } } }));
    await call({}, { timeoutMs: 1000 });
    await meter!.settle();
    // Sonnet: 1000 * 2 + 100 * 10 per million, plus two searches at a cent each.
    expect(await monthSpendUsd(keyless.workspaceId)).toBeCloseTo(0.003 + 0.02, 6);
  });

  it("keeps the estimate when a call reported no usage", async () => {
    const meter = await startResearchMeter(keyless.workspaceId);
    const call = meter!.wrap(async () => {
      throw new Error("timeout");
    });
    await expect(call({}, { timeoutMs: 1000 })).rejects.toThrow();
    await meter!.settle();
    expect(await monthSpendUsd(keyless.workspaceId)).toBeGreaterThan(0.5);
  });
});

describe("what a workspace can see", () => {
  const as = (s: Seeded) => {
    session.current = s.user;
  };

  it("never shows the platform key, its last characters or its status", async () => {
    process.env.PLATFORM_KEY_WORKSPACE_ID = platform.workspaceId;
    try {
      await recordCredentialCheck(platform.workspaceId, "anthropic", "Platform key rejected");
      as(keyless);
      const view = await connectionsForCaller();
      const text = JSON.stringify(view);
      expect(text).not.toContain("Platform-anthropic-key");
      expect(text).not.toContain("ic-key");
      expect(text).not.toContain("Platform key rejected");
      expect(text).not.toContain(platform.workspaceId);
      const anthropic = view?.items.find((i) => i.provider === "anthropic");
      expect(anthropic).toMatchObject({ connected: false, status: null, lastCheckError: null });
    } finally {
      delete process.env.PLATFORM_KEY_WORKSPACE_ID;
    }
  });
});
