/**
 * The connector follows the person's role: the effective access per feature is the lower of the
 * organization's switch and the cap from the caller's role for the brand in question.
 */
import { describe, expect, it, vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
vi.mock("../first-use", () => ({ recordConnectorUse: async () => {}, hasUsedConnector: async () => false }));
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Access } from "@/lib/auth/access";
import { BRAND_ADMIN_CONNECTOR_ONLY, VIEWER_READ_ONLY, type OrganizationRole } from "@/lib/auth/roles";
import { defaultMcpAccess, effectiveLevel, type McpAccess } from "../access";
import { defineTool, registerTools, type ToolDefinition } from "../registry";
import type { McpDeps } from "../run-tool";
import { allTools } from "../tools";

const caller: Access = { userId: "u1", email: "a@b.co", role: "user", status: "active", flags: [] };

function depsFor(role: OrganizationRole, switches: Partial<McpAccess> = {}): McpDeps {
  const brand = { id: "b1", slug: "alpha", name: "Alpha", workspaceId: "w1", role };
  return {
    requireUser: async () => caller,
    requireWorkspace: async () => ({ workspaceId: "w1", role }),
    requireBrand: async () => brand,
    getMcpAccess: async () => ({ ...defaultMcpAccess(), ...switches }),
  };
}

type Run = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
function register(tools: ToolDefinition[], deps: McpDeps) {
  const runs = new Map<string, Run>();
  const server = { registerTool: (name: string, _c: never, run: Run) => void runs.set(name, run) } as unknown as McpServer;
  registerTools(server, tools, deps);
  return runs;
}

const spy = vi.fn(async () => ({ done: true }));
const readThing = defineTool({ name: "read_thing", title: "Read", description: "Reads.", feature: "briefs", mode: "read", brandScoped: true, handler: async () => ({ ok: true }) });
const editThing = defineTool({ name: "edit_thing", title: "Edit", description: "Edits.", feature: "organic", mode: "write", minRole: "editor", brandScoped: true, handler: spy });
const approveThing = defineTool({ name: "approve_thing", title: "Approve", description: "Approves.", feature: "briefs", mode: "write", minRole: "brand_admin", brandScoped: true, handler: spy });
const noMinimum = defineTool({ name: "no_minimum", title: "None", description: "Forgot.", feature: "organic", mode: "write", brandScoped: true, handler: spy });
const tools = [readThing, editThing, approveThing, noMinimum];
const allWrite: Partial<McpAccess> = { briefs: "write", organic: "write" };

describe("effectiveLevel", () => {
  it("takes the lower of the switch and the role's cap", () => {
    expect(effectiveLevel("write", "viewer")).toBe("read");
    expect(effectiveLevel("read", "viewer")).toBe("read");
    expect(effectiveLevel("off", "viewer")).toBe("off");
    expect(effectiveLevel("write", "editor")).toBe("write");
    expect(effectiveLevel("read", "brand_admin")).toBe("read");
    expect(effectiveLevel("write", "organization_admin")).toBe("write");
  });
});

describe("a Viewer through the connector", () => {
  it("is refused a write tool even when the organization allows writes, and the tool never runs", async () => {
    spy.mockClear();
    const res = await register(tools, depsFor("viewer", allWrite)).get("edit_thing")!({ brand: "alpha" });
    expect(res).toMatchObject({ isError: true, content: [{ text: VIEWER_READ_ONLY }] });
    expect(spy).not.toHaveBeenCalled();
  });
  it("may call a read tool", async () => {
    const res = await register(tools, depsFor("viewer", allWrite)).get("read_thing")!({ brand: "alpha" });
    expect(res.isError).toBeUndefined();
  });
});

describe("an Editor through the connector", () => {
  it("is refused approve_brief-style tools", async () => {
    spy.mockClear();
    const res = await register(tools, depsFor("editor", allWrite)).get("approve_thing")!({ brand: "alpha" });
    expect(res).toMatchObject({ isError: true, content: [{ text: BRAND_ADMIN_CONNECTOR_ONLY }] });
    expect(BRAND_ADMIN_CONNECTOR_ONLY).toMatch(/^Only a brand admin can approve, schedule/);
    expect(spy).not.toHaveBeenCalled();
  });
  it("may call an upload or edit tool when the switch allows writes", async () => {
    spy.mockClear();
    const res = await register(tools, depsFor("editor", allWrite)).get("edit_thing")!({ brand: "alpha" });
    expect(res.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it("still follows the organization's switch", async () => {
    const res = await register(tools, depsFor("editor", { organic: "read" })).get("edit_thing")!({ brand: "alpha" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Write access to Organic social is turned off for this organization/);
  });
});

describe("a Brand admin and an Organization admin through the connector", () => {
  it.each(["brand_admin", "organization_admin"] as const)("%s may approve when the organization's switch allows writes", async (role) => {
    spy.mockClear();
    const res = await register(tools, depsFor(role, allWrite)).get("approve_thing")!({ brand: "alpha" });
    expect(res.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it("is still held by the switch: read-only organization, no approving", async () => {
    const res = await register(tools, depsFor("brand_admin", { briefs: "read" })).get("approve_thing")!({ brand: "alpha" });
    expect(res.isError).toBe(true);
  });
  it("a write tool with no declared minimum is treated as brand admin only", async () => {
    expect((await register(tools, depsFor("editor", allWrite)).get("no_minimum")!({ brand: "alpha" })).isError).toBe(true);
    expect((await register(tools, depsFor("brand_admin", allWrite)).get("no_minimum")!({ brand: "alpha" })).isError).toBeUndefined();
  });
});

describe("every registered tool", () => {
  it("that writes declares a minimum role", () => {
    const missing = allTools.filter((t) => t.mode === "write" && !t.minRole).map((t) => t.name);
    expect(missing).toEqual([]);
  });
  it("approving, brand settings and anything not an editor's ask for a brand admin", () => {
    const min = Object.fromEntries(allTools.filter((t) => t.mode === "write").map((t) => [t.name, t.minRole]));
    expect(min.approve_brief).toBe("brand_admin");
    expect(min.update_brand_voice).toBe("brand_admin");
    expect(min.update_draft).toBe("editor");
    expect(min.start_asset_upload).toBe("editor");
  });
});
