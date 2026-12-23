import { describe, expect, it } from "vitest";
import { allows, defaultMcpAccess, MCP_FEATURES, mcpAccessPatchSchema, parseMcpAccess, refusalMessage } from "../access";

describe("parseMcpAccess", () => {
  it("defaults every feature to read, and posting to off, when nothing is stored", () => {
    for (const raw of [null, undefined, {}, [], "write", 5]) {
      const access = parseMcpAccess(raw);
      expect(Object.keys(access).sort()).toEqual([...MCP_FEATURES].sort());
      expect(access.posting).toBe("off");
      expect(Object.entries(access).filter(([f]) => f !== "posting").every(([, l]) => l === "read")).toBe(true);
    }
  });
  it("keeps stored levels and fills missing keys with the default", () => {
    expect(parseMcpAccess({ organic: "write", ads: "off" })).toEqual({ ...defaultMcpAccess(), organic: "write", ads: "off" });
  });
  it("ignores unknown keys and bad levels without touching the rest", () => {
    const access = parseMcpAccess({ organic: "admin", billing: "write", briefs: "write", assets: null });
    expect(access).toEqual({ ...defaultMcpAccess(), briefs: "write" });
    expect(access).not.toHaveProperty("billing");
  });
});

describe("allows", () => {
  it("write covers read and write; read covers read; off covers nothing", () => {
    expect(allows("write", "write")).toBe(true);
    expect(allows("write", "read")).toBe(true);
    expect(allows("read", "read")).toBe(true);
    expect(allows("read", "write")).toBe(false);
    expect(allows("off", "read")).toBe(false);
    expect(allows("off", "write")).toBe(false);
  });
});

describe("refusalMessage", () => {
  it("names the feature, the kind of access and where to change it", () => {
    expect(refusalMessage("organic", "write")).toBe("Write access to Organic social is turned off for this organization. An organization admin can change it on the Claude connector page in Nekter (What Claude can do).");
    expect(refusalMessage("brand", "read")).toBe("Read access to Brand voice and style is turned off for this organization. An organization admin can change it on the Claude connector page in Nekter (What Claude can do).");
  });
});

describe("mcpAccessPatchSchema", () => {
  it("takes any subset of the known features and levels", () => {
    expect(mcpAccessPatchSchema.safeParse({ ads: "off" }).success).toBe(true);
    expect(mcpAccessPatchSchema.safeParse({}).success).toBe(true);
  });
  it("rejects unknown features and levels", () => {
    expect(mcpAccessPatchSchema.safeParse({ billing: "read" }).success).toBe(false);
    expect(mcpAccessPatchSchema.safeParse({ ads: "admin" }).success).toBe(false);
  });
});
