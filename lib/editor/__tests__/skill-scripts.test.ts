/** The bundled scripts and local skill file match the repo copies (run `npm run skill:gen` after editing them). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_SKILL_MD, SKILL_SCRIPTS } from "../skill-scripts.generated";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPTS = path.join(ROOT, "workers/editor/skill/scripts");
const onDisk = readdirSync(SCRIPTS).filter((n) => /\.(py|sh)$/.test(n));

describe("bundled skill scripts", () => {
  it("cover exactly the .py and .sh files in workers/editor/skill/scripts", () => {
    expect(Object.keys(SKILL_SCRIPTS).sort()).toEqual([...onDisk].sort());
  });
  it.each(onDisk)("%s matches the repo copy", (name) => {
    expect(SKILL_SCRIPTS[name]).toBe(readFileSync(path.join(SCRIPTS, name), "utf8"));
  });
  it("the local skill matches workers/editor/local/SKILL.md", () => {
    expect(LOCAL_SKILL_MD).toBe(readFileSync(path.join(ROOT, "workers/editor/local/SKILL.md"), "utf8"));
  });
  it("the local skill is the nekter-editor skill, short, with no em dashes", () => {
    expect(LOCAL_SKILL_MD).toMatch(/^---\nname: nekter-editor\ndescription: Use when /);
    expect(LOCAL_SKILL_MD.split("\n").length).toBeLessThanOrEqual(120);
    expect(LOCAL_SKILL_MD).not.toContain("—");
  });
});
