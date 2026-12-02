/**
 * The asset page's tag list, split the way the page shows it, and put back together for saving. Pure, no React.
 *
 *   lead   the event's name and its month: shown in the Event field, never as chips, always first when saved
 *   attr   the tags that stand for the shot dropdowns (Shot, Camera, Setting, People, Time of day): never chips either
 *   picked tags from the brand's fixed list: the tag picker
 *   other  anything else already on the asset (an old free-typed tag): shown in a small row that can only remove
 */
import { currentAttributeTags } from "./attributes";
import type { AssetAiMeta } from "@/lib/db/types";

export interface TagSplit {
  lead: string[];
  attr: string[];
  picked: string[];
  other: string[];
}

export function splitTags(tags: readonly string[], event: { name?: string | null; month?: string | null }, ai: AssetAiMeta | null | undefined, vocabulary: ReadonlySet<string>): TagSplit {
  const name = event.name?.trim().toLowerCase();
  const attrTags = new Set(currentAttributeTags(ai));
  const out: TagSplit = { lead: [], attr: [], picked: [], other: [] };
  for (const t of tags) {
    if ((name && t.toLowerCase() === name) || (event.month && t === event.month)) out.lead.push(t);
    else if (attrTags.has(t)) out.attr.push(t);
    else if (vocabulary.has(t)) out.picked.push(t);
    else out.other.push(t);
  }
  return out;
}

/** The tag list to save: event and month first, then the person's picks, the leftovers, and the attribute tags as they are. */
export const joinTags = (s: TagSplit): string[] => [...new Set([...s.lead, ...s.picked, ...s.other, ...s.attr])].slice(0, 32);
