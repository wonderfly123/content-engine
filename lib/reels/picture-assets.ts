/**
 * The library pictures a reviewer may add to a carousel: assets of the cut's OWN brand (and its workspace), pictures
 * (image or graphic), not archived, with the original on our R2 bucket under that workspace. Anything else (another
 * brand's or workspace's asset, a video, an archived one, an id that does not exist) is null, so the caller refuses it
 * the same way. As lib/reels/cloud-assets.ts does for a cut's clips.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { originalKeyOf, type AssetScope } from "@/lib/assets/web-copy";

const { assets, brands } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PICTURE_KINDS = new Set(["image", "graphic"]);

export const NOT_A_LIBRARY_PICTURE = "That picture is not in this brand's library.";

/** The original's R2 key (server only) of a library picture of this scope's brand, or null. */
export async function libraryPicture(scope: AssetScope, id: string): Promise<{ id: string; originalKey: string } | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const [row] = await db
    .select({ id: assets.id, kind: assets.kind, archived: assets.archived, storageUrl: assets.storageUrl })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(and(eq(assets.id, id.toLowerCase()), eq(assets.brandId, scope.brandId), eq(brands.workspaceId, scope.workspaceId)))
    .limit(1);
  if (!row || !PICTURE_KINDS.has(row.kind) || row.archived) return null;
  const originalKey = originalKeyOf(row.storageUrl, scope.workspaceId);
  return originalKey ? { id: row.id, originalKey } : null;
}
