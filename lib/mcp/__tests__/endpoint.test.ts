/**
 * The endpoint end to end, without a database: sign-in answers, and a real MCP conversation
 * (initialize, tools/list) over the stateless transport.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";

const state = vi.hoisted(() => ({ access: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.access }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));

import { withMcpBearer } from "../auth";
import { handleMcpRequest } from "../server";
import { allTools } from "../tools";

const TOKEN = "Bearer aaa.bbb.ccc";
const call = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://app.nekter.io/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "app.nekter.io", ...headers },
    body: JSON.stringify(body),
  });
const endpoint = withMcpBearer(handleMcpRequest);
const active: Access = { userId: "u1", email: "a@b.co", role: "user", status: "active", flags: [], clientId: "client-1" };

beforeEach(() => {
  state.access = null;
});

describe("sign-in", () => {
  it("answers 401 with the metadata pointer when there is no token", async () => {
    const res = await endpoint(call({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer resource_metadata="https://app.nekter.io/.well-known/oauth-protected-resource"');
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
  it("answers 401 when the token does not verify", async () => {
    expect((await endpoint(call({}, { authorization: TOKEN }))).status).toBe(401);
  });
  it("answers 403 for a user who is not active", async () => {
    state.access = { ...active, status: "disabled" };
    expect((await endpoint(call({}, { authorization: TOKEN }))).status).toBe(403);
  });
  it("answers 403 for someone still waiting for approval, or not set up, and never reaches the tools", async () => {
    for (const status of ["waiting", "pending"] as const) {
      state.access = { ...active, status };
      const res = await endpoint(call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: TOKEN }));
      expect(res.status).toBe(403);
      expect((await res.json()).result).toBeUndefined();
    }
  });
});

describe("the MCP conversation", () => {
  it("initializes and lists the core and feature tools, hinting read-only exactly for the read ones", async () => {
    state.access = active;
    const init = await endpoint(
      call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }, { authorization: TOKEN }),
    );
    expect(init.status).toBe(200);
    expect((await init.json()).result.serverInfo.name).toBe("nekter");

    const list = await endpoint(call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { authorization: TOKEN, "mcp-protocol-version": "2025-06-18" }));
    expect(list.status).toBe(200);
    const { result } = await list.json();
    const names = result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_brands", "whoami", "search_assets", "approve_brief", "get_analytics_summary"]));
    const writes = new Set(allTools.filter((t) => t.mode === "write").map((t) => t.name));
    // Only the two posting tools that put a post out, or take one back, are destructive; only the first reaches outside.
    const destructive = ["schedule_cuts", "unschedule_cut"];
    for (const tool of result.tools) expect(tool.annotations).toMatchObject({ readOnlyHint: !writes.has(tool.name), destructiveHint: destructive.includes(tool.name), openWorldHint: tool.name === "schedule_cuts" });
    for (const name of ["list_brands", "whoami"]) expect(result.tools.find((t: { name: string }) => t.name === name).annotations.readOnlyHint).toBe(true);
  });
});
