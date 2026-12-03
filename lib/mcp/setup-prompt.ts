/** The block Settings > Claude gives a person to paste into Claude Code. Pure; safe to import from client code. */

/** The Claude Code command that adds the connector for every project the person works in. */
export const addConnectorCommand = (appHost: string) => `claude mcp add --transport http --scope user nekter https://${appHost}/api/mcp`;

export function setupPrompt(appHost: string): string {
  return [
    "Set up Nekter for me.",
    "",
    "1. If you do not have Nekter tools yet (tool names starting with mcp__nekter__), run this in the shell:",
    `   ${addConnectorCommand(appHost)}`,
    "   Then run `claude mcp login nekter` in the shell. It opens a browser, prints \"If the browser didn't open, visit: <url>\", and waits until I finish, so give it a few minutes (run it in the background or with a long timeout). Tell me the only thing I do: sign in with Google and press Approve. If no browser opened, show me the printed link. Then run `claude mcp get nekter` and check it says Connected.",
    "   A running session never lists a server added after it started. If the nekter tools are still not available here once it is connected, tell me to start a new session and paste this whole message again. Only if the login command is missing or fails, tell me to type /mcp, choose nekter and Authenticate (in the desktop app, open a terminal, run `claude`, and use /mcp there). Stop there.",
    "",
    "2. If you do have them, call the nekter get_editor_setup tool and follow what it returns: install the nekter-editor skill, check the video tools it needs, and ask me before installing anything that is missing.",
    "",
    "3. Then call whoami and list_brands, and tell me which brands I can work on and what is switched on for each.",
    "",
    "4. Read ~/.claude/skills/nekter-editor/first-run.md and take me through it, starting now.",
  ].join("\n");
}
