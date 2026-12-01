import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, norm, parseConfig } from "../config";

const base = { version: 1, eventFolderPattern: "^(\\d{4})-(0[1-9]|1[0-2])\\s+(.+)$" };

describe("the Windandsea config file", () => {
  it("loads and holds the rules the owner asked for", async () => {
    const cfg = await loadConfig(resolve(__dirname, "../../../config/library-import/windandsea.json"));
    expect(cfg.eventFolder.test("2026-05 Bloomingdale's - Activation")).toBe(true);
    expect(cfg.containers.get(norm("iPhone Camera Roll"))).toBe("iphone");
    expect(cfg.defaultCaptureSource).toBe("unknown");
    expect(cfg.aliases.get(norm("2026-02 UTC Tarte Event"))).toBe("2026-02 Tarte - Trippin with Tarte");
    expect(cfg.aliases.get(norm("2026-02 Yet. Lululemon Event"))).toBe("2026-02 lululemon x Verve - YET");
    expect(cfg.aliases.get(norm("2026-05 bloomingdales event (makeup date)"))).toBe("2026-05 Bloomingdale's - Activation");
    expect(cfg.sections.map((s) => s.section)).toEqual(["brand_kit", "finished_edits"]);
    expect(cfg.kinds.map((k) => k.kind)).toContain("logo");
    expect(cfg.kinds.map((k) => k.kind)).toContain("graphic");
  });
});

describe("the reviewed event name map", () => {
  it("is read case- and space-insensitively and defaults to empty", () => {
    expect(parseConfig(base).eventNames.size).toBe(0);
    const cfg = parseConfig({ ...base, eventNames: { "sun bum  x aloha": "Sun Bum x Aloha" } });
    expect(cfg.eventNames.get(norm("Sun Bum x ALOHA"))).toBe("Sun Bum x Aloha");
    expect(() => parseConfig({ ...base, eventNames: { x: "" } })).toThrow();
  });
});

describe("parseConfig", () => {
  it("fills defaults", () => {
    const cfg = parseConfig(base);
    expect(cfg.manifestFileName).toBe("manifest.csv");
    expect(cfg.defaultCaptureSource).toBe("unknown");
    expect(cfg.aliases.size).toBe(0);
  });

  it("refuses a wrong version, an unknown source or section, and a bad pattern", () => {
    expect(() => parseConfig({ ...base, version: 2 })).toThrow();
    expect(() => parseConfig({ ...base, defaultCaptureSource: "dslr" })).toThrow();
    expect(() => parseConfig({ ...base, sections: [{ section: "misc", keywords: ["x"] }] })).toThrow();
    expect(() => parseConfig({ ...base, eventFolderPattern: "(" })).toThrow(/regular expression/);
    expect(() => parseConfig({ ...base, eventFolderPattern: "^(.+)$" })).toThrow(/year/);
  });

  it("refuses aliases that are not event folders, loop, or chain", () => {
    expect(() => parseConfig({ ...base, aliases: [{ canonical: "2026-02 A", aliases: ["Not an event"] }] })).toThrow(/not an event folder/);
    expect(() => parseConfig({ ...base, aliases: [{ canonical: "2026-02 A", aliases: ["2026-02 a"] }] })).toThrow(/own canonical/);
    expect(() => parseConfig({ ...base, aliases: [{ canonical: "2026-02 A", aliases: ["2026-02 B"] }, { canonical: "2026-02 B", aliases: ["2026-02 C"] }] })).toThrow(/chains/);
    expect(() => parseConfig({ ...base, aliases: [{ canonical: "2026-02 A", aliases: ["2026-02 C"] }, { canonical: "2026-02 B", aliases: ["2026-02 C"] }] })).toThrow(/two canonical/);
  });

  it("reports a missing or broken file by name, without a stack", async () => {
    await expect(loadConfig("/nonexistent/x.json")).rejects.toThrow(/Cannot read the config file/);
  });
});
