import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ToolDefinition } from "../registry";
import { allTools } from "../tools";
import { adsTools } from "../tools/ads";
import { analyticsTools, filtersFrom } from "../tools/analytics";
import { assetTools } from "../tools/assets";
import { brandTools, DESCRIPTION_MAX, VOICE_MAX } from "../tools/brand";
import { briefTools } from "../tools/briefs";
import { organicTools } from "../tools/organic";
import { profileSchema } from "@/lib/onboarding/types";

const policy = (tools: ToolDefinition[]) => Object.fromEntries(tools.map((t) => [t.name, `${t.feature}/${t.mode}/${t.brandScoped ? "brand" : "home"}`]));

describe("feature tool policies", () => {
  it("assets: four tools, only update_asset writes (people are read, never tagged, through the connector)", () => {
    expect(policy(assetTools)).toEqual({ search_assets: "assets/read/brand", get_asset: "assets/read/brand", update_asset: "assets/write/brand", list_people: "assets/read/brand" });
  });
  it("organic: reads and one text edit, nothing else", () => {
    expect(policy(organicTools)).toEqual({ list_drafts: "organic/read/brand", get_draft: "organic/read/brand", list_posts: "organic/read/brand", update_draft: "organic/write/brand" });
  });
  it("briefs: read, approve and reject", () => {
    expect(policy(briefTools)).toEqual({ list_briefs: "briefs/read/brand", get_brief: "briefs/read/brand", approve_brief: "briefs/write/brand", reject_brief: "briefs/write/brand" });
  });
  it("analytics: read only", () => {
    expect(policy(analyticsTools)).toEqual({ get_analytics_summary: "analytics/read/brand", list_post_performance: "analytics/read/brand", get_post_analytics: "analytics/read/brand" });
  });
  it("ads: read only", () => {
    expect(policy(adsTools)).toEqual({ get_ads_summary: "ads/read/brand", list_ad_campaigns: "ads/read/brand" });
  });
  it("ads tools cap their arguments", () => {
    const summary = z.object(adsTools[0]!.input);
    expect(summary.safeParse({ brand: "x", days: 91 }).success).toBe(false);
    expect(summary.safeParse({ brand: "x", days: 90 }).success).toBe(true);
    const list = z.object(adsTools[1]!.input);
    expect(list.safeParse({ brand: "x", limit: 51 }).success).toBe(false);
    expect(list.safeParse({ brand: "x", limit: 50 }).success).toBe(true);
  });
  it("brand: one read, one write", () => {
    expect(policy(brandTools)).toEqual({ get_brand_profile: "brand/read/brand", update_brand_voice: "brand/write/brand" });
  });
  it("every tool has a distinct name, a short plain description and (outside core) a feature", () => {
    const names = allTools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of [...assetTools, ...organicTools, ...briefTools, ...analyticsTools, ...brandTools, ...adsTools]) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.description.length).toBeLessThan(420);
      expect(t.feature).toBeTruthy();
      expect(t.input).toHaveProperty("brand");
    }
  });
  it("is registered in the tool index", () => {
    const names = new Set(allTools.map((t) => t.name));
    for (const t of [...assetTools, ...organicTools, ...briefTools, ...analyticsTools, ...brandTools, ...adsTools]) expect(names.has(t.name)).toBe(true);
  });
  it("every tool that takes a record id asks for a uuid", () => {
    const idArgs: Record<string, string> = { get_asset: "assetId", update_asset: "assetId", get_draft: "draftId", update_draft: "draftId", get_brief: "briefId", approve_brief: "briefId", reject_brief: "briefId", get_post_analytics: "postId" };
    for (const [name, arg] of Object.entries(idArgs)) {
      const tool = allTools.find((t) => t.name === name)!;
      expect(z.object(tool.input).safeParse({ brand: "x", [arg]: "not-a-uuid" }).success, name).toBe(false);
    }
  });
});

describe("limits that must match the app", () => {
  it("update_brand_voice uses the Persona & Voice tab's limits", () => {
    expect(profileSchema.shape.tagline.safeParse("a".repeat(DESCRIPTION_MAX)).success).toBe(true);
    expect(profileSchema.shape.tagline.safeParse("a".repeat(DESCRIPTION_MAX + 1)).success).toBe(false);
    expect(profileSchema.shape.voiceFreeform.safeParse("a".repeat(VOICE_MAX)).success).toBe(true);
    expect(profileSchema.shape.voiceFreeform.safeParse("a".repeat(VOICE_MAX + 1)).success).toBe(false);
    const input = z.object(brandTools.find((t) => t.name === "update_brand_voice")!.input);
    expect(input.safeParse({ brand: "x", description: "a".repeat(DESCRIPTION_MAX + 1) }).success).toBe(false);
    // Leaving a field out must leave it alone (no default that would wipe it).
    expect(input.parse({ brand: "x", voiceFreeform: "hi" })).toEqual({ brand: "x", voiceFreeform: "hi" });
  });
  it("search results are capped at 50 per page", () => {
    const input = z.object(assetTools[0]!.input);
    expect(input.safeParse({ brand: "x", limit: 51 }).success).toBe(false);
    expect(input.safeParse({ brand: "x", limit: 50 }).success).toBe(true);
  });
  it("search_assets takes a person by name or id, at most 80 characters", () => {
    const input = z.object(assetTools[0]!.input);
    expect(input.safeParse({ brand: "x", person: "Jordan" }).success).toBe(true);
    expect(input.safeParse({ brand: "x", person: "" }).success).toBe(false);
    expect(input.safeParse({ brand: "x", person: "x".repeat(81) }).success).toBe(false);
  });
});

describe("analytics date range", () => {
  it("defaults to 30 days on Instagram", () => {
    expect(filtersFrom({})).toMatchObject({ dateRange: "30d" });
  });
  it("asks for both days on a custom range", () => {
    expect(filtersFrom({ range: "custom", from: "2026-01-01" })).toHaveProperty("error");
    expect(filtersFrom({ range: "custom", from: "2026-02-01", to: "2026-01-01" })).toHaveProperty("error");
    expect(filtersFrom({ range: "custom", from: "2026-01-01", to: "2026-02-01" })).toMatchObject({ dateRange: "custom" });
  });
});
