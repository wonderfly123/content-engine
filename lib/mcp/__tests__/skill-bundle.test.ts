import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { SKILL_DEFAULTS } from "@/lib/editor/skill-defaults.generated";
import { LOCAL_SKILL_FILES, LOCAL_SKILL_MD, LOCAL_SKILL_SCRIPTS, SKILL_SCRIPTS } from "@/lib/editor/skill-scripts.generated";

const state = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/editor/skill-store", () => ({
  currentSkillFiles: async () => {
    if (state.fail) throw new Error("no database");
    return { ...SKILL_DEFAULTS, "captions.md": "edited captions" };
  },
}));

import { buildSkillBundle, modeFor, skillArchive } from "../skill-bundle";
import { isSafeTarPath, tarBuffer, tarGz } from "../tar";

interface Parsed {
  name: string;
  size: number;
  mode: number;
  content: string;
}

/** Reads a ustar archive back, checking each header's checksum on the way. */
function parseTar(buf: Buffer): Parsed[] {
  const out: Parsed[] = [];
  for (let at = 0; at + 512 <= buf.length; ) {
    const h = buf.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    const text = (from: number, len: number) => h.toString("utf8", from, from + len).replace(/\0.*$/s, "");
    const stored = parseInt(text(148, 8).trim(), 8);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    expect(sum).toBe(stored);
    expect(text(257, 5)).toBe("ustar");
    const prefix = text(345, 155);
    const size = parseInt(text(124, 12), 8);
    out.push({ name: prefix ? `${prefix}/${text(0, 100)}` : text(0, 100), size, mode: parseInt(text(100, 8), 8), content: buf.toString("utf8", at + 512, at + 512 + size) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

describe("tar writer", () => {
  it("round-trips names, sizes, content and modes", () => {
    const entries = [
      { path: "a.txt", content: "hello", mode: 0o644 },
      { path: "scripts/run.sh", content: "#!/bin/bash\necho héllo\n", mode: 0o755 },
      { path: "empty.md", content: "", mode: 0o644 },
      { path: "big.md", content: "x".repeat(1500), mode: 0o644 },
    ];
    const parsed = parseTar(gunzipSync(tarGz(entries)));
    expect(parsed.map((p) => p.name)).toEqual(entries.map((e) => e.path));
    expect(parsed.map((p) => p.size)).toEqual(entries.map((e) => Buffer.byteLength(e.content)));
    expect(parsed.map((p) => p.content)).toEqual(entries.map((e) => e.content));
    expect(parsed.map((p) => p.mode)).toEqual([0o644, 0o755, 0o644, 0o644]);
  });
  it("splits a long path into prefix and name", () => {
    const p = `${"d".repeat(60)}/${"e".repeat(60)}/${"f".repeat(60)}.md`;
    expect(parseTar(tarBuffer([{ path: p, content: "x", mode: 0o644 }]))[0].name).toBe(p);
  });
  it("rejects paths that could escape the folder, and duplicates", () => {
    for (const bad of ["../x", "a/../x", "/etc/passwd", "a//b", "./a", "a\\b", "", "a/.."]) {
      expect(isSafeTarPath(bad), bad).toBe(false);
      expect(() => tarBuffer([{ path: bad, content: "x", mode: 0o644 }]), bad).toThrow();
    }
    expect(() => tarBuffer([{ path: "a", content: "x", mode: 0o644 }, { path: "a", content: "y", mode: 0o644 }])).toThrow(/Duplicate/);
  });
});

describe("skill bundle", () => {
  it("has the local skill, the guide and the scripts", async () => {
    const files = await buildSkillBundle();
    expect(files["SKILL.md"]).toBe(LOCAL_SKILL_MD);
    for (const name of ["first-run.md", "links.md", "reference-copy.md", "voice-over.md", "editing.md", "upload.md", "revisions.md", "library.md"]) expect(files[name], name).toBe(LOCAL_SKILL_FILES[name]);
    expect(files["guide/SKILL.md"]).toBe(SKILL_DEFAULTS["SKILL.md"]);
    expect(files["guide/captions.md"]).toBe("edited captions");
    expect(files["guide/profiles/build.md"]).toBe(SKILL_DEFAULTS["profiles/build.md"]);
    for (const [name, text] of Object.entries(SKILL_SCRIPTS)) expect(files[`scripts/${name}`]).toBe(text);
    expect(Object.keys(files).every(isSafeTarPath)).toBe(true);
  });
  it("carries the media drive script, executable, and no credential anywhere", async () => {
    const files = await buildSkillBundle();
    expect(files["scripts/media-drive.sh"]).toBe(LOCAL_SKILL_SCRIPTS["media-drive.sh"]);
    const parsed = parseTar(gunzipSync(await skillArchive()));
    expect(parsed.find((p) => p.name === "scripts/media-drive.sh")?.mode).toBe(0o755);
    for (const [name, content] of Object.entries(files)) expect(content, name).not.toMatch(/(access[_-]?key[_-]?id|secret[_-]?access[_-]?key)\s*[=:]\s*["']?[A-Za-z0-9+\/]{16,}/i);
  });
  it("falls back to the bundled guide when the saved versions can't be read", async () => {
    state.fail = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await buildSkillBundle())["guide/captions.md"]).toBe(SKILL_DEFAULTS["captions.md"]);
    state.fail = false;
  });
  it("packs into an archive that unpacks to the same files, scripts executable", async () => {
    const files = await buildSkillBundle();
    const parsed = parseTar(gunzipSync(await skillArchive()));
    expect(Object.fromEntries(parsed.map((p) => [p.name, p.content]))).toEqual(files);
    for (const p of parsed) expect(p.mode, p.name).toBe(modeFor(p.name));
    expect(parsed.filter((p) => p.mode === 0o755).every((p) => p.name.startsWith("scripts/"))).toBe(true);
    expect(parsed.some((p) => p.mode === 0o755)).toBe(true);
    expect(parsed.map((p) => p.name)).toEqual(expect.arrayContaining(["SKILL.md", "first-run.md", "links.md", "reference-copy.md", "voice-over.md", "editing.md", "upload.md", "revisions.md", "library.md"]));
  });
});
