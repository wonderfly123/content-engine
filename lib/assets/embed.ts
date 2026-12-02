/**
 * Semantic search, the writing side: the text that stands for an asset, its vector, and keeping the two in step.
 *
 * `embedSourceFor` is the one rule for that text (pure). `embedAssets` reads the current rows, skips every asset whose
 * text hash already matches `embedded_text_hash`, embeds the rest as Voyage "documents" and UPDATEs the vector and hash
 * in place (the old vector is never cleared first, so a search never sees a hole). Failures are logged and swallowed:
 * saving a title or tagging a clip must never fail because Voyage did. Call `embedLater` wherever the text can change.
 */
import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { assetEvents, assets, brands } from "@/lib/db/schema";
import { embedDocuments, voyageConfigured } from "@/lib/embeddings/voyage";
import type { AssetAiMeta } from "@/lib/db/types";
import { ATTRIBUTES, type AttributeKey } from "./attributes";
import { isFinishedAsset } from "./posted";
import { vocabularyFor, type TagVocabulary } from "./tag-vocabulary";

/** The most characters of one asset's text that are embedded. */
export const EMBED_SOURCE_MAX = 1500;

export interface EmbedSourceAsset {
  label: string;
  description: string | null;
  tags: readonly string[];
  section: string;
  source?: string | null;
  aiJson: Pick<AssetAiMeta, AttributeKey> | null;
}

export interface EmbedSourceEvent {
  name: string;
  client: string | null;
  eventType: string | null;
  notes: string | null;
}

const words = (s: string): string => s.replace(/_/g, " ").trim();
const SKIP_VALUES = new Set(["other", "unclear"]);

/** The shot attributes as plain words ("close-up", "handheld", "outdoor", "crowd", "golden hour"); values that say nothing are left out. */
function attributeWords(ai: EmbedSourceAsset["aiJson"]): string[] {
  if (!ai) return [];
  const out: string[] = [];
  for (const key of ["shotType", "motion", "setting", "people", "timeOfDay"] as const) {
    const value = ai[key];
    if (!value || SKIP_VALUES.has(value)) continue;
    out.push(words(ATTRIBUTES[key].names[value] ?? value).toLowerCase());
  }
  return out;
}

/**
 * The text an asset is embedded as: title; description; "Event: <name> (<client>, <type>)"; the event's notes; the
 * fixed-list tags and the shot attributes as words; "Finished video" for finished edits. At most EMBED_SOURCE_MAX
 * characters. With `vocabulary`, only its terms count as tags (event name, month and typed tags are left out).
 */
export function embedSourceFor(asset: EmbedSourceAsset, event: EmbedSourceEvent | null, vocabulary?: TagVocabulary): string {
  const lines: string[] = [];
  const add = (s: string | null | undefined) => {
    const t = s?.replace(/\s+/g, " ").trim();
    if (t) lines.push(t);
  };
  add(asset.label);
  add(asset.description);
  if (event?.name) {
    const extra = [event.client, event.eventType ? words(event.eventType) : null].filter((x): x is string => !!x?.trim());
    add(`Event: ${event.name}${extra.length ? ` (${extra.join(", ")})` : ""}`);
    add(event.notes);
  }
  const tags = asset.tags.filter((t) => (vocabulary ? vocabulary.has(t) : t !== event?.name));
  const traits = [...tags, ...attributeWords(asset.aiJson)];
  if (traits.length) add(traits.join(", "));
  if (isFinishedAsset({ source: asset.source, section: asset.section })) add("Finished video");
  return lines.join("\n").slice(0, EMBED_SOURCE_MAX);
}

export const hashSource = (text: string): string => createHash("sha256").update(text).digest("hex");

export interface EmbedResult {
  embedded: number;
  skipped: number;
  failed: number;
}

interface Row {
  id: string;
  label: string;
  description: string | null;
  tags: string[];
  section: string;
  source: string;
  aiJson: AssetAiMeta | null;
  hash: string | null;
  brandSlug: string;
  event: EmbedSourceEvent | null;
}

/** The asset rows with what their text needs. Only the ids given, so a caller scopes by brand itself. */
export async function loadEmbedRows(ids: string[]): Promise<Row[]> {
  const rows = await db
    .select({
      id: assets.id, label: assets.label, description: assets.description, tags: assets.tags, section: assets.section, source: assets.source,
      aiJson: assets.aiJson, hash: assets.embeddedTextHash, brandSlug: brands.slug,
      eventName: assetEvents.name, client: assetEvents.client, eventType: assetEvents.eventType, notes: assetEvents.notes,
    })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
    .where(inArray(assets.id, ids));
  return rows.map(({ eventName, client, eventType, notes, ...r }) => ({ ...r, event: eventName ? { name: eventName, client, eventType, notes } : null }));
}

export const sourceOfRow = (r: Row): string => embedSourceFor(r, r.event, vocabularyFor(r.brandSlug));

/**
 * Embeds the assets whose text changed since their vector was made. Never throws: a failure is logged (never the key)
 * and the old vector stays. Does nothing at all when no Voyage key is set.
 */
export async function embedAssets(ids: readonly string[]): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, skipped: 0, failed: 0 };
  const unique = [...new Set(ids)];
  if (unique.length === 0 || !voyageConfigured()) return result;
  try {
    const todo: Array<{ id: string; text: string; hash: string }> = [];
    for (const r of await loadEmbedRows(unique)) {
      const text = sourceOfRow(r);
      const hash = hashSource(text);
      if (!text || hash === r.hash) result.skipped++;
      else todo.push({ id: r.id, text, hash });
    }
    if (todo.length === 0) return result;
    const vectors = await embedDocuments(todo.map((t) => t.text));
    for (const [i, t] of todo.entries()) {
      try {
        await db.update(assets).set({ embedding: vectors[i], embeddedTextHash: t.hash }).where(eq(assets.id, t.id));
        result.embedded++;
      } catch (err) {
        result.failed++;
        console.warn(`[embed] could not save the vector of ${t.id}: ${(err as Error).name}`);
      }
    }
  } catch (err) {
    result.failed = unique.length - result.embedded - result.skipped;
    console.warn(`[embed] ${unique.length} asset(s) not embedded: ${(err as Error).message}`);
  }
  return result;
}

export const embedAsset = (id: string): Promise<EmbedResult> => embedAssets([id]);

/** Embeds after the response is sent (Next's after()); outside a request it just runs without blocking. Never throws. */
export function embedLater(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const work = () => embedAssets(ids).then(() => undefined);
  void import("next/server")
    .then(({ after }) => {
      try {
        after(work);
      } catch {
        void work();
      }
    })
    .catch(() => void work());
}

/** Re-embeds every asset of an event (its name, client, type or notes are part of each asset's text). */
export async function embedEventAssets(eventId: string): Promise<EmbedResult> {
  try {
    const rows = await db.select({ id: assets.id }).from(assets).where(eq(assets.eventId, eventId));
    return await embedAssets(rows.map((r) => r.id));
  } catch (err) {
    console.warn(`[embed] event ${eventId} not re-embedded: ${(err as Error).message}`);
    return { embedded: 0, skipped: 0, failed: 0 };
  }
}

/** The same, after the response. */
export function embedEventLater(eventId: string): void {
  void import("next/server")
    .then(({ after }) => {
      const work = () => embedEventAssets(eventId).then(() => undefined);
      try {
        after(work);
      } catch {
        void work();
      }
    })
    .catch(() => void embedEventAssets(eventId));
}
