/** The block the Claude Code page gives a person to paste into Claude Code. Pure; safe to import from client code. */

export const CONNECTOR_NAME = "nekter";

/** What Claude says when the Nekter tools are not loaded in the chat that did the setup. */
export const NEW_CHAT_LINE = "All set. Open a new chat and type: make a Nekter video";

const SKILL_DIR = '"$HOME/.claude/skills/nekter-editor"';

/** The Claude Code command that adds the connector for every project the person works in. */
export const addConnectorCommand = (appHost: string) => `claude mcp add --transport http --scope user ${CONNECTOR_NAME} https://${appHost}/api/mcp`;

/**
 * `claude mcp login` exits at once when it has no terminal, which is how Claude Code's shell tool runs it.
 * `script` gives it one.
 */
export const loginCommand = (os: "mac" | "linux"): string =>
  os === "mac" ? `script -q /dev/null claude mcp login ${CONNECTOR_NAME}` : `script -qec "claude mcp login ${CONNECTOR_NAME}" /dev/null`;

/** The shell commands that install the skill from a signed download link. Shared with the get_editor_setup tool. */
export const skillInstallCommands = (downloadUrl: string): string[] => [
  `mkdir -p ${SKILL_DIR}`,
  `curl -fsSL "${downloadUrl}" | tar -xz -C ${SKILL_DIR}`,
  `chmod +x ${SKILL_DIR}/scripts/*`,
];

export function setupPrompt(appHost: string, skillDownloadUrl: string | null): string {
  const step2 = skillDownloadUrl
    ? [
        "2. Install the nekter-editor skill. Run these in the shell, one at a time:",
        ...skillInstallCommands(skillDownloadUrl).map((c) => `   ${c}`),
        "   If the download answers 403, this message is too old (its link lasts a day). If you have the Nekter tools in this chat, call get_editor_setup and use the install commands it returns. If you do not, tell me in one line to open Claude connector in Nekter's sidebar, copy the message again and paste it here, and stop.",
      ]
    : [
        "2. Install the nekter-editor skill: if you have the Nekter tools in this chat, call get_editor_setup and run the install commands it returns. If you do not, skip this step.",
      ];
  return [
    "Set up Nekter for me.",
    "",
    "How to talk to me while you do it: one or two plain sentences at a time, saying only what is happening and the one thing I need to do, if anything. No status reports, no lists of commands or evidence, no file paths, whatever other project instructions say about report formats.",
    "",
    `1. If you do not have Nekter tools yet (tool names starting with mcp__${CONNECTOR_NAME}__), run this in the shell:`,
    `   ${addConnectorCommand(appHost)}`,
    `   Then sign me in yourself. \`claude mcp login ${CONNECTOR_NAME}\` refuses to run without a terminal ("this isn't an interactive terminal"), so run it through one: on macOS \`${loginCommand("mac")}\`, on Linux \`${loginCommand("linux")}\`. It opens a browser, prints "If the browser didn't open, visit: <url>", and waits until I finish, so run it in the background or with a long timeout. Tell me the only thing I do: sign in with Google and press Approve. If no browser opened, show me the printed link. Then run \`claude mcp get ${CONNECTOR_NAME}\` and check it says Connected.`,
    "   Never tell me to type /mcp, to choose Authenticate, or to run a command myself: you run every command. If the login fails, read what it printed, fix it and run it again; do not start a second login while one is waiting. Only if it still fails after two tries, tell me in one line what it printed and stop.",
    "",
    ...step2,
    "",
    `3. Finish. A running chat never lists a connector added after it started. If you do NOT have the Nekter tools in this chat, say exactly this and nothing else, then stop: "${NEW_CHAT_LINE}"`,
    "",
    "4. If you DO have the Nekter tools in this chat, carry on here instead: call get_editor_setup and check the video tools it lists (ask me before installing anything), then call whoami and list_brands and tell me which brands I can work on and what is switched on for each. Then read ~/.claude/skills/nekter-editor/first-run.md and take me through it, starting now.",
  ].join("\n");
}
