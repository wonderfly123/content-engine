/**
 * The absolute rule for organic social: no connector tool schedules, queues, publishes, approves for
 * posting or deletes a post, whatever the switch says. These tests fail if that changes.
 */
import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { allTools } from "../tools";
import { organicTools } from "../tools/organic";

const FORBIDDEN_NAME = /schedule|publish|post_now|queue/i;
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

  it("no tool anywhere is named like a scheduling or publishing action", () => {
    // Reels tools (another file) may have their own rules, but none may be able to schedule or publish by name either.
    for (const t of allTools) expect(t.name, t.name).not.toMatch(FORBIDDEN_NAME);
  });
});
