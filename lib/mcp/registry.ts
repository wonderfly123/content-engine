/**
 * How a connector tool is declared and registered. A tool says which feature switch it sits behind
 * and whether it only reads or also changes things (and, for a write, the lowest role that may call
 * it); `runTool` (run-tool.ts) enforces that on every call. To add tools: write them with `defineTool` in a file under lib/mcp/tools and add that file's
 * list to lib/mcp/tools/index.ts.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { OrganizationRole } from "@/lib/auth/roles";
import type { McpFeature } from "./access";
import { runTool, type McpDeps, type ToolContext, type ToolPolicy } from "./run-tool";

export interface ToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  /** The switch the tool sits behind. Leave out for a tool that is always allowed (who am I, which brands). */
  feature?: McpFeature;
  mode: "read" | "write";
  /**
   * The lowest role that may call a tool that writes: `editor` for making and revising content,
   * `brand_admin` for anything that approves, schedules, posts or unschedules, changes brand settings
   * or permanently deletes. Declared next to the tool; `runTool` enforces it. A write tool that leaves
   * it out is held to brand admin, and a test fails until it declares one. Read tools need no role.
   */
  minRole?: OrganizationRole;
  /** True when the tool acts on one brand: a `brand` argument (slug or id) is added and the brand's organization decides. */
  brandScoped: boolean;
  /** Tells the client the tool removes or overwrites things. Defaults to false. */
  destructive?: boolean;
  /** Tells the client the tool reaches outside the app (a post on Instagram). Defaults to false. */
  openWorld?: boolean;
  input: Shape;
  handler: (args: z.objectOutputType<Shape, z.ZodTypeAny>, ctx: ToolContext) => Promise<unknown>;
}

export interface ToolSpec<Shape extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  feature?: McpFeature;
  mode: "read" | "write";
  /** See ToolDefinition.minRole. */
  minRole?: OrganizationRole;
  brandScoped?: boolean;
  destructive?: boolean;
  /** See ToolDefinition.openWorld. */
  openWorld?: boolean;
  /** The tool's own arguments; `brand` is added for brand-scoped tools. */
  input?: Shape;
  handler: (args: z.objectOutputType<Shape, z.ZodTypeAny>, ctx: ToolContext) => Promise<unknown>;
}

const BRAND_ARG = z.string().min(1).describe("The brand's slug or id (list_brands shows them).");

/** Declares a tool. It is registered by listing it in lib/mcp/tools/index.ts. */
export function defineTool<Shape extends z.ZodRawShape = Record<string, never>>(spec: ToolSpec<Shape>): ToolDefinition {
  const brandScoped = spec.brandScoped ?? false;
  const input = { ...(brandScoped ? { brand: BRAND_ARG } : {}), ...(spec.input ?? {}) } as z.ZodRawShape;
  return { ...spec, brandScoped, input, handler: spec.handler as ToolDefinition["handler"] };
}

/** Registers every tool with the MCP server, each wrapped in the access checks. */
export function registerTools(server: McpServer, tools: ToolDefinition[], deps: McpDeps): void {
  const seen = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) throw new Error(`Two MCP tools are named ${tool.name}.`);
    seen.add(tool.name);
    const policy: ToolPolicy = { name: tool.name, feature: tool.feature, mode: tool.mode, minRole: tool.minRole, brandScoped: tool.brandScoped };
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          title: tool.title,
          readOnlyHint: tool.mode === "read",
          destructiveHint: tool.mode === "write" ? (tool.destructive ?? false) : false,
          openWorldHint: tool.openWorld ?? false,
        },
      },
      (args: Record<string, unknown>) => runTool(policy, args, tool.handler as never, deps),
    );
  }
}
