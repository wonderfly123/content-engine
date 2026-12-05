import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Access } from "@/lib/auth/access";
import { defaultMcpAccess, type McpAccess } from "../access";
import { defineTool, registerTools, type ToolDefinition } from "../registry";
import type { McpDeps, ResolvedBrand } from "../run-tool";

/** Stands in for lib/auth/workspace.ts's AccessError (the wrapper matches it by name). */
class AccessError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AccessError";
  }
}

const caller: Access = { userId: "u1", email: "a@b.co", role: "user", status: "active", flags: [] };
const brandA: ResolvedBrand = { id: "b1", slug: "alpha", name: "Alpha", workspaceId: "w1", role: "organization_admin" };
const brandB: ResolvedBrand = { id: "b2", slug: "beta", name: "Beta", workspaceId: "w2", role: "editor" };

function fakeDeps(switches: Record<string, Partial<McpAccess>>): McpDeps {
  return {
    requireUser: async () => caller,
    requireWorkspace: async () => ({ workspaceId: "w1", role: "organization_admin" }),
    requireBrand: async (ref) => {
      const found = [brandA, brandB].find((b) => b.slug === ref || b.id === ref);
      if (!found) throw new AccessError(404, "Not found.");
      return found;
    },
    getMcpAccess: async (workspaceId) => ({ ...defaultMcpAccess(), ...switches[workspaceId] }),
  };
}

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

/** Registers tools on a fake server and returns each tool's registration. */
function register(tools: ToolDefinition[], deps: McpDeps) {
  const registered = new Map<string, { config: { annotations: Record<string, unknown>; inputSchema: Record<string, unknown> }; run: Handler }>();
  const server = {
    registerTool: (name: string, config: never, run: Handler) => void registered.set(name, { config, run }),
  } as unknown as McpServer;
  registerTools(server, tools, deps);
  return registered;
}

const readOrganic = defineTool({
  name: "read_posts",
  title: "Read posts",
  description: "Reads posts.",
  feature: "organic",
  mode: "read",
  brandScoped: true,
  handler: async (_args, ctx) => ({ brand: ctx.brand?.slug, level: ctx.level }),
});
const writeOrganic = defineTool({
  name: "write_post",
  title: "Write post",
  description: "Writes a post.",
  feature: "organic",
  mode: "write",
  brandScoped: true,
  input: { text: z.string() },
  handler: vi.fn(async (args: { text: string }) => ({ saved: args.text })),
});
const homeTool = defineTool({
  name: "home_thing",
  title: "Home thing",
  description: "Not brand scoped.",
  feature: "ads",
  mode: "write",
  handler: async (_args, ctx) => ({ workspaceId: ctx.workspaceId }),
});
const alwaysOn = defineTool({ name: "always_on", title: "Always on", description: "No switch.", mode: "read", handler: async () => ({ ok: true }) });

const parse = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);

describe("registerTools", () => {
  it("lists every tool whatever the switches say, with read-only hints on read tools", () => {
    const tools = register([readOrganic, writeOrganic, homeTool, alwaysOn], fakeDeps({ w1: { organic: "off", ads: "off" } }));
    expect([...tools.keys()]).toEqual(["read_posts", "write_post", "home_thing", "always_on"]);
    expect(tools.get("read_posts")!.config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.get("write_post")!.config.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
  it("adds a brand argument to brand-scoped tools only", () => {
    const tools = register([readOrganic, writeOrganic, homeTool], fakeDeps({}));
    expect(Object.keys(tools.get("write_post")!.config.inputSchema)).toEqual(["brand", "text"]);
    expect(Object.keys(tools.get("home_thing")!.config.inputSchema)).toEqual([]);
  });
  it("marks destructive tools only when they say so", () => {
    const wipe = defineTool({ name: "wipe", title: "Wipe", description: "Deletes.", feature: "assets", mode: "write", destructive: true, handler: async () => ({}) });
    expect(register([wipe], fakeDeps({})).get("wipe")!.config.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
  it("refuses two tools with one name", () => {
    expect(() => register([alwaysOn, alwaysOn], fakeDeps({}))).toThrow(/named always_on/);
  });
});

describe("the access wrapper", () => {
  it("runs a read tool at the default level and returns JSON text", async () => {
    const res = await register([readOrganic], fakeDeps({})).get("read_posts")!.run({ brand: "alpha" });
    expect(res.isError).toBeUndefined();
    expect(parse(res)).toEqual({ brand: "alpha", level: "read" });
  });
  it("refuses a write tool at read, with the organization admin message, and never runs it", async () => {
    const tools = register([writeOrganic], fakeDeps({}));
    const res = await tools.get("write_post")!.run({ brand: "alpha", text: "hi" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("Write access to Organic social is turned off for this organization. An organization admin can change it on the Claude connector page in Nekter (What Claude can do).");
    expect(writeOrganic.handler).not.toHaveBeenCalled();
  });
  it("runs a write tool once the workspace allows write", async () => {
    const res = await register([writeOrganic], fakeDeps({ w1: { organic: "write" } })).get("write_post")!.run({ brand: "alpha", text: "hi" });
    expect(res.isError).toBeUndefined();
    expect(parse(res)).toEqual({ saved: "hi" });
  });
  it("refuses a read tool when the feature is off", async () => {
    const res = await register([readOrganic], fakeDeps({ w1: { organic: "off" } })).get("read_posts")!.run({ brand: "alpha" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/^Read access to Organic social is turned off/);
  });
  it("reads the switch from the brand's own workspace, not the caller's home one", async () => {
    const tools = register([readOrganic], fakeDeps({ w1: { organic: "write" }, w2: { organic: "off" } }));
    expect((await tools.get("read_posts")!.run({ brand: "alpha" })).isError).toBeUndefined();
    expect((await tools.get("read_posts")!.run({ brand: "beta" })).isError).toBe(true);
    // Ids work as well as slugs.
    expect((await tools.get("read_posts")!.run({ brand: "b2" })).isError).toBe(true);
  });
  it("uses the home workspace for tools that are not brand-scoped", async () => {
    const off = register([homeTool], fakeDeps({ w1: { ads: "off" } }));
    expect((await off.get("home_thing")!.run({})).isError).toBe(true);
    const on = register([homeTool], fakeDeps({ w1: { ads: "write" } }));
    expect(parse(await on.get("home_thing")!.run({}))).toEqual({ workspaceId: "w1" });
  });
  it("lets tools with no feature through even when every switch is off", async () => {
    const off = Object.fromEntries(Object.keys(defaultMcpAccess()).map((k) => [k, "off"]));
    const res = await register([alwaysOn], fakeDeps({ w1: off as Partial<McpAccess> })).get("always_on")!.run({});
    expect(parse(res)).toEqual({ ok: true });
  });
  it("turns an AccessError into a tool error carrying its message (a brand that is not theirs)", async () => {
    const res = await register([readOrganic], fakeDeps({})).get("read_posts")!.run({ brand: "nope" });
    expect(res).toMatchObject({ isError: true, content: [{ text: "Not found." }] });
  });
  it("turns a missing sign-in into a tool error too", async () => {
    const deps = { ...fakeDeps({}), requireUser: async () => Promise.reject(new AccessError(401, "Sign in required.")) };
    const res = await register([alwaysOn], deps).get("always_on")!.run({});
    expect(res).toMatchObject({ isError: true, content: [{ text: "Sign in required." }] });
  });
  it("asks for a brand when a brand-scoped tool gets none", async () => {
    const res = await register([readOrganic], fakeDeps({})).get("read_posts")!.run({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/brand/);
  });
  it("hides unexpected failures behind a generic tool error instead of throwing", async () => {
    const boom = defineTool({ name: "boom", title: "Boom", description: "Fails.", mode: "read", handler: async () => Promise.reject(new Error("db password is hunter2")) });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await register([boom], fakeDeps({})).get("boom")!.run({});
    spy.mockRestore();
    expect(res.isError).toBe(true);
    expect(res.content[0].text).not.toMatch(/hunter2/);
  });
});
