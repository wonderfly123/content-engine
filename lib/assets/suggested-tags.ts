/** What the AI says the tag list is missing, counted over a brand's assets (read-only; see scripts/suggested-tags.ts). Pure. */
import type { AssetAiMeta } from "@/lib/db/types";

export function countSuggested(rows: ReadonlyArray<{ aiJson: AssetAiMeta | null }>, top = 30): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const r of rows) for (const t of new Set(r.aiJson?.suggestedTags ?? [])) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1)).slice(0, top);
}
