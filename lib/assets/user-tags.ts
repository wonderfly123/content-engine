/**
 * The tags a person added by hand are kept in the asset's ai_json (`userTags`), so a later "Tag again"
 * keeps them. Shared by the asset editor's save (PATCH /api/assets/[id]) and the connector's update_asset.
 */
import type { assets } from "@/lib/db/schema";

/** Records the tags a person added as theirs (ai_json.userTags), and forgets the ones they took off. */
export function patchUserTags(ai: NonNullable<(typeof assets.$inferSelect)["aiJson"]>, before: readonly string[], sent: readonly string[], final: readonly string[]) {
  const added = sent.filter((t) => !before.includes(t));
  const kept = [...new Set([...(ai.userTags ?? []), ...added])].filter((t) => final.includes(t));
  const { userTags: _old, ...rest } = ai;
  return kept.length ? { ...rest, userTags: kept } : rest;
}
