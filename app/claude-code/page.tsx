import { tryWorkspace } from "@/lib/auth/workspace";
import { ClaudeSettings } from "@/components/claude-code/claude-settings";
import { SITE } from "@/lib/site";
import { createSkillToken, SKILL_PAGE_LINK_TTL_MS } from "@/lib/mcp/skill-token";

export const dynamic = "force-dynamic";

/** The Claude connector: the two setup cards, then the Claude app connector and what Claude may do. Signed-in organization members only. */
export default async function ClaudeCodePage() {
  const workspace = await tryWorkspace().catch(() => null);

  // The one-day skill download link for the setup message (made here: the token code is server-only).
  // The user id is the one the MCP tools see (ctx.user.userId comes from the same getAccess()).
  let skillUrl: string | null = null;
  if (workspace) {
    try {
      const { token } = createSkillToken(workspace.user.userId, Date.now(), undefined, SKILL_PAGE_LINK_TTL_MS);
      skillUrl = `https://${SITE.appHost}/api/mcp/skill?token=${token}`;
    } catch {
      // TOKEN_ENCRYPTION_KEY is not set: the message falls back to get_editor_setup.
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Claude connector</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Videos are edited by Claude Code on your own computer. Set it up once; it takes about five minutes.
        </p>
      </div>
      {workspace ? (
        <ClaudeSettings connectorUrl={`https://${SITE.appHost}/api/mcp`} appHost={SITE.appHost} skillUrl={skillUrl} />
      ) : (
        <p className="text-sm text-muted-foreground">Sign in to set up the Claude connector.</p>
      )}
    </div>
  );
}
