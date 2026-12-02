/** The block Settings > Claude gives a person to paste into Claude Code. Pure; safe to import from client code. */

/** The Claude Code command that adds the connector for every project the person works in. */
export const addConnectorCommand = (appHost: string) => `claude mcp add --transport http --scope user nekter https://${appHost}/api/mcp`;

export function setupPrompt(appHost: string): string {
  return [
    "Set up Nekter for me.",
    "",
    "1. If you do not have Nekter tools yet (tool names starting with mcp__nekter__), run this in the shell:",
    `   ${addConnectorCommand(appHost)}`,
    "   Then tell me to type /mcp, choose nekter and sign in (and to restart Claude Code first if nekter is not listed), and to paste this whole message again afterwards. Stop there.",
    "",
    "2. If you do have them, call the nekter get_editor_setup tool and follow what it returns: install the nekter-editor skill, check the video tools it needs, and ask me before installing anything that is missing.",
    "",
    "3. Finish by calling whoami and list_brands, and tell me which brands I can work on and what is switched on for each.",
  ].join("\n");
}
