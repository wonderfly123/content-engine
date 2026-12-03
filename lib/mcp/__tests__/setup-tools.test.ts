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
      next: string[];
    };
    expect(out.skill).toMatchObject({ name: "nekter-editor", installDir: "~/.claude/skills/nekter-editor" });
    expect(out.skill.downloadUrl).toMatch(/^https:\/\/app\.nekter\.io\/api\/mcp\/skill\?token=[A-Za-z0-9_-]{43}$/);
    expect(new Date(out.skill.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(out.install[1]).toContain(out.skill.downloadUrl);
    expect(out.install[1]).toContain("tar -xz");
    const names = out.dependencies.map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(["ffmpeg and ffprobe", "numpy", "faster-whisper", "yt-dlp", "curl"]));
    const ytdlp = out.dependencies.find((d) => d.name === "yt-dlp")!;
    expect(ytdlp.why).toMatch(/Optional like faster-whisper/);
    expect(ytdlp.check).toContain("yt-dlp --version");
    expect(ytdlp.installMac).toEqual(["brew install yt-dlp"]);
    expect(ytdlp.installDebian).toEqual(['"$HOME/.cache/nekter/venv/bin/pip" install yt-dlp']);
    expect(out.next.join(" ")).toContain("first-run.md");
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
  it("names the host, the user-scope command and the four steps", () => {
    const p = setupPrompt("app.nekter.io");
    expect(p).toContain("claude mcp add --transport http --scope user nekter https://app.nekter.io/api/mcp");
    // Claude starts the sign-in itself: login in the shell, the printed link as a fallback, then confirm.
    expect(p).toContain("run `claude mcp login nekter` in the shell");
    expect(p).toContain("If the browser didn't open, visit: <url>");
    expect(p).toContain("sign in with Google and press Approve");
    expect(p).toContain("run `claude mcp get nekter` and check it says Connected");
    // A running session never lists a newly added server: start a new session and paste again; /mcp is only the fallback.
    expect(p).toContain("start a new session and paste this whole message again");
    expect(p).toContain("Only if the login command is missing or fails, tell me to type /mcp, choose nekter and Authenticate");
    expect(p).toContain("run `claude`, and use /mcp there");
    expect(p).not.toContain("tell me to type /mcp, choose nekter and sign in");
    expect(addConnectorCommand("h")).toBe("claude mcp add --transport http --scope user nekter https://h/api/mcp");
    expect(p).toMatch(/^Set up Nekter for me\./);
    for (const s of ["1. ", "2. ", "3. ", "4. ", "get_editor_setup", "whoami and list_brands"]) expect(p).toContain(s);
    expect(p).toContain("4. Read ~/.claude/skills/nekter-editor/first-run.md and take me through it, starting now.");
    expect(p.split("\n").length).toBeLessThanOrEqual(14);
  });
});
