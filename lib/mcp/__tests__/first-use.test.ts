import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ inserts: [] as unknown[], insertError: null as Error | null, selectRows: [] as unknown[], selectError: null as Error | null }));
vi.mock("@/lib/db", () => ({
  db: {
    insert: () => ({
      values: (v: unknown) => ({
        onConflictDoNothing: async () => {
          if (calls.insertError) throw calls.insertError;
          calls.inserts.push(v);
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (calls.selectError) throw calls.selectError;
            return calls.selectRows;
          },
        }),
      }),
    }),
  },
  schema: { connectorFirstUse: { userId: "user_id" } },
}));

import type { Access } from "@/lib/auth/access";
import { defaultMcpAccess } from "../access";
import { hasUsedConnector, recordConnectorUse, resetRecordedForTests } from "../first-use";
import { runTool, type McpDeps } from "../run-tool";

beforeEach(() => {
  calls.inserts = [];
  calls.insertError = null;
  calls.selectRows = [];
  calls.selectError = null;
  resetRecordedForTests();
  vi.restoreAllMocks();
});

describe("recordConnectorUse", () => {
  it("writes once per person while the process runs", async () => {
    await recordConnectorUse("u1");
    await recordConnectorUse("u1");
    await recordConnectorUse("u2");
    expect(calls.inserts).toEqual([{ userId: "u1" }, { userId: "u2" }]);
  });

  it("swallows a database error, logs it, and tries again next time", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    calls.insertError = new Error("relation does not exist");
    await expect(recordConnectorUse("u1")).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    calls.insertError = null;
    await recordConnectorUse("u1");
    expect(calls.inserts).toEqual([{ userId: "u1" }]);
  });
});

describe("hasUsedConnector", () => {
  it("is true when a row exists and false when none does", async () => {
    calls.selectRows = [{ userId: "u1" }];
    expect(await hasUsedConnector("u1")).toBe(true);
    calls.selectRows = [];
    expect(await hasUsedConnector("u2")).toBe(false);
  });

  it("is false, not an error, when the query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    calls.selectError = new Error("relation does not exist");
    expect(await hasUsedConnector("u1")).toBe(false);
  });

  it("is true for someone recorded in this process without asking the database", async () => {
    await recordConnectorUse("u1");
    calls.selectError = new Error("should not be asked");
    expect(await hasUsedConnector("u1")).toBe(true);
  });
});

describe("a tool call", () => {
  const caller: Access = { userId: "u1", email: "a@b.co", role: "user", status: "active", flags: [] };
  const deps: McpDeps = {
    requireUser: async () => caller,
    requireWorkspace: async () => ({ workspaceId: "w1", role: "editor" }),
    requireBrand: async () => ({ id: "b1", slug: "a", name: "A", workspaceId: "w1", role: "editor" }),
    getMcpAccess: async () => defaultMcpAccess(),
  };

  it("records the caller's first use", async () => {
    const result = await runTool({ name: "x", mode: "read", brandScoped: false }, {}, async () => ({ ok: true }), deps);
    expect(result.isError).toBeUndefined();
    await vi.waitFor(() => expect(calls.inserts).toEqual([{ userId: "u1" }]));
  });

  it("still succeeds when recording fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    calls.insertError = new Error("down");
    const result = await runTool({ name: "x", mode: "read", brandScoped: false }, {}, async () => ({ ok: true }), deps);
    expect(result.isError).toBeUndefined();
  });
});
