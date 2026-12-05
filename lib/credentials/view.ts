/**
 * The caller's connections, shaped for the Connections card. Holds statuses only, never a key.
 * Returns null when the caller has no workspace of their own to run (no workspace, or staff only):
 * the workspace's keys are the owner's business.
 */
import { tryOwner } from "@/lib/auth/workspace";
import { platformCovers } from "./platform";
import { listCredentials, PROVIDER_INFO } from "./store";

/** Shown on the Anthropic connection in place of a warning while the platform key covers this workspace. */
export const PLATFORM_COVERED_NOTE = "Tagging and brand setup are covered by Nekter. Add your own key to use Chats.";

export interface ConnectionView {
  canEdit: boolean;
  /** Required services that are not connected, or connected but failing. */
  needsAttention: Array<{ provider: string; name: string; reason: "missing" | "failing" }>;
  items: Array<{
    provider: string;
    name: string;
    usedFor: string;
    required: boolean;
    getKeyUrl: string;
    steps: string[];
    connected: boolean;
    status: "ok" | "failing" | null;
    lastCheckError: string | null;
    /** A calm line in place of a warning (the platform key covers a missing Anthropic key), else null. */
    note: string | null;
  }>;
  /** True while Nekter covers the small AI jobs because the workspace has no Anthropic key. Never says more. */
  coveredByPlatform: boolean;
}

export async function connectionsForCaller(): Promise<ConnectionView | null> {
  const access = await tryOwner();
  if (!access) return null;
  const items = (await listCredentials(access.workspaceId)).map((c) => ({
    provider: c.provider,
    ...PROVIDER_INFO[c.provider],
    connected: c.connected,
    status: c.status,
    lastCheckError: c.lastCheckError,
    note: null as string | null,
  }));
  const anthropic = items.find((i) => i.provider === "anthropic");
  const coveredByPlatform = Boolean(anthropic && !anthropic.connected) && (await platformCovers(access.workspaceId, "asset_tagging").catch(() => false));
  if (anthropic && coveredByPlatform) anthropic.note = PLATFORM_COVERED_NOTE;
  const needsAttention: ConnectionView["needsAttention"] = [];
  for (const i of items) {
    if (i.connected && i.status === "failing") needsAttention.push({ provider: i.provider, name: i.name, reason: "failing" });
    else if (!i.connected && i.required && !(coveredByPlatform && i.provider === "anthropic")) needsAttention.push({ provider: i.provider, name: i.name, reason: "missing" });
  }
  return { canEdit: access.role === "organization_admin", items, needsAttention, coveredByPlatform };
}
