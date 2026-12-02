/**
 * Re-tagging an asset that is already in the library: which assets to look at again, and which columns the new
 * answer may overwrite. A re-tag NEVER touches picked_at, the event or its facts, and never overwrites something a
 * person edited since the AI wrote it: the AI's own words are kept in ai_json (title, caption, aiTags, usability),
 * so a column that still equals them is the AI's and may be replaced, and a column that differs was edited by hand.
 * An asset tagged before those words were kept (legacy) is treated as the AI's, since only the import had touched it.
 * Pure.
 */
import type { AssetAiMeta } from "@/lib/db/types";
import { currentAttributeTags, keepEditedAttributes } from "./attributes";
import { buildTags, tagColumns, type KeptMeta, type TagEvent, type TagRecord, type TagUsage } from "./tagging";
import { tagVersion } from "./tag-prompt";
import type { TagVocabulary } from "./tag-vocabulary";

export interface RetagRow {
  id: string;
  kind: string;
  label: string;
  description: string | null;
  tags: string[];
  usabilityStatus: string | null;
  usabilityScore: number | null;
  aiJson: AssetAiMeta | null;
  sourcePath: string | null;
  eventName: string | null;
  eventMonth: string | null;
  /** The event's client, type and notes: what the tagger is told about the shoot (lib/assets/tagging.ts TagEvent). */
  eventClient?: string | null;
  eventType?: string | null;
  eventNotes?: string | null;
  /** events, finished_edits or brand_kit: a finished video is told it is an edit of several shots. */
  section?: string | null;
}

/** What the tagger is told about a row's event; null when it has none. */
export function tagEventOf(row: Pick<RetagRow, "eventName" | "eventMonth" | "eventClient" | "eventType" | "eventNotes">): TagEvent | null {
  return row.eventName ? { name: row.eventName, month: row.eventMonth, client: row.eventClient ?? null, eventType: row.eventType ?? null, notes: row.eventNotes ?? null } : null;
}

/** The tag the first version of finished filing added; it is dropped from every tagging (the Finished badge says it). */
const LEGACY_FINISHED_TAG = "finished-cut";

/**
 * The tags that are a person's, which a re-tag keeps: the ones the person chose on purpose (ai_json.userTags), and every
 * tag that is neither the event lead, nor one the AI gave, nor one of the shot attributes (those come from the answer).
 * An asset the AI never described (`ai` null, e.g. its tagging failed) has no AI tags at all, so every tag past the
 * lead is the person's (a batch tag picked at upload). A legacy asset described before the AI's tags were recorded
 * (`ai` without aiTags) is treated as all the AI's, since only the import had touched it.
 */
export function ownTags(existing: readonly string[], lead: readonly string[], ai: AssetAiMeta | null): string[] {
  const leads = new Set(lead);
  if (!ai) return existing.filter((t) => !leads.has(t) && t !== LEGACY_FINISHED_TAG);
  // A finished video filed before it was tagged: its tags were inherited from its clips and the event, so they are the person's side.
  if (!ai.aiTags && ai.finishedFrom) return existing.filter((t) => !leads.has(t) && t !== LEGACY_FINISHED_TAG);
  const aiTags = new Set(ai.aiTags ?? existing);
  const chosen = new Set(ai.userTags ?? []);
  const attributes = new Set(currentAttributeTags(ai));
  return existing.filter((t) => t !== LEGACY_FINISHED_TAG && !leads.has(t) && (chosen.has(t) || (!aiTags.has(t) && !attributes.has(t))));
}

/** The meta a fresh tagging carries over from the old one: the person's chosen tags and hand-set attributes. */
export function keptMeta(own: readonly string[], ai: AssetAiMeta | null): KeptMeta {
  // Everything `own` holds is the person's; remembering it keeps it even if a later answer contains the same word.
  return { userTags: own.length ? [...own] : undefined, editedFields: ai?.editedFields?.length ? ai.editedFields : undefined, finishedFrom: ai?.finishedFrom };
}

/** True when the column still holds what the AI wrote (or there is no record of what it wrote). */
const unedited = (current: unknown, snapshot: unknown): boolean => snapshot === undefined || snapshot === null || current === snapshot;

/** The columns a re-tag sets; picked_at, event_id and the event's facts are never among them. */
export function retagColumns(row: RetagRow, record: TagRecord, usage: TagUsage, opts: { vocabulary: TagVocabulary; sheet: boolean; now?: Date; /** The leading tags when not the event (an uploaded clip's project). */ lead?: string[] }) {
  const lead = opts.lead ?? [row.eventName, row.eventMonth].filter((x): x is string => !!x);
  const ai = row.aiJson;
  // Shot attributes a person set by hand stay as they set them; everything else comes from the new answer.
  const kept = keepEditedAttributes(ai, record);
  const own = ownTags(row.tags, lead, ai);
  const tags = buildTags(lead, kept, own);
  const fresh = tagColumns(kept, usage, { sheet: opts.sheet, fallbackLabel: row.label, tags, now: opts.now, vocabulary: opts.vocabulary, keep: keptMeta(own, ai) });
  const set: Record<string, unknown> = { tags, taggedAt: fresh.taggedAt, aiJson: fresh.aiJson, describeStatus: fresh.describeStatus, describeError: null };
  // The event's name stands in as a title until the AI names the file, so it counts as unedited too.
  if (unedited(row.label, ai?.title) || row.label === row.eventName || row.label === "") set.label = fresh.label;
  if (unedited(row.description, ai?.caption) || !row.description) set.description = fresh.description;
  if (unedited(row.usabilityStatus, ai?.usabilityStatus) && unedited(row.usabilityScore, ai?.usabilityScore)) {
    set.usabilityStatus = fresh.usabilityStatus;
    set.usabilityScore = fresh.usabilityScore;
  }
  return set;
}

export interface RetagOptions {
  vocabulary: TagVocabulary;
  /** Only assets whose imported path starts with this (the top-level folder prefix, "2026-"). */
  onlyPrefix?: string;
  /** At most this many to re-tag (0 or absent = all). */
  limit?: number;
}

export type RetagSkip = "current" | "not_selected" | "no_picture";

/** Imported photos and videos (graphics too; never logos or audio), in path order, minus those tagged by the current prompt and list. */
export function planRetag(rows: readonly RetagRow[], opts: RetagOptions): { todo: RetagRow[]; skipped: Record<RetagSkip, number> } {
  const version = tagVersion(opts.vocabulary);
  const skipped: Record<RetagSkip, number> = { current: 0, not_selected: 0, no_picture: 0 };
  const todo: RetagRow[] = [];
  for (const r of [...rows].sort((a, b) => ((a.sourcePath ?? "") < (b.sourcePath ?? "") ? -1 : 1))) {
    if (!r.sourcePath || (opts.onlyPrefix && !r.sourcePath.startsWith(opts.onlyPrefix))) skipped.not_selected++;
    else if (!["image", "video", "graphic"].includes(r.kind)) skipped.no_picture++;
    else if (r.aiJson?.promptVersion === version) skipped.current++;
    else if (opts.limit && opts.limit > 0 && todo.length >= opts.limit) skipped.not_selected++;
    else todo.push(r);
  }
  return { todo, skipped };
}
