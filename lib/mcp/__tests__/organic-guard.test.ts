/**
 * The absolute rule for organic social: no organic tool schedules, queues, publishes, approves for
 * posting or deletes a post, whatever the switch says. The only tools that may reach a post are the three
 * in tools/posting.ts, behind the Posting switch and for brand admins. These tests fail if that changes.
 */
import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { allTools } from "../tools";
import { organicTools } from "../tools/organic";
import { postingTools } from "../tools/posting";

const FORBIDDEN_NAME = /schedule|publish|post_now|queue/i;
/** The only tools that may approve, schedule or take back a post. */
const POSTING_TOOLS = ["accept_cut", "schedule_cuts", "unschedule_cut"];
/** The imports that reach a post. */
const POSTING_IMPORT = /reels\/schedule|schedule-cloud|schedule-row|editor\/schedule|publishing\/(?!user-tags)|pipelines\/publish|published-hooks|meta-graph|["'/]posting["']/;
const source = readFileSync(resolve(__dirname, "../tools/organic.ts"), "utf8");
const importLines = source.split("\n").filter((l) => /^\s*(import|export)\b.*\bfrom\b/.test(l) || /\brequire\(|\bimport\(/.test(l));

describe("organic tools never reach scheduling or publishing", () => {
  it("no organic tool is named like a scheduling or publishing action", () => {
    for (const t of allTools.filter((t) => t.feature === "organic")) expect(t.name).not.toMatch(FORBIDDEN_NAME);
    for (const t of organicTools) expect(t.name).not.toMatch(FORBIDDEN_NAME);
  });

  it("the organic file imports no scheduling, publishing or pipeline-publish code", () => {
    expect(importLines.length).toBeGreaterThan(3);
    for (const line of importLines) {
      expect(line, line).not.toMatch(/publishing|pipelines\/publish|published-hooks|\/schedule|reels|editor|meta-graph|jobs/i);
    }
  });

  it("the organic file calls no scheduling or publishing function", () => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/scheduleDraft|publishPost|publishDraft|schedulePost|enqueue|queuePost|\.delete\(\s*posts|insert\(\s*posts/);
  });

  it("the only way organic writes is a draft's text, and no organic tool is a destructive one", () => {
    const writers = organicTools.filter((t) => t.mode === "write");
    expect(writers.map((t) => t.name)).toEqual(["update_draft"]);
    expect(organicTools.every((t) => !t.destructive)).toBe(true);
  });

  it("no other tool anywhere is named like a scheduling or publishing action", () => {
    for (const t of allTools) if (!POSTING_TOOLS.includes(t.name)) expect(t.name, t.name).not.toMatch(FORBIDDEN_NAME);
  });

  it("the posting tools are exactly these three: behind the posting switch, writes, for brand admins", () => {
    const posting = allTools.filter((t) => t.feature === "posting");
    expect(posting.map((t) => t.name)).toEqual(POSTING_TOOLS);
    expect(postingTools.map((t) => t.name)).toEqual(POSTING_TOOLS);
    for (const t of posting) expect([t.mode, t.minRole, t.brandScoped], t.name).toEqual(["write", "brand_admin", true]);
  });

  it("no tool file but posting.ts imports scheduling or publishing code", () => {
    const dir = resolve(__dirname, "../tools");
    // index.ts only lists the tools; posting.ts is the one allowed.
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "posting.ts" && f !== "index.ts");
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const imports = readFileSync(resolve(dir, file), "utf8").match(/(from\s+|import\(\s*|require\(\s*)["'][^"']+["']/g) ?? [];
      for (const line of imports) expect(line, `${file}: ${line}`).not.toMatch(POSTING_IMPORT);
    }
    // And the pattern does catch what posting.ts itself imports.
    expect(readFileSync(resolve(dir, "posting.ts"), "utf8")).toMatch(POSTING_IMPORT);
  });
});
