/**
 * The checks every connector tool call goes through, before the tool's own code runs. Pure: the
 * database and sign-in checks are passed in (`McpDeps`), so tests can use fakes.
 *
 * Switches and roles differ per organization and a person can belong to several, so tools are never
 * hidden from the tool list; each call is checked here, against the organization the call touches.
 */
import type { Access } from "@/lib/auth/access";
import { allows, effectiveLevel, refusalMessage, roleCap, type McpAccess, type McpFeature, type McpLevel } from "./access";
import { recordConnectorUse } from "./first-use";
import { atLeast, BRAND_ADMIN_CONNECTOR_ONLY, ORGANIZATION_ADMIN_CONNECTOR_ONLY, VIEWER_READ_ONLY, type OrganizationRole } from "@/lib/auth/roles";

export interface ResolvedBrand {
  id: string;
  slug: string;
  name: string;
  workspaceId: string;
  /** The caller's role in the brand's organization. */
  role: OrganizationRole;
}

export interface ResolvedWorkspace {
  workspaceId: string;
  role: OrganizationRole;
}

/** The access checks a tool call needs. `lib/mcp/deps.ts` wires the real ones. */
export interface McpDeps {
  /** The signed-in, active caller. Throws an AccessError when there is none. */
  requireUser(): Promise<Access>;
  /** The caller's home organization. */
  requireWorkspace(): Promise<ResolvedWorkspace>;
  /** A brand the caller can reach, by slug or id. Throws an AccessError (404) when it is not theirs. */
  requireBrand(ref: string): Promise<ResolvedBrand>;
  getMcpAccess(workspaceId: string): Promise<McpAccess>;
}

/** What a tool's own code receives. */
export interface ToolContext {
  user: Access;
  workspaceId: string;
  role: OrganizationRole;
  /** Set for brand-scoped tools. */
  brand?: ResolvedBrand;
  /** The level the organization's switch and the caller's role allow for the tool's feature (the role's cap for tools with no feature). */
  level: McpLevel;
}

export interface ToolPolicy {
  name: string;
  /** The switch this tool sits behind; none means always allowed. */
  feature?: McpFeature;
  mode: "read" | "write";
  /** The lowest role for a write; left out, a write needs a brand admin. */
  minRole?: OrganizationRole;
  brandScoped: boolean;
}

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const text = (value: string, isError = false): McpToolResult => ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });

/** An AccessError from lib/auth/workspace.ts (matched by name so this file stays free of server-only imports). */
function accessErrorMessage(err: unknown): string | null {
  return err instanceof Error && err.name === "AccessError" ? err.message : null;
}

/**
 * Runs one tool call: who is calling, which organization it touches, whether that organization's
 * switch and the caller's role allow it, then the tool. Every failure is a tool error the model can read, never a thrown 500.
 */
export async function runTool(
  policy: ToolPolicy,
  args: Record<string, unknown>,
  handler: (args: never, ctx: ToolContext) => Promise<unknown>,
  deps: McpDeps,
): Promise<McpToolResult> {
  try {
    const user = await deps.requireUser();
    // Not awaited: it never throws and must not slow the call. Remembers that this person's Claude has used the connector.
    void recordConnectorUse(user.userId);
    let brand: ResolvedBrand | undefined;
    let workspaceId: string;
    let role: OrganizationRole;
    if (policy.brandScoped) {
      const ref = args.brand;
      if (typeof ref !== "string" || !ref.trim()) return text("Say which brand: pass its slug or id as `brand`. list_brands shows them.", true);
      brand = await deps.requireBrand(ref.trim());
      workspaceId = brand.workspaceId;
      role = brand.role;
    } else {
      const home = await deps.requireWorkspace();
      workspaceId = home.workspaceId;
      role = home.role;
    }
    // The role first, so a Viewer is told they can only look rather than that a switch is off.
    if (policy.mode === "write") {
      const minRole = policy.minRole ?? "brand_admin";
      if (!atLeast(role, minRole)) {
        if (role === "viewer") return text(VIEWER_READ_ONLY, true);
        return text(minRole === "organization_admin" ? ORGANIZATION_ADMIN_CONNECTOR_ONLY : BRAND_ADMIN_CONNECTOR_ONLY, true);
      }
    }
    let level: McpLevel = roleCap(role);
    if (policy.feature) {
      level = effectiveLevel((await deps.getMcpAccess(workspaceId))[policy.feature], role);
      if (!allows(level, policy.mode)) return text(refusalMessage(policy.feature, policy.mode), true);
    }
    const result = await handler(args as never, { user, workspaceId, role, brand, level });
    return text(JSON.stringify(result ?? null, null, 2));
  } catch (err) {
    const message = accessErrorMessage(err);
    if (message) return text(message, true);
    console.error(`mcp tool ${policy.name} failed:`, err);
    return text("Something went wrong running that tool. Try again in a moment.", true);
  }
}
