/**
 * The fixed list of content tags the AI may use for a brand. Tags are chosen from this list only (the tool schema
 * makes them an enum and the parser drops anything else), so "branded coconut" / "branded coconuts" drift cannot
 * happen. Setting, people, time of day and shot type are their own fields and are not in the list.
 *
 * The list is a JSON file per brand slug in config/tagging/ (edit it without touching code; it is bundled when the
 * app is built, so a change reaches the app with the next deploy and reaches the import script at once). A brand
 * without a file gets the generic default below. One zod-validated loader reads every list.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import windandsea from "@/config/tagging/windandsea.json";
import wonderfly from "@/config/tagging/wonderfly.json";

/** Terms are stored the way tags are: lowercase, single spaces, no edge punctuation, at most 40 characters. */
const TERM = /^[a-z0-9][a-z0-9 '&-]{0,38}[a-z0-9]$/;

/** Filter panel groups a brand may hide. */
const HIDEABLE_PANEL_GROUPS = ["event", "client", "orientation", "eventType", "source", "rights", "date"] as const;

/** How a brand's Assets filter panel differs from the standard one. */
export interface PanelConfig {
  hide: Array<(typeof HIDEABLE_PANEL_GROUPS)[number]>;
  /** tag group name -> title; each shows as its own panel group, in this order. */
  sections: Record<string, string>;
}

const fileSchema = z.object({
  version: z.literal(1),
  brand: z.string().min(1).optional(),
  /** group name -> terms, singular, lowercase, no synonyms. */
  groups: z.record(z.string().regex(/^[a-z][a-z ]{0,30}$/), z.array(z.string()).min(1)).refine((g) => Object.keys(g).length > 0, "at least one group"),
  /** term -> when to use it. Optional; a term without one is listed bare. Keys must be terms in `groups`. */
  meanings: z.record(z.string(), z.string().trim().min(3).max(300)).optional(),
  /** Filter panel changes for this brand. Optional; not part of the hash (it changes no tagging). */
  panel: z
    .strictObject({
      hide: z.array(z.enum(HIDEABLE_PANEL_GROUPS)).optional(),
      sections: z.record(z.string(), z.string().trim().min(1).max(40)).optional(),
    })
    .optional(),
});

export interface TagVocabulary {
  groups: Record<string, string[]>;
  /** Every term, in group order. */
  terms: string[];
  has: (term: string) => boolean;
  /** term -> when to use it, for the terms that have a meaning. */
  meanings: Record<string, string>;
  /** The term's meaning, or null when it has none. */
  meaningOf: (term: string) => string | null;
  /** Changes whenever the list changes; stored with each tagging so a re-tag can skip what is already current. */
  hash: string;
  /** Filter panel changes, or null for the standard panel. */
  panel: PanelConfig | null;
}

export function parseVocabulary(raw: unknown): TagVocabulary {
  const f = fileSchema.parse(raw);
  const seen = new Map<string, string>();
  const groups: Record<string, string[]> = {};
  for (const [group, list] of Object.entries(f.groups)) {
    groups[group] = [];
    for (const term of list) {
      if (!TERM.test(term)) throw new Error(`Tag "${term}" (${group}) must be lowercase letters, digits, spaces, ' & or -, 2 to 40 characters.`);
      if (seen.has(term)) throw new Error(`Tag "${term}" is listed twice (${seen.get(term)} and ${group}).`);
      seen.set(term, group);
      groups[group].push(term);
    }
  }
  const terms = [...seen.keys()];
  const set = new Set(terms);
  const meanings: Record<string, string> = {};
  for (const [term, text] of Object.entries(f.meanings ?? {})) {
    if (!set.has(term)) throw new Error(`Meaning given for "${term}", which is not a tag in the list.`);
    meanings[term] = text.trim();
  }
  for (const name of Object.keys(f.panel?.sections ?? {})) {
    if (!Object.hasOwn(groups, name)) throw new Error(`Panel section given for "${name}", which is not a tag group in the list.`);
  }
  const panel: PanelConfig | null = f.panel ? { hide: f.panel.hide ?? [], sections: f.panel.sections ?? {} } : null;
  // The meanings are part of the fingerprint: change one and every tagging made before it is stale for a re-tag.
  const hash = createHash("sha256").update(JSON.stringify(Object.keys(meanings).length ? { groups, meanings } : groups)).digest("hex").slice(0, 10);
  return { groups, terms, has: (t) => set.has(t), meanings, meaningOf: (t) => meanings[t] ?? null, hash, panel };
}

/** Used for brands without a file of their own. Generic: no brand-specific words. */
export const DEFAULT_VOCABULARY = parseVocabulary({
  version: 1,
  groups: {
    product: ["product close-up", "packaging", "logo", "merch"],
    people: ["staff", "guest", "group photo", "kids", "crowd", "client team"],
    action: ["serving", "demonstration", "dancing", "cheers", "load-in", "setup", "teardown", "timelapse"],
    place: ["booth", "bar", "stage", "pool", "beach", "hotel", "store", "office", "venue exterior", "b-roll"],
    gear: ["truck", "tent", "boxes"],
    moment: ["signage", "decor", "food", "live music", "detail shot", "behind the scenes", "sunset"],
  },
});

const FILES: Record<string, unknown> = { windandsea, wonderfly };

/** The brand's vocabulary by slug (its file, validated), else the generic default. A broken file throws: never silently the default. */
export function vocabularyFor(brandSlug: string | null | undefined): TagVocabulary {
  const slug = brandSlug?.toLowerCase();
  const raw = slug ? FILES[slug] : undefined;
  if (!slug || !raw) return DEFAULT_VOCABULARY;
  let v = cache.get(slug);
  if (!v) cache.set(slug, (v = parseVocabulary(raw)));
  return v;
}
const cache = new Map<string, TagVocabulary>();

/** The slugs that have a list of their own. */
export const vocabularySlugs = (): string[] => Object.keys(FILES);
