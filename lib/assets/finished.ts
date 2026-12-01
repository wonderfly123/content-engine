/**
 * Finished vs raw: a finished video (an approved cut) is filed in the asset library as section "finished_edits".
 *
 *   fileFinishedVideo  creates that asset once per cut (calling it again refreshes the file, never adds a second asset).
 *
 * The cut is keyed by a stable id ("cloud:<job>:<cut>", "local:<job>:<cut>") stored as the asset's source_path
 * ("finished/<key>"), which the existing unique index (brand, source_path) turns into one asset per cut, even when two
 * calls race. It inherits the event and the fixed-list tags of the clips it was cut from, and records the link back
 * in ai_json.finishedFrom. The inherited tags are recorded as the person's (ai_json.userTags), so the AI tagging that
 * follows (lib/assets/finished-tagging.ts) keeps them. A new asset starts untagged (describe_status null); the caller
 * queues its tagging, and it can then be "Needs review" like any other video.
 *
 * Filing must never block approving or posting: `fileFinishedVideoSafe` catches and logs.
 */
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { assets, brands } from "@/lib/db/schema";
import type { AssetAiMeta } from "@/lib/db/types";
import { embedLater } from "./embed";
import { vocabularyFor } from "./tag-vocabulary";
import { orientationOf } from "./vocab";

export const FINISHED_SECTION = "finished_edits";
export const FINISHED_PATH_PREFIX = "finished/";
/** How many inherited tags a finished video carries. */
export const MAX_INHERITED_TAGS = 12;
/** How many source clips are looked up (and linked to). */
export const MAX_SOURCES = 50;

export interface FinishedFrom {
  key: string;
  origin: "cloud" | "local";
  conversationId?: string;
  jobId?: string;
  cutId?: string;
  draftId?: string;
  /** The library assets the cut was made from, when they could be found. */
  sourceAssetIds: string[];
  /** How many clips the cut uses in all (found in the library or not). */
  clipCount: number;
}

export interface FinishedVideoInput {
  brandId: string;
  workspaceId: string;
  /** Stable id of the cut: filing it twice gives one asset. */
  key: string;
  origin: "cloud" | "local";
  title: string;
  /** Where the finished file already is (an r2:// reference or a hosted URL). Bytes are never copied here. */
  storageUrl: string;
  thumbnailUrl?: string | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  sizeBytes?: number | null;
  conversationId?: string;
  jobId?: string;
  cutId?: string;
  draftId?: string;
  /** Clips the cut uses, any of: library asset ids, chat media ids (assets.media_object_id), or file names (assets.source_path ends with it). */
  sourceAssetIds?: readonly string[];
  sourceMediaIds?: readonly string[];
  sourceFileNames?: readonly string[];
  /** The number of shots/clips in the cut, for "Made from N clips" when the library match is partial. */
  clipCount?: number;
}

export interface FiledFinished {
  assetId: string;
  created: boolean;
}

export interface SourceRow {
  id: string;
  eventId: string | null;
  tags: string[];
}

/** The event most of the clips were shot at: more than half of them, else null (mixed or unknown). */
export function inheritEvent(rows: readonly Pick<SourceRow, "eventId">[]): string | null {
  const n = new Map<string, number>();
  for (const r of rows) if (r.eventId) n.set(r.eventId, (n.get(r.eventId) ?? 0) + 1);
  let best: string | null = null;
  let top = 0;
  for (const [id, c] of n) if (c > top) { best = id; top = c; }
  return best && top * 2 > rows.length ? best : null;
}

/** The fixed-list tags the clips carry, commonest first, at most `cap` (the event's name and month are not on the list, so never copied). */
export function inheritTags(rows: readonly Pick<SourceRow, "tags">[], vocabulary: { has: (t: string) => boolean }, cap = MAX_INHERITED_TAGS): string[] {
  const n = new Map<string, number>();
  for (const r of rows) for (const t of new Set(r.tags)) if (vocabulary.has(t)) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, cap).map(([t]) => t);
}

const baseName = (p: string): string => p.replace(/\\/g, "/").split("/").pop() ?? p;
const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The brand's library assets the cut was made from. Only this brand's assets are ever matched. */
async function findSources(input: FinishedVideoInput): Promise<SourceRow[]> {
  const ids = [...new Set(input.sourceAssetIds ?? [])].slice(0, 500);
  const media = [...new Set(input.sourceMediaIds ?? [])].slice(0, 500);
  const names = [...new Set((input.sourceFileNames ?? []).map(baseName).filter(Boolean))].slice(0, 500);
  const any: SQL[] = [];
  if (ids.length) any.push(inArray(assets.id, ids));
  if (media.length) any.push(inArray(assets.mediaObjectId, media));
  for (const name of names) any.push(sql`(${assets.sourcePath} = ${name} OR ${assets.sourcePath} LIKE ${`%/${likeEscape(name)}`})`);
  if (any.length === 0) return [];
  return db
    .select({ id: assets.id, eventId: assets.eventId, tags: assets.tags })
    .from(assets)
    .where(and(eq(assets.brandId, input.brandId), or(...any), sql`${assets.section} <> ${FINISHED_SECTION}`));
}

/** Files the finished video, or refreshes its file when it was filed before. Throws on a database failure. */
export async function fileFinishedVideo(input: FinishedVideoInput): Promise<FiledFinished> {
  const sourcePath = `${FINISHED_PATH_PREFIX}${input.key}`;
  const file = {
    storageUrl: input.storageUrl,
    durationSec: input.durationSec != null ? Math.round(input.durationSec) : null,
    width: input.width ?? null,
    height: input.height ?? null,
    sizeBytes: input.sizeBytes ?? null,
  };
  const existing = async () => {
    const [row] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.brandId, input.brandId), eq(assets.sourcePath, sourcePath))).limit(1);
    return row ?? null;
  };
  const refresh = async (id: string): Promise<FiledFinished> => {
    // Only the file: the title, event, tags and section may have been changed by a person since.
    await db.update(assets).set({ ...file, ...(input.thumbnailUrl ? { thumbnailUrl: input.thumbnailUrl } : {}), archived: false }).where(eq(assets.id, id));
    embedLater([id]); // hash-skipped when nothing in its text changed
    return { assetId: id, created: false };
  };
  const before = await existing();
  if (before) return refresh(before.id);

  const [brand] = await db.select({ slug: brands.slug }).from(brands).where(eq(brands.id, input.brandId)).limit(1);
  const sources = await findSources(input);
  const finishedFrom: FinishedFrom = {
    key: input.key,
    origin: input.origin,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.jobId ? { jobId: input.jobId } : {}),
    ...(input.cutId ? { cutId: input.cutId } : {}),
    ...(input.draftId ? { draftId: input.draftId } : {}),
    sourceAssetIds: sources.slice(0, MAX_SOURCES).map((s) => s.id),
    clipCount: Math.max(input.clipCount ?? 0, sources.length),
  };
  const tags = inheritTags(sources, vocabularyFor(brand?.slug));
  const [row] = await db
    .insert(assets)
    .values({
      brandId: input.brandId,
      kind: "video",
      label: input.title.trim().slice(0, 256),
      tags,
      ...file,
      thumbnailUrl: input.thumbnailUrl ?? null,
      mimeType: "video/mp4",
      orientation: orientationOf(file.width, file.height),
      source: "uploaded",
      section: FINISHED_SECTION,
      eventId: inheritEvent(sources),
      sourcePath,
      // Not the AI's record yet: the link back to the clips, and the inherited tags as the person's own (so tagging keeps them).
      aiJson: { finishedFrom, ...(tags.length ? { userTags: tags } : {}) } as unknown as AssetAiMeta,
    })
    .onConflictDoNothing({ target: [assets.brandId, assets.sourcePath] })
    .returning({ id: assets.id });
  if (row) {
    embedLater([row.id]);
    return { assetId: row.id, created: true };
  }
  // Lost a race with another call for the same cut: that one made the asset.
  const winner = await existing();
  if (!winner) throw new Error("finished video could not be filed");
  return refresh(winner.id);
}

/** For approval and publishing paths: filing problems are logged and never thrown. Null when it failed. */
export async function fileFinishedVideoSafe(input: FinishedVideoInput, file: typeof fileFinishedVideo = fileFinishedVideo): Promise<FiledFinished | null> {
  try {
    return await file(input);
  } catch (err) {
    console.error(`[finished] could not file ${input.key}: ${(err as Error).message}`);
    return null;
  }
}
