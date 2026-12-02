/**
 * "Tag again" from the app: re-runs the AI tagging of assets that are already in the library, from their stored
 * picture (rebuilt first when it is missing: sharp for photos, ffmpeg for videos where ffmpeg exists). The AI's earlier
 * words are replaced; what a person edited or added stays (lib/assets/retag.ts). The answer comes at once, the tagging
 * runs after it, and each asset shows "Tagging…" (describe_status pending) until it finishes or records why not.
 */
import { needsReviewSql } from "@/lib/assets/list";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { sendTaggingDigest } from "@/lib/assets/tagging-alerts";
import { runAfter } from "@/lib/assets/library-upload";
import { db, schema } from "@/lib/db";
import { requestDescribe } from "@/lib/media/describe";

export const MAX_RETAG = 50;

/** Either the assets to tag again, or `failed: true` for the brand's assets that need review (the "Needs review" view's "Tag again"). */
export const retagBodySchema = z.union([
  z.object({ brandId: z.string().uuid(), assetIds: z.array(z.string().uuid()).min(1).max(MAX_RETAG) }),
  z.object({ brandId: z.string().uuid(), failed: z.literal(true) }),
  /** The event edit dialog's "Tag these again": the event's own assets, oldest tagging first, not those still tagging. */
  z.object({ brandId: z.string().uuid(), eventId: z.string().uuid() }),
]);

/** Ids of an event's assets to tag again (not archived, not posted, not still tagging), the longest untagged first, at most MAX_RETAG, with how many were left over. */
export async function eventAssetIds(brandId: string, eventId: string): Promise<{ ids: string[]; remaining: number }> {
  const { assets } = schema;
  const rows = await db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.brandId, brandId), eq(assets.eventId, eventId), eq(assets.archived, false), inArray(assets.kind, ["image", "graphic", "video"]), sql`${assets.source} <> 'imported_from_post'`, sql`${assets.describeStatus} IS DISTINCT FROM 'pending'`))
    .orderBy(sql`${assets.taggedAt} ASC NULLS FIRST`)
    .limit(MAX_RETAG + 1);
  return { ids: rows.slice(0, MAX_RETAG).map((r) => r.id), remaining: Math.max(0, rows.length - MAX_RETAG) };
}

/** Ids of the brand's assets that need review (tagging failed or found no tags) (photos, graphics, videos; not archived), at most MAX_RETAG, with how many were left over. */
export async function failedAssetIds(brandId: string): Promise<{ ids: string[]; remaining: number }> {
  const { assets } = schema;
  const rows = await db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.brandId, brandId), needsReviewSql(), eq(assets.archived, false), inArray(assets.kind, ["image", "graphic", "video"])))
    .orderBy(desc(assets.createdAt))
    .limit(MAX_RETAG + 1);
  return { ids: rows.slice(0, MAX_RETAG).map((r) => r.id), remaining: Math.max(0, rows.length - MAX_RETAG) };
}

/** Queues the tagging of the brand's photos, graphics and videos among `ids` (others, logos and audio included, are skipped). Returns the ids queued. */
export async function queueRetag(brandId: string, ids: readonly string[], origin: string): Promise<string[]> {
  const { assets } = schema;
  const rows = await db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.brandId, brandId), inArray(assets.id, [...ids]), inArray(assets.kind, ["image", "graphic", "video"]), sql`${assets.source} <> 'imported_from_post'`));
  const queued = rows.map((r) => r.id);
  if (queued.length === 0) return [];
  await db.update(assets).set({ describeStatus: "pending", describeError: null }).where(inArray(assets.id, queued));
  runAfter(async () => {
    for (const id of queued) await requestDescribe(id, origin, { replace: true });
    await sendTaggingDigest(brandId);
  });
  return queued;
}
