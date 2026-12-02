/**
 * Semantic search, the reading side. For a search text, finds the assets nearest in meaning (cosine similarity of the
 * Voyage query vector to the stored document vectors) inside every other filter of the listing; lib/assets/list.ts
 * then ranks keyword matches first and these after them. Any failure (no key, Voyage down, a database error) gives
 * null, and the listing falls back to keyword search alone with nothing shown to the person.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { assetEvents, assets } from "@/lib/db/schema";
import { embedQuery, voyageConfigured } from "@/lib/embeddings/voyage";
import { buildConditions, type ListQuery } from "./list";

/** An asset counts as similar when its cosine similarity to the search is at least this. */
export const SIMILARITY_THRESHOLD = 0.4;
/** A similar result must also score within this much of the best match, so a narrow library does not return everything. */
export const SIMILARITY_WINDOW = 0.07;
/** At most this many similar assets are added to a search. */
export const SEMANTIC_LIMIT = 24;

const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 100;
const cache = new Map<string, { at: number; vector: Promise<number[]> }>();

const keyOf = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/** The query vector for a search text. Identical searches within five minutes (typing, paging, the facet request) share one Voyage call. */
export function queryVector(text: string, now: number = Date.now()): Promise<number[]> {
  const key = keyOf(text);
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit.vector;
  }
  const vector = embedQuery(text.trim());
  cache.set(key, { at: now, vector });
  vector.catch(() => cache.delete(key)); // a failure is never remembered
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return vector;
}

export const clearQueryCache = (): void => cache.clear();

/** pgvector's text form of a vector. */
export const vectorLiteral = (v: readonly number[]): string => `[${v.join(",")}]`;

/**
 * The ids of the assets nearest in meaning to `q.search`, closest first (at most SEMANTIC_LIMIT, each at or above
 * SIMILARITY_THRESHOLD and within SIMILARITY_WINDOW of the best match), inside the brand and every other filter and view rule of `q`. Null when the search cannot be
 * done by meaning (no search text, no key, an error): the caller then searches by keyword only.
 */
export async function semanticIds(q: ListQuery): Promise<string[] | null> {
  if (!q.search || !voyageConfigured()) return null;
  try {
    const vector = vectorLiteral(await queryVector(q.search));
    const distance = sql`${assets.embedding} <=> ${vector}::vector`;
    const rows = await db
      .select({ id: assets.id, similarity: sql<number>`1 - (${distance})` })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(and(...buildConditions({ ...q, search: undefined, semanticIds: undefined }), sql`${assets.embedding} IS NOT NULL`, sql`1 - (${distance}) >= ${SIMILARITY_THRESHOLD}`))
      .orderBy(distance)
      .limit(SEMANTIC_LIMIT);
    const best = rows.length ? Number(rows[0].similarity) : 0;
    return rows.filter((r) => Number(r.similarity) >= best - SIMILARITY_WINDOW).map((r) => r.id);
  } catch (err) {
    console.warn(`[semantic] search by meaning skipped: ${(err as Error).name}`);
    return null;
  }
}
