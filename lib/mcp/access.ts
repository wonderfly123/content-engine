/**
 * What Claude (the MCP connector) may do in a workspace. The workspace owner sets one level per
 * feature: off, read, or write. The setting belongs to the workspace, so a person who belongs to
 * several workspaces gets each one's own limits. Pure: no database here (see access-store.ts).
 */
import { z } from "zod";

export const MCP_FEATURES = ["assets", "organic", "briefs", "analytics", "ads", "brand", "reels"] as const;
export type McpFeature = (typeof MCP_FEATURES)[number];

export const MCP_LEVELS = ["off", "read", "write"] as const;
export type McpLevel = (typeof MCP_LEVELS)[number];

export type McpAccess = Record<McpFeature, McpLevel>;

export const MCP_FEATURE_LABELS: Record<McpFeature, string> = {
  assets: "Assets",
  organic: "Organic social",
  briefs: "Briefs",
  analytics: "Analytics",
  ads: "Ads",
  brand: "Brand voice and style",
  reels: "Reels",
};

/** Until an owner changes anything, Claude can look but not touch. */
export const DEFAULT_MCP_LEVEL: McpLevel = "read";

export function defaultMcpAccess(): McpAccess {
  return Object.fromEntries(MCP_FEATURES.map((f) => [f, DEFAULT_MCP_LEVEL])) as McpAccess;
}

const levelSchema = z.enum(MCP_LEVELS);

/**
 * Reads the stored value (jsonb, so anything). Missing keys, unknown keys and bad levels fall back
 * to the default for that feature; one bad entry never turns the others off or on.
 */
export function parseMcpAccess(raw: unknown): McpAccess {
  const out = defaultMcpAccess();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const stored = raw as Record<string, unknown>;
  for (const feature of MCP_FEATURES) {
    const level = levelSchema.safeParse(stored[feature]);
    if (level.success) out[feature] = level.data;
  }
  return out;
}

/** What a caller may send to change the switches: any subset of the known features, nothing else. */
export const mcpAccessPatchSchema = z
  .object({
    assets: levelSchema,
    organic: levelSchema,
    briefs: levelSchema,
    analytics: levelSchema,
    ads: levelSchema,
    brand: levelSchema,
    reels: levelSchema,
  })
  .partial()
  .strict();
export type McpAccessPatch = z.infer<typeof mcpAccessPatchSchema>;

/** Whether a level covers what a tool needs: write covers read; off covers nothing. */
export function allows(level: McpLevel, need: "read" | "write"): boolean {
  if (level === "write") return true;
  return level === "read" && need === "read";
}

/** The sentence Claude shows when a tool is refused. */
export function refusalMessage(feature: McpFeature, need: "read" | "write"): string {
  return `${need === "write" ? "Write" : "Read"} access to ${MCP_FEATURE_LABELS[feature]} is turned off for this workspace. An owner can change it on the Claude Code page in Nekter (What Claude can do).`;
}
