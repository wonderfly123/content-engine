import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { describe, expect, it } from "vitest";
import { allTools } from "../tools";
import { musicFileName } from "../edit-brief";
import { addConnectorCommand, setupPrompt } from "../setup-prompt";
import { DEPENDENCIES, getEditBrief, getEditorSetup, VERIFY } from "../tools/setup";

describe("setup tools", () => {
  it("are registered behind the reels switch, read only", () => {
    for (const t of [getEditorSetup, getEditBrief]) {
      expect(allTools.some((x) => x.name === t.name)).toBe(true);
      expect(t.feature).toBe("reels");
      expect(t.mode).toBe("read");
    }
    expect(getEditorSetup.brandScoped).toBe(false);
    expect(getEditBrief.brandScoped).toBe(true);
    expect(getEditBrief.input).toHaveProperty("brand");
    expect(getEditBrief.input).toHaveProperty("request");
  });
  it("get_editor_setup gives a fresh link, install steps, checked dependencies and verify commands", async () => {
    process.env.TOKEN_ENCRYPTION_KEY ??= "0".repeat(64);
    const out = (await getEditorSetup.handler({}, { user: { userId: "11111111-2222-4333-8444-555555555555" }, workspaceId: "w", role: "owner", level: "read" } as never)) as {
      skill: { name: string; installDir: string; downloadUrl: string; expiresAt: string };
      install: string[];
      dependencies: typeof DEPENDENCIES;
    };
    expect(out.skill).toMatchObject({ name: "nekter-editor", installDir: "~/.claude/skills/nekter-editor" });
    expect(out.skill.downloadUrl).toMatch(/^https:\/\/app\.nekter\.io\/api\/mcp\/skill\?token=[A-Za-z0-9_-]{43}$/);
    expect(new Date(out.skill.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(out.install[1]).toContain(out.skill.downloadUrl);
    expect(out.install[1]).toContain("tar -xz");
    const names = out.dependencies.map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(["ffmpeg and ffprobe", "numpy", "faster-whisper", "curl"]));
    for (const d of out.dependencies) expect(d.windows).toMatch(/WSL/);
    const ffmpeg = DEPENDENCIES[0];
    for (const needle of ["libx264", "tile", "sidechaincompress"]) expect(ffmpeg.check).toContain(needle);
    expect(VERIFY.length).toBeGreaterThan(1);
  });
});

describe("edit brief music names", () => {
  it("follow the worker's NN-title.ext rule", () => {
    expect(musicFileName(3, "Summer Days!", "https://r2/x/abc.mp3?sig=1")).toBe("03-summer-days.mp3");
    expect(musicFileName(12, "Café Ñandú", "https://r2/x/abc.M4A?sig=1")).toBe("12-cafe-nandu.m4a");
    expect(musicFileName(1, "???", "https://r2/x/abc?sig=1")).toBe("01-track.mp3");
    expect(musicFileName(1, "a".repeat(80), "https://r2/x/a.wav")).toBe(`01-${"a".repeat(50)}.wav`);
  });
});

describe("setup prompt", () => {
  it("names the host, the user-scope command and the three steps", () => {
    const p = setupPrompt("app.nekter.io");
    expect(p).toContain("claude mcp add --transport http --scope user nekter https://app.nekter.io/api/mcp");
    // A running session never lists a newly added server: the prompt says to reopen Claude, and the desktop fallback.
    expect(p).toContain("if nekter is not listed, tell me to quit and reopen Claude and start a new session");
    expect(p).toContain("run `claude`, and use /mcp there");
    expect(p).not.toContain("restart Claude Code");
    expect(addConnectorCommand("h")).toBe("claude mcp add --transport http --scope user nekter https://h/api/mcp");
    expect(p).toMatch(/^Set up Nekter for me\./);
    for (const s of ["1. ", "2. ", "3. ", "get_editor_setup", "whoami and list_brands"]) expect(p).toContain(s);
  });
});
