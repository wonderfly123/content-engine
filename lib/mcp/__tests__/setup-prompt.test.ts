import { describe, expect, it } from "vitest";
import { addConnectorCommand, loginCommand, NEW_CHAT_LINE, setupPrompt, skillInstallCommands } from "../setup-prompt";

const host = "app.nekter.io";
const url = "https://app.nekter.io/api/mcp/skill?token=AAAA";

describe("setup prompt", () => {
  it("has the connector command and the login steps", () => {
    const p = setupPrompt(host, url);
    expect(p).toMatch(/^Set up Nekter for me\./);
    expect(addConnectorCommand("h")).toBe("claude mcp add --transport http --scope user nekter https://h/api/mcp");
    expect(p).toContain(addConnectorCommand(host));
    expect(p).toContain("mcp__nekter__");
    expect(p).toContain("claude mcp get nekter");
    expect(p).toContain("sign in with Google and press Approve");
  });
  it("signs the person in itself through a terminal and never sends them to /mcp", () => {
    const p = setupPrompt(host, url);
    expect(loginCommand("mac")).toBe("script -q /dev/null claude mcp login nekter");
    expect(loginCommand("linux")).toBe('script -qec "claude mcp login nekter" /dev/null');
    expect(p).toContain(loginCommand("mac"));
    expect(p).toContain(loginCommand("linux"));
    expect(p).toContain("Never tell me to type /mcp");
  });
  it("contains the link and its install commands when given one", () => {
    const p = setupPrompt(host, url);
    for (const c of skillInstallCommands(url)) expect(p).toContain(c);
    expect(p).toContain("Claude connector in Nekter's sidebar");
    expect(skillInstallCommands(url)).toEqual([
      'mkdir -p "$HOME/.claude/skills/nekter-editor"',
      `curl -fsSL "${url}" | tar -xz -C "$HOME/.claude/skills/nekter-editor"`,
      'chmod +x "$HOME/.claude/skills/nekter-editor"/scripts/*',
    ]);
  });
  it("falls back to get_editor_setup without a link", () => {
    const p = setupPrompt(host, null);
    expect(p).not.toContain("curl");
    expect(p).toContain("call get_editor_setup");
  });
  it("ends in the new-chat line and does not ask for a second paste", () => {
    const p = setupPrompt(host, url);
    expect(p).toContain(`"${NEW_CHAT_LINE}"`);
    expect(NEW_CHAT_LINE).toBe("All set. Open a new chat and type: make a Nekter video");
    expect(p).not.toContain("paste this whole message again");
    expect(p).not.toContain("paste it once more");
    expect(p.match(/type \/mcp/g)?.length ?? 0).toBe(1);
    expect(p).toContain("whoami and list_brands");
    expect(p).toContain("~/.claude/skills/nekter-editor/first-run.md");
  });
});
