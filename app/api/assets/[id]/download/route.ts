import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { assets } from "@/lib/db/schema";
import { assetDownloadName } from "@/lib/assets/download-name";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { R2_URI_PREFIX, StorageNotConfiguredError, presignGet } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/assets/[id]/download
 *
 * A 302 to a short signed link that saves the asset's original file under a readable name. Any member who can see the asset
 * may download it. Only files we store (r2://) have one: a Posted asset or an outside link answers 404, never a redirect.
 * Takes no query parameters: the name always comes from the asset.
 */
export const GET = guard(async (_req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(assets, id);
  const [row] = await db
    .select({ storageUrl: assets.storageUrl, label: assets.label, sourcePath: assets.sourcePath, mimeType: assets.mimeType, kind: assets.kind })
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.brandId, brandId)));
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!row.storageUrl.startsWith(R2_URI_PREFIX)) return NextResponse.json({ error: "no_file" }, { status: 404 });
  const key = row.storageUrl.slice(R2_URI_PREFIX.length);
  const downloadAs = assetDownloadName({ label: row.label, sourcePath: row.sourcePath, storageKey: key, mimeType: row.mimeType, kind: row.kind, id });
  try {
    const res = NextResponse.redirect(presignGet(key, 600, { downloadAs }), 302);
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "storage_not_configured" }, { status: 503 });
    throw err;
  }
});
