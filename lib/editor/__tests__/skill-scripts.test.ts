/** The bundled scripts and local skill file match the repo copies (run `npm run skill:gen` after editing them). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_SKILL_FILES, LOCAL_SKILL_MD, SKILL_SCRIPTS } from "../skill-scripts.generated";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPTS = path.join(ROOT, "workers/editor/skill/scripts");
const LOCAL = path.join(ROOT, "workers/editor/local");
const localExtras = readdirSync(LOCAL).filter((n) => n.endsWith(".md") && n !== "SKILL.md");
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
    expect(LOCAL_SKILL_MD.split("\n").length).toBeLessThanOrEqual(200);
    expect(LOCAL_SKILL_MD).not.toContain("—");
  });
  it("bundles every other .md in workers/editor/local, unchanged", () => {
    expect(Object.keys(LOCAL_SKILL_FILES).sort()).toEqual([...localExtras].sort());
    for (const n of ["first-run.md", "links.md", "reference-copy.md", "voice-over.md"]) expect(localExtras).toContain(n);
    for (const n of localExtras) expect(LOCAL_SKILL_FILES[n]).toBe(readFileSync(path.join(LOCAL, n), "utf8"));
  });
  it("the walkthrough files are short, plain and have no em dashes", () => {
    for (const [n, text] of Object.entries(LOCAL_SKILL_FILES)) {
      expect(text.split("\n").length, n).toBeLessThan(200);
      expect(text, n).not.toContain("—");
    }
  });
  it("SKILL.md points at each walkthrough file and the learned file", () => {
    for (const n of ["first-run.md", "links.md", "reference-copy.md", "voice-over.md", "_learned/<brand-slug>.md"]) expect(LOCAL_SKILL_MD).toContain(n);
    expect(LOCAL_SKILL_MD).toMatch(/description: .*check my notes/);
  });
});
