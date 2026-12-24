/**
 * What Claude (the MCP connector) may do in an organization. An organization admin sets one level per
 * feature: off, read, or write. The setting belongs to the organization, so a person who belongs to
 * several organizations gets each one's own limits. The person's role caps it further (a Viewer reads
 * at most), see `effectiveLevel`. Pure: no database here (see access-store.ts).
 * "Posting" (accepting cuts, scheduling and unscheduling posts) is different: it is off until an
 * organization admin turns it on, and it has no read level, only off and write.
 */
import { z } from "zod";
import type { OrganizationRole } from "@/lib/auth/roles";

export const MCP_FEATURES = ["assets", "organic", "briefs", "analytics", "ads", "brand", "reels", "inspiration", "posting"] as const;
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
  inspiration: "Inspiration",
  posting: "Posting",
};

/** Until an organization admin changes anything, Claude can look but not touch. */
export const DEFAULT_MCP_LEVEL: McpLevel = "read";

export function defaultMcpAccess(): McpAccess {
  const out = Object.fromEntries(MCP_FEATURES.map((f) => [f, DEFAULT_MCP_LEVEL])) as McpAccess;
  out.posting = "off";
  return out;
}

const levelSchema = z.enum(MCP_LEVELS);
/** Posting is on (write) or off; there is nothing to read. */
const postingSchema = z.enum(["off", "write"]);

/**
 * Reads the stored value (jsonb, so anything). Missing keys, unknown keys and bad levels fall back
 * to the default for that feature; one bad entry never turns the others off or on.
 */
export function parseMcpAccess(raw: unknown): McpAccess {
  const out = defaultMcpAccess();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const stored = raw as Record<string, unknown>;
  for (const feature of MCP_FEATURES) {
    const level = (feature === "posting" ? postingSchema : levelSchema).safeParse(stored[feature]);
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
    inspiration: levelSchema,
    posting: postingSchema,
  })
  .partial()
  .strict();
export type McpAccessPatch = z.infer<typeof mcpAccessPatchSchema>;

/** Whether a level covers what a tool needs: write covers read; off covers nothing. */
export function allows(level: McpLevel, need: "read" | "write"): boolean {
  if (level === "write") return true;
  return level === "read" && need === "read";
}

/** The most a role may do through the connector, whatever the organization's switch says: a Viewer reads at most. */
export function roleCap(role: OrganizationRole): McpLevel {
  return role === "viewer" ? "read" : "write";
}

/** The lower of the organization's switch and the cap from the caller's role. */
export function effectiveLevel(level: McpLevel, role: OrganizationRole): McpLevel {
  const rank: Record<McpLevel, number> = { off: 0, read: 1, write: 2 };
  return rank[level] <= rank[roleCap(role)] ? level : roleCap(role);
}

/** The sentence Claude shows when a tool is refused. */
export function refusalMessage(feature: McpFeature, need: "read" | "write"): string {
  if (feature === "posting") {
    return "Posting from Claude is turned off for this organization. An organization admin can turn it on on the Claude connector page in Nekter (What Claude can do).";
  }
  return `${need === "write" ? "Write" : "Read"} access to ${MCP_FEATURE_LABELS[feature]} is turned off for this organization. An organization admin can change it on the Claude connector page in Nekter (What Claude can do).`;
}
