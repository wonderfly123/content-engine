/**
 * How a shot was made: framing, camera movement, setting, people and time of day. The AI answers each from a fixed
 * list (the tagging tool's enums, lib/assets/tagging.ts); a person can change them on the asset page. Each value also
 * lives in the asset's `tags` as a plain word ("wide", "indoor", "small group") so search and filters see it.
 * Pure and free of server imports, so the browser can use it too.
 */
import type { AssetAiMeta } from "@/lib/db/types";

export const SHOT_TYPES = ["wide", "medium", "close", "detail", "overhead", "pov", "aerial", "other"] as const;
export const MOTIONS = ["static", "pan", "tracking", "handheld", "other"] as const;
export const SETTINGS = ["indoor", "outdoor", "unclear"] as const;
export const PEOPLE = ["none", "one", "small_group", "crowd"] as const;
export const TIMES_OF_DAY = ["day", "golden_hour", "night", "unclear"] as const;

export type AttributeKey = "shotType" | "motion" | "setting" | "people" | "timeOfDay";
export const ATTRIBUTE_KEYS: readonly AttributeKey[] = ["shotType", "motion", "setting", "people", "timeOfDay"];

export interface AttributeDef {
  label: string;
  values: readonly string[];
  /** Human label per value. */
  names: Record<string, string>;
}

export const ATTRIBUTES: Record<AttributeKey, AttributeDef> = {
  shotType: {
    label: "Shot",
    values: SHOT_TYPES,
    names: { wide: "Wide", medium: "Medium", close: "Close-up", detail: "Detail", overhead: "Overhead", pov: "First person", aerial: "Aerial", other: "Other" },
  },
  motion: {
    label: "Camera",
    values: MOTIONS,
    names: { static: "Still", pan: "Pan", tracking: "Following", handheld: "Handheld", other: "Other" },
  },
  setting: { label: "Setting", values: SETTINGS, names: { indoor: "Indoor", outdoor: "Outdoor", unclear: "Unclear" } },
  people: { label: "People", values: PEOPLE, names: { none: "No one", one: "One person", small_group: "Small group", crowd: "Crowd" } },
  timeOfDay: { label: "Time of day", values: TIMES_OF_DAY, names: { day: "Day", golden_hour: "Golden hour", night: "Night", unclear: "Unclear" } },
};

/**
 * Values the AI or a person stored before they were removed from a list, and what they mean now. Timelapse is a tag only
 * (config/tagging, a vocabulary term), never a camera movement; a sped-up clip's camera is read as still.
 */
const LEGACY_VALUES: Partial<Record<AttributeKey, Record<string, string>>> = { motion: { timelapse: "static" } };

/** The stored value as the page and the tags see it: a removed legacy value becomes its replacement, anything else is unchanged. */
export function attributeValue(key: AttributeKey, value: string | null | undefined): string | null {
  if (!value) return null;
  return LEGACY_VALUES[key]?.[value] ?? value;
}

const PEOPLE_TAG: Record<string, string> = { one: "one person", small_group: "small group", crowd: "crowd" };

/** The tag a value is stored as, or null when the value says nothing ("other", "unclear", "none", not set). Matches what the tagger writes. */
export function attributeTag(key: AttributeKey, value: string | null | undefined): string | null {
  if (!value) return null;
  if (key === "people") return PEOPLE_TAG[value] ?? null;
  if (value === "other" || value === "unclear") return null;
  return value.replace(/_/g, " ");
}

/** Every tag any value of this attribute can be stored as. */
export const attributeTagSet = (key: AttributeKey): string[] => ATTRIBUTES[key].values.map((v) => attributeTag(key, v)).filter((t): t is string => !!t);

/** The tags that currently stand for the asset's attribute values (the ones the page shows as dropdowns, never as chips). */
export function currentAttributeTags(ai: Pick<AssetAiMeta, AttributeKey> | null | undefined): string[] {
  if (!ai) return [];
  return ATTRIBUTE_KEYS.map((k) => attributeTag(k, attributeValue(k, ai[k]))).filter((t): t is string => !!t);
}

export type AttributeEdits = Partial<Record<AttributeKey, string | null>>;

/** True when `value` is one the attribute allows (null = not set is always allowed). */
export const isAttributeValue = (key: AttributeKey, value: string | null): boolean => value === null || ATTRIBUTES[key].values.includes(value);

/** A stand-in AI record for an asset the AI never described, so a person's attribute choices have somewhere to live. */
export function manualMeta(): AssetAiMeta {
  return { v: 1, model: "manual", inputTokens: 0, outputTokens: 0, costUsd: 0, looked: "photo", aiTags: [] };
}

/**
 * Applies a person's attribute choices: each one is written to the AI record, marked as the person's (so a later "Tag
 * again" keeps it), and its old tag is swapped for the new one in `tags`. `null` means "not set": the value and its
 * tag go. Pure; returns new arrays and objects.
 */
export function applyAttributeEdits(tags: readonly string[], ai: AssetAiMeta | null, edits: AttributeEdits): { tags: string[]; aiJson: AssetAiMeta } {
  const meta: AssetAiMeta = { ...(ai ?? manualMeta()) };
  let next = [...tags];
  const edited = new Set<AttributeKey>(((meta.editedFields ?? []) as AttributeKey[]).filter((k) => ATTRIBUTE_KEYS.includes(k)));
  for (const key of ATTRIBUTE_KEYS) {
    if (!(key in edits)) continue;
    const value = edits[key] ?? null;
    // A legacy stored value ("timelapse" as a camera movement) is read as its replacement, so its word, which is now only a vocabulary tag, is not swapped away.
    const old = attributeTag(key, attributeValue(key, meta[key]));
    const drop = new Set([...attributeTagSet(key), ...(old ? [old] : [])]);
    next = next.filter((t) => !drop.has(t));
    const add = attributeTag(key, value);
    if (add && !next.includes(add)) next.push(add);
    meta[key] = value;
    edited.add(key);
  }
  meta.editedFields = [...edited];
  // The tags a person keeps on purpose must not lose an attribute tag they swapped away.
  if (meta.userTags) meta.userTags = meta.userTags.filter((t) => next.includes(t));
  return { tags: next, aiJson: meta };
}

/** The attribute values a person set by hand overrule a fresh AI answer. Returns `record` with those fields put back. */
export function keepEditedAttributes<T extends Partial<Record<AttributeKey, string | null>>>(ai: AssetAiMeta | null | undefined, record: T): T {
  const out = { ...record };
  for (const key of (ai?.editedFields ?? []) as AttributeKey[]) if (ATTRIBUTE_KEYS.includes(key)) (out as Record<string, unknown>)[key] = attributeValue(key, ai?.[key]);
  return out;
}
