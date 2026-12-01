/**
 * Event name cleanup for the importer. NEW events may get a cleaned name, but only through a reviewed map: the dry run
 * suggests (`--suggest-names`), `--write-name-map` writes the suggestions into the brand's config as `eventNames`
 * ("folder name": "cleaned name"), the owner edits that file, and `--execute` applies exactly the entries present.
 * Nothing is renamed by AI unreviewed, and an event that already exists is never renamed. Pure.
 */
import { norm } from "./config";

export interface NameSuggestion {
  /** The name from the folder. */
  from: string;
  /** The cleaned name. */
  to: string;
  reason: string;
  source: "ai" | "local";
}

/** Suggestions for the names that would change, leaving out those already in the map. */
export function proposeMap(suggestions: readonly NameSuggestion[], existing: ReadonlyMap<string, string>): NameSuggestion[] {
  return suggestions.filter((s) => s.to && s.to !== s.from && !existing.has(norm(s.from)));
}

/** The config JSON with the proposed entries added to `eventNames` (existing entries and every other key kept as they are). */
export function mergeNameMap(config: Record<string, unknown>, proposed: readonly NameSuggestion[]): Record<string, unknown> {
  const current = (typeof config.eventNames === "object" && config.eventNames !== null ? config.eventNames : {}) as Record<string, string>;
  const next = { ...current };
  for (const p of proposed) if (!(p.from in next)) next[p.from] = p.to;
  return { ...config, eventNames: next };
}

export function formatSuggestions(all: readonly NameSuggestion[], newCount: number): string {
  const changed = all.filter((s) => s.to !== s.from);
  const lines = [`Event names (${newCount} new): ${changed.length} would be cleaned, ${all.length - changed.length} are fine as they are.`];
  for (const s of changed) lines.push(`  ${s.from}  ->  ${s.to}${s.reason ? `   (${s.reason}; ${s.source === "ai" ? "AI" : "local tidy"})` : ""}`);
  return lines.join("\n");
}
