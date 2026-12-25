/**
 * Server side only: which Meta permissions one organization is asked for. The list of organizations
 * is read from META_EXTRA_SCOPE_WORKSPACE_IDS, which is not a NEXT_PUBLIC variable, so client
 * components take the resulting permissions as a prop instead of calling this.
 */
import { metaScopes } from "./meta-scopes";

/** The organizations (workspace ids) the optional permissions apply to, comma separated. */
export function extraScopeWorkspaceIds(env: Record<string, string | undefined> = process.env): Set<string> {
  return new Set((env.META_EXTRA_SCOPE_WORKSPACE_IDS ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean));
}

/** The permissions to ask for when connecting a brand of this organization. */
export function metaScopesForWorkspace(workspaceId: string): string[] {
  return metaScopes(extraScopeWorkspaceIds().has(workspaceId.toLowerCase()));
}
